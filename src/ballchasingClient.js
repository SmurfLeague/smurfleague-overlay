const { net } = require('electron');
const crypto = require('crypto');

const {
  APP_ORIGIN,
  DESKTOP_DEVICE_HASH,
  VALID_PLATFORMS,
  BC_STANDARD_BRACKETS,
  BC_DUEL_BRACKETS,
  BC_TOURNAMENT_BRACKETS,
  BC_HOOPS_BRACKETS,
  BC_RUMBLE_BRACKETS,
  BC_DROPSHOT_BRACKETS,
  BC_SNOWDAY_BRACKETS,
} = require('./constants');
const { state, sleep, normalizeReplayVisibility } = require('./state');
const { getDesktopLocalRlId } = require('./security');

const BC_XBOX_XUID_MIN = 0x0009000000000000n;
const BC_XBOX_XUID_MAX = 0x0009ffffffffffffn;
const BC_UINT64_MAX = 0xffffffffffffffffn;

function getBcBracketsForPlaylist(playlist) {
  if (playlist === 'duel') return BC_DUEL_BRACKETS;
  if (playlist === 'tournament') return BC_TOURNAMENT_BRACKETS;
  if (playlist === 'hoops') return BC_HOOPS_BRACKETS;
  if (playlist === 'rumble') return BC_RUMBLE_BRACKETS;
  if (playlist === 'dropshot') return BC_DROPSHOT_BRACKETS;
  if (playlist === 'snowday') return BC_SNOWDAY_BRACKETS;
  return BC_STANDARD_BRACKETS;
}

function mapBcPlaylist(rawId) {
  const s = String(rawId || '').toLowerCase();
  if (s.includes('unranked') || s.includes('casual')) return 'casual';
  if (s.includes('duel')) return 'duel';
  if (s.includes('doubles')) return 'doubles';
  if (s.includes('standard')) return 'standard';
  if (s.includes('hoops')) return 'hoops';
  if (s.includes('rumble')) return 'rumble';
  if (s.includes('dropshot')) return 'dropshot';
  if (s.includes('snow')) return 'snowday';
  if (s.includes('tournament')) return 'tournament';
  return null;
}

function isValidXboxDecimalXuid(val) {
  const clean = String(val || '').trim();
  if (!/^\d{16}$/.test(clean)) return false;
  try {
    const n = BigInt(clean);
    return n >= BC_XBOX_XUID_MIN && n <= BC_XBOX_XUID_MAX;
  } catch {
    return false;
  }
}

function bcDecimalToHex16Le(decStr) {
  const clean = String(decStr || '').trim();
  if (!/^\d{1,20}$/.test(clean)) return null;
  try {
    const n = BigInt(clean);
    if (n <= 0n || n > BC_UINT64_MAX) return null;
    const hexBe = n.toString(16).padStart(16, '0');
    const pairs = hexBe.match(/../g);
    return pairs && pairs.length === 8 ? pairs.reverse().join('') : null;
  } catch {
    return null;
  }
}

function bcHex16LeToDecimal(hexStr) {
  const clean = String(hexStr || '').trim().toLowerCase();
  if (!/^[0-9a-f]{16}$/.test(clean)) return null;
  const pairs = clean.match(/../g);
  if (!pairs || pairs.length !== 8) return null;
  try {
    return BigInt('0x' + pairs.reverse().join('')).toString(10);
  } catch {
    return null;
  }
}

function isUuid32OrHyphenated(val) {
  return (
    /^[0-9a-f]{32}$/i.test(val) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val)
  );
}

