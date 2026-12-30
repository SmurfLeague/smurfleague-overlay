const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const netMod = require('net');
const http = require('http');
const crypto = require('crypto');
const { execFile } = require('child_process');

const { APP_ORIGIN } = require('./constants');
const { state } = require('./state');
const { isAppOriginUrl } = require('./security');
const { pushDesktopState } = require('./configStore');
const { hideHudOverlay } = require('./windowLayout');

function getRocketLeagueDocumentRoots() {
  const docRoots = new Set();
  try {
    const doc = app.getPath('documents');
    if (doc) docRoots.add(path.resolve(doc));
  } catch {
    // Ignore
  }
  const home = os.homedir();
  if (home) docRoots.add(path.resolve(path.join(home, 'Documents')));
  if (process.env.OneDrive) docRoots.add(path.resolve(path.join(process.env.OneDrive, 'Documents')));
  if (process.env.OneDriveConsumer) {
    docRoots.add(path.resolve(path.join(process.env.OneDriveConsumer, 'Documents')));
  }
  return Array.from(docRoots);
}

function patchTaStatsIniContent(existingText) {
  const sectionHeader = '[TAGame.MatchStatsExporter_TA]';
  const normalized = typeof existingText === 'string' ? existingText.replace(/\r\n/g, '\n') : '';
  const lines = normalized ? normalized.split('\n') : [];
  let sectionIdx = -1;
  let nextSectionIdx = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.toLowerCase() === sectionHeader.toLowerCase()) {
      sectionIdx = i;
      for (let j = i + 1; j < lines.length; j++) {
        if (/^\[[^\]]+\]$/.test(lines[j].trim())) {
          nextSectionIdx = j;
          break;
        }
      }
      break;
    }
  }

  if (sectionIdx === -1) {
    const prefix = normalized.trim().length > 0 ? normalized.replace(/\s+$/, '') + '\n\n' : '';
    const nextText =
      prefix + sectionHeader + '\nPort=49123\nWebPort=49124\nPacketSendRate=30\n';
    return { changed: true, content: nextText.replace(/\n/g, '\r\n') };
  }

  let hasValidPort = false;
  let hasValidWebPort = false;
  let hasActiveRate = false;
  let portLineIdx = -1;
  let webPortLineIdx = -1;
  let rateLineIdx = -1;

  for (let i = sectionIdx + 1; i < nextSectionIdx; i++) {
    const m = lines[i].match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    const keyLower = m[1].toLowerCase();
    const numVal = parseInt(m[2], 10);
    if (keyLower === 'port') {
      portLineIdx = i;
      if (Number.isFinite(numVal) && numVal >= 1024 && numVal <= 65535) hasValidPort = true;
    } else if (keyLower === 'webport') {
      webPortLineIdx = i;
      if (Number.isFinite(numVal) && numVal >= 1024 && numVal <= 65535) hasValidWebPort = true;
    } else if (keyLower === 'packetsendrate') {
      rateLineIdx = i;
      if (Number.isFinite(numVal) && numVal > 0) hasActiveRate = true;
    }
  }

  if (hasValidPort && hasValidWebPort && hasActiveRate) {
    return { changed: false, content: existingText };
  }

  const inserts = [];
  if (!hasValidPort) {
    if (portLineIdx >= 0) lines[portLineIdx] = 'Port=49123';
    else inserts.push('Port=49123');
  }
  if (!hasValidWebPort) {
    if (webPortLineIdx >= 0) lines[webPortLineIdx] = 'WebPort=49124';
    else inserts.push('WebPort=49124');
  }
  if (!hasActiveRate) {
    if (rateLineIdx >= 0) lines[rateLineIdx] = 'PacketSendRate=30';
    else inserts.push('PacketSendRate=30');
  }
  if (inserts.length > 0) {
    lines.splice(sectionIdx + 1, 0, ...inserts);
  }
  const joined = lines.join('\r\n').replace(/(?:\r\n)*$/, '\r\n');
  return { changed: true, content: joined };
}

