const { net } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const {
  APP_ORIGIN,
  DESKTOP_DEVICE_HASH,
  MAX_MANUAL_REPLAY_BYTES,
} = require('./constants');
const {
  state,
  sleep,
  setLastReplayUpload,
} = require('./state');
const {
  mapPlat,
  parseReplayNameFromHeader,
  parseFullReplayHeaderLocal,
} = require('./replayHeaderParser');
const { pushDesktopState } = require('./configStore');
const { getDesktopLocalRlId } = require('./security');
const {
  mapBcPlaylist,
  fromBcPlatformId,
  mapBcPlatformToSmurf,
  estimateBcMmr,
  extractReplayMechanicsFromBcPlayer,
  uploadReplayToBallchasing,
} = require('./ballchasingClient');
const { getRocketLeagueDocumentRoots } = require('./taStatsRelay');

function getReplayWatchDirectories() {
  const docRoots = getRocketLeagueDocumentRoots();
  const found = [];
  const seenReal = new Set();
  for (const root of docRoots) {
    const tagameDir = path.join(root, 'My Games', 'Rocket League', 'TAGame');
    let entries = [];
    try {
      if (!fs.existsSync(tagameDir)) continue;
      const tagameStat = fs.lstatSync(tagameDir);
      if (tagameStat.isSymbolicLink() || !tagameStat.isDirectory()) continue;
      entries = fs.readdirSync(tagameDir);
    } catch {
      continue;
    }
    const demoLeaves = entries
      .filter((entry) => typeof entry === 'string' && entry.toLowerCase().startsWith('demos'))
      .sort((a, b) => a.length - b.length || a.localeCompare(b));
    for (const leaf of demoLeaves) {
      const candidate = path.join(tagameDir, leaf);
      try {
        const st = fs.lstatSync(candidate);
        if (st.isSymbolicLink() || !st.isDirectory()) continue;
        const real = fs.realpathSync(candidate);
        const key = real.toLowerCase();
        if (!seenReal.has(key)) {
          seenReal.add(key);
          found.push(real);
        }
      } catch {
        // Unreadable folder
      }
    }
  }
  return found;
}

function pickDefaultReplayBrowseDirectory(watchDirs) {
  const dirs = Array.isArray(watchDirs) && watchDirs.length > 0 ? watchDirs : getReplayWatchDirectories();
  if (dirs.length > 0) {
    let bestDir = dirs[0];
    let bestLatestReplayMtime = -1;
    let bestDirMtime = -1;
    let bestNameLen = 0;
    for (const dir of dirs) {
      let latestReplayMtime = 0;
      let dirMtime = 0;
      const nameLen = path.basename(dir).length;
      try {
        dirMtime = fs.statSync(dir).mtimeMs || 0;
        const entries = fs.readdirSync(dir);
        for (const entry of entries) {
          if (!entry.toLowerCase().endsWith('.replay')) continue;
          try {
            const st = fs.statSync(path.join(dir, entry));
            if (st.isFile() && st.mtimeMs > latestReplayMtime) {
              latestReplayMtime = st.mtimeMs;
            }
          } catch {
            // Unreadable file
          }
        }
      } catch {
        // Unreadable folder
      }
      const isBetter =
        latestReplayMtime > bestLatestReplayMtime ||
        (latestReplayMtime === bestLatestReplayMtime &&
          latestReplayMtime === 0 &&
          (nameLen > bestNameLen || (nameLen === bestNameLen && dirMtime > bestDirMtime)));
      if (isBetter) {
        bestDir = dir;
        bestLatestReplayMtime = latestReplayMtime;
        bestDirMtime = dirMtime;
        bestNameLen = nameLen;
      }
    }
    return bestDir;
  }

  const docRoots = getRocketLeagueDocumentRoots();
  for (const root of docRoots) {
    const tagame = path.join(root, 'My Games', 'Rocket League', 'TAGame');
    try {
      if (fs.existsSync(tagame) && fs.statSync(tagame).isDirectory()) {
        return fs.realpathSync(tagame);
      }
    } catch {
      // Ignore
    }
  }
  return undefined;
}