function fromBcPlatformId(plat, rawBcId) {
  const trimmed = String(rawBcId || '').trim();
  if (!trimmed) return '';
  const s = String(plat || '').toLowerCase();
  const low = trimmed.toLowerCase();
  if (isUuid32OrHyphenated(low)) return low.replace(/-/g, '');
  if (s === 'xbl') {
    if (
      /^[0-9a-f]{16}$/.test(low) &&
      (/[a-f]/.test(low) ||
        low.endsWith('010900') ||
        low.endsWith('000900') ||
        (low.endsWith('0900') && !isValidXboxDecimalXuid(low)))
    ) {
      const dec = bcHex16LeToDecimal(low);
      if (dec && isValidXboxDecimalXuid(dec)) return dec;
    }
    if (isValidXboxDecimalXuid(low)) return low;
    return trimmed;
  }
  if (s === 'switch') {
    if (/^[0-9a-f]{16}$/.test(low)) {
      return bcHex16LeToDecimal(low) || trimmed;
    }
    return trimmed;
  }
  return trimmed;
}

function mapBcPlatformToSmurf(rawPlat, rawBcId) {
  const s = String(rawPlat || '').toLowerCase();
  if (s === 'steam') return 'steam';
  if (s === 'ps4' || s === 'ps5' || s === 'psn') return 'psn';
  if (s === 'xbox' || s === 'xbl') return 'xbl';
  if (s === 'switch' || s === 'nintendo') return 'switch';
  const idLow = String(rawBcId || '').trim().toLowerCase();
  if (/^[0-9a-f]{16}$/.test(idLow)) {
    const dec = bcHex16LeToDecimal(idLow);
    if (dec && (idLow.endsWith('010900') || idLow.endsWith('000900') || isValidXboxDecimalXuid(dec))) {
      return 'xbl';
    }
    if (dec) {
      return 'switch';
    }
  }
  return 'pc';
}

function mapSmurfPlatformToBc(plat) {
  const s = String(plat || '').toLowerCase();
  if (s === 'xbl') return 'xbox';
  if (s === 'psn') return 'ps4';
  if (s === 'switch') return 'switch';
  if (s === 'steam') return 'steam';
  if (/^[a-z]{3,8}$/.test(s) && s !== 'pc') return s;
  return 'steam';
}

function normalizeBcPlatformId(plat, rawId) {
  const trimmed = String(rawId || '').trim();
  if (!trimmed) return '';
  const s = String(plat || '').toLowerCase();
  const low = trimmed.toLowerCase();
  if (isUuid32OrHyphenated(low)) {
    return low.replace(/-/g, '');
  }
  if (s === 'xbl') {
    if (isValidXboxDecimalXuid(low)) {
      return bcDecimalToHex16Le(low) || trimmed;
    }
    if (/^0x0009[0-9a-f]{12}$/.test(low)) {
      const pairs = low.slice(2).match(/../g);
      return pairs && pairs.length === 8 ? pairs.reverse().join('') : low;
    }
    if (/^[0-9a-f]{16}$/.test(low) && (low.endsWith('0900') || /[a-f]/.test(low))) {
      return low;
    }
    return trimmed;
  }
  if (s === 'switch') {
    if (/^\d{1,20}$/.test(low)) {
      return bcDecimalToHex16Le(low) || trimmed;
    }
    if (/^[0-9a-f]{16}$/.test(low)) {
      return low;
    }
    return trimmed;
  }
  return trimmed;
}

function getSmurfPlatformBcCandidates(plat) {
  const s = String(plat || '').toLowerCase();
  if (s === 'xbl') return ['xbox'];
  if (s === 'psn') return ['ps4', 'ps5'];
  if (s === 'switch') return ['switch'];
  if (s === 'steam') return ['steam'];
  if (/^[a-z]{3,8}$/.test(s) && s !== 'pc') return [s];
  return ['steam'];
}

