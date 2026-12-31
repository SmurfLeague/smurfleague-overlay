const { BrowserWindow, dialog, ipcMain, Menu } = require('electron');
const path = require('path');
const fs = require('fs');

const {
  REPLAY_REMINDER_BACK_HOLD_MS,
  PIN_OVERLAY_HOLD_MS,
  PINNED_UNPIN_HOLD_MS,
  MAX_MANUAL_REPLAY_BYTES,
  SCALE_PRESETS,
  CONTROLLER_BUTTONS,
  INSPECT_CONTROLLER_BUTTONS,
  CONTROLLER_NAV_CHORDS,
} = require('./constants');
const {
  state,
  clearStartupAutoHide,
  clearPinHoldTimer,
  clampHoldMs,
} = require('./state');
const { parseFullReplayHeaderLocal } = require('./replayHeaderParser');
const { saveConfig, pushDesktopState } = require('./configStore');
const {
  isTrustedAppSender,
  savePersistedAuthToken,
  clearDesktopAppReadToken,
  syncAccountAdminStatus,
  maskBallchasingKey,
  savePersistedBallchasingKey,
} = require('./security');
const {
  getCurrentCardScaledSize,
  underMatchTimerBounds,
  aboveScoreboardBounds,
  centerTopBounds,
  setHudPositionProgrammatic,
  applyHudSize,
  raiseWindowAboveOverlay,
  hideHudOverlay,
} = require('./windowLayout');
const {
  resolveBallchasingIdDirect,
  fetchBallchasingDirect,
} = require('./ballchasingClient');
const {
  isMatchOrLobbyActive,
  inspectTelemetryLine,
  markTelemetryDisconnected,
} = require('./taStatsRelay');
const {
  setControllerMode,
  setControllerButton,
  setControllerInspectButton,
  setControllerNavChord,
  enterControllerNavMode,
  exitControllerNavMode,
  registerToggleHotkey,
  registerControllerNavHotkey,
} = require('./xinputController');
const {
  getReplayWatchDirectories,
  pickDefaultReplayBrowseDirectory,
  getSafeReplayTarget,
  parseReplayViaFirstPartyServer,
  scanReplayFolders,
  rememberApprovedManualReplayPath,
  resolveAuthorizedManualReplayPath,
  readLocalReplaySummaryItem,
} = require('./replayWatcher');
const { showReplayReminderPopup } = require('./replayReminder');
const {
  openSmurfSettingsDialog,
  openReplaySettingsDialog,
  openDisplaySettingsDialog,
  openControlsSettingsDialog,
  openGettingStartedDialog,
  openWelcomeWindow,
} = require('./windows');
const {
  setHudScale,
  setBgOpacity,
  setSmurfThresholds,
  setShowUnrankedPlacements,
  setShowPreviousSeasonRanks,
  setUseSharedDb,
  setUseBallchasing,
  setReplayUploadConfig,
  setClickThroughMode,
  buildSettingsMenu,
  rebuildTrayMenu,
} = require('./menus');
const { checkForAppUpdate } = require('./updater');

let handlersRegistered = false;