function ensureTaStatsIniConfigured() {
  const roots = getRocketLeagueDocumentRoots();
  const seenConfigDirs = new Set();
  let foundAnyConfigDir = false;
  let patchedAnyIni = false;

  for (const root of roots) {
    const configDir = path.join(root, 'My Games', 'Rocket League', 'TAGame', 'Config');
    try {
      if (!fs.existsSync(configDir)) continue;
      const dirStat = fs.lstatSync(configDir);
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) continue;
      const realConfigDir = fs.realpathSync(configDir);
      const dirKey = realConfigDir.toLowerCase();
      if (seenConfigDirs.has(dirKey)) continue;
      seenConfigDirs.add(dirKey);
      foundAnyConfigDir = true;

      const iniPath = path.join(realConfigDir, 'TAStatsAPI.ini');
      let existing = '';
      if (fs.existsSync(iniPath)) {
        const iniStat = fs.lstatSync(iniPath);
        if (iniStat.isSymbolicLink() || !iniStat.isFile() || iniStat.size > 262144) continue;
        existing = fs.readFileSync(iniPath, 'utf8');
      }
      const patched = patchTaStatsIniContent(existing);
      if (patched.changed) {
        const tmpPath = iniPath + '.tmp';
        fs.writeFileSync(tmpPath, patched.content, 'utf8');
        fs.renameSync(tmpPath, iniPath);
        patchedAnyIni = true;
      }
    } catch {
      // Unwritable or locked config folder
    }
  }

  if (!foundAnyConfigDir) {
    state.taStatsIniStatus = 'not_found';
    return;
  }
  if (!patchedAnyIni) {
    state.taStatsIniStatus = 'configured';
    return;
  }

  state.taStatsIniStatus = 'auto_enabled';
  if (process.platform === 'win32') {
    try {
      execFile(
        'tasklist.exe',
        ['/FI', 'IMAGENAME eq RocketLeague.exe', '/NH'],
        { windowsHide: true, timeout: 3500 },
        (err, stdout) => {
          if (err) return;
          if (
            String(stdout || '').toLowerCase().includes('rocketleague.exe') &&
            state.lastMatchTelemetryAt === 0
          ) {
            state.taStatsNeedsRlRestart = true;
            pushDesktopState();
          }
        }
      );
    } catch {
      // Ignore tasklist failure
    }
  }
}

function setMatchPhase(nextPhase) {
  const prevPhase = state.matchPhase;
  const prevActive = prevPhase !== 'idle';
  state.matchPhase = nextPhase;
  if (nextPhase === 'idle') {
    state.lastMatchTelemetryAt = 0;
    state.lastActiveTelemetryFrame = '';
    state.lastActiveTelemetryFrameAt = 0;
    if (state.hooks.closeReplayReminderWindow) state.hooks.closeReplayReminderWindow();
    if (
      prevActive &&
      state.controllerOnlyInMatch &&
      state.controllerMode !== 'off' &&
      !state.manualPinned &&
      !state.isAuthMode &&
      !state.startupAutoHideTimer
    ) {
      hideHudOverlay();
    }
  } else if (
    (nextPhase === 'lobby' || nextPhase === 'active') &&
    (prevPhase === 'idle' || prevPhase === 'postgame')
  ) {
    if (state.controllerNavActive && !state.isAuthMode) {
      if (state.controllerMode === 'hold') {
        state.navPrevManualPinned = false;
      }
      if (state.hooks.exitControllerNavMode) state.hooks.exitControllerNavMode(true);
    }
  }
  if (nextPhase !== prevPhase) {
    pushDesktopState();
  }
}

function sendCachedTelemetryFrameToHud() {
  const hudWin = state.hudWin;
  if (!hudWin || hudWin.isDestroyed() || state.isAuthMode) return;
  if (state.matchPhase === 'idle' || !state.lastActiveTelemetryFrame) return;
  if (Date.now() - state.lastActiveTelemetryFrameAt >= 20000) return;
  try {
    const currentUrl = hudWin.webContents.getURL();
    if (isAppOriginUrl(currentUrl)) {
      hudWin.webContents.send('boostline:telemetry-frame', state.lastActiveTelemetryFrame);
    }
  } catch {
    // Ignore navigation transition
  }
}

function isMatchOrLobbyActive() {
  if (state.matchPhase === 'idle' || state.lastMatchTelemetryAt === 0) return false;
  const ageMs = Date.now() - state.lastMatchTelemetryAt;
  if (state.matchPhase === 'postgame') {
    return ageMs < 65000;
  }
  return ageMs < 8000;
}