function estimateBcMmr(rankObj, playlist) {
  if (!rankObj || playlist === 'casual') return null;
  const brackets = getBcBracketsForPlaylist(playlist);
  const tier = typeof rankObj.tier === 'number' ? rankObj.tier : null;
  const rankName = typeof rankObj.name === 'string' ? rankObj.name.toLowerCase().trim() : '';
  const rankId = typeof rankObj.id === 'string' ? rankObj.id.toLowerCase().trim() : '';

  let bracket = tier !== null && tier > 0 ? brackets.find((b) => b.tierIndex === tier) : null;
  if (!bracket && rankName) {
    bracket = brackets.find((b) => b.tierName.toLowerCase() === rankName) || null;
  }
  if (!bracket && rankId) {
    const normId = rankId.replace(/-/g, ' ').replace('super sonic', 'supersonic');
    bracket =
      brackets.find((b) => {
        const t = b.tierName.toLowerCase();
        return t === normId || t.replace(/\s+/g, '') === normId.replace(/\s+/g, '');
      }) || null;
  }
  if (!bracket) return null;

  const divMatch = rankName.match(/division\s+(\d+)/i);
  const rawDiv = divMatch
    ? Number(divMatch[1])
    : typeof rankObj.division === 'number'
      ? rankObj.division
      : 2;
  const divIdx = Math.max(0, Math.min(3, rawDiv - 1));
  const span = Math.max(1, bracket.maxMmr - bracket.minMmr + 1);
  return Math.round(bracket.minMmr + (divIdx + 0.5) * (span / 4));
}

function extractReplayMechanicsFromBcPlayer(playerObj, durationSec, replayId, replayDate) {
  if (!playerObj || typeof playerObj !== 'object') return null;
  const stats = playerObj.stats && typeof playerObj.stats === 'object' ? playerObj.stats : null;
  if (!stats) return null;
  const movement = stats.movement && typeof stats.movement === 'object' ? stats.movement : null;
  const boost = stats.boost && typeof stats.boost === 'object' ? stats.boost : null;

  const avgSpeed =
    typeof movement?.avg_speed === 'number' &&
    Number.isFinite(movement.avg_speed) &&
    movement.avg_speed >= 100 &&
    movement.avg_speed <= 2500
      ? Math.round(movement.avg_speed)
      : null;
  const percentLowAir =
    typeof movement?.percent_low_air === 'number' &&
    Number.isFinite(movement.percent_low_air) &&
    movement.percent_low_air >= 0 &&
    movement.percent_low_air <= 100
      ? Math.round(movement.percent_low_air * 10) / 10
      : null;
  const percentHighAir =
    typeof movement?.percent_high_air === 'number' &&
    Number.isFinite(movement.percent_high_air) &&
    movement.percent_high_air >= 0 &&
    movement.percent_high_air <= 100
      ? Math.round(movement.percent_high_air * 10) / 10
      : null;
  const percentSupersonic =
    typeof movement?.percent_supersonic_speed === 'number' &&
    Number.isFinite(movement.percent_supersonic_speed) &&
    movement.percent_supersonic_speed >= 0 &&
    movement.percent_supersonic_speed <= 100
      ? Math.round(movement.percent_supersonic_speed * 10) / 10
      : null;
  let powerslidesPerMin = null;
  if (
    typeof movement?.count_powerslide === 'number' &&
    Number.isFinite(movement.count_powerslide) &&
    typeof durationSec === 'number' &&
    Number.isFinite(durationSec) &&
    durationSec >= 30
  ) {
    const val = Math.round((movement.count_powerslide / (durationSec / 60)) * 10) / 10;
    if (val >= 0 && val <= 200) powerslidesPerMin = val;
  }
  const bpm =
    typeof boost?.bpm === 'number' && Number.isFinite(boost.bpm) && boost.bpm >= 0 && boost.bpm <= 1200
      ? Math.round(boost.bpm)
      : null;
  const stolenBigPads =
    typeof boost?.count_stolen_big === 'number' &&
    Number.isFinite(boost.count_stolen_big) &&
    boost.count_stolen_big >= 0 &&
    boost.count_stolen_big <= 50
      ? Math.round(boost.count_stolen_big * 10) / 10
      : null;

  if (
    avgSpeed === null &&
    percentLowAir === null &&
    percentHighAir === null &&
    percentSupersonic === null &&
    powerslidesPerMin === null &&
    bpm === null &&
    stolenBigPads === null
  ) {
    return null;
  }

  return {
    ...(avgSpeed !== null ? { avgSpeed } : {}),
    ...(percentLowAir !== null ? { percentLowAir } : {}),
    ...(percentHighAir !== null ? { percentHighAir } : {}),
    ...(percentSupersonic !== null ? { percentSupersonic } : {}),
    ...(powerslidesPerMin !== null ? { powerslidesPerMin } : {}),
    ...(bpm !== null ? { bpm } : {}),
    ...(stolenBigPads !== null ? { stolenBigPads } : {}),
    sampleCount: 1,
    ...(typeof replayDate === 'string' && replayDate.trim()
      ? { lastReplayDate: replayDate.trim().slice(0, 40) }
      : {}),
    ...(typeof replayId === 'string' && replayId.trim()
      ? { replayIds: [replayId.trim().slice(0, 64)] }
      : {}),
  };
}