function registerIpcHandlers() {
  if (handlersRegistered) return;
  handlersRegistered = true;

  ipcMain.on('boostline:resize-hud', (e, payload) => {
    if (!isTrustedAppSender(e)) return;
    if (payload && typeof payload.width === 'number' && typeof payload.height === 'number') {
      applyHudSize(
        payload.width,
        payload.height,
        false,
        typeof payload.extraBottomHeight === 'number' ? payload.extraBottomHeight : undefined
      );
    }
  });

  ipcMain.on('boostline:toggle-click-through', (e) => {
    if (!isTrustedAppSender(e)) return;
    setClickThroughMode(!state.clickThrough);
  });

  ipcMain.on('boostline:hide-hud', (e) => {
    if (!isTrustedAppSender(e)) return;
    state.navPrevManualPinned = false;
    if (state.controllerNavActive) {
      exitControllerNavMode(true);
    }
    state.manualPinned = false;
    hideHudOverlay();
    pushDesktopState();
  });

  ipcMain.on('boostline:enter-controller-nav', (e) => {
    if (!isTrustedAppSender(e)) return;
    enterControllerNavMode();
  });

  ipcMain.on('boostline:exit-controller-nav', (e) => {
    if (!isTrustedAppSender(e)) return;
    exitControllerNavMode(true);
  });

  ipcMain.on('boostline:set-controller-nav-hotkey', (e, nextHotkey) => {
    if (!isTrustedAppSender(e)) return;
    if (typeof nextHotkey === 'string' && nextHotkey.trim()) {
      const accel = nextHotkey.trim().replace(/^Ctrl\+/i, 'CommandOrControl+');
      registerControllerNavHotkey(accel);
    }
  });

  ipcMain.on('boostline:set-controller-nav-chord', (e, nextChord) => {
    if (!isTrustedAppSender(e)) return;
    if (typeof nextChord === 'string' && CONTROLLER_NAV_CHORDS.some((c) => c.key === nextChord)) {
      setControllerNavChord(nextChord);
    }
  });

  ipcMain.on('boostline:set-hud-prefs', (e, patch) => {
    if (!isTrustedAppSender(e)) return;
    if (!patch || typeof patch !== 'object') return;
    if (
      patch.controllerMode === 'hold' ||
      patch.controllerMode === 'toggle' ||
      patch.controllerMode === 'off'
    ) {
      setControllerMode(patch.controllerMode);
    }
    if (
      typeof patch.controllerButton === 'string' &&
      CONTROLLER_BUTTONS.some((b) => b.key === patch.controllerButton)
    ) {
      setControllerButton(patch.controllerButton);
    }
    if (typeof patch.controllerShowHoldMs === 'number') {
      state.controllerShowHoldMs = clampHoldMs(patch.controllerShowHoldMs, 0, 3000);
      saveConfig();
      pushDesktopState();
    }
    if (typeof patch.controllerPinHoldMs === 'number') {
      state.controllerPinHoldMs = clampHoldMs(patch.controllerPinHoldMs, PIN_OVERLAY_HOLD_MS, 30000);
      clearPinHoldTimer();
      saveConfig();
      pushDesktopState();
    }
    if (typeof patch.controllerUnpinHoldMs === 'number') {
      state.controllerUnpinHoldMs = clampHoldMs(patch.controllerUnpinHoldMs, PINNED_UNPIN_HOLD_MS, 5000);
      saveConfig();
      pushDesktopState();
    }
    if (
      typeof patch.controllerNavChord === 'string' &&
      CONTROLLER_NAV_CHORDS.some((c) => c.key === patch.controllerNavChord)
    ) {
      setControllerNavChord(patch.controllerNavChord);
    }
    if (typeof patch.controllerNavHoldMs === 'number') {
      state.controllerNavHoldMs = clampHoldMs(patch.controllerNavHoldMs, 500, 3000);
      saveConfig();
      pushDesktopState();
      rebuildTrayMenu();
    }
    if (
      typeof patch.controllerViewCycleButton === 'string' &&
      INSPECT_CONTROLLER_BUTTONS.some((b) => b.key === patch.controllerViewCycleButton)
    ) {
      state.controllerViewCycleButton = patch.controllerViewCycleButton;
      saveConfig();
      pushDesktopState();
      rebuildTrayMenu();
    }
    if (typeof patch.controllerViewCycleHoldMs === 'number') {
      state.controllerViewCycleHoldMs = clampHoldMs(patch.controllerViewCycleHoldMs, 0, 3000);
      saveConfig();
      pushDesktopState();
    }
    if (
      typeof patch.controllerInspectButton === 'string' &&
      INSPECT_CONTROLLER_BUTTONS.some((b) => b.key === patch.controllerInspectButton)
    ) {
      setControllerInspectButton(patch.controllerInspectButton);
    }
    if (typeof patch.controllerInspectHoldMs === 'number') {
      state.controllerInspectHoldMs = clampHoldMs(patch.controllerInspectHoldMs, 0, 3000);
      saveConfig();
      pushDesktopState();
    }
    if (
      typeof patch.controllerReplayBackButton === 'string' &&
      INSPECT_CONTROLLER_BUTTONS.some((b) => b.key === patch.controllerReplayBackButton)
    ) {
      state.controllerReplayBackButton = patch.controllerReplayBackButton;
      saveConfig();
      pushDesktopState();
    }
    if (typeof patch.controllerReplayBackHoldMs === 'number') {
      state.controllerReplayBackHoldMs = clampHoldMs(
        patch.controllerReplayBackHoldMs,
        REPLAY_REMINDER_BACK_HOLD_MS,
        3000
      );
      saveConfig();
      pushDesktopState();
    }
    if (typeof patch.controllerNavHotkey === 'string' && patch.controllerNavHotkey.trim()) {
      const accel = patch.controllerNavHotkey.trim().replace(/^Ctrl\+/i, 'CommandOrControl+');
      registerControllerNavHotkey(accel);
    }
    if (typeof patch.controllerOnlyInMatch === 'boolean') {
      state.controllerOnlyInMatch = patch.controllerOnlyInMatch;
      if (
        state.controllerOnlyInMatch &&
        !isMatchOrLobbyActive() &&
        !state.manualPinned &&
        !state.isAuthMode &&
        !state.controllerNavActive
      ) {
        hideHudOverlay();
      }
      saveConfig();
      pushDesktopState();
      rebuildTrayMenu();
    }
    if (typeof patch.toggleHotkey === 'string' && patch.toggleHotkey.trim()) {
      const accel = patch.toggleHotkey.trim().replace(/^Ctrl\+/i, 'CommandOrControl+');
      registerToggleHotkey(accel);
    }
    if (
      typeof patch.hudScale === 'number' &&
      SCALE_PRESETS.some((p) => Math.abs(p.value - patch.hudScale) < 0.01)
    ) {
      setHudScale(patch.hudScale);
    }
    if (
      patch.bgOpacity === 20 ||
      patch.bgOpacity === 40 ||
      patch.bgOpacity === 60 ||
      patch.bgOpacity === 80 ||
      patch.bgOpacity === 100
    ) {
      setBgOpacity(patch.bgOpacity);
    }
    if (typeof patch.startHidden === 'boolean') {
      state.startHidden = patch.startHidden;
      saveConfig();
      pushDesktopState();
      rebuildTrayMenu();
    }
    if (typeof patch.showUnrankedPlacements === 'boolean') {
      setShowUnrankedPlacements(patch.showUnrankedPlacements);
    }
    if (typeof patch.showPreviousSeasonRanks === 'boolean') {
      setShowPreviousSeasonRanks(patch.showPreviousSeasonRanks);
    }
    if (typeof patch.showReplaySaveReminders === 'boolean') {
      setReplayUploadConfig({ showReminders: patch.showReplaySaveReminders });
    }
    if (typeof patch.useSharedDb === 'boolean') {
      setUseSharedDb(patch.useSharedDb);
    }
    if (typeof patch.useBallchasing === 'boolean') {
      setUseBallchasing(patch.useBallchasing);
    }
    if (typeof patch.clickThrough === 'boolean') {
      setClickThroughMode(patch.clickThrough);
    }
    if (
      patch.positionPreset === 'underTimer' ||
      patch.positionPreset === 'scoreboard' ||
      patch.positionPreset === 'centerTop' ||
      patch.positionPreset === 'topLeft'
    ) {
      if (patch.positionPreset === 'underTimer') {
        state.positionMode = 'underTimer';
        state.hasSavedPosition = false;
        if (state.hudWin && !state.hudWin.isDestroyed() && !state.isAuthMode) {
          applyHudSize(state.baseSize.width, state.baseSize.height, true);
        } else {
          const card = getCurrentCardScaledSize('underTimer');
          const pos = underMatchTimerBounds(card.width, card.height);
          state.hudBounds.x = pos.x;
          state.hudBounds.y = pos.y;
        }
      } else if (patch.positionPreset === 'scoreboard') {
        state.positionMode = 'scoreboard';
        state.hasSavedPosition = false;
        if (state.hudWin && !state.hudWin.isDestroyed() && !state.isAuthMode) {
          applyHudSize(state.baseSize.width, state.baseSize.height, true);
        } else {
          const card = getCurrentCardScaledSize('scoreboard');
          const pos = aboveScoreboardBounds(card.width, card.height);
          state.hudBounds.x = pos.x;
          state.hudBounds.y = pos.y;
        }
      } else if (patch.positionPreset === 'centerTop') {
        state.positionMode = 'centerTop';
        state.hasSavedPosition = false;
        if (state.hudWin && !state.hudWin.isDestroyed() && !state.isAuthMode) {
          applyHudSize(state.baseSize.width, state.baseSize.height, true);
        } else {
          const card = getCurrentCardScaledSize('centerTop');
          const pos = centerTopBounds(card.width, card.height);
          state.hudBounds.x = pos.x;
          state.hudBounds.y = pos.y;
        }
      } else {
        state.positionMode = 'custom';
        state.hasSavedPosition = true;
        state.hudBounds.x = 16;
        state.hudBounds.y = 16;
        if (state.hudWin && !state.hudWin.isDestroyed() && !state.isAuthMode) {
          setHudPositionProgrammatic(16, 16);
        }
      }
      saveConfig();
      pushDesktopState();
      rebuildTrayMenu();
    }
  });

  ipcMain.on('boostline:open-settings-menu', (e, pos) => {
    if (!isTrustedAppSender(e)) return;
    const hudWin = state.hudWin;
    if (!hudWin || hudWin.isDestroyed()) return;
    clearStartupAutoHide();
    const menu = buildSettingsMenu();
    const opts = { window: hudWin };
    if (pos && typeof pos.x === 'number' && typeof pos.y === 'number') {
      opts.x = Math.max(0, Math.round(pos.x * state.appliedHudScale));
      opts.y = Math.max(0, Math.round(pos.y * state.appliedHudScale));
    }
    menu.popup(opts);
  });

  ipcMain.on('boostline:open-smurf-settings-dialog', (e) => {
    if (!isTrustedAppSender(e)) return;
    openSmurfSettingsDialog();
  });

  ipcMain.on('boostline:request-reset-smurf-counter', (e) => {
    if (!isTrustedAppSender(e)) return;
    if (state.hudWin && !state.hudWin.isDestroyed()) {
      state.hudWin.webContents.send('boostline:reset-smurf-counter');
    }
  });

  ipcMain.on('boostline:open-replay-settings-dialog', (e) => {
    if (!isTrustedAppSender(e)) return;
    openReplaySettingsDialog();
  });

  ipcMain.on('boostline:open-display-settings-dialog', (e, tab) => {
    if (!isTrustedAppSender(e)) return;
    openDisplaySettingsDialog(typeof tab === 'string' ? tab : 'display');
  });

  ipcMain.on('boostline:open-controls-settings-dialog', (e) => {
    if (!isTrustedAppSender(e)) return;
    openControlsSettingsDialog();
  });

  ipcMain.on('boostline:open-getting-started-dialog', (e) => {
    if (!isTrustedAppSender(e)) return;
    openGettingStartedDialog();
  });

  ipcMain.on('boostline:view-history-snapshot', (e, snapshotId) => {
    if (!isTrustedAppSender(e)) return;
    if (typeof snapshotId !== 'string' || !snapshotId.trim()) return;
    const hudWin = state.hudWin;
    if (hudWin && !hudWin.isDestroyed()) {
      if (hudWin.isMinimized()) hudWin.restore();
      hudWin.show();
      hudWin.webContents.send('boostline:view-history-snapshot', snapshotId);
    }
  });

  ipcMain.on('boostline:set-smurf-thresholds', (e, payload) => {
    if (!isTrustedAppSender(e)) return;
    setSmurfThresholds(payload);
  });

  ipcMain.on('boostline:set-use-shared-db', (e, enabled) => {
    if (!isTrustedAppSender(e)) return;
    setUseSharedDb(enabled);
  });

  ipcMain.on('boostline:set-use-ballchasing', (e, enabled) => {
    if (!isTrustedAppSender(e)) return;
    setUseBallchasing(enabled);
  });

  ipcMain.on('boostline:show-replay-reminder', (e, payload) => {
    if (!isTrustedAppSender(e)) return;
    showReplayReminderPopup(payload);
  });

  ipcMain.on('boostline:set-show-unranked-placements', (e, enabled) => {
    if (!isTrustedAppSender(e)) return;
    setShowUnrankedPlacements(enabled);
  });

  ipcMain.on('boostline:set-show-previous-season-ranks', (e, enabled) => {
    if (!isTrustedAppSender(e)) return;
    setShowPreviousSeasonRanks(enabled);
  });

  ipcMain.on('boostline:set-controller-inspect-button', (e, btn) => {
    if (!isTrustedAppSender(e)) return;
    if (typeof btn === 'string') {
      setControllerInspectButton(btn);
    }
  });

  ipcMain.on('boostline:set-local-player-config', (e, payload) => {
    if (!isTrustedAppSender(e)) return;
    if (!payload || typeof payload !== 'object') return;
    const nextKeys = Array.isArray(payload.localPlayerKeys)
      ? payload.localPlayerKeys
          .filter((s) => typeof s === 'string' && s.trim().length > 0)
          .map((s) => s.trim().toLowerCase())
          .slice(0, 8)
      : [];
    const nextName =
      typeof payload.localPlayerName === 'string' ? payload.localPlayerName.trim().slice(0, 64) : '';
    const keysChanged =
      nextKeys.length !== state.localPlayerKeys.length ||
      nextKeys.some((k, idx) => state.localPlayerKeys[idx] !== k);
    const nameChanged = nextName !== state.localPlayerName;
    if (!keysChanged && !nameChanged) return;
    state.localPlayerKeys = nextKeys;
    state.localPlayerName = nextName;
    saveConfig();
  });

  ipcMain.on('boostline:open-smurf-menu', (e, payload) => {
    if (!isTrustedAppSender(e)) return;
    const hudWin = state.hudWin;
    if (!hudWin || hudWin.isDestroyed()) return;
    clearStartupAutoHide();
    const players = Array.isArray(payload?.players) ? payload.players : [];
    const count = typeof payload?.count === 'number' ? payload.count : 0;
    const excludedName = payload?.localPlayerName ? String(payload.localPlayerName) : 'Auto-detect';
    const template = [{ label: 'Excluded (You): ' + excludedName, enabled: false }];
    if (players.length > 0) {
      template.push({ type: 'separator' });
      const submenu = players.map((p) => ({
        label: String(p.name || 'Player'),
        type: 'radio',
        checked: Boolean(p.isMe),
        click: () => {
          if (state.hudWin && !state.hudWin.isDestroyed()) {
            state.hudWin.webContents.send('boostline:set-local-player', String(p.id || ''));
          }
        },
      }));
      if (payload?.localPlayerName || players.some((p) => p.isMe)) {
        submenu.push({ type: 'separator' });
        submenu.push({
          label: 'Auto-detect (Clear Selection)',
          click: () => {
            if (state.hudWin && !state.hudWin.isDestroyed()) {
              state.hudWin.webContents.send('boostline:clear-local-player');
            }
          },
        });
      }
      template.push({
        label: 'Exclude My Account',
        submenu,
      });
    }
    template.push({ type: 'separator' });
    template.push({
      label: 'Reset Smurf Counter (' + count + ')',
      click: () => {
        if (state.hudWin && !state.hudWin.isDestroyed()) {
          state.hudWin.webContents.send('boostline:reset-smurf-counter');
        }
      },
    });
    const menu = Menu.buildFromTemplate(template);
    const opts = { window: hudWin };
    if (typeof payload?.x === 'number' && typeof payload?.y === 'number') {
      opts.x = Math.max(0, Math.round(payload.x * state.appliedHudScale));
      opts.y = Math.max(0, Math.round(payload.y * state.appliedHudScale));
    }
    menu.popup(opts);
  });

  ipcMain.on('boostline:get-initial-state', (e) => {
    if (!isTrustedAppSender(e)) {
      e.returnValue = {};
      return;
    }
    e.returnValue = {
      useSharedDb: state.useSharedDb,
      useBallchasing: state.useBallchasing,
      hasBallchasingApiKey: Boolean(state.ballchasingApiKey),
      taStatsIniStatus: state.taStatsIniStatus,
      taStatsNeedsRlRestart: state.taStatsNeedsRlRestart,
      betaInviteCode: state.betaInviteCode,
      matchPhase: state.matchPhase,
    };
  });

  ipcMain.on('boostline:request-state', (e) => {
    if (!isTrustedAppSender(e)) return;
    pushDesktopState();
  });

  ipcMain.on('boostline:telemetry-packet', (e, rawJson) => {
    if (!isTrustedAppSender(e)) return;
    if (typeof rawJson === 'string' && rawJson.length > 0) {
      inspectTelemetryLine(rawJson, 'ws');
    }
  });

  ipcMain.on('boostline:telemetry-closed', (e) => {
    if (!isTrustedAppSender(e)) return;
    markTelemetryDisconnected('ws');
  });

  ipcMain.on('boostline:dismiss-welcome', (e) => {
    if (!isTrustedAppSender(e)) return;
    if (!state.welcomeShown || !state.welcomeDismissed) {
      state.welcomeShown = true;
      state.welcomeDismissed = true;
      saveConfig();
    }
    if (state.welcomeWin && !state.welcomeWin.isDestroyed()) {
      state.welcomeWin.setAlwaysOnTop(false);
    }
  });

  ipcMain.on('boostline:open-sign-in', (e) => {
    if (!isTrustedAppSender(e)) return;
    openWelcomeWindow();
  });

  ipcMain.on('boostline:set-auth-token', (e, token) => {
    if (!isTrustedAppSender(e)) return;
    if (typeof token === 'string' && token.trim().length >= 16 && token.trim().length <= 256) {
      state.accountAuthToken = token.trim();
      clearDesktopAppReadToken();
      savePersistedAuthToken(state.accountAuthToken);
      state.missingKeyNotifiedFiles.clear();
      if (!state.welcomeShown || !state.welcomeDismissed) {
        state.welcomeShown = true;
        state.welcomeDismissed = true;
        saveConfig();
      }
      if (state.replayAutoUploadMode !== 'off') {
        void scanReplayFolders(true);
      }
      void syncAccountAdminStatus();
    } else {
      state.accountAuthToken = null;
      state.accountIsAdmin = false;
      clearDesktopAppReadToken();
      savePersistedAuthToken(null);
    }
    pushDesktopState();
    rebuildTrayMenu();
    if (state.hudWin && !state.hudWin.isDestroyed()) {
      state.hudWin.webContents.send('boostline:auth-changed');
    }
  });

  ipcMain.handle('boostline:set-ballchasing-key', (e, apiKey) => {
    if (!isTrustedAppSender(e)) {
      return { ok: false, error: 'Unauthorized IPC sender.' };
    }
    const res = savePersistedBallchasingKey(apiKey);
    pushDesktopState();
    rebuildTrayMenu();
    if (state.ballchasingApiKey && state.replayAutoUploadMode !== 'off') {
      void scanReplayFolders(true);
    }
    return {
      ok: res.ok,
      hasBallchasingApiKey: Boolean(state.ballchasingApiKey),
      ballchasingKeyHint: maskBallchasingKey(state.ballchasingApiKey),
      encrypted: Boolean(res.encrypted),
      error: res.error,
    };
  });

  ipcMain.handle('boostline:set-replay-upload-config', (e, cfg) => {
    if (!isTrustedAppSender(e)) {
      return { ok: false };
    }
    setReplayUploadConfig(cfg);
    return {
      ok: true,
      replayAutoUploadMode: state.replayAutoUploadMode,
      replayTriggerPrefix: state.replayTriggerPrefix,
      replayVisibility: state.replayVisibility,
      showReplaySaveReminders: state.showReplaySaveReminders,
    };
  });

  ipcMain.handle('boostline:scan-replays-now', async (e) => {
    if (!isTrustedAppSender(e)) return { ok: false };
    return scanReplayFolders(true);
  });

  ipcMain.handle('boostline:list-local-replays', async (e, payload) => {
    if (!isTrustedAppSender(e)) return { ok: false, files: [], watchDirs: [] };
    const limitRaw = payload && typeof payload.limit === 'number' ? payload.limit : 30;
    const limit = Math.max(1, Math.min(40, Math.round(limitRaw)));
    const watchDirs = getReplayWatchDirectories();
    const candidates = [];
    for (const dir of watchDirs) {
      let entries = [];
      try {
        entries = fs.readdirSync(dir);
      } catch {
        continue;
      }
      const folderLabel = path.basename(dir);
      for (const entry of entries) {
        if (!entry.toLowerCase().endsWith('.replay')) continue;
        const target = getSafeReplayTarget(dir, entry);
        if (!target || target.stat.size > MAX_MANUAL_REPLAY_BYTES) continue;
        candidates.push({ realPath: target.targetPath, stat: target.stat, folderLabel });
      }
    }
    candidates.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
    const files = [];
    const seenPaths = new Set();
    for (const c of candidates) {
      const key = c.realPath.toLowerCase();
      if (seenPaths.has(key)) continue;
      seenPaths.add(key);
      const item = readLocalReplaySummaryItem(c.realPath, c.stat, c.folderLabel);
      if (item) files.push(item);
      if (files.length >= limit) break;
    }
    const preferredDir = pickDefaultReplayBrowseDirectory(watchDirs);
    const orderedWatchDirs = preferredDir
      ? [preferredDir, ...watchDirs.filter((d) => d !== preferredDir)]
      : watchDirs;
    return { ok: true, files, watchDirs: orderedWatchDirs };
  });

  ipcMain.handle('boostline:pick-local-replays', async (e, payload) => {
    if (!isTrustedAppSender(e)) return { ok: false, canceled: true, files: [] };
    const maxRaw = payload && typeof payload.maxFiles === 'number' ? payload.maxFiles : 10;
    const maxFiles = Math.max(1, Math.min(30, Math.round(maxRaw)));
    const watchDirs = getReplayWatchDirectories();
    const defaultPath = pickDefaultReplayBrowseDirectory(watchDirs);

    const hudWin = state.hudWin;
    const senderWin = BrowserWindow.fromWebContents(e.sender);
    const parentWin =
      senderWin && !senderWin.isDestroyed()
        ? senderWin
        : hudWin && !hudWin.isDestroyed()
          ? hudWin
          : null;
    const pausedTopMostWins = [];
    for (const w of [
      state.hudWin,
      state.smurfSettingsWin,
      state.replaySettingsWin,
      state.displaySettingsWin,
      state.controlsSettingsWin,
      state.gettingStartedWin,
      state.welcomeWin,
    ]) {
      if (w && !w.isDestroyed() && w.isAlwaysOnTop()) {
        pausedTopMostWins.push(w);
      }
    }
    try {
      if (hudWin && !hudWin.isDestroyed()) {
        hudWin.setIgnoreMouseEvents(false);
      }
      for (const w of pausedTopMostWins) {
        w.setAlwaysOnTop(false);
      }
      const res = await dialog.showOpenDialog(parentWin || undefined, {
        title: 'Select Rocket League .replay files (max ' + maxFiles + ')',
        defaultPath,
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Rocket League Replays', extensions: ['replay'] }],
      });
      if (res.canceled || !Array.isArray(res.filePaths) || res.filePaths.length === 0) {
        return { ok: true, canceled: true, files: [], skippedCount: 0 };
      }
      const files = [];
      let skippedCount = 0;
      for (const rawFilePath of res.filePaths) {
        try {
          const resolved = path.resolve(rawFilePath);
          if (!resolved.toLowerCase().endsWith('.replay')) {
            skippedCount += 1;
            continue;
          }
          const lst = fs.lstatSync(resolved);
          if (
            lst.isSymbolicLink() ||
            !lst.isFile() ||
            lst.size < 4096 ||
            lst.size > MAX_MANUAL_REPLAY_BYTES
          ) {
            skippedCount += 1;
            continue;
          }
          const realPath = fs.realpathSync(resolved);
          rememberApprovedManualReplayPath(realPath);
          const item = readLocalReplaySummaryItem(realPath, lst, path.basename(path.dirname(realPath)));
          if (item) {
            files.push(item);
          } else {
            skippedCount += 1;
          }
        } catch {
          skippedCount += 1;
        }
      }
      return {
        ok: true,
        canceled: false,
        files: files.slice(0, maxFiles),
        truncatedCount: Math.max(0, files.length - maxFiles),
        skippedCount,
      };
    } finally {
      if (state.hudWin && !state.hudWin.isDestroyed() && pausedTopMostWins.includes(state.hudWin)) {
        try {
          state.hudWin.setAlwaysOnTop(true, 'screen-saver', 0);
        } catch {
          state.hudWin.setAlwaysOnTop(true);
        }
      }
      for (const w of [
        state.smurfSettingsWin,
        state.replaySettingsWin,
        state.displaySettingsWin,
        state.controlsSettingsWin,
        state.gettingStartedWin,
        state.welcomeWin,
      ]) {
        if (w && !w.isDestroyed() && pausedTopMostWins.includes(w)) {
          raiseWindowAboveOverlay(w, false);
        }
      }
      if (parentWin && !parentWin.isDestroyed()) {
        parentWin.focus();
      }
    }
  });

  ipcMain.handle('boostline:upload-local-replay', async (e, payload) => {
    if (!isTrustedAppSender(e)) {
      return { ok: false, error: 'Unauthorized IPC caller.' };
    }
    const rawPath = payload && typeof payload.filePath === 'string' ? payload.filePath : '';
    const includeInTracking = Boolean(payload && payload.includeInTracking === true);
    const authorized = resolveAuthorizedManualReplayPath(rawPath);
    if (!authorized) {
      return {
        ok: false,
        error: 'Replay file is missing, exceeds 8 MB, or is not an authorized .replay file.',
      };
    }
    let fileBuffer;
    try {
      fileBuffer = fs.readFileSync(authorized.realPath);
    } catch {
      return { ok: false, error: 'Could not read local .replay file.' };
    }
    const fileName = path.basename(authorized.realPath);
    const localParsed = parseFullReplayHeaderLocal(
      fileBuffer.subarray(0, Math.min(fileBuffer.length, 524288))
    );
    const resp = await parseReplayViaFirstPartyServer(
      fileBuffer,
      fileName,
      localParsed && localParsed.localPlayerRlId ? localParsed.localPlayerRlId : null,
      { includeInTracking }
    );
    if (!resp.ok || !resp.json || !resp.json.ok || !resp.json.parsed) {
      return {
        ok: false,
        status: resp.status,
        code: resp.json && resp.json.code ? resp.json.code : undefined,
        retryAfterMs:
          resp.json && typeof resp.json.retryAfterMs === 'number' ? resp.json.retryAfterMs : undefined,
        error:
          (resp.json && resp.json.error) ||
          (resp.status === 401
            ? 'Sign in to SmurfLeague to analyze local replays.'
            : 'Replay parse failed (HTTP ' + resp.status + ').'),
      };
    }
    return {
      ok: true,
      alreadyParsed: Boolean(resp.json.alreadyParsed),
      duplicateMatch: Boolean(resp.json.duplicateMatch),
      trackedInMetrics: resp.json.trackedInMetrics !== false,
      savedPlayersCount: Number(resp.json.savedPlayersCount || 0),
      parseTimeMs: Number(resp.json.parseTimeMs || 0),
      quota: resp.json.quota || undefined,
      parsed: {
        ...resp.json.parsed,
        ...(!resp.json.parsed.recorderName && localParsed && localParsed.recorderName
          ? { recorderName: localParsed.recorderName }
          : {}),
        ...(localParsed && localParsed.localPlayerRlId
          ? { localPlayerRlId: localParsed.localPlayerRlId }
          : {}),
        manualUpload: true,
        excludeFromTracking: !includeInTracking,
      },
    };
  });

  ipcMain.handle('boostline:fetch-ballchasing', async (e, payload) => {
    if (!isTrustedAppSender(e)) return { found: false };
    return fetchBallchasingDirect(payload?.name, payload?.platform, payload?.platformId);
  });

  ipcMain.handle('boostline:resolve-ballchasing-id', async (e, payload) => {
    if (!isTrustedAppSender(e)) return { found: false };
    return resolveBallchasingIdDirect(payload?.platform, payload?.platformId);
  });

  ipcMain.handle('boostline:check-for-updates', async (e) => {
    if (!isTrustedAppSender(e)) return { ok: false, status: 'error' };
    return checkForAppUpdate(true);
  });
}

module.exports = {
  registerIpcHandlers,
};
