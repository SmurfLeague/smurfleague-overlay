const { contextBridge, ipcRenderer } = require('electron');

const DESKTOP_VERSION = process.env.SMURFLEAGUE_VERSION || '1.6.63';
const EXPECTED_APP_ORIGIN = (process.env.SMURFLEAGUE_ORIGIN || 'https://smurf-league.com').replace(/\/+$/, '');

const isTrustedAppOrigin = (() => {
  try {
    const currentOrigin = window.location.origin;
    if (!currentOrigin || currentOrigin === 'null') return false;
    if (currentOrigin === EXPECTED_APP_ORIGIN) return true;
    if (
      EXPECTED_APP_ORIGIN.startsWith('http://localhost:') ||
      EXPECTED_APP_ORIGIN.startsWith('http://127.0.0.1:')
    ) {
      return (
        currentOrigin.startsWith('http://localhost:') ||
        currentOrigin.startsWith('http://127.0.0.1:')
      );
    }
    return false;
  } catch {
    return false;
  }
})();

if (isTrustedAppOrigin) {
  let initialDesktopState = {};
  try {
    initialDesktopState = ipcRenderer.sendSync('boostline:get-initial-state') || {};
  } catch {
    initialDesktopState = {};
  }

  let desktopUseSharedDb = initialDesktopState.useSharedDb !== false;
  let desktopUseBallchasing = initialDesktopState.useBallchasing !== false;
  let desktopHasBcKey = Boolean(initialDesktopState.hasBallchasingApiKey);
  let desktopTaStatsNeedsRlRestart = Boolean(initialDesktopState.taStatsNeedsRlRestart);
  let desktopTaStatsIniStatus =
    typeof initialDesktopState.taStatsIniStatus === 'string'
      ? initialDesktopState.taStatsIniStatus
      : 'unknown';
  let desktopBetaInviteCode =
    typeof initialDesktopState.betaInviteCode === 'string'
      ? initialDesktopState.betaInviteCode
      : '';
  let desktopMatchPhase =
    typeof initialDesktopState.matchPhase === 'string'
      ? initialDesktopState.matchPhase
      : 'idle';

  ipcRenderer.on('boostline:desktop-state', (_event, state) => {
    if (!state || typeof state !== 'object') return;
    if (typeof state.useSharedDb === 'boolean') desktopUseSharedDb = state.useSharedDb;
    if (typeof state.useBallchasing === 'boolean') desktopUseBallchasing = state.useBallchasing;
    if (typeof state.hasBallchasingApiKey === 'boolean') desktopHasBcKey = state.hasBallchasingApiKey;
    if (typeof state.taStatsNeedsRlRestart === 'boolean') {
      desktopTaStatsNeedsRlRestart = state.taStatsNeedsRlRestart;
    }
    if (typeof state.taStatsIniStatus === 'string') desktopTaStatsIniStatus = state.taStatsIniStatus;
    if (typeof state.betaInviteCode === 'string') desktopBetaInviteCode = state.betaInviteCode;
    if (typeof state.matchPhase === 'string') desktopMatchPhase = state.matchPhase;
  });

  contextBridge.exposeInMainWorld('boostlineDesktop', {
    isDesktop: true,
    version: DESKTOP_VERSION,
    useSharedDb: desktopUseSharedDb,
    useBallchasing: desktopUseBallchasing,
    showUnrankedPlacements: false,
    showPreviousSeasonRanks: true,
    hasBallchasingApiKey: desktopHasBcKey,
    taStatsNeedsRlRestart: desktopTaStatsNeedsRlRestart,
    taStatsIniStatus: desktopTaStatsIniStatus,
    ballchasingKeyHint: null,
    replayAutoUploadMode: 'tagged_keep',
    replayTriggerPrefix: '*',
    replayVisibility: 'public',
    showReplaySaveReminders: true,
    replayWatchDirs: [],
    lastReplayUpload: null,
    toggleHotkey: 'F9',
    controllerNavHotkey: 'F10',
    controllerNavChord: 'SCOREBOARD_L3',
    controllerNavHoldMs: 500,
    controllerNavActive: false,
    manualPinned: false,
    get matchPhase() {
      return desktopMatchPhase;
    },
    controllerFamily: 'xbox',
    triggerHint: 'Hold RB',
    controllerShowHoldMs: 0,
    controllerPinHoldMs: 10000,
    controllerUnpinHoldMs: 5000,
    controllerInspectButton: 'OFF',
    controllerInspectHoldMs: 0,
    controllerViewCycleButton: 'R3',
    controllerViewCycleHoldMs: 0,
    controllerReplayBackButton: 'BACK',
    controllerReplayBackHoldMs: 450,
    bgOpacity: 40,
    smurfThresholds: {
      detectionMode: 'balanced',
      lowWinsPreset: 'standard',
      lowWinsMultiplier: 1.0,
      lowWinsIncludeGold: true,
      lowWinsSingleMinTier: 10,
      derankRanks: 2,
      seasonLookback: 2,
      duelDropBuffer: true,
      riseRanks: 2,
      riseLookback: 1,
      streakLength: 10,
      lossStreakPolicy: 'corroborated',
      goalShotMode: 'corroborating',
      goalShotMinPct: 45,
      goalShotMaxWins: 500,
      goalShotMinShots: 50,
      duelAboveTeamRanks: 1,
      goalsPerWinMode: 'corroborating',
      goalsPerWinMin: 4.5,
      goalsPerWinMinWins: 100,
      lowAssistMode: 'corroborating',
      lowAssistMaxPct: 5,
      lowAssistMinGoalPct: 60,
      lowAssistMinSavePct: 18,
      casualDisparityMode: 'standalone',
      casualDisparityMinCasualMmr: 1000,
      casualDisparityMinGap: 650,
      mvpWinMode: 'standalone',
      mvpWinMinPct: 75,
      mvpWinMinWins: 50,
      altDuoMode: 'standalone',
      altDuoMaxWins: 350,
      partyDisparityRanks: 2,
      partyDisparityMaxWins: 750,
      customRuleGroups: [],
      customRulesOnly: false,
    },
    toggleClickThrough: () => ipcRenderer.send('boostline:toggle-click-through'),
    hideHud: () => ipcRenderer.send('boostline:hide-hud'),
    enterControllerNav: () => ipcRenderer.send('boostline:enter-controller-nav'),
    exitControllerNav: () => ipcRenderer.send('boostline:exit-controller-nav'),
    setControllerNavHotkey: (hotkey) => ipcRenderer.send('boostline:set-controller-nav-hotkey', hotkey),
    setControllerNavChord: (chord) => ipcRenderer.send('boostline:set-controller-nav-chord', chord),
    setHudPrefs: (patch) =>
      ipcRenderer.send('boostline:set-hud-prefs', patch && typeof patch === 'object' ? patch : {}),
    openSettingsMenu: (x, y) => ipcRenderer.send('boostline:open-settings-menu', { x, y }),
    openSmurfSettingsDialog: () => ipcRenderer.send('boostline:open-smurf-settings-dialog'),
    requestResetSmurfCounter: () => ipcRenderer.send('boostline:request-reset-smurf-counter'),
    openReplaySettingsDialog: () => ipcRenderer.send('boostline:open-replay-settings-dialog'),
    openDisplaySettingsDialog: (tab) =>
      ipcRenderer.send('boostline:open-display-settings-dialog', typeof tab === 'string' ? tab : 'display'),
    openControlsSettingsDialog: () => ipcRenderer.send('boostline:open-controls-settings-dialog'),
    openGettingStartedDialog: () => ipcRenderer.send('boostline:open-getting-started-dialog'),
    viewHistorySnapshot: (snapshotId) => {
      if (typeof snapshotId === 'string' && snapshotId.length > 0) {
        ipcRenderer.send('boostline:view-history-snapshot', snapshotId);
      }
    },
    setUseSharedDb: (enabled) => {
      desktopUseSharedDb = Boolean(enabled);
      ipcRenderer.send('boostline:set-use-shared-db', desktopUseSharedDb);
    },
    setUseBallchasing: (enabled) => {
      desktopUseBallchasing = Boolean(enabled);
      ipcRenderer.send('boostline:set-use-ballchasing', desktopUseBallchasing);
    },
    setShowUnrankedPlacements: (enabled) => {
      ipcRenderer.send('boostline:set-show-unranked-placements', Boolean(enabled));
    },
    setShowPreviousSeasonRanks: (enabled) => {
      ipcRenderer.send('boostline:set-show-previous-season-ranks', Boolean(enabled));
    },
    hasBallchasingKey: () => desktopHasBcKey,
    getBetaInviteCode: () => desktopBetaInviteCode,
    setBallchasingApiKey: (apiKey) =>
      ipcRenderer.invoke(
        'boostline:set-ballchasing-key',
        typeof apiKey === 'string' && apiKey.trim().length > 0 ? apiKey.trim() : null
      ),
    setReplayUploadConfig: (cfg) =>
      ipcRenderer.invoke('boostline:set-replay-upload-config', cfg && typeof cfg === 'object' ? cfg : {}),
    scanReplaysNow: () => ipcRenderer.invoke('boostline:scan-replays-now'),
    listLocalReplays: (limit) =>
      ipcRenderer.invoke('boostline:list-local-replays', { limit: typeof limit === 'number' ? limit : 30 }),
    pickLocalReplays: (maxFiles) =>
      ipcRenderer.invoke('boostline:pick-local-replays', {
        maxFiles: typeof maxFiles === 'number' ? maxFiles : 10,
      }),
    uploadLocalReplayFile: (payload) =>
      ipcRenderer.invoke(
        'boostline:upload-local-replay',
        payload && typeof payload === 'object' ? payload : {}
      ),
    fetchBallchasingPlayer: (payload) =>
      ipcRenderer.invoke('boostline:fetch-ballchasing', payload && typeof payload === 'object' ? payload : {}),
    resolveBallchasingId: (payload) =>
      ipcRenderer.invoke('boostline:resolve-ballchasing-id', payload && typeof payload === 'object' ? payload : {}),
    setControllerInspectButton: (button) => ipcRenderer.send('boostline:set-controller-inspect-button', button),
    setSmurfThresholds: (thresholds) => ipcRenderer.send('boostline:set-smurf-thresholds', thresholds),
    setLocalPlayerConfig: (payload) => ipcRenderer.send('boostline:set-local-player-config', payload),
    openSmurfMenu: (payload) => ipcRenderer.send('boostline:open-smurf-menu', payload),
    showReplayReminderPopup: (payload) =>
      ipcRenderer.send(
        'boostline:show-replay-reminder',
        payload && typeof payload === 'object' ? payload : {}
      ),
    reportTelemetryPacket: (rawJson) => {
      if (typeof rawJson === 'string' && rawJson.length > 0) {
        ipcRenderer.send('boostline:telemetry-packet', rawJson);
      }
    },
    reportSocketClosed: () => ipcRenderer.send('boostline:telemetry-closed'),
    setAuthToken: (token) =>
      ipcRenderer.send(
        'boostline:set-auth-token',
        typeof token === 'string' && token.trim().length > 0 ? token.trim() : null
      ),
    openSignIn: () => ipcRenderer.send('boostline:open-sign-in'),
    dismissWelcome: () => ipcRenderer.send('boostline:dismiss-welcome'),
    checkForUpdates: () => ipcRenderer.invoke('boostline:check-for-updates'),
    onAuthChanged: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = () => cb();
      ipcRenderer.on('boostline:auth-changed', listener);
      return () => ipcRenderer.removeListener('boostline:auth-changed', listener);
    },
    onStateChange: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = (_event, state) => cb(state);
      ipcRenderer.on('boostline:desktop-state', listener);
      ipcRenderer.send('boostline:request-state');
      return () => ipcRenderer.removeListener('boostline:desktop-state', listener);
    },
    onReplayParsed: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = (_event, payload) => cb(payload);
      ipcRenderer.on('boostline:replay-parsed', listener);
      return () => ipcRenderer.removeListener('boostline:replay-parsed', listener);
    },
    onTelemetryFrame: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = (_event, rawJson) => {
        if (typeof rawJson === 'string' && rawJson.length > 0) {
          cb(rawJson);
        }
      };
      ipcRenderer.on('boostline:telemetry-frame', listener);
      return () => ipcRenderer.removeListener('boostline:telemetry-frame', listener);
    },
    onOpenReplaySettings: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = () => cb();
      ipcRenderer.on('boostline:open-replay-settings', listener);
      return () => ipcRenderer.removeListener('boostline:open-replay-settings', listener);
    },
    onViewHistorySnapshot: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = (_event, snapshotId) => {
        if (typeof snapshotId === 'string' && snapshotId.length > 0) cb(snapshotId);
      };
      ipcRenderer.on('boostline:view-history-snapshot', listener);
      return () => ipcRenderer.removeListener('boostline:view-history-snapshot', listener);
    },
    onResetSmurfCounter: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = () => cb();
      ipcRenderer.on('boostline:reset-smurf-counter', listener);
      return () => ipcRenderer.removeListener('boostline:reset-smurf-counter', listener);
    },
    onOpenFeedbackDialog: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = () => cb();
      ipcRenderer.on('boostline:open-feedback-dialog', listener);
      return () => ipcRenderer.removeListener('boostline:open-feedback-dialog', listener);
    },
    onSetLocalPlayer: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = (_event, playerId) => cb(playerId);
      ipcRenderer.on('boostline:set-local-player', listener);
      return () => ipcRenderer.removeListener('boostline:set-local-player', listener);
    },
    onClearLocalPlayer: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = () => cb();
      ipcRenderer.on('boostline:clear-local-player', listener);
      return () => ipcRenderer.removeListener('boostline:clear-local-player', listener);
    },
    onCycleInspectPlayer: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = (_event, delta) => cb(typeof delta === 'number' ? delta : 1);
      ipcRenderer.on('boostline:cycle-inspect-player', listener);
      return () => ipcRenderer.removeListener('boostline:cycle-inspect-player', listener);
    },
    onClearInspectPlayer: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = () => cb();
      ipcRenderer.on('boostline:clear-inspect-player', listener);
      return () => ipcRenderer.removeListener('boostline:clear-inspect-player', listener);
    },
    onCycleHudSurface: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = (_event, delta) => cb(typeof delta === 'number' ? delta : 1);
      ipcRenderer.on('boostline:cycle-hud-surface', listener);
      return () => ipcRenderer.removeListener('boostline:cycle-hud-surface', listener);
    },
    onControllerNavEvent: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = (_event, payload) => cb(payload);
      ipcRenderer.on('boostline:controller-nav-event', listener);
      return () => ipcRenderer.removeListener('boostline:controller-nav-event', listener);
    },
  });

  const announceReady = () => {
    window.postMessage(
      { channel: 'boostline-ext', type: 'BOOSTLINE_EXT_READY', version: 'desktop-' + DESKTOP_VERSION },
      window.location.origin
    );
  };

  ipcRenderer.on('boostline:replay-parsed', (_event, payload) => {
    if (!payload) return;
    window.postMessage(
      {
        channel: 'boostline-ext',
        type: 'BOOSTLINE_REPLAY_PARSED',
        payload,
      },
      window.location.origin
    );
  });

  window.addEventListener('DOMContentLoaded', () => {
    announceReady();
    setTimeout(announceReady, 350);
    setTimeout(announceReady, 1200);
  });

  window.addEventListener('message', async (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.channel !== 'boostline-app') return;

    if (data.type === 'BOOSTLINE_EXT_PING') {
      announceReady();
      return;
    }

    if (data.type === 'BOOSTLINE_RESIZE_HUD') {
      ipcRenderer.send('boostline:resize-hud', {
        width: Number(data.width) || 1120,
        height: Number(data.height) || 176,
        extraBottomHeight: Number(data.extraBottomHeight) || 0,
      });
    }
  });
}