async function uploadReplayToBallchasing(fileBuffer, fileName, visibility) {
  const safeFile = String(fileName || 'match.replay').replace(/[^a-zA-Z0-9._-]/g, '_');
  const normVis = normalizeReplayVisibility(visibility);

  if (state.ballchasingApiKey) {
    const boundary = '----SmurfLeagueBc' + crypto.randomBytes(12).toString('hex');
    const headerPart = Buffer.from(
      '--' +
        boundary +
        '\r\nContent-Disposition: form-data; name="file"; filename="' +
        safeFile +
        '"\r\nContent-Type: application/octet-stream\r\n\r\n',
      'utf8'
    );
    const footerPart = Buffer.from('\r\n--' + boundary + '--\r\n', 'utf8');
    const body = Buffer.concat([headerPart, fileBuffer, footerPart]);

    const url = 'https://ballchasing.com/api/v2/upload?visibility=' + encodeURIComponent(normVis);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const resp = await net.fetch(url, {
        method: 'POST',
        headers: {
          Authorization: state.ballchasingApiKey,
          'Content-Type': 'multipart/form-data; boundary=' + boundary,
        },
        body,
        signal: controller.signal,
      });
      const text = await resp.text();
      let json = {};
      try {
        json = JSON.parse(text);
      } catch {
        json = {};
      }
      return { status: resp.status, ok: resp.ok, json, viaServer: false };
    } finally {
      clearTimeout(timer);
    }
  }

  if (!APP_ORIGIN || !state.accountAuthToken) {
    return {
      status: 401,
      ok: false,
      json: { code: 'AUTH_REQUIRED', error: 'Sign in to SmurfLeague required.' },
      viaServer: true,
    };
  }

  const uploadLocalRlId = getDesktopLocalRlId();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 32000);
  try {
    const resp = await net.fetch(APP_ORIGIN + '/api/replays/upload', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-BoostLine-Device': DESKTOP_DEVICE_HASH,
        'X-Requested-With': 'BoostLine',
        'X-Replay-Filename': safeFile,
        'X-Replay-Visibility': normVis,
        ...(uploadLocalRlId ? { 'X-BoostLine-RL-Id': uploadLocalRlId } : {}),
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
    return { status: resp.status, ok: resp.ok, json, viaServer: true };
  } finally {
    clearTimeout(timer);
  }
}