function getSafeReplayTarget(watchDir, fileName) {
  if (!watchDir || !fileName || typeof fileName !== 'string') return null;
  if (fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) return null;
  if (!fileName.toLowerCase().endsWith('.replay')) return null;
  try {
    const realDir = fs.realpathSync(watchDir);
    const resolved = path.resolve(realDir, fileName);
    if (!resolved.toLowerCase().startsWith(realDir.toLowerCase() + path.sep)) return null;
    if (!fs.existsSync(resolved)) return null;
    const st = fs.lstatSync(resolved);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const realFile = fs.realpathSync(resolved);
    if (!realFile.toLowerCase().startsWith(realDir.toLowerCase() + path.sep)) return null;
    if (st.size < 4096 || st.size > 50 * 1024 * 1024) return null;
    return { watchDir: realDir, targetPath: realFile, stat: st };
  } catch {
    return null;
  }
}

async function waitForReplaySettled(watchDir, fileName) {
  let prevSize = -1;
  let stableCount = 0;
  for (let i = 0; i < 14; i++) {
    const info = getSafeReplayTarget(watchDir, fileName);
    if (info) {
      if (info.stat.size === prevSize && info.stat.size >= 4096) {
        stableCount++;
        if (stableCount >= 2) return info;
      } else {
        prevSize = info.stat.size;
        stableCount = 0;
      }
    }
    await sleep(450);
  }
  return getSafeReplayTarget(watchDir, fileName);
}

async function parseReplayViaFirstPartyServer(fileBuffer, fileName, replayLocalRlId, options) {
  if (!APP_ORIGIN || !state.accountAuthToken) {
    return {
      status: 401,
      ok: false,
      json: { code: 'AUTH_REQUIRED', error: 'Sign in to SmurfLeague required.' },
    };
  }
  const safeFile = String(fileName || 'match.replay').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  const effectiveRlId = getDesktopLocalRlId(replayLocalRlId);
  const trackMetricsHeader = options && options.includeInTracking === false ? '0' : '1';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 28000);
  try {
    const resp = await net.fetch(APP_ORIGIN + '/api/replays/parse', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-BoostLine-Device': DESKTOP_DEVICE_HASH,
        'X-Requested-With': 'BoostLine',
        'X-Replay-Filename': safeFile,
        'X-Replay-Track-Metrics': trackMetricsHeader,
        ...(effectiveRlId ? { 'X-BoostLine-RL-Id': effectiveRlId } : {}),
        Authorization: 'Bearer ' + state.accountAuthToken,
      },
      body: fileBuffer,
      signal: controller.signal,
    });
    const text = await resp.text();
    let json = {};
    try {
      json = JSON.parse(text);
    } catch {
      json = {};
    }
    return { status: resp.status, ok: resp.ok, json };
  } finally {
    clearTimeout(timer);
  }
}