function inspectTelemetryLine(rawText, source = 'tcp') {
  try {
    const obj = JSON.parse(rawText);
    if (!obj || typeof obj !== 'object') return;
    const evRaw = String(obj.Event || obj.event || obj.EventName || '').toLowerCase();
    const dataNode =
      (obj.data && typeof obj.data === 'object' ? obj.data : null) ||
      (obj.Data && typeof obj.Data === 'object' ? obj.Data : null) ||
      obj;
    const gameNode =
      (dataNode.Game && typeof dataNode.Game === 'object' ? dataNode.Game : null) ||
      (dataNode.game && typeof dataNode.game === 'object' ? dataNode.game : null);

    if (
      evRaw.includes('destroyed') ||
      evRaw.includes('match_left') ||
      evRaw.includes('matchleft') ||
      evRaw.includes('match_exited') ||
      evRaw.includes('matchexited') ||
      evRaw.includes('main_menu') ||
      evRaw.includes('mainmenu') ||
      evRaw.includes('freeplay') ||
      evRaw.includes('free_play') ||
      evRaw.includes('training') ||
      Boolean(gameNode && (gameNode.bIsTraining || gameNode.isTraining || gameNode.bFreePlay))
    ) {
      setMatchPhase('idle');
      return;
    }

    const rawPlayers = dataNode.Players ?? dataNode.players;
    const hasPlayers = Array.isArray(rawPlayers)
      ? rawPlayers.length > 0
      : Boolean(rawPlayers && typeof rawPlayers === 'object' && Object.keys(rawPlayers).length > 0);

    const isPost =
      evRaw.includes('match_ended') ||
      evRaw.includes('matchended') ||
      evRaw.includes('podium') ||
      evRaw.includes('postgame') ||
      evRaw.includes('post_game') ||
      (evRaw.includes('forfeit') && !evRaw.includes('vote')) ||
      Boolean(
        gameNode &&
          (gameNode.bHasWinner ||
            gameNode.bMatchEnded ||
            gameNode.hasWinner ||
            gameNode.bForfeit ||
            gameNode.bWasForfeit ||
            gameNode.isForfeit ||
            gameNode.bForfeited)
      ) ||
      Boolean(
        dataNode &&
          (dataNode.bForfeit || dataNode.bWasForfeit || dataNode.isForfeit || dataNode.bForfeited)
      );

    if (isPost) {
      const now = Date.now();
      state.lastMatchTelemetryAt = now;
      if (source === 'ws') state.lastExternalTelemetryAt = now;
      if (hasPlayers) {
        state.lastActiveTelemetryFrame = rawText;
        state.lastActiveTelemetryFrameAt = now;
      }
      if (state.taStatsNeedsRlRestart) {
        state.taStatsNeedsRlRestart = false;
        pushDesktopState();
      }
      setMatchPhase('postgame');
      return;
    }

    const isMatchEvent =
      evRaw.includes('match_created') ||
      evRaw.includes('matchcreated') ||
      evRaw.includes('initialized') ||
      evRaw.includes('lobby') ||
      evRaw.includes('countdown') ||
      evRaw.includes('kickoff') ||
      evRaw.includes('goal') ||
      evRaw.includes('statfeed') ||
      evRaw.includes('update_state') ||
      evRaw.includes('updatestate');

    if (hasPlayers || isMatchEvent || gameNode) {
      const now = Date.now();
      state.lastMatchTelemetryAt = now;
      if (source === 'ws') state.lastExternalTelemetryAt = now;
      if (hasPlayers) {
        state.lastActiveTelemetryFrame = rawText;
        state.lastActiveTelemetryFrameAt = now;
      }
      if (state.taStatsNeedsRlRestart) {
        state.taStatsNeedsRlRestart = false;
        pushDesktopState();
      }
      setMatchPhase(
        evRaw.includes('created') || evRaw.includes('lobby') || evRaw.includes('initialized')
          ? 'lobby'
          : 'active'
      );
    }
  } catch {
    // Ignore malformed frame
  }
}

function markTelemetryDisconnected(source) {
  if (source === 'tcp' && Date.now() - state.lastExternalTelemetryAt < 2500) {
    return;
  }
  setMatchPhase('idle');
}