async function resolveBallchasingIdDirect(platform, platformId) {
  const cleanId = String(platformId || '').trim();
  if (!state.ballchasingApiKey || !cleanId || cleanId === '0') return { found: false };
  const bcPlatCandidates = getSmurfPlatformBcCandidates(platform);
  const bcQueryId = normalizeBcPlatformId(platform, cleanId);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 14000);
  try {
    let lastStatus;
    for (let i = 0; i < bcPlatCandidates.length; i++) {
      if (i > 0) await sleep(450);
      const bcPlat = bcPlatCandidates[i];
      const params = new URLSearchParams({
        'player-id': bcPlat + ':' + bcQueryId,
        count: '10',
        'sort-by': 'replay-date',
        'sort-dir': 'desc',
      });
      const resp = await net.fetch('https://ballchasing.com/api/replays?' + params.toString(), {
        headers: { Authorization: state.ballchasingApiKey },
        signal: controller.signal,
      });
      if (!resp.ok) {
        lastStatus = resp.status;
        if (resp.status === 401 || resp.status === 429) {
          return { found: false, status: resp.status };
        }
        continue;
      }
      const json = await resp.json();
      const list = Array.isArray(json?.list) ? json.list : [];
      const targetLower = bcQueryId.toLowerCase();
      for (const r of list) {
        const allPlayers = [
          ...(Array.isArray(r?.blue?.players) ? r.blue.players : []),
          ...(Array.isArray(r?.orange?.players) ? r.orange.players : []),
        ];
        for (const p of allPlayers) {
          const candidateName = typeof p?.name === 'string' ? p.name.trim() : '';
          const isCandidateCensored =
            !candidateName ||
            /^\*+$/.test(candidateName) ||
            /^temp-\*+$/i.test(candidateName) ||
            /\*{4,}/.test(candidateName);
          if (
            p?.id?.id &&
            (String(p.id.id).trim().toLowerCase() === targetLower ||
              normalizeBcPlatformId(platform, p.id.id).toLowerCase() === targetLower) &&
            !isCandidateCensored
          ) {
            return { found: true, name: candidateName, source: 'ballchasing_user' };
          }
        }
      }
    }
    return lastStatus ? { found: false, status: lastStatus } : { found: false };
  } catch {
    return { found: false };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBallchasingDirect(name, platform, platformId) {
  if (!state.ballchasingApiKey) return { found: false, source: 'none', noKey: true };
  const rawPlat = String(platform || '').trim().toLowerCase();
  const safePlatform = VALID_PLATFORMS.has(rawPlat)
    ? rawPlat
    : /^[a-z]{2,10}$/.test(rawPlat)
      ? rawPlat
      : 'pc';
  const cleanName = String(name || '').trim();
  const cleanId = String(platformId || '').trim();
  const normalizedId = cleanId ? normalizeBcPlatformId(safePlatform, cleanId) : '';
  const normalizedIdLower = normalizedId.toLowerCase();
  if (!cleanName && !cleanId) return { found: false, source: 'none' };

  const RANKED_PLAYLISTS = [
    'ranked-doubles',
    'ranked-standard',
    'ranked-duels',
    'ranked-hoops',
    'ranked-rumble',
    'ranked-dropshot',
    'ranked-snowday',
  ];

  const stripClubTag = (raw) => String(raw || '').replace(/^\[[^\]]{1,8}\]\s*/, '').trim();
  const cleanQueryName = stripClubTag(cleanName.replace(/"/g, '').trim()) || cleanName.replace(/"/g, '').trim();
  let matchedBcPlat = mapSmurfPlatformToBc(safePlatform);

  const buildParams = (useId, quotedName = true, bcPlatOverride = undefined) => {
    const params = new URLSearchParams({
      count: '50',
      'sort-by': 'replay-date',
      'sort-dir': 'desc',
    });
    for (const pl of RANKED_PLAYLISTS) params.append('playlist', pl);
    if (useId && normalizedId) {
      params.set('player-id', (bcPlatOverride || matchedBcPlat) + ':' + normalizedId);
    } else {
      params.set('player-name', quotedName ? '"' + cleanQueryName + '"' : cleanQueryName);
    }
    return params;
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const fetchList = async (params) => {
      const resp = await net.fetch('https://ballchasing.com/api/replays?' + params.toString(), {
        headers: { Authorization: state.ballchasingApiKey },
        signal: controller.signal,
      });
      if (!resp.ok) return { ok: false, status: resp.status, list: [] };
      const json = await resp.json();
      return { ok: true, status: resp.status, list: Array.isArray(json?.list) ? json.list : [] };
    };

    const usedId = Boolean(normalizedId);
    const isCensoredNameValue = (val) => {
      const s = String(val || '').trim();
      return !s || /^\*+$/.test(s) || /^temp-\*+$/i.test(s) || /\*{4,}/.test(s);
    };
    const isCensored = isCensoredNameValue(cleanQueryName);
    if (!usedId && isCensored) {
      return { found: false, source: 'none' };
    }
    const first = await fetchList(buildParams(usedId, true, matchedBcPlat));
    if (!first.ok) {
      return { found: false, source: 'none', status: first.status };
    }
    let replays = first.list;
    if (usedId && replays.length === 0 && safePlatform === 'psn') {
      await sleep(450);
      const ps5Res = await fetchList(buildParams(true, true, 'ps5'));
      if (ps5Res.ok && ps5Res.list.length > 0) {
        replays = ps5Res.list;
        matchedBcPlat = 'ps5';
      }
    }
    const isNonUniqueNamePlat = safePlatform === 'steam' || safePlatform === 'switch';
    let matchedByNameQuoted = !usedId && replays.length > 0;
    let matchedByNameUnquoted = false;
    if (usedId && replays.length === 0 && !isCensored && !isNonUniqueNamePlat) {
      await sleep(500);
      const byName = await fetchList(buildParams(false, true));
      if (byName.ok && byName.list.length > 0) {
        replays = byName.list;
        matchedByNameQuoted = true;
      }
    }
    if (
      replays.length === 0 &&
      !isCensored &&
      cleanQueryName.length >= 3 &&
      (!usedId || !isNonUniqueNamePlat)
    ) {
      await sleep(500);
      const byUnquoted = await fetchList(buildParams(false, false));
      if (byUnquoted.ok && byUnquoted.list.length > 0) {
        replays = byUnquoted.list;
        matchedByNameUnquoted = true;
      }
    }
    if (replays.length === 0) return { found: false, source: 'none' };

    const playlists = {};
    let resolvedName = cleanName;
    let resolvedId = cleanId || undefined;
    const queryLower = cleanName.toLowerCase();
    const queryStrippedLower = cleanQueryName.toLowerCase();

    const matchesExpectedPlat = (bcPlatRaw) => {
      const bcPlat = String(bcPlatRaw || '').toLowerCase();
      if (!bcPlat) return false;
      if (safePlatform === 'psn') return bcPlat === 'ps4' || bcPlat === 'ps5' || bcPlat === 'psn';
      if (safePlatform === 'xbl') return bcPlat === 'xbox' || bcPlat === 'xbl';
      if (safePlatform === 'switch') return bcPlat === 'switch' || bcPlat === 'nintendo';
      return bcPlat === safePlatform;
    };

    const namesMatchPlayer = (rawPlayerName) => {
      const pLower = String(rawPlayerName || '').trim().toLowerCase();
      if (!pLower) return false;
      if (pLower === queryLower || pLower === queryStrippedLower) return true;
      const pStripped = stripClubTag(pLower);
      if (pStripped && (pStripped === queryLower || pStripped === queryStrippedLower)) return true;
      return pLower.endsWith('] ' + queryStrippedLower) || pLower.endsWith(']' + queryStrippedLower);
    };

    const findPlayerInReplay = (replay) => {
      const all = [
        ...(Array.isArray(replay?.blue?.players) ? replay.blue.players : []),
        ...(Array.isArray(replay?.orange?.players) ? replay.orange.players : []),
      ];
      if (isCensored) {
        if (!normalizedIdLower) return undefined;
        return all.find(
          (p) =>
            p?.id?.id &&
            (String(p.id.id).trim().toLowerCase() === normalizedIdLower ||
              normalizeBcPlatformId(safePlatform, p.id.id).toLowerCase() === normalizedIdLower)
        );
      }
      if (normalizedIdLower && isNonUniqueNamePlat) {
        return all.find(
          (p) =>
            p?.id?.id &&
            (String(p.id.id).trim().toLowerCase() === normalizedIdLower ||
              normalizeBcPlatformId(safePlatform, p.id.id).toLowerCase() === normalizedIdLower)
        );
      }
      return (
        all.find((p) => {
          const pName = String(p?.name || '').toLowerCase();
          if (
            normalizedIdLower &&
            p?.id?.id &&
            (String(p.id.id).trim().toLowerCase() === normalizedIdLower ||
              normalizeBcPlatformId(safePlatform, p.id.id).toLowerCase() === normalizedIdLower)
          ) {
            return true;
          }
          return pName === queryLower && matchesExpectedPlat(p?.id?.platform);
        }) ||
        all.find((p) => matchesExpectedPlat(p?.id?.platform) && namesMatchPlayer(p?.name)) ||
        all.find((p) => !p?.id?.platform && namesMatchPlayer(p?.name))
      );
    };

    const extractReplayStanding = (replay) => {
      const pk = mapBcPlaylist(replay?.playlist_id || '');
      if (!pk) return false;
      const match = findPlayerInReplay(replay);
      if (!match) return false;
      if (typeof match.name === 'string' && !isCensoredNameValue(match.name)) {
        resolvedName = match.name.trim();
      }
      if (match?.id?.id) resolvedId = fromBcPlatformId(safePlatform, String(match.id.id));
      const rankObj = match.rank && typeof match.rank === 'object' ? match.rank : undefined;
      const exactMmr =
        typeof match.mmr === 'number'
          ? Math.round(match.mmr)
          : typeof rankObj?.mmr === 'number'
            ? Math.round(rankObj.mmr)
            : null;
      const mmrVal = exactMmr ?? estimateBcMmr(rankObj, pk);
      if (mmrVal !== null && (!playlists[pk] || exactMmr !== null)) {
        playlists[pk] = {
          mmr: mmrVal,
          ...(typeof rankObj?.name === 'string' ? { tierName: rankObj.name } : {}),
          ...(replay.date ? { replayDate: replay.date } : {}),
          ...(typeof replay.season === 'number' ? { season: replay.season } : {}),
        };
        return true;
      }
      return false;
    };

    const extractLobbyFallback = (list) => {
      for (const r of list) {
        const pk = mapBcPlaylist(r?.playlist_id || '');
        if (!pk || pk === 'casual' || playlists[pk]) continue;
        if (!findPlayerInReplay(r)) continue;
        const minMmr = estimateBcMmr(r.min_rank, pk);
        const maxMmr = estimateBcMmr(r.max_rank, pk);
        const est =
          minMmr !== null && maxMmr !== null ? Math.round((minMmr + maxMmr) / 2) : minMmr ?? maxMmr;
        if (est !== null) {
          const tierLabel = r.max_rank?.name || r.min_rank?.name;
          playlists[pk] = {
            mmr: est,
            tierName: tierLabel ? String(tierLabel) + ' (Lobby Est.)' : 'Lobby Est.',
            ...(r.date ? { replayDate: r.date } : {}),
            ...(typeof r.season === 'number' ? { season: r.season } : {}),
          };
        }
      }
    };

    for (const r of replays) {
      extractReplayStanding(r);
    }

    const resolvedPks = new Set(Object.keys(playlists));
    const seenDetailPks = new Set();
    const detailCandidates = [];
    for (const r of replays) {
      const pk = mapBcPlaylist(r?.playlist_id || '');
      if (!pk || resolvedPks.has(pk) || seenDetailPks.has(pk) || !r?.id) continue;
      seenDetailPks.add(pk);
      detailCandidates.push(r);
      if (detailCandidates.length >= 3) break;
    }
    if (detailCandidates.length === 0 && replays[0]?.id) {
      detailCandidates.push(replays[0]);
    }
    let extractedMechanics = null;
    for (const cand of detailCandidates) {
      await sleep(500);
      try {
        const detailResp = await net.fetch(
          'https://ballchasing.com/api/replays/' + encodeURIComponent(cand.id),
          {
            headers: { Authorization: state.ballchasingApiKey },
            signal: controller.signal,
          }
        );
        if (!detailResp.ok) continue;
        const detail = await detailResp.json();
        extractReplayStanding(detail);
        if (!extractedMechanics) {
          const matchedPlayer = findPlayerInReplay(detail);
          const mech = extractReplayMechanicsFromBcPlayer(
            matchedPlayer,
            typeof detail.duration === 'number' ? detail.duration : null,
            detail.id || cand.id,
            detail.date || cand.date || null
          );
          if (mech) extractedMechanics = mech;
        }
      } catch {
        // Ignore single detail failure
      }
    }

    if (Object.keys(playlists).length === 0) {
      const useIdForMinRank = usedId && !matchedByNameQuoted && !matchedByNameUnquoted;
      const useQuotedForMinRank = !matchedByNameUnquoted;
      const minRankParams = buildParams(useIdForMinRank, useQuotedForMinRank);
      minRankParams.set('count', '30');
      minRankParams.set('min-rank', 'bronze-1');
      await sleep(500);
      try {
        let filtered = await fetchList(minRankParams);
        if (filtered.ok && filtered.list.length === 0 && !isCensored && useIdForMinRank) {
          const nameMinRankParams = buildParams(false, true);
          nameMinRankParams.set('count', '30');
          nameMinRankParams.set('min-rank', 'bronze-1');
          await sleep(500);
          filtered = await fetchList(nameMinRankParams);
        }
        if (
          filtered.ok &&
          filtered.list.length === 0 &&
          !isCensored &&
          useQuotedForMinRank &&
          cleanQueryName.length >= 3
        ) {
          const unquotedMinRankParams = buildParams(false, false);
          unquotedMinRankParams.set('count', '30');
          unquotedMinRankParams.set('min-rank', 'bronze-1');
          await sleep(500);
          filtered = await fetchList(unquotedMinRankParams);
        }
        if (filtered.ok && filtered.list.length > 0) {
          for (const r of filtered.list) {
            extractReplayStanding(r);
          }
          if (Object.keys(playlists).length === 0) {
            extractLobbyFallback(filtered.list);
          }
        }
      } catch {
        // Ignore filtered fallback error
      }
    }

    if (Object.keys(playlists).length === 0) {
      extractLobbyFallback(replays);
    }

    if (Object.keys(playlists).length > 0) {
      return {
        found: true,
        source: 'replay_index',
        dataSource: 'replay_index',
        name: resolvedName,
        platform: safePlatform,
        platformId: resolvedId,
        playlists,
        ...(extractedMechanics ? { replayMechanics: extractedMechanics } : {}),
      };
    }
    if (extractedMechanics) {
      return { found: false, source: 'none', replayMechanics: extractedMechanics };
    }
    return { found: false, source: 'none' };
  } catch {
    return { found: false, source: 'none' };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  getBcBracketsForPlaylist,
  mapBcPlaylist,
  fromBcPlatformId,
  mapBcPlatformToSmurf,
  mapSmurfPlatformToBc,
  normalizeBcPlatformId,
  getSmurfPlatformBcCandidates,
  estimateBcMmr,
  extractReplayMechanicsFromBcPlayer,
  uploadReplayToBallchasing,
  resolveBallchasingIdDirect,
  fetchBallchasingDirect,
};