async function pollUploadedReplayDetails(replayId, replayName, deletedLocal, viaServer, replayLocalRlId) {
  const useServerRelay = Boolean(viaServer || !state.ballchasingApiKey);
  if (!replayId) return;
  if (useServerRelay && (!APP_ORIGIN || !state.accountAuthToken)) return;
  if (!useServerRelay && !state.ballchasingApiKey) return;

  for (let attempt = 0; attempt < 6; attempt++) {
    await sleep(3500);
    if (useServerRelay && (!APP_ORIGIN || !state.accountAuthToken)) return;
    if (!useServerRelay && !state.ballchasingApiKey) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14000);
    try {
      if (useServerRelay) {
        const relayRlId = getDesktopLocalRlId(replayLocalRlId);
        const resp = await net.fetch(
          APP_ORIGIN + '/api/replays/' + encodeURIComponent(replayId) + '/parsed',
          {
            headers: {
              'X-BoostLine-Device': DESKTOP_DEVICE_HASH,
              'X-Requested-With': 'BoostLine',
              ...(relayRlId ? { 'X-BoostLine-RL-Id': relayRlId } : {}),
              Authorization: 'Bearer ' + state.accountAuthToken,
            },
            signal: controller.signal,
          }
        );
        if (!resp.ok) {
          if (resp.status === 404 || resp.status === 401 || resp.status === 503) break;
          continue;
        }
        const resJson = await resp.json();
        if (!resJson || !resJson.ready || !resJson.parsed) {
          continue;
        }
        const payload = {
          ...resJson.parsed,
          replayId,
          replayName: replayName || resJson.parsed.replayName || undefined,
          ballchasingUrl: resJson.parsed.ballchasingUrl || 'https://ballchasing.com/replay/' + replayId,
          savedPlayersCount:
            typeof resJson.savedPlayersCount === 'number'
              ? resJson.savedPlayersCount
              : resJson.parsed.savedPlayersCount ?? 0,
        };
        const rankedPlayersCount =
          typeof payload.rankedPlayersCount === 'number'
            ? payload.rankedPlayersCount
            : Array.isArray(payload.players)
              ? payload.players.filter((pl) => typeof pl?.mmr === 'number' && pl.mmr > 0).length
              : 0;
        setLastReplayUpload({
          replayId,
          replayName,
          triggerPrefix: state.replayTriggerPrefix,
          visibility: state.replayVisibility,
          deletedLocal: Boolean(deletedLocal),
          uploadedAt: new Date().toISOString(),
          status: 'parsed',
          playerCount: Array.isArray(payload.players) ? payload.players.length : 0,
          rankedPlayersCount,
          savedPlayersCount: payload.savedPlayersCount,
          playlist: payload.playlist,
          ballchasingUrl: payload.ballchasingUrl,
        });
        pushDesktopState();
        const hudWin = state.hudWin;
        if (hudWin && !hudWin.isDestroyed()) {
          try {
            hudWin.webContents.send('boostline:replay-parsed', payload);
          } catch {
            // Closing window
          }
        }
        return;
      }

      const resp = await net.fetch(
        'https://ballchasing.com/api/replays/' + encodeURIComponent(replayId),
        {
          headers: { Authorization: state.ballchasingApiKey },
          signal: controller.signal,
        }
      );
      if (!resp.ok) {
        if (resp.status === 404 || resp.status === 401) break;
        continue;
      }
      const detail = await resp.json();
      if (!detail || detail.status === 'pending') {
        continue;
      }

      const playlist = mapBcPlaylist(detail.playlist_id || '');
      const blueScore = typeof detail.blue?.goals === 'number' ? detail.blue.goals : undefined;
      const orangeScore = typeof detail.orange?.goals === 'number' ? detail.orange.goals : undefined;
      const winningTeam =
        typeof blueScore === 'number' && typeof orangeScore === 'number' && blueScore !== orangeScore
          ? blueScore > orangeScore
            ? 'blue'
            : 'orange'
          : null;

      let lobbyFallbackMmr = null;
      let lobbyFallbackTier = undefined;
      if (playlist && playlist !== 'casual') {
        const minMmr = estimateBcMmr(detail.min_rank, playlist);
        const maxMmr = estimateBcMmr(detail.max_rank, playlist);
        lobbyFallbackMmr =
          minMmr !== null && maxMmr !== null
            ? Math.round((minMmr + maxMmr) / 2)
            : minMmr ?? maxMmr;
        if (lobbyFallbackMmr !== null) {
          const tierLabel = detail.max_rank?.name || detail.min_rank?.name;
          lobbyFallbackTier = tierLabel ? String(tierLabel) + ' (Lobby Est.)' : 'Lobby Est.';
        }
      }

      const parsedPlayers = [];
      let rankedPlayersCount = 0;
      for (const teamKey of ['blue', 'orange']) {
        const list = Array.isArray(detail[teamKey]?.players) ? detail[teamKey].players : [];
        for (const p of list) {
          const pName = typeof p?.name === 'string' ? p.name.trim() : '';
          if (!pName) continue;
          const rawBcId = p?.id?.id ? String(p.id.id).trim() : undefined;
          const plat = mapBcPlatformToSmurf(p?.id?.platform, rawBcId);
          const pid = rawBcId ? fromBcPlatformId(plat, rawBcId) : undefined;
          const rankObj = p?.rank && typeof p.rank === 'object' ? p.rank : undefined;
          const exactMmr =
            typeof p?.mmr === 'number'
              ? Math.round(p.mmr)
              : typeof rankObj?.mmr === 'number'
                ? Math.round(rankObj.mmr)
                : null;
          const directEstMmr = exactMmr ?? (playlist ? estimateBcMmr(rankObj, playlist) : null);
          const usedLobbyFallback = directEstMmr === null && lobbyFallbackMmr !== null;
          const estMmr = directEstMmr ?? lobbyFallbackMmr;
          const coreStats = p?.stats?.core && typeof p.stats.core === 'object' ? p.stats.core : {};
          const tierName =
            typeof rankObj?.name === 'string'
              ? rankObj.name
              : usedLobbyFallback
                ? lobbyFallbackTier
                : estMmr !== null && exactMmr === null
                  ? 'Replay Est.'
                  : undefined;

          const replayMechanics = extractReplayMechanicsFromBcPlayer(
            p,
            typeof detail.duration === 'number' ? detail.duration : null,
            replayId,
            detail.date || null
          );
          let partyLeaderRaw = null;
          if (typeof p?.party_leader === 'string' && p.party_leader.trim()) {
            const trimmedLeader = p.party_leader.trim();
            if (
              trimmedLeader !== '0' &&
              !/^(?:unknown|none|bot)\|0(?:\||$)/i.test(trimmedLeader) &&
              !/^0+\|0+/.test(trimmedLeader)
            ) {
              partyLeaderRaw = trimmedLeader.slice(0, 64);
            }
          } else if (
            p?.party_leader &&
            typeof p.party_leader === 'object' &&
            !Array.isArray(p.party_leader)
          ) {
            const rawLeaderId = p.party_leader.id ?? p.party_leader.Id ?? p.party_leader.online_id;
            const leaderIdStr =
              typeof rawLeaderId === 'string' || typeof rawLeaderId === 'number'
                ? String(rawLeaderId).trim()
                : '';
            if (leaderIdStr && leaderIdStr !== '0') {
              const rawLeaderPlat = p.party_leader.platform ?? p.party_leader.Platform;
              const platPrefix =
                typeof rawLeaderPlat === 'string' && rawLeaderPlat.trim()
                  ? mapPlat(rawLeaderPlat) + ':'
                  : '';
              partyLeaderRaw = (platPrefix + leaderIdStr).slice(0, 64);
            }
          }

          parsedPlayers.push({
            name: pName,
            platform: plat,
            ...(pid ? { platformId: pid } : {}),
            team: teamKey,
            mmr: estMmr,
            ...(tierName ? { tierName } : {}),
            goals: typeof coreStats.goals === 'number' ? coreStats.goals : null,
            shots: typeof coreStats.shots === 'number' ? coreStats.shots : null,
            saves: typeof coreStats.saves === 'number' ? coreStats.saves : null,
            assists: typeof coreStats.assists === 'number' ? coreStats.assists : null,
            score: typeof coreStats.score === 'number' ? coreStats.score : null,
            mvp: Boolean(coreStats.mvp),
            ...(winningTeam ? { won: teamKey === winningTeam } : {}),
            ...(partyLeaderRaw ? { partyId: partyLeaderRaw } : {}),
            ...(replayMechanics ? { replayMechanics } : {}),
          });

          if (playlist && estMmr !== null && estMmr > 0) {
            rankedPlayersCount += 1;
          }
        }
      }

      const payload = {
        replayId,
        replayName: replayName || detail.title || undefined,
        ballchasingUrl: 'https://ballchasing.com/replay/' + replayId,
        playlist,
        date: detail.date || undefined,
        season: typeof detail.season === 'number' ? detail.season : undefined,
        blueGoals: blueScore,
        orangeGoals: orangeScore,
        rankedPlayersCount,
        savedPlayersCount: 0,
        players: parsedPlayers,
      };

      setLastReplayUpload({
        replayId,
        replayName,
        triggerPrefix: state.replayTriggerPrefix,
        visibility: state.replayVisibility,
        deletedLocal: Boolean(deletedLocal),
        uploadedAt: new Date().toISOString(),
        status: 'parsed',
        playerCount: parsedPlayers.length,
        rankedPlayersCount,
        savedPlayersCount: 0,
        playlist,
        ballchasingUrl: payload.ballchasingUrl,
      });
      pushDesktopState();

      const hudWin = state.hudWin;
      if (hudWin && !hudWin.isDestroyed()) {
        try {
          hudWin.webContents.send('boostline:replay-parsed', payload);
        } catch {
          // Closing window
        }
      }
      return;
    } catch {
      // Retry next poll
    } finally {
      clearTimeout(timer);
    }
  }
}

