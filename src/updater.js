const { app, globalShortcut, net } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');

const {
  APP_VERSION,
  TARGET_ELECTRON_VER,
  RUNTIME_UPGRADE_COOLDOWN_MS,
  APP_ORIGIN,
  PINNED_UPDATER_PUBLIC_KEY_PEM,
  UPDATE_ALLOWED_FILES,
  UPDATE_WRITE_ORDER,
} = require('./constants');
const { state, clearStartupAutoHide } = require('./state');
const { getAppBaseDir, ensurePrivateRoomCode } = require('./configStore');
const { buildDesktopSiteAuthHeaders } = require('./security');
const { stopReplayWatcher } = require('./replayWatcher');
const { stopXInputWatcher } = require('./xinputController');

function writePidFiles() {
  const pidStr = String(process.pid);
  try {
    fs.writeFileSync(path.join(app.getPath('userData'), 'hud.pid'), pidStr, 'utf8');
  } catch {
    // Ignore
  }
  try {
    fs.writeFileSync(path.join(getAppBaseDir(), 'hud.pid'), pidStr, 'utf8');
  } catch {
    // Ignore
  }
}

function removePidFiles() {
  for (const p of [
    path.join(app.getPath('userData'), 'hud.pid'),
    path.join(getAppBaseDir(), 'hud.pid'),
  ]) {
    try {
      if (fs.existsSync(p) && fs.readFileSync(p, 'utf8').trim() === String(process.pid)) {
        fs.unlinkSync(p);
      }
    } catch {
      // Ignore
    }
  }
}

