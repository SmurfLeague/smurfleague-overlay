const { BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const { getAppWindowIcon } = require('./appIcon');
const { state, clearStartupAutoHide } = require('./state');
const {
  loadConfig,
  saveConfig,
  getOverlayUrl,
  getSmurfSettingsUrl,
  getReplaySettingsUrl,
  getDisplaySettingsUrl,
  getControlsSettingsUrl,
  getGettingStartedUrl,
  getWelcomeUrl,
  pushDesktopState,
} = require('./configStore');
const { openSafeExternalUrl, isAppOriginUrl } = require('./security');
const {
  getActiveDisplay,
  getCurrentCardScaledSize,
  underMatchTimerBounds,
  aboveScoreboardBounds,
  centerTopBounds,
  clampToWorkArea,
  applyHudSize,
  scheduleRaiseAboveOverlay,
  raiseOpenPopupWindows,
} = require('./windowLayout');
const { sendCachedTelemetryFrameToHud } = require('./taStatsRelay');
const {
  sendFocusToNativeWindow,
  focusTopNavWindow,
  scheduleNavBlurCheck,
} = require('./xinputController');
const { checkForAppUpdate } = require('./updater');

function resolvePreloadPath() {
  const sameDir = path.join(__dirname, 'preload.js');
  return fs.existsSync(sameDir) ? sameDir : path.join(__dirname, '..', 'preload.js');
}

function createHudWindow() {
  loadConfig();
  state.manualPinned = !state.startHidden;

  if (
    state.positionMode === 'underTimer' ||
    (!state.hasSavedPosition && state.positionMode !== 'scoreboard' && state.positionMode !== 'centerTop')
  ) {
    state.positionMode = 'underTimer';
  }
  const initialCard = getCurrentCardScaledSize(state.positionMode);
  state.appliedHudScale = initialCard.scale;
  state.hudBounds.width = initialCard.width;
  state.hudBounds.height = initialCard.height;
  if (state.positionMode === 'underTimer') {
    const anchored = underMatchTimerBounds(initialCard.width, initialCard.height);
    state.hudBounds.x = anchored.x;
    state.hudBounds.y = anchored.y;
  } else if (state.positionMode === 'scoreboard') {
    const anchored = aboveScoreboardBounds(initialCard.width, initialCard.height);
    state.hudBounds.x = anchored.x;
    state.hudBounds.y = anchored.y;
  } else if (state.positionMode === 'centerTop') {
    const centered = centerTopBounds(initialCard.width, initialCard.height);
    state.hudBounds.x = centered.x;
    state.hudBounds.y = centered.y;
  } else {
    const clamped = clampToWorkArea(
      state.hudBounds.x,
      state.hudBounds.y,
      initialCard.width,
      initialCard.height
    );
    state.hudBounds.x = clamped.x;
    state.hudBounds.y = clamped.y;
  }

  const hudWin = new BrowserWindow({
    x: state.hudBounds.x,
    y: state.hudBounds.y,
    width: state.hudBounds.width,
    height: state.hudBounds.height,
    icon: getAppWindowIcon(),
    show: !state.startHidden,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    thickFrame: false,
    roundedCorners: false,
    hasShadow: false,
    skipTaskbar: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload: resolvePreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  state.hudWin = hudWin;

  hudWin.setAlwaysOnTop(true, 'screen-saver', 0);
  hudWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  if (state.clickThrough) {
    hudWin.setIgnoreMouseEvents(true, { forward: true });
  }

  hudWin.webContents.setWindowOpenHandler(({ url }) => {
    openSafeExternalUrl(url);
    return { action: 'deny' };
  });

  let hudLoadRetryTimer = null;
  let hudRateLimitRetries = 0;
  let lastHudHttpStatus = 0;
  const clearHudLoadRetry = () => {
    if (hudLoadRetryTimer) {
      clearTimeout(hudLoadRetryTimer);
      hudLoadRetryTimer = null;
    }
  };
  const scheduleHudLoadRetry = (delayMs = 4500) => {
    if (hudLoadRetryTimer || !state.hudWin || state.hudWin.isDestroyed() || state.isAuthMode) return;
    hudLoadRetryTimer = setTimeout(() => {
      hudLoadRetryTimer = null;
      if (!state.hudWin || state.hudWin.isDestroyed() || state.isAuthMode) return;
      state.hudWin.loadURL(getOverlayUrl()).catch(() => {});
    }, delayMs);
  };

  hudWin.on('closed', clearHudLoadRetry);

  const isAllowedHudNavigationUrl = (rawUrl) => {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
    if (isAppOriginUrl(rawUrl)) return true;
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.protocol !== 'https:') return false;
      const host = parsed.hostname.toLowerCase();
      return (
        host === 'accounts.google.com' ||
        host.endsWith('.firebaseapp.com') ||
        host.endsWith('.web.app')
      );
    } catch {
      return false;
    }
  };

  hudWin.webContents.on('will-navigate', (navEvent, navUrl) => {
    if (!isAllowedHudNavigationUrl(navUrl)) {
      navEvent.preventDefault();
    }
  });

  hudWin.webContents.on('did-fail-load', (_e, errorCode, _errDesc, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || state.isAuthMode) return;
    if (!validatedURL || isAppOriginUrl(validatedURL)) {
      scheduleHudLoadRetry(6000);
    }
  });

  hudWin.webContents.on('did-finish-load', () => {
    if (!state.hudWin || state.hudWin.isDestroyed()) return;
    if (lastHudHttpStatus === 429 || lastHudHttpStatus >= 500) {
      const msg =
        lastHudHttpStatus === 429
          ? hudRateLimitRetries >= 4
            ? 'Rate limit active — auto-retry paused. Use tray Reload HUD after a minute.'
            : 'Rate limit active — retrying automatically shortly...'
          : 'Server temporarily unavailable — retrying shortly...';
      hudWin.webContents
        .executeJavaScript(
          'document.documentElement.style.background="transparent";' +
            'if(document.body){document.body.style.cssText="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:transparent;font-family:system-ui,sans-serif;";' +
            'document.body.innerHTML=' +
            JSON.stringify(
              '<div style="padding:10px 16px;border-radius:10px;border:1px solid rgba(251,191,36,0.35);background:rgba(11,15,23,0.92);color:#fde68a;font-size:12px;font-weight:500;">' +
                msg +
                '</div>'
            ) +
            ';}'
        )
        .catch(() => {});
      return;
    }
    hudWin.webContents.setZoomFactor(state.appliedHudScale);
    pushDesktopState();
    sendCachedTelemetryFrameToHud();
    setTimeout(sendCachedTelemetryFrameToHud, 500);
    const currentUrl = hudWin.webContents.getURL();
    if (isAppOriginUrl(currentUrl) && !state.isAuthMode) {
      if (!state.welcomeDismissed && !state.accountAuthToken && !state.welcomeOpenedThisSession) {
        state.welcomeOpenedThisSession = true;
        setTimeout(() => {
          if (!state.welcomeDismissed && !state.accountAuthToken) {
            openWelcomeWindow();
          }
        }, 450);
      }
      setTimeout(() => {
        void checkForAppUpdate(false);
      }, 6000);
    }
  });

  hudWin.on('moved', () => {
    if (!state.hudWin || state.hudWin.isDestroyed() || state.isAuthMode || state.isProgrammaticMove) return;
    const [x, y] = hudWin.getPosition();
    if (
      state.lastProgrammaticPos &&
      Math.abs(x - state.lastProgrammaticPos.x) <= 2 &&
      Math.abs(y - state.lastProgrammaticPos.y) <= 2
    ) {
      return;
    }
    state.hudBounds.x = x;
    state.hudBounds.y = y;
    state.positionMode = 'custom';
    state.hasSavedPosition = true;
    saveConfig();
  });

  hudWin.webContents.on('did-navigate', (_e, url, httpResponseCode) => {
    const onAppOrigin = isAppOriginUrl(url);
    lastHudHttpStatus = typeof httpResponseCode === 'number' ? httpResponseCode : 0;
    if (onAppOrigin && httpResponseCode === 429) {
      hudRateLimitRetries += 1;
      if (hudRateLimitRetries <= 4) {
        const backoffMs =
          Math.min(180000, 30000 * Math.pow(2, hudRateLimitRetries - 1)) +
          Math.floor(Math.random() * 5000);
        scheduleHudLoadRetry(backoffMs);
      } else {
        clearHudLoadRetry();
      }
      return;
    }
    if (onAppOrigin && typeof httpResponseCode === 'number' && httpResponseCode >= 500) {
      scheduleHudLoadRetry(10000 + Math.floor(Math.random() * 3000));
      return;
    }
    if (onAppOrigin) {
      hudRateLimitRetries = 0;
      clearHudLoadRetry();
    }
    if (!onAppOrigin && !state.isAuthMode) {
      clearHudLoadRetry();
      state.isAuthMode = true;
      clearStartupAutoHide();
      hudWin.show();
      hudWin.setIgnoreMouseEvents(false);
      hudWin.webContents.setZoomFactor(1.0);
      hudWin.setResizable(true);
      const authWa = getActiveDisplay().workArea;
      const authW = Math.min(520, Math.max(360, authWa.width - 24));
      const authH = Math.min(680, Math.max(420, authWa.height - 24));
      hudWin.setSize(authW, authH);
      hudWin.center();
    } else if (onAppOrigin && state.isAuthMode) {
      state.isAuthMode = false;
      hudWin.webContents.setZoomFactor(state.appliedHudScale);
      applyHudSize(state.baseSize.width, state.baseSize.height, true);
      hudWin.setAlwaysOnTop(true, 'screen-saver', 0);
      if (state.clickThrough) hudWin.setIgnoreMouseEvents(true, { forward: true });
      const startHidden = state.startHidden;
      const manualPinned = state.manualPinned;
      const controllerMode = state.controllerMode;
      if (startHidden || (!manualPinned && controllerMode === 'hold')) {
        hudWin.hide();
      }
    }
  });

  hudWin.on('focus', () => {
    if (!state.isAuthMode) {
      raiseOpenPopupWindows(true);
    }
  });

  hudWin.on('blur', () => {
    if (state.controllerNavActive) scheduleNavBlurCheck();
  });

  hudWin.loadURL(getOverlayUrl()).catch(() => {
    scheduleHudLoadRetry(6000);
  });
}