async function processReplayCandidate(watchDir, fileName, ignoreAgeGate = false) {
  if (state.replayAutoUploadMode === 'off') return;
  const quickKey = path.resolve(watchDir, String(fileName || '')).toLowerCase();
  if (!ignoreAgeGate && (state.processedReplayFiles.has(quickKey) || state.pendingReplayQueue.has(quickKey))) {
    return;
  }
  const initialCheck = getSafeReplayTarget(watchDir, fileName);
  if (!initialCheck) return;
  const dedupeKey = initialCheck.targetPath.toLowerCase();
  if (!ignoreAgeGate && initialCheck.stat.mtimeMs < state.replayWatcherStartedAt) {
    state.processedReplayFiles.add(quickKey);
    state.processedReplayFiles.add(dedupeKey);
    return;
  }

  if (state.processedReplayFiles.has(dedupeKey) || state.pendingReplayQueue.has(dedupeKey)) {
    state.processedReplayFiles.add(quickKey);
    return;
  }
  state.pendingReplayQueue.add(dedupeKey);

  try {
    const settled = await waitForReplaySettled(watchDir, fileName);
    if (!settled) return;

    const fd = fs.openSync(settled.targetPath, 'r');
    let headerBuf;
    try {
      const readLen = Math.min(524288, settled.stat.size);
      headerBuf = Buffer.alloc(readLen);
      fs.readSync(fd, headerBuf, 0, readLen, 0);
    } finally {
      fs.closeSync(fd);
    }

    const localParsed = parseFullReplayHeaderLocal(headerBuf);
    const replayName = (localParsed && localParsed.replayName) || parseReplayNameFromHeader(headerBuf);
    const trimmedName = replayName.trim();
    const isTagged = Boolean(
      state.replayTriggerPrefix &&
        trimmedName.length > 0 &&
        trimmedName.toLowerCase().startsWith(state.replayTriggerPrefix.toLowerCase())
    );

    if (localParsed && Array.isArray(localParsed.players) && localParsed.players.length > 0) {
      const hudWin = state.hudWin;
      if (hudWin && !hudWin.isDestroyed()) {
        try {
          hudWin.webContents.send('boostline:replay-parsed', {
            replayId:
              'local-' +
              crypto
                .createHash('sha1')
                .update(settled.targetPath + ':' + settled.stat.mtimeMs)
                .digest('hex')
                .slice(0, 12),
            replayName: trimmedName || path.basename(settled.targetPath),
            ballchasingUrl: '',
            playlist: localParsed.playlist || null,
            date: localParsed.date || new Date().toISOString(),
            blueGoals: localParsed.blueGoals,
            orangeGoals: localParsed.orangeGoals,
            rankedPlayersCount: 0,
            savedPlayersCount: 0,
            localHeaderOnly: true,
            players: localParsed.players,
          });
        } catch {
          // Closing window
        }
      }
    }

    const shouldUpload =
      state.replayAutoUploadMode === 'all_keep' ||
      state.replayAutoUploadMode === 'all_keep_tagged_delete' ||
      ((state.replayAutoUploadMode === 'tagged_keep' || state.replayAutoUploadMode === 'tagged_delete') &&
        isTagged);

    if (!shouldUpload) {
      state.processedReplayFiles.add(dedupeKey);
      if (localParsed && localParsed.players.length > 0) {
        setLastReplayUpload({
          replayName: trimmedName || path.basename(settled.targetPath),
          triggerPrefix: state.replayTriggerPrefix,
          visibility: state.replayVisibility,
          deletedLocal: false,
          uploadedAt: new Date().toISOString(),
          status: 'local_enriched',
          playerCount: localParsed.players.length,
          rankedPlayersCount: 0,
          savedPlayersCount: 0,
          playlist: localParsed.playlist || null,
        });
        pushDesktopState();
      }
      return;
    }

    const canUseFirstPartyServer = Boolean(APP_ORIGIN && state.accountAuthToken);
    const hasPersonalBcKey = Boolean(state.ballchasingApiKey);
    if (!hasPersonalBcKey && !canUseFirstPartyServer) {
      if (isTagged && !state.missingKeyNotifiedFiles.has(dedupeKey)) {
        state.missingKeyNotifiedFiles.add(dedupeKey);
        setLastReplayUpload({
          replayName: trimmedName || path.basename(settled.targetPath),
          triggerPrefix: state.replayTriggerPrefix,
          visibility: state.replayVisibility,
          deletedLocal: false,
          uploadedAt: new Date().toISOString(),
          status: 'error',
          error:
            'Local header enriched. Sign in to SmurfLeague for full server physics mechanics (or add an optional personal Ballchasing key).',
        });
        pushDesktopState();
        if (state.hooks.notifyTray) {
          state.hooks.notifyTray(
            'SmurfLeague — Sign In Required for Replay Physics',
            'Local players enriched, but sign in to SmurfLeague to extract full 15Hz mechanics for "' +
              (trimmedName || path.basename(settled.targetPath)) +
              '" (local file kept safely).'
          );
        }
      }
      return;
    }

    setLastReplayUpload({
      replayName: trimmedName || path.basename(settled.targetPath),
      triggerPrefix: state.replayTriggerPrefix,
      visibility: state.replayVisibility,
      deletedLocal: false,
      uploadedAt: new Date().toISOString(),
      status: 'uploading',
    });
    pushDesktopState();

    const fileBytes = fs.readFileSync(settled.targetPath);

    let fpParsedPayload = null;
    let fpErrorMsg = null;
    if (canUseFirstPartyServer) {
      try {
        const fpRes = await parseReplayViaFirstPartyServer(
          fileBytes,
          path.basename(settled.targetPath),
          localParsed?.localPlayerRlId || null
        );
        if (fpRes.ok && fpRes.json && fpRes.json.ok && fpRes.json.parsed) {
          const rawParsed = fpRes.json.parsed;
          const mappedPlayers = Array.isArray(rawParsed.players)
            ? rawParsed.players.map((pl) => ({
                ...pl,
                matchReplayMechanics: pl.matchReplayMechanics || pl.replayMechanics || undefined,
                replayMechanics: pl.replayMechanics || pl.rollingMechanics || undefined,
                rollingMechanics: pl.rollingMechanics || undefined,
              }))
            : [];
          fpParsedPayload = {
            ...rawParsed,
            replayName: trimmedName || rawParsed.replayName || path.basename(settled.targetPath),
            firstPartyParsed: true,
            players: mappedPlayers,
          };
        } else if (fpRes.status === 401) {
          fpErrorMsg = 'SmurfLeague session expired — sign in again to parse replays.';
        } else if (typeof fpRes.json?.error === 'string') {
          fpErrorMsg = fpRes.json.error;
        } else {
          fpErrorMsg = 'Replay physics parse failed (HTTP ' + fpRes.status + ').';
        }
      } catch (fpErr) {
        fpErrorMsg = fpErr instanceof Error ? fpErr.message : 'Replay physics request failed.';
      }
    }

    let bcReplayId = '';
    let bcStatus = 0;
    let bcErrorMsg = null;
    if (hasPersonalBcKey) {
      try {
        const uploadRes = await uploadReplayToBallchasing(
          fileBytes,
          path.basename(settled.targetPath),
          state.replayVisibility
        );
        bcStatus = uploadRes.status;
        if (uploadRes.status === 201 || uploadRes.status === 409) {
          bcReplayId = typeof uploadRes.json?.id === 'string' ? uploadRes.json.id : '';
        } else if (uploadRes.status === 401) {
          bcErrorMsg = 'Invalid personal Ballchasing API key (HTTP 401) — update key in HUD Settings.';
        } else if (typeof uploadRes.json?.error === 'string') {
          bcErrorMsg = uploadRes.json.error;
        }
      } catch (bcErr) {
        bcErrorMsg = bcErr instanceof Error ? bcErr.message : 'Personal Ballchasing upload failed.';
      }
    }

    if (fpParsedPayload || bcStatus === 201 || bcStatus === 409) {
      let deletedLocal = false;
      const shouldAutoDelete =
        isTagged &&
        (state.replayAutoUploadMode === 'tagged_delete' ||
          state.replayAutoUploadMode === 'all_keep_tagged_delete');
      if (shouldAutoDelete) {
        const recheck = getSafeReplayTarget(watchDir, fileName);
        if (recheck && recheck.targetPath.toLowerCase() === dedupeKey) {
          try {
            fs.unlinkSync(recheck.targetPath);
            deletedLocal = true;
          } catch {
            deletedLocal = false;
          }
        }
      }
      state.processedReplayFiles.add(dedupeKey);

      if (fpParsedPayload) {
        const finalPayload = {
          ...fpParsedPayload,
          ...(bcReplayId ? { ballchasingUrl: 'https://ballchasing.com/replay/' + bcReplayId } : {}),
        };
        const rankedCount =
          typeof finalPayload.rankedPlayersCount === 'number'
            ? finalPayload.rankedPlayersCount
            : Array.isArray(finalPayload.players)
              ? finalPayload.players.filter((pl) => typeof pl?.mmr === 'number' && pl.mmr > 0).length
              : 0;
        setLastReplayUpload({
          replayId: finalPayload.replayId || bcReplayId || undefined,
          replayName: trimmedName || path.basename(settled.targetPath),
          triggerPrefix: state.replayTriggerPrefix,
          visibility: state.replayVisibility,
          deletedLocal,
          uploadedAt: new Date().toISOString(),
          status: 'parsed',
          playerCount: Array.isArray(finalPayload.players) ? finalPayload.players.length : 0,
          rankedPlayersCount: rankedCount,
          savedPlayersCount: finalPayload.savedPlayersCount || 0,
          playlist: finalPayload.playlist || null,
          ...(bcReplayId ? { ballchasingUrl: 'https://ballchasing.com/replay/' + bcReplayId } : {}),
        });
        pushDesktopState();
        const hudWin = state.hudWin;
        if (hudWin && !hudWin.isDestroyed()) {
          try {
            hudWin.webContents.send('boostline:replay-parsed', finalPayload);
          } catch {
            // Closing window
          }
        }
        return;
      }

      setLastReplayUpload({
        replayId: bcReplayId || undefined,
        replayName: trimmedName || path.basename(settled.targetPath),
        triggerPrefix: state.replayTriggerPrefix,
        visibility: state.replayVisibility,
        deletedLocal,
        uploadedAt: new Date().toISOString(),
        status: bcStatus === 409 ? 'duplicate' : 'uploaded',
        ...(bcReplayId ? { ballchasingUrl: 'https://ballchasing.com/replay/' + bcReplayId } : {}),
      });
      pushDesktopState();
      if (bcReplayId) {
        void pollUploadedReplayDetails(
          bcReplayId,
          trimmedName || path.basename(settled.targetPath),
          deletedLocal,
          false,
          localParsed?.localPlayerRlId || null
        );
      }
      return;
    }

    state.processedReplayFiles.add(dedupeKey);
    const errMsg = fpErrorMsg || bcErrorMsg || 'Replay parse failed. Local .replay file kept safely.';
    setLastReplayUpload({
      replayName: trimmedName || path.basename(settled.targetPath),
      triggerPrefix: state.replayTriggerPrefix,
      visibility: state.replayVisibility,
      deletedLocal: false,
      uploadedAt: new Date().toISOString(),
      status: 'error',
      error: errMsg,
    });
    pushDesktopState();
  } catch (err) {
    setLastReplayUpload({
      replayName: path.basename(fileName),
      triggerPrefix: state.replayTriggerPrefix,
      visibility: state.replayVisibility,
      deletedLocal: false,
      uploadedAt: new Date().toISOString(),
      status: 'error',
      error: err instanceof Error ? err.message : 'Replay upload error. Local file kept.',
    });
    pushDesktopState();
  } finally {
    state.pendingReplayQueue.delete(dedupeKey);
  }
}