function startMatchStaleMonitor() {
  if (state.matchStaleTimer) clearInterval(state.matchStaleTimer);
  state.matchStaleTimer = setInterval(() => {
    if (state.matchPhase !== 'idle' && !isMatchOrLobbyActive()) {
      setMatchPhase('idle');
    }
  }, 2000);
}

function startBuiltInTaStatsRelay() {
  const wsClients = new Set();
  let lastSent = 0;
  let lastPlayersFrameSentAt = 0;
  let relayClosed = false;
  let reconnectTimer = null;
  let wsProbeTimer = null;
  let activeTcpSocket = null;
  let activeWsProbeDestroy = null;
  let lastTcpDataAt = 0;
  let tcpHostIdx = 0;
  let wsProbePortIdx = 0;
  const tcpHosts = ['127.0.0.1', '::1'];
  const wsProbePorts = [49124, 49122];

  function encodeWsTextFrame(text) {
    const payload = Buffer.from(text, 'utf8');
    let header;
    if (payload.length < 126) {
      header = Buffer.from([0x81, payload.length]);
    } else if (payload.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x81;
      header[1] = 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x81;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    return Buffer.concat([header, payload]);
  }

  const server = http.createServer((_req, res) => {
    res.writeHead(200);
    res.end('SmurfLeague Built-In TAStatsAPI Relay');
  });

  server.on('upgrade', (req, socket) => {
    const rawOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (!rawOrigin || !isAppOriginUrl(rawOrigin)) {
      socket.destroy();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = crypto
      .createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
        accept +
        '\r\n\r\n'
    );
    wsClients.add(socket);
    if (
      state.matchPhase !== 'idle' &&
      state.lastActiveTelemetryFrame &&
      Date.now() - state.lastActiveTelemetryFrameAt < 20000
    ) {
      try {
        socket.write(encodeWsTextFrame(state.lastActiveTelemetryFrame));
      } catch {
        // Ignore transient write error
      }
    }
    socket.on('close', () => wsClients.delete(socket));
    socket.on('error', () => wsClients.delete(socket));
  });

  server.on('error', () => {});
  server.listen(49125, '127.0.0.1');

  let lastCriticalRelayKind = '';
  function emitRelayFrame(text) {
    const hasDestroyFlag = /(?:match_destroyed|MatchDestroyed|match_left|matchleft|match_exited|matchexited)/i.test(
      text
    );
    const hasEndFlag =
      /(?:match_ended|matchended|podium|match_forfeit|MatchForfeit)/i.test(text) ||
      /"(?:bHasWinner|bMatchEnded|hasWinner|bIsMatchOver|isMatchOver|bGameOver|gameOver|bForfeit|bWasForfeit|isForfeit|bForfeited)"\s*:\s*true\b/i.test(
        text
      ) ||
      /"(?:winner_team_num|WinnerTeamNum|forfeit_team_num|ForfeitTeamNum)"\s*:\s*[01]\b/.test(text);
    const criticalKind = hasDestroyFlag ? 'destroy' : hasEndFlag ? 'end' : '';
    const isCriticalTransition = Boolean(criticalKind && criticalKind !== lastCriticalRelayKind);
    lastCriticalRelayKind = criticalKind;
    const now = Date.now();
    const hasPlayersKey = /"(?:Players|players)"\s*:\s*[\[{]/.test(text);
    const isFirstPlayersBurst = hasPlayersKey && now - lastPlayersFrameSentAt > 1500;
    if (!isCriticalTransition && !isFirstPlayersBurst && now - lastSent < 250) return;
    lastSent = now;
    if (hasPlayersKey) lastPlayersFrameSentAt = now;

    if (wsClients.size > 0) {
      const frame = encodeWsTextFrame(text);
      for (const sock of wsClients) {
        if (!sock.destroyed) {
          try {
            sock.write(frame);
          } catch {
            // Ignore closed client race
          }
        }
      }
    }

    const hudWin = state.hudWin;
    if (hudWin && !hudWin.isDestroyed() && !state.isAuthMode) {
      try {
        const currentUrl = hudWin.webContents.getURL();
        if (isAppOriginUrl(currentUrl)) {
          hudWin.webContents.send('boostline:telemetry-frame', text);
        }
      } catch {
        // Ignore navigation race
      }
    }
  }

  function connectTcp() {
    if (relayClosed) return;
    let buffer = '';
    let hadConnected = false;
    const targetHost = tcpHosts[tcpHostIdx % tcpHosts.length];
    const sock = netMod.createConnection({ host: targetHost, port: 49123 });
    activeTcpSocket = sock;
    sock.on('connect', () => {
      hadConnected = true;
    });
    sock.on('data', (chunk) => {
      lastTcpDataAt = Date.now();
      buffer += chunk.toString('utf8');
      let depth = 0;
      let start = -1;
      let inStr = false;
      let esc = false;
      for (let i = 0; i < buffer.length; i++) {
        const ch = buffer[i];
        if (esc) {
          esc = false;
          continue;
        }
        if (ch === '\\' && inStr) {
          esc = true;
          continue;
        }
        if (ch === '"') {
          inStr = !inStr;
          continue;
        }
        if (inStr) continue;
        if (ch === '{') {
          if (depth === 0) start = i;
          depth++;
        } else if (ch === '}' && depth > 0) {
          depth--;
          if (depth === 0 && start !== -1) {
            const frameText = buffer.slice(start, i + 1);
            inspectTelemetryLine(frameText, 'tcp');
            emitRelayFrame(frameText);
            buffer = buffer.slice(i + 1);
            i = -1;
            start = -1;
          }
        }
      }
      if (buffer.length > 262144) buffer = '';
    });
    sock.on('error', () => {});
    sock.on('close', () => {
      if (activeTcpSocket === sock) activeTcpSocket = null;
      if (hadConnected) {
        markTelemetryDisconnected('tcp');
      } else {
        tcpHostIdx = (tcpHostIdx + 1) % tcpHosts.length;
      }
      if (!relayClosed) {
        reconnectTimer = setTimeout(connectTcp, 2000);
      }
    });
  }

  function scheduleWsFallbackProbe(delayMs = 3000) {
    if (relayClosed || wsProbeTimer) return;
    wsProbeTimer = setTimeout(() => {
      wsProbeTimer = null;
      connectLocalWsProbe();
    }, delayMs);
  }

  function sendMaskedClientFrame(socket, opcode, payloadBuf) {
    if (!socket || socket.destroyed) return;
    const mask = crypto.randomBytes(4);
    const len = payloadBuf.length;
    let header;
    if (len < 126) {
      header = Buffer.from([0x80 | (opcode & 0x0f), 0x80 | len]);
    } else {
      header = Buffer.alloc(4);
      header[0] = 0x80 | (opcode & 0x0f);
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
    }
    const masked = Buffer.alloc(len);
    for (let i = 0; i < len; i++) {
      masked[i] = payloadBuf[i] ^ mask[i & 3];
    }
    try {
      socket.write(Buffer.concat([header, mask, masked]));
    } catch {
      // Ignore write error
    }
  }

  function connectLocalWsProbe() {
    if (relayClosed || activeWsProbeDestroy) return;
    if (Date.now() - lastTcpDataAt < 3500) {
      scheduleWsFallbackProbe(3500);
      return;
    }

    const port = wsProbePorts[wsProbePortIdx % wsProbePorts.length];
    wsProbePortIdx = (wsProbePortIdx + 1) % wsProbePorts.length;
    const wsKey = crypto.randomBytes(16).toString('base64');
    let upgraded = false;
    let cleaned = false;
    let probeSock = null;

    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/',
      method: 'GET',
      timeout: 2200,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': wsKey,
      },
    });

    const cleanupProbe = (wasUpgraded) => {
      if (cleaned) return;
      cleaned = true;
      if (activeWsProbeDestroy === destroyFn) {
        activeWsProbeDestroy = null;
      }
      try {
        req.destroy();
      } catch {
        // Ignore
      }
      if (probeSock && !probeSock.destroyed) {
        try {
          probeSock.destroy();
        } catch {
          // Ignore
        }
      }
      if (wasUpgraded && Date.now() - lastTcpDataAt >= 3500) {
        markTelemetryDisconnected('ws');
      }
      if (!relayClosed) {
        scheduleWsFallbackProbe(2500);
      }
    };

    const destroyFn = () => cleanupProbe(false);
    activeWsProbeDestroy = destroyFn;

    req.on('upgrade', (_res, socket, head) => {
      upgraded = true;
      probeSock = socket;
      let rawBuf = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
      let fragChunks = [];

      const parseFrames = () => {
        while (rawBuf.length >= 2) {
          const b0 = rawBuf[0];
          const b1 = rawBuf[1];
          const fin = (b0 & 0x80) !== 0;
          const opcode = b0 & 0x0f;
          const isMasked = (b1 & 0x80) !== 0;
          let payloadLen = b1 & 0x7f;
          let offset = 2;
          if (payloadLen === 126) {
            if (rawBuf.length < 4) return;
            payloadLen = rawBuf.readUInt16BE(2);
            offset = 4;
          } else if (payloadLen === 127) {
            if (rawBuf.length < 10) return;
            const bigLen = rawBuf.readBigUInt64BE(2);
            if (bigLen > BigInt(2 * 1024 * 1024)) {
              cleanupProbe(true);
              return;
            }
            payloadLen = Number(bigLen);
            offset = 10;
          }
          const maskBytes = isMasked ? 4 : 0;
          if (rawBuf.length < offset + maskBytes + payloadLen) return;
          let frameData = rawBuf.subarray(offset + maskBytes, offset + maskBytes + payloadLen);
          if (isMasked) {
            const maskKey = rawBuf.subarray(offset, offset + 4);
            const unmasked = Buffer.alloc(payloadLen);
            for (let i = 0; i < payloadLen; i++) {
              unmasked[i] = frameData[i] ^ maskKey[i & 3];
            }
            frameData = unmasked;
          } else {
            frameData = Buffer.from(frameData);
          }
          rawBuf = rawBuf.subarray(offset + maskBytes + payloadLen);

          if (opcode === 0x8) {
            cleanupProbe(true);
            return;
          }
          if (opcode === 0x9) {
            sendMaskedClientFrame(socket, 0x0a, frameData.subarray(0, Math.min(125, frameData.length)));
            continue;
          }
          if (opcode === 0x0a) continue;

          if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
            fragChunks.push(frameData);
            if (fin) {
              const fullText = Buffer.concat(fragChunks).toString('utf8').trim();
              fragChunks = [];
              if (fullText.startsWith('{') && Date.now() - lastTcpDataAt >= 1500) {
                inspectTelemetryLine(fullText, 'ws');
                emitRelayFrame(fullText);
              }
            }
          }
        }
        if (rawBuf.length > 2 * 1024 * 1024) {
          rawBuf = Buffer.alloc(0);
          fragChunks = [];
        }
      };

      if (rawBuf.length > 0) parseFrames();
      socket.on('data', (chunk) => {
        rawBuf = rawBuf.length === 0 ? chunk : Buffer.concat([rawBuf, chunk]);
        parseFrames();
      });
      socket.on('error', () => cleanupProbe(true));
      socket.on('close', () => cleanupProbe(true));
    });

    req.on('response', () => cleanupProbe(false));
    req.on('timeout', () => cleanupProbe(upgraded));
    req.on('error', () => cleanupProbe(upgraded));
    req.end();
  }

  connectTcp();
  scheduleWsFallbackProbe(2500);

  return () => {
    relayClosed = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (wsProbeTimer) {
      clearTimeout(wsProbeTimer);
      wsProbeTimer = null;
    }
    if (activeWsProbeDestroy) {
      activeWsProbeDestroy();
      activeWsProbeDestroy = null;
    }
    if (activeTcpSocket) {
      try {
        activeTcpSocket.destroy();
      } catch {
        // Ignore
      }
      activeTcpSocket = null;
    }
    for (const sock of wsClients) {
      try {
        sock.destroy();
      } catch {
        // Ignore
      }
    }
    wsClients.clear();
    try {
      server.close();
    } catch {
      // Ignore
    }
  };
}

module.exports = {
  getRocketLeagueDocumentRoots,
  patchTaStatsIniContent,
  ensureTaStatsIniConfigured,
  setMatchPhase,
  sendCachedTelemetryFrameToHud,
  isMatchOrLobbyActive,
  inspectTelemetryLine,
  markTelemetryDisconnected,
  startMatchStaleMonitor,
  startBuiltInTaStatsRelay,
};