function openSmurfSettingsDialog() {
  clearStartupAutoHide();
  if (state.smurfSettingsWin && !state.smurfSettingsWin.isDestroyed()) {
    scheduleRaiseAboveOverlay(state.smurfSettingsWin, true);
    if (state.controllerNavActive) sendFocusToNativeWindow(state.smurfSettingsWin);
    return;
  }
  const display = getActiveDisplay();
  const wa = display.workArea;
  const winWidth = Math.max(820, Math.min(1180, wa.width - 40));
  const winHeight = Math.max(600, Math.min(820, wa.height - 40));
  const x = Math.round(wa.x + (wa.width - winWidth) / 2);
  const y = Math.round(wa.y + (wa.height - winHeight) / 2);

  const smurfSettingsWin = new BrowserWindow({
    x,
    y,
    width: winWidth,
    height: winHeight,
    minWidth: 820,
    minHeight: 600,
    icon: getAppWindowIcon(),
    title: 'SmurfLeague — Smurf Detection Settings',
    backgroundColor: '#0B0F17',
    autoHideMenuBar: true,
    alwaysOnTop: true,
    resizable: true,
    webPreferences: {
      preload: resolvePreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  state.smurfSettingsWin = smurfSettingsWin;

  smurfSettingsWin.setAlwaysOnTop(true, 'screen-saver', 1);
  smurfSettingsWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  smurfSettingsWin.moveTop();
  smurfSettingsWin.focus();
  smurfSettingsWin.setMenuBarVisibility(false);
  if (typeof smurfSettingsWin.removeMenu === 'function') smurfSettingsWin.removeMenu();
  smurfSettingsWin.webContents.setWindowOpenHandler(({ url }) => {
    openSafeExternalUrl(url);
    return { action: 'deny' };
  });
  smurfSettingsWin.webContents.on('will-navigate', (navEvent, navUrl) => {
    if (!isAppOriginUrl(navUrl)) {
      navEvent.preventDefault();
    }
  });
  smurfSettingsWin.once('ready-to-show', () => {
    scheduleRaiseAboveOverlay(smurfSettingsWin, true);
  });
  smurfSettingsWin.on('blur', () => {
    if (state.controllerNavActive) scheduleNavBlurCheck();
  });
  smurfSettingsWin.on('closed', () => {
    state.smurfSettingsWin = null;
    if (state.controllerNavActive && state.hudWin && !state.hudWin.isDestroyed()) {
      focusTopNavWindow();
      pushDesktopState();
    }
  });
  smurfSettingsWin.webContents.on('did-finish-load', () => {
    scheduleRaiseAboveOverlay(smurfSettingsWin, true);
    pushDesktopState();
  });
  smurfSettingsWin.loadURL(getSmurfSettingsUrl()).catch(() => {});
  scheduleRaiseAboveOverlay(smurfSettingsWin, true);
}

function openReplaySettingsDialog() {
  clearStartupAutoHide();
  const display = getActiveDisplay();
  const wa = display.workArea;
  const winWidth = Math.min(wa.width - 24, Math.max(820, Math.min(880, wa.width - 40)));
  const winHeight = Math.min(wa.height - 24, Math.max(680, Math.min(820, wa.height - 40)));
  if (state.replaySettingsWin && !state.replaySettingsWin.isDestroyed()) {
    try {
      const [cw, ch] = state.replaySettingsWin.getContentSize();
      state.replaySettingsWin.setMinimumSize(
        Math.min(760, Math.max(580, wa.width - 40)),
        Math.min(600, Math.max(480, wa.height - 40))
      );
      if (cw < winWidth - 20 || ch < winHeight - 20) {
        state.replaySettingsWin.setContentSize(Math.max(cw, winWidth), Math.max(ch, winHeight));
      }
    } catch {
      // Ignore sizing errors on teardown
    }
    scheduleRaiseAboveOverlay(state.replaySettingsWin, true);
    if (state.controllerNavActive) sendFocusToNativeWindow(state.replaySettingsWin);
    return;
  }
  const x = Math.round(wa.x + (wa.width - winWidth) / 2);
  const y = Math.round(wa.y + (wa.height - winHeight) / 2);

  const replaySettingsWin = new BrowserWindow({
    x,
    y,
    width: winWidth,
    height: winHeight,
    useContentSize: true,
    minWidth: Math.min(760, Math.max(580, wa.width - 40)),
    minHeight: Math.min(600, Math.max(480, wa.height - 40)),
    icon: getAppWindowIcon(),
    title: 'SmurfLeague — Replay Auto-Upload',
    backgroundColor: '#0E1420',
    autoHideMenuBar: true,
    alwaysOnTop: true,
    resizable: true,
    webPreferences: {
      preload: resolvePreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  state.replaySettingsWin = replaySettingsWin;

  replaySettingsWin.setAlwaysOnTop(true, 'screen-saver', 1);
  replaySettingsWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  replaySettingsWin.moveTop();
  replaySettingsWin.focus();
  replaySettingsWin.setMenuBarVisibility(false);
  if (typeof replaySettingsWin.removeMenu === 'function') replaySettingsWin.removeMenu();
  replaySettingsWin.webContents.setWindowOpenHandler(({ url }) => {
    openSafeExternalUrl(url);
    return { action: 'deny' };
  });
  replaySettingsWin.webContents.on('will-navigate', (navEvent, navUrl) => {
    if (!isAppOriginUrl(navUrl)) {
      navEvent.preventDefault();
    }
  });
  replaySettingsWin.once('ready-to-show', () => {
    scheduleRaiseAboveOverlay(replaySettingsWin, true);
  });
  replaySettingsWin.on('blur', () => {
    if (state.controllerNavActive) scheduleNavBlurCheck();
  });
  replaySettingsWin.on('closed', () => {
    state.replaySettingsWin = null;
    if (state.controllerNavActive && state.hudWin && !state.hudWin.isDestroyed()) {
      focusTopNavWindow();
      pushDesktopState();
    }
  });
  replaySettingsWin.webContents.on('did-finish-load', () => {
    scheduleRaiseAboveOverlay(replaySettingsWin, true);
    pushDesktopState();
  });
  replaySettingsWin.loadURL(getReplaySettingsUrl()).catch(() => {});
  scheduleRaiseAboveOverlay(replaySettingsWin, true);
}

function openDisplaySettingsDialog(initialTab) {
  clearStartupAutoHide();
  const safeTab = initialTab === 'appearance' ? 'appearance' : 'display';
  if (state.displaySettingsWin && !state.displaySettingsWin.isDestroyed()) {
    scheduleRaiseAboveOverlay(state.displaySettingsWin, true);
    if (safeTab === 'appearance') {
      state.displaySettingsWin.loadURL(getDisplaySettingsUrl('appearance')).catch(() => {});
    }
    if (state.controllerNavActive) sendFocusToNativeWindow(state.displaySettingsWin);
    return;
  }
  const display = getActiveDisplay();
  const wa = display.workArea;
  const winWidth = Math.min(wa.width - 24, Math.max(820, Math.min(880, wa.width - 40)));
  const winHeight = Math.min(wa.height - 24, Math.max(660, Math.min(780, wa.height - 40)));
  const x = Math.round(wa.x + (wa.width - winWidth) / 2);
  const y = Math.round(wa.y + (wa.height - winHeight) / 2);

  const displaySettingsWin = new BrowserWindow({
    x,
    y,
    width: winWidth,
    height: winHeight,
    useContentSize: true,
    minWidth: Math.min(720, Math.max(560, wa.width - 40)),
    minHeight: Math.min(540, Math.max(460, wa.height - 40)),
    icon: getAppWindowIcon(),
    title: 'SmurfLeague — Display Settings',
    backgroundColor: '#0E1420',
    autoHideMenuBar: true,
    alwaysOnTop: true,
    resizable: true,
    webPreferences: {
      preload: resolvePreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  state.displaySettingsWin = displaySettingsWin;

  displaySettingsWin.setAlwaysOnTop(true, 'screen-saver', 1);
  displaySettingsWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  displaySettingsWin.moveTop();
  displaySettingsWin.focus();
  displaySettingsWin.setMenuBarVisibility(false);
  if (typeof displaySettingsWin.removeMenu === 'function') displaySettingsWin.removeMenu();
  displaySettingsWin.webContents.setWindowOpenHandler(({ url }) => {
    openSafeExternalUrl(url);
    return { action: 'deny' };
  });
  displaySettingsWin.webContents.on('will-navigate', (navEvent, navUrl) => {
    if (!isAppOriginUrl(navUrl)) {
      navEvent.preventDefault();
    }
  });
  displaySettingsWin.once('ready-to-show', () => {
    scheduleRaiseAboveOverlay(displaySettingsWin, true);
  });
  displaySettingsWin.on('blur', () => {
    if (state.controllerNavActive) scheduleNavBlurCheck();
  });
  displaySettingsWin.on('closed', () => {
    state.displaySettingsWin = null;
    if (state.controllerNavActive && state.hudWin && !state.hudWin.isDestroyed()) {
      focusTopNavWindow();
      pushDesktopState();
    }
  });
  displaySettingsWin.webContents.on('did-finish-load', () => {
    scheduleRaiseAboveOverlay(displaySettingsWin, true);
    pushDesktopState();
  });
  displaySettingsWin.loadURL(getDisplaySettingsUrl(safeTab)).catch(() => {});
  scheduleRaiseAboveOverlay(displaySettingsWin, true);
}

function openControlsSettingsDialog() {
  clearStartupAutoHide();
  if (state.controlsSettingsWin && !state.controlsSettingsWin.isDestroyed()) {
    scheduleRaiseAboveOverlay(state.controlsSettingsWin, true);
    if (state.controllerNavActive) sendFocusToNativeWindow(state.controlsSettingsWin);
    return;
  }
  const display = getActiveDisplay();
  const wa = display.workArea;
  const winWidth = Math.min(wa.width - 24, Math.max(820, Math.min(880, wa.width - 40)));
  const winHeight = Math.min(wa.height - 24, Math.max(700, Math.min(820, wa.height - 40)));
  const x = Math.round(wa.x + (wa.width - winWidth) / 2);
  const y = Math.round(wa.y + (wa.height - winHeight) / 2);

  const controlsSettingsWin = new BrowserWindow({
    x,
    y,
    width: winWidth,
    height: winHeight,
    useContentSize: true,
    minWidth: Math.min(720, Math.max(560, wa.width - 40)),
    minHeight: Math.min(600, Math.max(480, wa.height - 40)),
    icon: getAppWindowIcon(),
    title: 'SmurfLeague — Controls & Hold Timings',
    backgroundColor: '#0E1420',
    autoHideMenuBar: true,
    alwaysOnTop: true,
    resizable: true,
    webPreferences: {
      preload: resolvePreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  state.controlsSettingsWin = controlsSettingsWin;

  controlsSettingsWin.setAlwaysOnTop(true, 'screen-saver', 1);
  controlsSettingsWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  controlsSettingsWin.moveTop();
  controlsSettingsWin.focus();
  controlsSettingsWin.setMenuBarVisibility(false);
  if (typeof controlsSettingsWin.removeMenu === 'function') controlsSettingsWin.removeMenu();
  controlsSettingsWin.webContents.setWindowOpenHandler(({ url }) => {
    openSafeExternalUrl(url);
    return { action: 'deny' };
  });
  controlsSettingsWin.webContents.on('will-navigate', (navEvent, navUrl) => {
    if (!isAppOriginUrl(navUrl)) {
      navEvent.preventDefault();
    }
  });
  controlsSettingsWin.once('ready-to-show', () => {
    scheduleRaiseAboveOverlay(controlsSettingsWin, true);
  });
  controlsSettingsWin.on('blur', () => {
    if (state.controllerNavActive) scheduleNavBlurCheck();
  });
  controlsSettingsWin.on('closed', () => {
    state.controlsSettingsWin = null;
    if (state.controllerNavActive && state.hudWin && !state.hudWin.isDestroyed()) {
      focusTopNavWindow();
      pushDesktopState();
    }
  });
  controlsSettingsWin.webContents.on('did-finish-load', () => {
    scheduleRaiseAboveOverlay(controlsSettingsWin, true);
    pushDesktopState();
  });
  controlsSettingsWin.loadURL(getControlsSettingsUrl()).catch(() => {});
  scheduleRaiseAboveOverlay(controlsSettingsWin, true);
}

function openGettingStartedDialog() {
  clearStartupAutoHide();
  if (state.gettingStartedWin && !state.gettingStartedWin.isDestroyed()) {
    scheduleRaiseAboveOverlay(state.gettingStartedWin, true);
    if (state.controllerNavActive) sendFocusToNativeWindow(state.gettingStartedWin);
    return;
  }
  const display = getActiveDisplay();
  const wa = display.workArea;
  const winWidth = Math.max(600, Math.min(720, wa.width - 40));
  const winHeight = Math.max(620, Math.min(820, wa.height - 40));
  const x = Math.round(wa.x + (wa.width - winWidth) / 2);
  const y = Math.round(wa.y + (wa.height - winHeight) / 2);

  const gettingStartedWin = new BrowserWindow({
    x,
    y,
    width: winWidth,
    height: winHeight,
    minWidth: 560,
    minHeight: 560,
    icon: getAppWindowIcon(),
    title: 'SmurfLeague — Getting Started',
    backgroundColor: '#0E1420',
    autoHideMenuBar: true,
    alwaysOnTop: true,
    resizable: true,
    webPreferences: {
      preload: resolvePreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  state.gettingStartedWin = gettingStartedWin;

  gettingStartedWin.setAlwaysOnTop(true, 'screen-saver', 1);
  gettingStartedWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  gettingStartedWin.moveTop();
  gettingStartedWin.focus();
  gettingStartedWin.setMenuBarVisibility(false);
  if (typeof gettingStartedWin.removeMenu === 'function') gettingStartedWin.removeMenu();
  gettingStartedWin.webContents.setWindowOpenHandler(({ url }) => {
    openSafeExternalUrl(url);
    return { action: 'deny' };
  });
  gettingStartedWin.webContents.on('will-navigate', (navEvent, navUrl) => {
    if (!isAppOriginUrl(navUrl)) {
      navEvent.preventDefault();
    }
  });
  gettingStartedWin.once('ready-to-show', () => {
    scheduleRaiseAboveOverlay(gettingStartedWin, true);
  });
  gettingStartedWin.on('blur', () => {
    if (state.controllerNavActive) scheduleNavBlurCheck();
  });
  gettingStartedWin.on('closed', () => {
    state.gettingStartedWin = null;
    if (state.controllerNavActive && state.hudWin && !state.hudWin.isDestroyed()) {
      focusTopNavWindow();
      pushDesktopState();
    }
  });
  gettingStartedWin.webContents.on('did-finish-load', () => {
    scheduleRaiseAboveOverlay(gettingStartedWin, true);
    pushDesktopState();
  });
  gettingStartedWin.loadURL(getGettingStartedUrl()).catch(() => {});
  scheduleRaiseAboveOverlay(gettingStartedWin, true);
}

function openWelcomeWindow() {
  if (state.welcomeWin && !state.welcomeWin.isDestroyed()) {
    const existingWin = state.welcomeWin;
    if (existingWin.isMinimized()) existingWin.restore();
    existingWin.setAlwaysOnTop(true, 'screen-saver', 1);
    if (typeof existingWin.setVisibleOnAllWorkspaces === 'function') {
      existingWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    }
    existingWin.show();
    existingWin.moveTop();
    existingWin.focus();
    sendFocusToNativeWindow(existingWin);
    return;
  }
  const display = getActiveDisplay();
  const wa = display.workArea;
  const winWidth = Math.min(760, Math.max(580, wa.width - 40));
  const winHeight = Math.min(780, Math.max(580, wa.height - 40));
  const x = Math.round(wa.x + (wa.width - winWidth) / 2);
  const y = Math.round(wa.y + (wa.height - winHeight) / 2);

  const welcomeWin = new BrowserWindow({
    x,
    y,
    width: winWidth,
    height: winHeight,
    minWidth: Math.min(580, Math.max(460, wa.width - 40)),
    minHeight: Math.min(580, Math.max(480, wa.height - 40)),
    show: false,
    alwaysOnTop: true,
    icon: getAppWindowIcon(),
    title: 'Welcome to SmurfLeague',
    backgroundColor: '#0B0F17',
    autoHideMenuBar: true,
    skipTaskbar: false,
    resizable: true,
    webPreferences: {
      preload: resolvePreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  state.welcomeWin = welcomeWin;

  welcomeWin.setAlwaysOnTop(true, 'screen-saver', 1);
  welcomeWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  let welcomeContentLoaded = false;
  let welcomeRevealed = false;
  const revealWelcomeWindow = () => {
    if (!state.welcomeWin || state.welcomeWin.isDestroyed()) return;
    if (welcomeRevealed && welcomeWin.isVisible()) {
      welcomeWin.setAlwaysOnTop(true, 'screen-saver', 1);
      welcomeWin.moveTop();
      welcomeWin.focus();
      return;
    }
    welcomeRevealed = true;
    if (welcomeWin.isMinimized()) welcomeWin.restore();
    welcomeWin.setAlwaysOnTop(true, 'screen-saver', 1);
    welcomeWin.show();
    welcomeWin.moveTop();
    welcomeWin.focus();
    sendFocusToNativeWindow(welcomeWin);
  };
  const welcomeRevealFallbackTimer = setTimeout(revealWelcomeWindow, 1200);

  welcomeWin.once('ready-to-show', () => {
    clearTimeout(welcomeRevealFallbackTimer);
    revealWelcomeWindow();
  });

  welcomeWin.setMenuBarVisibility(false);
  if (typeof welcomeWin.removeMenu === 'function') welcomeWin.removeMenu();
  welcomeWin.webContents.setWindowOpenHandler(({ url }) => {
    openSafeExternalUrl(url);
    return { action: 'deny' };
  });
  welcomeWin.webContents.on('will-navigate', (navEvent, navUrl) => {
    if (!isAppOriginUrl(navUrl)) {
      navEvent.preventDefault();
    }
  });

  let welcomeLoadRetryTimer = null;
  let lastWelcomeHttpStatus = 0;
  const clearWelcomeLoadRetry = () => {
    if (welcomeLoadRetryTimer) {
      clearTimeout(welcomeLoadRetryTimer);
      welcomeLoadRetryTimer = null;
    }
  };
  const scheduleWelcomeRetry = (delayMs = 6000) => {
    if (!welcomeLoadRetryTimer && state.welcomeWin && !state.welcomeWin.isDestroyed()) {
      welcomeLoadRetryTimer = setTimeout(() => {
        welcomeLoadRetryTimer = null;
        if (!state.welcomeWin || state.welcomeWin.isDestroyed()) return;
        state.welcomeWin.loadURL(getWelcomeUrl()).catch(() => {});
      }, delayMs);
    }
  };
  welcomeWin.webContents.on('did-fail-load', (_e, errorCode, _errDesc, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || !state.welcomeWin || state.welcomeWin.isDestroyed()) return;
    if (!validatedURL || isAppOriginUrl(validatedURL)) {
      scheduleWelcomeRetry(6000);
    }
  });
  let welcomeRateLimitRetries = 0;
  welcomeWin.webContents.on('did-navigate', (_e, url, httpResponseCode) => {
    lastWelcomeHttpStatus = typeof httpResponseCode === 'number' ? httpResponseCode : 0;
    if (isAppOriginUrl(url) && httpResponseCode === 429) {
      welcomeRateLimitRetries += 1;
      if (welcomeRateLimitRetries <= 3) {
        const backoffMs =
          Math.min(120000, 30000 * Math.pow(2, welcomeRateLimitRetries - 1)) +
          Math.floor(Math.random() * 5000);
        scheduleWelcomeRetry(backoffMs);
      } else {
        clearWelcomeLoadRetry();
      }
      return;
    }
    if (isAppOriginUrl(url) && typeof httpResponseCode === 'number' && httpResponseCode >= 500) {
      scheduleWelcomeRetry(10000 + Math.floor(Math.random() * 3000));
      return;
    }
    welcomeRateLimitRetries = 0;
    clearWelcomeLoadRetry();
  });
  welcomeWin.on('blur', () => {
    if (state.controllerNavActive) scheduleNavBlurCheck();
  });
  welcomeWin.on('closed', () => {
    clearTimeout(welcomeRevealFallbackTimer);
    clearWelcomeLoadRetry();
    state.welcomeWin = null;
    if (welcomeContentLoaded && (!state.welcomeShown || !state.welcomeDismissed)) {
      state.welcomeShown = true;
      state.welcomeDismissed = true;
      saveConfig();
    }
    if (state.controllerNavActive && state.hudWin && !state.hudWin.isDestroyed()) {
      focusTopNavWindow();
      pushDesktopState();
    }
  });
  welcomeWin.webContents.on('did-finish-load', () => {
    if (lastWelcomeHttpStatus === 429 || lastWelcomeHttpStatus >= 500) {
      return;
    }
    clearWelcomeLoadRetry();
    if (state.welcomeWin && !state.welcomeWin.isDestroyed() && isAppOriginUrl(welcomeWin.webContents.getURL())) {
      welcomeContentLoaded = true;
      revealWelcomeWindow();
    }
    pushDesktopState();
  });
  welcomeWin.loadURL(getWelcomeUrl()).catch(() => {
    scheduleWelcomeRetry(6000);
  });
}

state.hooks.openWelcomeWindow = openWelcomeWindow;

module.exports = {
  resolvePreloadPath,
  createHudWindow,
  openSmurfSettingsDialog,
  openReplaySettingsDialog,
  openDisplaySettingsDialog,
  openControlsSettingsDialog,
  openGettingStartedDialog,
  openWelcomeWindow,
};