async function scanReplayFolders(ignoreAgeGate = false) {
  if (state.replayAutoUploadMode === 'off') return { scannedDirs: 0 };
  const dirs = getReplayWatchDirectories();
  for (const dir of dirs) {
    try {
      const entries = await fs.promises.readdir(dir);
      for (const entry of entries) {
        if (!String(entry).toLowerCase().endsWith('.replay')) continue;
        const quickKey = path.resolve(dir, String(entry)).toLowerCase();
        if (
          !ignoreAgeGate &&
          (state.processedReplayFiles.has(quickKey) || state.pendingReplayQueue.has(quickKey))
        ) {
          continue;
        }
        void processReplayCandidate(dir, entry, ignoreAgeGate);
      }
    } catch {
      // Ignore unreadable dir
    }
  }
  return { scannedDirs: dirs.length };
}

function stopReplayWatcher() {
  for (const w of state.replayWatchers) {
    try {
      w.close();
    } catch {
      // Ignore
    }
  }
  state.replayWatchers = [];
  if (state.replayFallbackTimer) {
    clearInterval(state.replayFallbackTimer);
    state.replayFallbackTimer = null;
  }
}

function startReplayWatcher() {
  stopReplayWatcher();
  if (state.replayAutoUploadMode === 'off') return;
  state.replayWatcherStartedAt = Date.now() - 5000;
  const dirs = getReplayWatchDirectories();
  for (const dir of dirs) {
    try {
      const watcher = fs.watch(dir, (_eventType, fileName) => {
        if (!fileName) return;
        const nameStr = String(fileName);
        if (!nameStr.toLowerCase().endsWith('.replay')) return;
        void processReplayCandidate(dir, nameStr, false);
      });
      state.replayWatchers.push(watcher);
    } catch {
      // Fallback interval still covers directory
    }
  }
  state.replayFallbackTimer = setInterval(() => {
    void scanReplayFolders(false);
  }, 30000);
}