function compareSemver(a, b) {
  const pa = String(a || '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function getRunningElectronVersion() {
  return process.versions && process.versions.electron ? String(process.versions.electron) : '';
}

function needsElectronRuntimeUpgrade() {
  if (process.platform !== 'win32') return false;
  const running = getRunningElectronVersion();
  if (!running) return false;
  return compareSemver(running, TARGET_ELECTRON_VER) < 0;
}

function resolveBatchLauncherPath(baseDir) {
  const candidates = ['Start-SmurfLeague-HUD.bat', 'Start-BoostLine-HUD.bat'];
  for (const name of candidates) {
    const candidatePath = path.join(baseDir, name);
    try {
      if (fs.existsSync(candidatePath)) return candidatePath;
    } catch {
      // Ignore
    }
  }
  return null;
}

function getRuntimeUpgradeAttemptPath() {
  try {
    return path.join(app.getPath('userData'), 'runtime-upgrade-attempt.json');
  } catch {
    return null;
  }
}

function shouldAttemptRuntimeUpgrade(manual) {
  if (!needsElectronRuntimeUpgrade()) return false;
  if (!manual && process.argv.includes('--skip-runtime-check')) return false;
  if (manual) return true;
  const markerPath = getRuntimeUpgradeAttemptPath();
  if (!markerPath) return true;
  try {
    if (!fs.existsSync(markerPath)) return true;
    const parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    if (
      parsed &&
      parsed.target === TARGET_ELECTRON_VER &&
      Date.now() - Number(parsed.attemptedAt || 0) < RUNTIME_UPGRADE_COOLDOWN_MS
    ) {
      return false;
    }
  } catch {
    // Retry on corrupt marker
  }
  return true;
}

function recordRuntimeUpgradeAttempt() {
  const markerPath = getRuntimeUpgradeAttemptPath();
  if (!markerPath) return;
  try {
    fs.writeFileSync(
      markerPath,
      JSON.stringify({ target: TARGET_ELECTRON_VER, attemptedAt: Date.now() }),
      'utf8'
    );
  } catch {
    // Non-fatal
  }
}

function shutdownAndRelaunchForUpdate(baseDir, preferBatchUpgrade) {
  clearStartupAutoHide();
  if (state.matchStaleTimer) {
    clearInterval(state.matchStaleTimer);
    state.matchStaleTimer = null;
  }
  stopReplayWatcher();
  stopXInputWatcher();
  if (typeof state.relayCleanup === 'function') {
    state.relayCleanup();
    state.relayCleanup = null;
  }
  globalShortcut.unregisterAll();
  removePidFiles();
  try {
    app.releaseSingleInstanceLock();
  } catch {
    // Ignore
  }

  if (preferBatchUpgrade) {
    const batPath = resolveBatchLauncherPath(baseDir);
    if (batPath) {
      try {
        recordRuntimeUpgradeAttempt();
        const child = spawn('cmd.exe', ['/c', batPath], {
          cwd: baseDir,
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
        child.unref();
        app.exit(0);
        return;
      } catch {
        // Fall through to app.relaunch
      }
    }
  }

  const relaunchArgs = process.argv.slice(1).filter((arg) => arg !== '--no-self-update');
  relaunchArgs.push('--no-self-update');
  app.relaunch({ args: relaunchArgs });
  app.exit(0);
}

function notifyTray(title, content) {
  if (!state.tray || state.tray.isDestroyed()) return;
  try {
    state.tray.displayBalloon({ title, content });
  } catch {
    // Unsupported platform balloon
  }
}

function releaseResourcesBeforeQuit() {
  clearStartupAutoHide();
  if (state.matchStaleTimer) {
    clearInterval(state.matchStaleTimer);
    state.matchStaleTimer = null;
  }
  stopReplayWatcher();
  stopXInputWatcher();
  if (typeof state.relayCleanup === 'function') {
    state.relayCleanup();
    state.relayCleanup = null;
  }
  globalShortcut.unregisterAll();
  removePidFiles();
  try {
    app.releaseSingleInstanceLock();
  } catch {
    // Ignore
  }
}

function loadPackagedAutoUpdater() {
  try {
    const mod = require('electron-updater');
    return mod && mod.autoUpdater ? mod.autoUpdater : null;
  } catch {
    return null;
  }
}

function isPackagedAsarBuild() {
  return Boolean(app.isPackaged) || __dirname.toLowerCase().includes('.asar');
}

async function checkPackagedGitHubUpdate(manual) {
  if (!manual && (state.autoUpdateChecked || process.argv.includes('--no-self-update'))) {
    return {
      ok: true,
      status: 'skipped',
      currentVersion: APP_VERSION,
      message: 'Automatic startup update check skipped.',
    };
  }

  const autoUpdater = loadPackagedAutoUpdater();
  if (!autoUpdater) {
    const msg = 'GitHub installer updater is not bundled in this runtime.';
    if (manual) notifyTray('SmurfLeague HUD', msg);
    return { ok: false, status: 'unsupported', currentVersion: APP_VERSION, message: msg };
  }

  state.autoUpdateChecked = true;
  state.updateInProgress = true;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false;

  return new Promise((resolve) => {
    let settled = false;
    let nextVersion = APP_VERSION;
    let timeoutId = null;

    const resetTimeout = (ms) => {
      if (timeoutId) clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        const msg = 'Update check timed out.';
        if (manual) notifyTray('SmurfLeague Update Check', msg);
        finish({ ok: false, status: 'error', currentVersion: APP_VERSION, message: msg }, false);
      }, ms);
    };

    const cleanup = () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      autoUpdater.removeListener('update-available', onAvailable);
      autoUpdater.removeListener('download-progress', onProgress);
      autoUpdater.removeListener('update-not-available', onNotAvailable);
      autoUpdater.removeListener('update-downloaded', onDownloaded);
      autoUpdater.removeListener('error', onError);
    };

    const finish = (result, keepLocked) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (!keepLocked) {
        state.updateInProgress = false;
      }
      resolve(result);
    };

    const onAvailable = (info) => {
      if (info && typeof info.version === 'string' && info.version.trim()) {
        nextVersion = info.version.trim();
      }
      // Give active differential/installer downloads generous time before timing out.
      resetTimeout(300000);
      if (manual) {
        notifyTray(
          'SmurfLeague HUD',
          'Downloading SmurfLeague HUD v' + nextVersion + ' in the background...'
        );
      }
    };

    const onProgress = () => {
      resetTimeout(300000);
    };

    const onNotAvailable = (info) => {
      const latestVer =
        info && typeof info.version === 'string' && info.version.trim()
          ? info.version.trim()
          : APP_VERSION;
      const msg = 'SmurfLeague HUD v' + APP_VERSION + ' is up to date.';
      if (manual) notifyTray('SmurfLeague HUD', msg);
      finish(
        {
          ok: true,
          status: 'up-to-date',
          currentVersion: APP_VERSION,
          latestVersion: latestVer,
          message: msg,
        },
        false
      );
    };

    const onDownloaded = (info) => {
      const ver =
        info && typeof info.version === 'string' && info.version.trim()
          ? info.version.trim()
          : nextVersion;
      const msg = 'Updated to v' + ver + '. Restarting SmurfLeague HUD...';
      notifyTray('SmurfLeague HUD Updated', msg);
      setTimeout(() => {
        releaseResourcesBeforeQuit();
        autoUpdater.quitAndInstall(true, true);
      }, 650);
      finish(
        {
          ok: true,
          status: 'updated',
          currentVersion: APP_VERSION,
          latestVersion: ver,
          message: msg,
        },
        true
      );
    };

    const onError = (err) => {
      const detail = err && err.message ? String(err.message).slice(0, 140) : 'Update check failed.';
      const msg = 'Could not check GitHub Releases right now (' + detail + ').';
      if (manual) notifyTray('SmurfLeague Update Check', msg);
      finish(
        {
          ok: false,
          status: 'error',
          currentVersion: APP_VERSION,
          message: msg,
        },
        false
      );
    };

    resetTimeout(45000);

    autoUpdater.on('update-available', onAvailable);
    autoUpdater.on('download-progress', onProgress);
    autoUpdater.on('update-not-available', onNotAvailable);
    autoUpdater.on('update-downloaded', onDownloaded);
    autoUpdater.on('error', onError);

    Promise.resolve()
      .then(() => autoUpdater.checkForUpdates())
      .catch(onError);
  });
}

