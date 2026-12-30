const { app, globalShortcut, Tray } = require('electron');
const path = require('path');

if (process.platform === 'win32' && !process.windowsStore) {
  app.setAppUserModelId('app.smurfleague.hud');
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
  process.exit(0);
}

const { state, clearStartupAutoHide } = require('./src/state');
const { applyDeepLinkArgs, getWelcomeUrl } = require('./src/configStore');
const {
  loadPersistedAuthToken,
  syncAccountAdminStatus,
  loadPersistedBallchasingKey,
} = require('./src/security');
const {
  showHudOverlay,
  toggleHudVisibility,
} = require('./src/windowLayout');
const {
  ensureTaStatsIniConfigured,
  startMatchStaleMonitor,
  startBuiltInTaStatsRelay,
} = require('./src/taStatsRelay');
const {
  startXInputWatcher,
  stopXInputWatcher,
  registerToggleHotkey,
  registerControllerNavHotkey,
} = require('./src/xinputController');
const {
  startReplayWatcher,
  stopReplayWatcher,
} = require('./src/replayWatcher');
const {
  writePidFiles,
  removePidFiles,
} = require('./src/updater');
const { createHudWindow, openWelcomeWindow } = require('./src/windows');
const {
  createTrayIcon,
  setClickThroughMode,
} = require('./src/menus');
const { registerIpcHandlers } = require('./src/ipcHandlers');

function registerProtocolClient() {
  if (process.windowsStore) return;
  try {
    if (process.defaultApp) {
      if (process.argv.length >= 2) {
        app.setAsDefaultProtocolClient('smurfleague', process.execPath, [
          path.resolve(process.argv[1]),
        ]);
      }
    } else {
      app.setAsDefaultProtocolClient('smurfleague');
    }
  } catch {
    // Non-fatal if OS rejects protocol registration
  }
}

function handleIncomingDeepLinkArgs(argv) {
  const applied = applyDeepLinkArgs(argv);
  if (applied.inviteCode && !state.accountAuthToken) {
    if (state.welcomeWin && !state.welcomeWin.isDestroyed()) {
      state.welcomeWin.loadURL(getWelcomeUrl()).catch(() => {});
    }
    openWelcomeWindow();
  }
}

registerProtocolClient();
registerIpcHandlers();

app.on('second-instance', (_event, commandLine) => {
  handleIncomingDeepLinkArgs(commandLine);
  if (state.hudWin && !state.hudWin.isDestroyed()) {
    state.manualPinned = true;
    showHudOverlay(false);
  }
});

app.on('open-url', (event, rawUrl) => {
  event.preventDefault();
  handleIncomingDeepLinkArgs([rawUrl]);
});

app.whenReady().then(async () => {
  writePidFiles();
  await loadPersistedAuthToken();
  await syncAccountAdminStatus();
  loadPersistedBallchasingKey();
  ensureTaStatsIniConfigured();
  state.relayCleanup = startBuiltInTaStatsRelay();
  startMatchStaleMonitor();
  createHudWindow();
  handleIncomingDeepLinkArgs(process.argv);
  startReplayWatcher();
  startXInputWatcher();

  state.tray = new Tray(createTrayIcon());
  state.tray.on('click', () => toggleHudVisibility());

  globalShortcut.register('CommandOrControl+Shift+B', () => {
    setClickThroughMode(!state.clickThrough);
  });

  registerToggleHotkey(state.toggleHotkey);
  registerControllerNavHotkey(state.controllerNavHotkey);
});

app.on('will-quit', () => {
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
});

app.on('window-all-closed', () => {
  app.quit();
});