function rememberApprovedManualReplayPath(realPath) {
  if (!realPath || typeof realPath !== 'string') return;
  const key = realPath.toLowerCase();
  if (state.approvedManualReplayPaths.size >= 120) {
    const oldest = state.approvedManualReplayPaths.values().next().value;
    if (oldest) state.approvedManualReplayPaths.delete(oldest);
  }
  state.approvedManualReplayPaths.add(key);
}

function resolveAuthorizedManualReplayPath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return null;
  try {
    const resolved = path.resolve(rawPath);
    if (!resolved.toLowerCase().endsWith('.replay')) return null;
    if (!fs.existsSync(resolved)) return null;
    const lst = fs.lstatSync(resolved);
    if (lst.isSymbolicLink() || !lst.isFile()) return null;
    if (lst.size < 4096 || lst.size > MAX_MANUAL_REPLAY_BYTES) return null;
    const realFile = fs.realpathSync(resolved);
    const realLower = realFile.toLowerCase();
    let authorized = state.approvedManualReplayPaths.has(realLower);
    if (!authorized) {
      const watchDirs = getReplayWatchDirectories();
      for (const dir of watchDirs) {
        try {
          const realDir = fs.realpathSync(dir);
          if (realLower.startsWith(realDir.toLowerCase() + path.sep)) {
            authorized = true;
            break;
          }
        } catch {
          // Unreadable dir
        }
      }
    }
    if (!authorized) return null;
    return { realPath: realFile, stat: lst };
  } catch {
    return null;
  }
}