async function checkForAppUpdate(manual = false) {
  if (process.windowsStore) {
    const msg = 'SmurfLeague HUD v' + APP_VERSION + ' updates automatically through Microsoft Store.';
    if (manual) notifyTray('SmurfLeague HUD', msg);
    return {
      ok: true,
      status: 'up-to-date',
      currentVersion: APP_VERSION,
      latestVersion: APP_VERSION,
      message: msg,
    };
  }
  if (state.updateInProgress) {
    return {
      ok: false,
      status: 'busy',
      currentVersion: APP_VERSION,
      message: 'Update check already in progress.',
    };
  }
  if (isPackagedAsarBuild()) {
    return checkPackagedGitHubUpdate(manual);
  }
  if (!APP_ORIGIN) {
    return {
      ok: false,
      status: 'error',
      currentVersion: APP_VERSION,
      message: 'Update server origin is not configured.',
    };
  }
  if (!manual && (state.autoUpdateChecked || process.argv.includes('--no-self-update'))) {
    return {
      ok: true,
      status: 'skipped',
      currentVersion: APP_VERSION,
      message: 'Automatic startup update check skipped.',
    };
  }

  state.autoUpdateChecked = true;
  state.updateInProgress = true;
  let scheduledRelaunch = false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const baseDir = getAppBaseDir();
    if (!fs.existsSync(path.join(baseDir, 'package.json'))) {
      return {
        ok: false,
        status: 'error',
        currentVersion: APP_VERSION,
        message: 'Overlay package.json not found on disk.',
      };
    }

    const manifestUrl =
      APP_ORIGIN + '/api/windows-overlay/manifest?room=' + encodeURIComponent(ensurePrivateRoomCode());
    const manifestHeaders = await buildDesktopSiteAuthHeaders();
    let resp = await net.fetch(manifestUrl, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'include',
      headers: manifestHeaders,
      signal: controller.signal,
    });
    const hudWin = state.hudWin;
    if (
      resp.status === 403 &&
      hudWin &&
      !hudWin.isDestroyed() &&
      hudWin.webContents?.session &&
      typeof hudWin.webContents.session.fetch === 'function'
    ) {
      try {
        resp = await hudWin.webContents.session.fetch(manifestUrl, {
          method: 'GET',
          cache: 'no-store',
          credentials: 'include',
          headers: manifestHeaders,
          signal: controller.signal,
        });
      } catch {
        // Keep initial 403 response
      }
    }
    if (!resp.ok) {
      const msg =
        resp.status === 403
          ? 'Sign in to SmurfLeague in the HUD first, then check for updates again (HTTP 403).'
          : 'Update check failed (HTTP ' + resp.status + ').';
      if (manual) notifyTray('SmurfLeague HUD', msg);
      return { ok: false, status: 'error', currentVersion: APP_VERSION, message: msg };
    }

    const contentType = String(resp.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('application/json')) {
      const msg = 'Sign in to SmurfLeague first, then check again.';
      if (manual) notifyTray('SmurfLeague HUD', msg);
      return { ok: false, status: 'error', currentVersion: APP_VERSION, message: msg };
    }

    const data = await resp.json();
    if (!data || data.ok !== true || typeof data.version !== 'string' || !data.files || typeof data.files !== 'object') {
      const msg = 'Received invalid update manifest.';
      if (manual) notifyTray('SmurfLeague HUD', msg);
      return { ok: false, status: 'error', currentVersion: APP_VERSION, message: msg };
    }

    if (compareSemver(data.version, APP_VERSION) <= 0) {
      if (shouldAttemptRuntimeUpgrade(manual) && resolveBatchLauncherPath(baseDir)) {
        const upgradeMsg =
          'Updating mini-browser runtime to Electron v' + TARGET_ELECTRON_VER + ' — relaunching...';
        notifyTray('SmurfLeague HUD Updating', upgradeMsg);
        scheduledRelaunch = true;
        setTimeout(() => shutdownAndRelaunchForUpdate(baseDir, true), 450);
        return {
          ok: true,
          status: 'updated',
          currentVersion: APP_VERSION,
          latestVersion: data.version,
          message: upgradeMsg,
        };
      }
      const msg = 'Already up to date (v' + APP_VERSION + ').';
      if (manual) {
        notifyTray('SmurfLeague HUD', msg);
        if (hudWin && !hudWin.isDestroyed() && !state.isAuthMode) {
          hudWin.webContents.session.clearCache().catch(() => {});
          if (state.matchPhase === 'idle') {
            setTimeout(() => {
              const activeHud = state.hudWin;
              if (activeHud && !activeHud.isDestroyed() && !state.isAuthMode && state.matchPhase === 'idle') {
                activeHud.webContents.reloadIgnoringCache();
              }
            }, 600);
          }
        }
      }
      return {
        ok: true,
        status: 'up_to_date',
        currentVersion: APP_VERSION,
        latestVersion: data.version,
        message: msg,
      };
    }

    if (!PINNED_UPDATER_PUBLIC_KEY_PEM || !PINNED_UPDATER_PUBLIC_KEY_PEM.includes('BEGIN PUBLIC KEY')) {
      const msg = 'Update verification key missing. Re-download the latest build from SmurfLeague.';
      if (manual) notifyTray('SmurfLeague HUD', msg);
      return {
        ok: false,
        status: 'error',
        currentVersion: APP_VERSION,
        latestVersion: data.version,
        message: msg,
      };
    }

    if (
      data.signatureAlg !== 'ed25519' ||
      typeof data.signature !== 'string' ||
      !data.signature.trim() ||
      !data.fileHashes ||
      typeof data.fileHashes !== 'object'
    ) {
      const msg = 'Rejected unsigned update manifest.';
      if (manual) notifyTray('SmurfLeague HUD', msg);
      return {
        ok: false,
        status: 'error',
        currentVersion: APP_VERSION,
        latestVersion: data.version,
        message: msg,
      };
    }

    const fileEntries = Object.keys(data.files);
    if (fileEntries.length === 0) {
      return {
        ok: false,
        status: 'error',
        currentVersion: APP_VERSION,
        latestVersion: data.version,
        message: 'Update manifest contained no files.',
      };
    }
    const hashNames = Object.keys(data.fileHashes).sort();
    if (hashNames.length !== fileEntries.length) {
      const msg = 'Rejected update manifest with mismatched file list.';
      if (manual) notifyTray('SmurfLeague HUD', msg);
      return {
        ok: false,
        status: 'error',
        currentVersion: APP_VERSION,
        latestVersion: data.version,
        message: msg,
      };
    }
    for (const fileName of fileEntries) {
      if (!UPDATE_ALLOWED_FILES.has(fileName)) {
        const msg = 'Rejected unexpected file in update manifest.';
        if (manual) notifyTray('SmurfLeague HUD', msg);
        return {
          ok: false,
          status: 'error',
          currentVersion: APP_VERSION,
          latestVersion: data.version,
          message: msg,
        };
      }
      const content = data.files[fileName];
      const expectedHash = data.fileHashes[fileName];
      if (typeof content !== 'string' || typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/i.test(expectedHash)) {
        const msg = 'Rejected malformed file digest in update manifest.';
        if (manual) notifyTray('SmurfLeague HUD', msg);
        return {
          ok: false,
          status: 'error',
          currentVersion: APP_VERSION,
          latestVersion: data.version,
          message: msg,
        };
      }
      const actualHash = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
      if (actualHash !== expectedHash.toLowerCase()) {
        const msg = 'Update integrity check failed (file hash mismatch).';
        if (manual) notifyTray('SmurfLeague HUD', msg);
        return {
          ok: false,
          status: 'error',
          currentVersion: APP_VERSION,
          latestVersion: data.version,
          message: msg,
        };
      }
    }

    const canonicalManifestPayload = JSON.stringify({
      version: data.version,
      files: hashNames.map((name) => [name, String(data.fileHashes[name]).toLowerCase()]),
    });

    const candidateSignatures = [data.signature.trim()];
    if (Array.isArray(data.rolloverSignatures)) {
      for (const extraSig of data.rolloverSignatures.slice(0, 8)) {
        if (typeof extraSig === 'string' && extraSig.trim() && !candidateSignatures.includes(extraSig.trim())) {
          candidateSignatures.push(extraSig.trim());
        }
      }
    }

    const canonicalPayloadBuf = Buffer.from(canonicalManifestPayload, 'utf8');
    let signatureValid = false;
    for (const candidateSig of candidateSignatures) {
      try {
        if (
          crypto.verify(
            null,
            canonicalPayloadBuf,
            PINNED_UPDATER_PUBLIC_KEY_PEM,
            Buffer.from(candidateSig, 'base64')
          )
        ) {
          signatureValid = true;
          break;
        }
      } catch {
        // Continue checking rollover signatures
      }
    }
    if (!signatureValid) {
      const msg =
        'Update signature verification failed. Re-download the latest overlay package if the server signing key changed.';
      if (manual) notifyTray('SmurfLeague HUD', 'Update signature verification failed. Aborting update.');
      return {
        ok: false,
        status: 'error',
        currentVersion: APP_VERSION,
        latestVersion: data.version,
        message: msg,
      };
    }

    for (const fileName of UPDATE_WRITE_ORDER) {
      if (!UPDATE_ALLOWED_FILES.has(fileName)) {
        return {
          ok: false,
          status: 'error',
          currentVersion: APP_VERSION,
          latestVersion: data.version,
          message: 'Update failed validation.',
        };
      }
      const content = data.files[fileName];
      if (typeof content !== 'string' || content.length < 40) {
        return {
          ok: false,
          status: 'error',
          currentVersion: APP_VERSION,
          latestVersion: data.version,
          message: 'Update payload was incomplete.',
        };
      }
      const resolved = path.resolve(baseDir, fileName);
      if (!resolved.startsWith(baseDir + path.sep)) {
        return {
          ok: false,
          status: 'error',
          currentVersion: APP_VERSION,
          latestVersion: data.version,
          message: 'Rejected unsafe update path.',
        };
      }
    }

    const pkgRaw = data.files['package.json'];
    const pkgParsed = JSON.parse(pkgRaw);
    if (
      !pkgParsed ||
      (pkgParsed.name !== 'boostline-windows-overlay' &&
        pkgParsed.name !== 'smurfleague-desktop' &&
        pkgParsed.name !== 'smurfleague-overlay')
    ) {
      return {
        ok: false,
        status: 'error',
        currentVersion: APP_VERSION,
        latestVersion: data.version,
        message: 'Rejected mismatched package manifest.',
      };
    }
    if (/^\s*</.test(data.files['main.js']) || /^\s*</.test(data.files['preload.js'])) {
      return {
        ok: false,
        status: 'error',
        currentVersion: APP_VERSION,
        latestVersion: data.version,
        message: 'Rejected invalid script response.',
      };
    }

    let wroteAny = false;
    for (const fileName of UPDATE_WRITE_ORDER) {
      const targetPath = path.resolve(baseDir, fileName);
      const nextContent = data.files[fileName];
      let prevContent = null;
      try {
        prevContent = fs.readFileSync(targetPath, 'utf8');
      } catch {
        prevContent = null;
      }
      if (prevContent === nextContent) continue;
      const tmpPath = targetPath + '.tmp';
      fs.writeFileSync(tmpPath, nextContent, 'utf8');
      fs.renameSync(tmpPath, targetPath);
      wroteAny = true;
    }

    if (!wroteAny) {
      if (shouldAttemptRuntimeUpgrade(manual) && resolveBatchLauncherPath(baseDir)) {
        const upgradeMsg =
          'Updating mini-browser runtime to Electron v' + TARGET_ELECTRON_VER + ' — relaunching...';
        notifyTray('SmurfLeague HUD Updating', upgradeMsg);
        scheduledRelaunch = true;
        setTimeout(() => shutdownAndRelaunchForUpdate(baseDir, true), 450);
        return {
          ok: true,
          status: 'updated',
          currentVersion: APP_VERSION,
          latestVersion: data.version,
          message: upgradeMsg,
        };
      }
      const msg = 'Already up to date (v' + APP_VERSION + ').';
      if (manual) notifyTray('SmurfLeague HUD', msg);
      return {
        ok: true,
        status: 'up_to_date',
        currentVersion: APP_VERSION,
        latestVersion: data.version,
        message: msg,
      };
    }

    const preferBatchUpgrade = needsElectronRuntimeUpgrade() && Boolean(resolveBatchLauncherPath(baseDir));
    const updatedMsg = preferBatchUpgrade
      ? 'Updated to v' +
        data.version +
        ' — upgrading mini-browser runtime to Electron v' +
        TARGET_ELECTRON_VER +
        '...'
      : 'Updated to v' + data.version + ' — relaunching...';
    notifyTray('SmurfLeague HUD Updated', updatedMsg);
    scheduledRelaunch = true;

    setTimeout(() => shutdownAndRelaunchForUpdate(baseDir, preferBatchUpgrade), 450);

    return {
      ok: true,
      status: 'updated',
      currentVersion: APP_VERSION,
      latestVersion: data.version,
      message: updatedMsg,
    };
  } catch {
    const msg = 'Could not reach SmurfLeague update server.';
    if (manual) notifyTray('SmurfLeague HUD', msg);
    return { ok: false, status: 'error', currentVersion: APP_VERSION, message: msg };
  } finally {
    clearTimeout(timer);
    if (!scheduledRelaunch) {
      state.updateInProgress = false;
    }
  }
}

state.hooks.notifyTray = notifyTray;
state.hooks.checkForAppUpdate = checkForAppUpdate;

module.exports = {
  writePidFiles,
  removePidFiles,
  compareSemver,
  getRunningElectronVersion,
  needsElectronRuntimeUpgrade,
  resolveBatchLauncherPath,
  shouldAttemptRuntimeUpgrade,
  recordRuntimeUpgradeAttempt,
  shutdownAndRelaunchForUpdate,
  notifyTray,
  checkForAppUpdate,
};