function readLocalReplaySummaryItem(realPath, stat, folderLabel) {
  let headerBuf = null;
  try {
    const fd = fs.openSync(realPath, 'r');
    try {
      const readLen = Math.min(262144, stat.size);
      headerBuf = Buffer.alloc(readLen);
      fs.readSync(fd, headerBuf, 0, readLen, 0);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  const parsed = parseFullReplayHeaderLocal(headerBuf);
  const fileName = path.basename(realPath);
  const fallbackGuid = crypto
    .createHash('sha256')
    .update(headerBuf.subarray(0, Math.min(headerBuf.length, 32768)))
    .digest('hex')
    .slice(0, 32)
    .toUpperCase();
  return {
    filePath: realPath,
    fileName,
    folderLabel: folderLabel || path.basename(path.dirname(realPath)),
    sizeBytes: stat.size,
    mtimeMs: Math.round(stat.mtimeMs),
    matchGuid: (parsed && parsed.matchGuid) || fallbackGuid,
    replayName: (parsed && parsed.replayName) || '',
    mapName: (parsed && parsed.mapName) || '',
    playlist: (parsed && parsed.playlist) || null,
    blueGoals: parsed && typeof parsed.blueGoals === 'number' ? parsed.blueGoals : null,
    orangeGoals: parsed && typeof parsed.orangeGoals === 'number' ? parsed.orangeGoals : null,
    date: (parsed && parsed.date) || new Date(stat.mtimeMs).toISOString(),
  };
}

state.hooks.getReplayWatchDirectories = getReplayWatchDirectories;

module.exports = {
  getReplayWatchDirectories,
  pickDefaultReplayBrowseDirectory,
  getSafeReplayTarget,
  waitForReplaySettled,
  parseReplayViaFirstPartyServer,
  pollUploadedReplayDetails,
  processReplayCandidate,
  scanReplayFolders,
  stopReplayWatcher,
  startReplayWatcher,
  rememberApprovedManualReplayPath,
  resolveAuthorizedManualReplayPath,
  readLocalReplaySummaryItem,
};
