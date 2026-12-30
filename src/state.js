const {
  DEFAULT_WIDTH,
  DEFAULT_HEIGHT,
  REPLAY_REMINDER_BACK_HOLD_MS,
  PIN_OVERLAY_HOLD_MS,
  CONTROLLER_BUTTONS,
  INSPECT_CONTROLLER_BUTTONS,
  CONTROLLER_NAV_CHORDS,
  SMURF_LOOKBACK_OPTIONS,
  SMURF_RISE_LOOKBACK_OPTIONS,
  DEFAULT_SMURF_THRESHOLDS,
  VALID_CUSTOM_RULE_METRICS,
  VALID_CUSTOM_RULE_OPERATORS,
} = require('./constants');

const state = {
  autoUpdateChecked: false,
  updateInProgress: false,
  relayCleanup: null,

  accountAuthToken: null,
  accountIsAdmin: false,
  appReadToken: null,
  appReadTokenExpiresAt: 0,
  appReadTokenPromise: null,
  betaInviteCode: '',

  hudWin: null,
  smurfSettingsWin: null,
  replaySettingsWin: null,
  displaySettingsWin: null,
  controlsSettingsWin: null,
  gettingStartedWin: null,
  welcomeWin: null,
  replayReminderWin: null,
  replayReminderTimer: null,
  replayReminderBackHoldTimer: null,
  backHoldStartedAtMs: 0,
  lastBackSaveDismissAtMs: 0,

  welcomeShown: false,
  welcomeDismissed: false,
  welcomeOpenedThisSession: false,
  tray: null,
  clickThrough: false,
  startHidden: false,
  useSharedDb: true,
  useBallchasing: true,
  showUnrankedPlacements: false,
  showPreviousSeasonRanks: true,
  ballchasingApiKey: '',
  replayAutoUploadMode: 'tagged_keep',
  replayTriggerPrefix: '*',
  replayVisibility: 'public',
  showReplaySaveReminders: true,
  lastReplayUpload: null,
  lastReplayUploadClearTimer: null,

  replayWatchers: [],
  replayFallbackTimer: null,
  replayWatcherStartedAt: Date.now() - 5000,
  processedReplayFiles: new Set(),
  pendingReplayQueue: new Set(),
  missingKeyNotifiedFiles: new Set(),
  approvedManualReplayPaths: new Set(),

  toggleHotkey: 'F9',
  activeRegisteredToggle: null,
  controllerNavHotkey: 'F10',
  activeRegisteredNavHotkey: null,
  controllerNavChord: 'SCOREBOARD_L3',
  navChordMigratedRbL3: false,
  navChordTimer: null,
  navChordLatched: false,
  viewCycleChordTimer: null,
  viewCycleChordLatched: false,
  lastControllerPressAt: 0,
  prePressManualPinned: false,
  controllerNavActive: false,
  detectedControllerFamily: 'xbox',
  navPrevManualPinned: false,
  navPrevWasVisible: false,
  navLastMask: 0,
  lastRawControllerMask: 0,
  navHeldDir: null,
  navConfirmHeld: false,
  navRepeatTimeout: null,
  navRepeatInterval: null,
  navBlurTimer: null,
  navEnteredAtMs: 0,

  hudScale: 1.0,
  appliedHudScale: 1.0,
  bgOpacity: 40,
  controllerMode: 'hold',
  controllerButton: 'RB',
  controllerShowHoldMs: 0,
  controllerPinHoldMs: PIN_OVERLAY_HOLD_MS,
  controllerUnpinHoldMs: 5000,
  controllerNavHoldMs: 500,
  controllerViewCycleButton: 'R3',
  controllerViewCycleHoldMs: 0,
  controllerInspectButton: 'OFF',
  controllerInspectHoldMs: 0,
  controllerReplayBackButton: 'BACK',
  controllerReplayBackHoldMs: REPLAY_REMINDER_BACK_HOLD_MS,
  controllerOnlyInMatch: true,
  smurfThresholds: { ...DEFAULT_SMURF_THRESHOLDS },
  localPlayerKeys: [],
  localPlayerName: '',
  privateRoomCode: '',
  cachedSteamHint: undefined,

  matchPhase: 'idle',
  lastMatchTelemetryAt: 0,
  lastExternalTelemetryAt: 0,
  taStatsIniStatus: 'unknown',
  taStatsNeedsRlRestart: false,
  lastActiveTelemetryFrame: '',
  lastActiveTelemetryFrameAt: 0,
  matchStaleTimer: null,
  manualPinned: false,

  pinHoldTimer: null,
  pinHoldLatched: false,
  pinnedUnpinHoldTimer: null,
  pinnedUnpinLatched: false,
  showHoldTimer: null,
  showHoldLatched: false,
  inspectHoldTimer: null,
  inspectHoldLatched: false,
  lastControllerPressed: false,
  lastInspectPressed: false,
  startupAutoHideTimer: null,
  xinputProc: null,
  isAuthMode: false,
  hasSavedPosition: false,
  positionMode: 'underTimer',
  isProgrammaticMove: false,
  programmaticMoveTimer: null,
  lastProgrammaticPos: null,
  baseSize: { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT },
  hoverExtraBottom: 0,
  hudBounds: { x: 16, y: 24, width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT },

  hooks: {
    pushDesktopState: null,
    rebuildTrayMenu: null,
    updateTrayTooltip: null,
    getReplayWatchDirectories: null,
    closeReplayReminderWindow: null,
    exitControllerNavMode: null,
    notifyTray: null,
    checkForAppUpdate: null,
    openWelcomeWindow: null,
    sendFocusToNativeWindow: null,
    focusTopNavWindow: null,
    scheduleNavBlurCheck: null,
  },
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clearPinHoldTimer() {
  if (state.pinHoldTimer) {
    clearTimeout(state.pinHoldTimer);
    state.pinHoldTimer = null;
  }
}

function clearPinnedUnpinHoldTimer() {
  if (state.pinnedUnpinHoldTimer) {
    clearTimeout(state.pinnedUnpinHoldTimer);
    state.pinnedUnpinHoldTimer = null;
  }
}

function clearShowHoldTimer() {
  if (state.showHoldTimer) {
    clearTimeout(state.showHoldTimer);
    state.showHoldTimer = null;
  }
}

function clearInspectHoldTimer() {
  if (state.inspectHoldTimer) {
    clearTimeout(state.inspectHoldTimer);
    state.inspectHoldTimer = null;
  }
}

function clearNavChordTimer() {
  if (state.navChordTimer) {
    clearTimeout(state.navChordTimer);
    state.navChordTimer = null;
  }
}

function clearViewCycleChordTimer() {
  if (state.viewCycleChordTimer) {
    clearTimeout(state.viewCycleChordTimer);
    state.viewCycleChordTimer = null;
  }
}

function clearReplayReminderBackHoldTimer() {
  if (state.replayReminderBackHoldTimer) {
    clearTimeout(state.replayReminderBackHoldTimer);
    state.replayReminderBackHoldTimer = null;
  }
}

function clearStartupAutoHide() {
  if (state.startupAutoHideTimer) {
    clearTimeout(state.startupAutoHideTimer);
    state.startupAutoHideTimer = null;
  }
}

function setLastReplayUpload(next) {
  if (state.lastReplayUploadClearTimer) {
    clearTimeout(state.lastReplayUploadClearTimer);
    state.lastReplayUploadClearTimer = null;
  }
  state.lastReplayUpload = next;
  if (next && next.status === 'parsed') {
    const clearToken = next.uploadedAt;
    state.lastReplayUploadClearTimer = setTimeout(() => {
      state.lastReplayUploadClearTimer = null;
      if (
        state.lastReplayUpload &&
        state.lastReplayUpload.uploadedAt === clearToken &&
        state.lastReplayUpload.status === 'parsed'
      ) {
        state.lastReplayUpload = null;
        if (state.hooks.pushDesktopState) state.hooks.pushDesktopState();
      }
    }, 5200);
  }
}

function formatHotkeyLabel(accel) {
  return String(accel || 'F9').replace('CommandOrControl', 'Ctrl');
}

function clampHoldMs(val, fallback, maxMs = 3000) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(maxMs, Math.max(0, n)));
}

function getControllerButtonDef() {
  return CONTROLLER_BUTTONS.find((b) => b.key === state.controllerButton) || CONTROLLER_BUTTONS[0];
}

function getInspectButtonDef() {
  return (
    INSPECT_CONTROLLER_BUTTONS.find((b) => b.key === state.controllerInspectButton) ||
    INSPECT_CONTROLLER_BUTTONS[0]
  );
}

function getViewCycleButtonDef() {
  if (state.controllerViewCycleButton === 'OFF') return INSPECT_CONTROLLER_BUTTONS[0];
  return (
    INSPECT_CONTROLLER_BUTTONS.find((b) => b.key === state.controllerViewCycleButton) ||
    INSPECT_CONTROLLER_BUTTONS.find((b) => b.key === 'R3') ||
    INSPECT_CONTROLLER_BUTTONS[0]
  );
}

function getReplayBackButtonDef() {
  if (state.controllerReplayBackButton === 'OFF') return INSPECT_CONTROLLER_BUTTONS[0];
  return (
    INSPECT_CONTROLLER_BUTTONS.find((b) => b.key === state.controllerReplayBackButton) ||
    INSPECT_CONTROLLER_BUTTONS.find((b) => b.key === 'BACK') ||
    INSPECT_CONTROLLER_BUTTONS[0]
  );
}

function getControllerNavChordDef() {
  return (
    CONTROLLER_NAV_CHORDS.find((c) => c.key === state.controllerNavChord) ||
    CONTROLLER_NAV_CHORDS[0]
  );
}

function getEffectiveControllerNavChord(def) {
  const d = def || getControllerNavChordDef();
  if (!d || !d.mask) {
    return {
      def: d,
      mask: 0,
      releaseMask: 0,
      holdMs: 150,
      useScoreboardBtn: false,
      shortLabel: d ? d.shortLabel : 'Off',
      label: d ? d.label : 'Off',
    };
  }
  const configuredHoldMs = clampHoldMs(
    state.controllerNavHoldMs,
    typeof d.holdMs === 'number' ? d.holdMs : 150,
    3000
  );
  if (d.useScoreboardBtn) {
    const btn = getControllerButtonDef();
    const isSingleL3 = d.key === 'SCOREBOARD_L3';
    const holdLabel =
      configuredHoldMs > 0
        ? ' ' + (configuredHoldMs / 1000).toFixed(configuredHoldMs % 100 === 0 ? 1 : 2) + 's'
        : '';
    return {
      def: d,
      mask: btn.mask | d.mask,
      releaseMask: d.mask,
      holdMs: def ? (typeof d.holdMs === 'number' ? d.holdMs : 60) : configuredHoldMs,
      useScoreboardBtn: true,
      shortLabel: isSingleL3 ? 'Hold ' + btn.key + '+L3' + holdLabel : 'Hold ' + btn.key + '+L3+R3' + holdLabel,
      label: isSingleL3
        ? 'Hold Scoreboard (' + btn.key + ') + L3' + holdLabel + (configuredHoldMs === 500 ? ' (Default)' : '')
        : 'Hold Scoreboard (' + btn.key + ') + L3 + R3' + holdLabel,
    };
  }
  return {
    def: d,
    mask: d.mask,
    releaseMask: d.mask,
    holdMs: def ? d.holdMs || 150 : configuredHoldMs,
    useScoreboardBtn: false,
    shortLabel: d.shortLabel,
    label: d.label,
  };
}

function getEffectiveViewCycleChord() {
  const secBtn = getViewCycleButtonDef();
  if (
    state.controllerMode === 'off' ||
    !secBtn ||
    secBtn.mask === 0 ||
    state.controllerInspectButton === secBtn.key
  ) {
    return { mask: 0, releaseMask: 0, holdMs: 60, useScoreboardBtn: false, shortLabel: 'Off' };
  }
  const btn = getControllerButtonDef();
  const primaryMask = btn.key === secBtn.key ? (secBtn.key === 'RB' ? 0x0100 : 0x0200) : btn.mask;
  const primaryKey = btn.key === secBtn.key ? (secBtn.key === 'RB' ? 'LB' : 'RB') : btn.key;
  const effNav = getEffectiveControllerNavChord();
  const baseHold = clampHoldMs(state.controllerViewCycleHoldMs, 0, 3000);
  const holdMs =
    secBtn.key === 'R3' && effNav && effNav.def && effNav.def.key === 'SCOREBOARD_L3_R3'
      ? Math.max(140, baseHold)
      : baseHold;
  return {
    mask: primaryMask | secBtn.mask,
    releaseMask: secBtn.mask,
    holdMs,
    useScoreboardBtn: btn.key !== secBtn.key,
    shortLabel: primaryKey + '+' + secBtn.key,
  };
}

function getTriggerHint() {
  const btn = getControllerButtonDef().key;
  const kb = formatHotkeyLabel(state.toggleHotkey);
  if (state.controllerMode === 'hold') return 'Hold ' + btn;
  if (state.controllerMode === 'toggle') return btn + ' / ' + kb;
  return kb;
}

function normalizeCustomCondition(raw, fallbackId) {
  if (!raw || typeof raw !== 'object') return null;
  const metric = VALID_CUSTOM_RULE_METRICS.has(raw.metric) ? raw.metric : null;
  if (!metric) return null;
  const operator = VALID_CUSTOM_RULE_OPERATORS.has(raw.operator)
    ? raw.operator
    : metric === 'current_mode'
      ? 'equals'
      : 'gte';
  const id =
    typeof raw.id === 'string' && raw.id.trim().length > 0 ? raw.id.trim().slice(0, 48) : fallbackId;
  let value;
  if (metric === 'current_mode') {
    const s = typeof raw.value === 'string' ? raw.value.trim() : '';
    value = s || 'standard';
  } else if (metric === 'current_rank' || metric === 'peak_rank') {
    if (typeof raw.value === 'number' && Number.isFinite(raw.value)) {
      value = 'tier:' + Math.round(Math.min(22, Math.max(1, raw.value)));
    } else if (typeof raw.value === 'string' && raw.value.trim()) {
      value = raw.value.trim().slice(0, 32);
    } else {
      value = 'group:Platinum';
    }
  } else if (metric === 'season_reward_level') {
    if (typeof raw.value === 'string' && raw.value.trim()) {
      value = raw.value.trim().slice(0, 32);
    } else if (typeof raw.value === 'number' && Number.isFinite(raw.value)) {
      value = Math.round(Math.min(8, Math.max(1, raw.value)));
    } else {
      value = 'Diamond';
    }
  } else {
    const num = typeof raw.value === 'number' ? raw.value : Number(raw.value);
    value = Number.isFinite(num) ? Math.round(num * 100) / 100 : 0;
  }
  return { id, metric, operator, value };
}

function normalizeCustomRuleGroups(raw) {
  if (!Array.isArray(raw)) return [];
  const groups = [];
  for (let gIdx = 0; gIdx < raw.length && groups.length < 20; gIdx++) {
    const entry = raw[gIdx];
    if (!entry || typeof entry !== 'object') continue;
    const id =
      typeof entry.id === 'string' && entry.id.trim().length > 0
        ? entry.id.trim().slice(0, 48)
        : 'rule-group-' + (gIdx + 1);
    const name =
      typeof entry.name === 'string' && entry.name.trim().length > 0
        ? entry.name.trim().slice(0, 40)
        : undefined;
    const enabled = typeof entry.enabled === 'boolean' ? entry.enabled : true;
    const rawConds = Array.isArray(entry.conditions) ? entry.conditions : [];
    const conditions = [];
    for (let cIdx = 0; cIdx < rawConds.length && conditions.length < 12; cIdx++) {
      const cond = normalizeCustomCondition(rawConds[cIdx], id + '-c' + (cIdx + 1));
      if (cond) conditions.push(cond);
    }
    const groupObj = { id, enabled, conditions };
    if (name) groupObj.name = name;
    groups.push(groupObj);
  }
  return groups;
}

function normalizeSmurfThresholds(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const detectionMode =
    obj.detectionMode === 'balanced' ||
    obj.detectionMode === 'multi_signal' ||
    obj.detectionMode === 'aggressive'
      ? obj.detectionMode
      : DEFAULT_SMURF_THRESHOLDS.detectionMode;
  const lowWinsPreset =
    obj.lowWinsPreset === 'strict' ||
    obj.lowWinsPreset === 'standard' ||
    obj.lowWinsPreset === 'relaxed' ||
    obj.lowWinsPreset === 'custom' ||
    obj.lowWinsPreset === 'off'
      ? obj.lowWinsPreset
      : DEFAULT_SMURF_THRESHOLDS.lowWinsPreset;
  let lowWinsMultiplier = DEFAULT_SMURF_THRESHOLDS.lowWinsMultiplier;
  if (lowWinsPreset === 'strict' && typeof obj.lowWinsMultiplier !== 'number') {
    lowWinsMultiplier = 1.5;
  } else if (lowWinsPreset === 'relaxed' && typeof obj.lowWinsMultiplier !== 'number') {
    lowWinsMultiplier = 0.5;
  } else if (typeof obj.lowWinsMultiplier === 'number' && Number.isFinite(obj.lowWinsMultiplier)) {
    lowWinsMultiplier = Math.round(Math.min(2.5, Math.max(0.25, obj.lowWinsMultiplier)) * 20) / 20;
  }
  const lowWinsIncludeGold =
    typeof obj.lowWinsIncludeGold === 'boolean'
      ? obj.lowWinsIncludeGold
      : DEFAULT_SMURF_THRESHOLDS.lowWinsIncludeGold;
  const lowWinsSingleMinTier =
    obj.lowWinsSingleMinTier === 7 ||
    obj.lowWinsSingleMinTier === 10 ||
    obj.lowWinsSingleMinTier === 13 ||
    obj.lowWinsSingleMinTier === 16
      ? obj.lowWinsSingleMinTier
      : DEFAULT_SMURF_THRESHOLDS.lowWinsSingleMinTier;

  let derankRanks = DEFAULT_SMURF_THRESHOLDS.derankRanks;
  if (obj.derankRanks === 0) {
    derankRanks = 0;
  } else if (typeof obj.derankRanks === 'number' && Number.isFinite(obj.derankRanks)) {
    derankRanks = Math.round(Math.min(4, Math.max(0.5, obj.derankRanks)) * 2) / 2;
  }
  const seasonLookback = SMURF_LOOKBACK_OPTIONS.some((o) => o.value === obj.seasonLookback)
    ? obj.seasonLookback
    : DEFAULT_SMURF_THRESHOLDS.seasonLookback;
  const duelDropBuffer =
    typeof obj.duelDropBuffer === 'boolean'
      ? obj.duelDropBuffer
      : obj.duelDropBuffer === 0 || obj.duelDropBuffer === 1 || obj.duelDropBuffer === 2
        ? obj.duelDropBuffer > 0
        : DEFAULT_SMURF_THRESHOLDS.duelDropBuffer;

  let riseRanks = DEFAULT_SMURF_THRESHOLDS.riseRanks;
  if (obj.riseRanks === 0) {
    riseRanks = 0;
  } else if (typeof obj.riseRanks === 'number' && Number.isFinite(obj.riseRanks)) {
    riseRanks = Math.round(Math.min(4, Math.max(0.5, obj.riseRanks)) * 2) / 2;
  }
  const riseLookback = SMURF_RISE_LOOKBACK_OPTIONS.some((o) => o.value === obj.riseLookback)
    ? obj.riseLookback
    : DEFAULT_SMURF_THRESHOLDS.riseLookback;

  let streakLength = DEFAULT_SMURF_THRESHOLDS.streakLength;
  if (obj.streakLength === 0) {
    streakLength = 0;
  } else if (typeof obj.streakLength === 'number' && Number.isFinite(obj.streakLength)) {
    streakLength = Math.round(Math.min(25, Math.max(3, obj.streakLength)));
  }

  const lossStreakPolicy =
    obj.lossStreakPolicy === 'corroborated' ||
    obj.lossStreakPolicy === 'always' ||
    obj.lossStreakPolicy === 'off'
      ? obj.lossStreakPolicy
      : DEFAULT_SMURF_THRESHOLDS.lossStreakPolicy;
  const goalShotMode =
    obj.goalShotMode === 'off' ||
    obj.goalShotMode === 'corroborating' ||
    obj.goalShotMode === 'standalone'
      ? obj.goalShotMode
      : DEFAULT_SMURF_THRESHOLDS.goalShotMode;
  const goalShotMinPct =
    typeof obj.goalShotMinPct === 'number' && Number.isFinite(obj.goalShotMinPct)
      ? Math.round(Math.min(75, Math.max(30, obj.goalShotMinPct)))
      : DEFAULT_SMURF_THRESHOLDS.goalShotMinPct;
  const goalShotMaxWins =
    typeof obj.goalShotMaxWins === 'number' && Number.isFinite(obj.goalShotMaxWins)
      ? obj.goalShotMaxWins <= 0
        ? 0
        : Math.round(Math.min(2500, Math.max(100, obj.goalShotMaxWins)))
      : DEFAULT_SMURF_THRESHOLDS.goalShotMaxWins;
  const goalShotMinShots =
    typeof obj.goalShotMinShots === 'number' && Number.isFinite(obj.goalShotMinShots)
      ? Math.round(Math.min(250, Math.max(20, obj.goalShotMinShots)))
      : DEFAULT_SMURF_THRESHOLDS.goalShotMinShots;

  let duelAboveTeamRanks = DEFAULT_SMURF_THRESHOLDS.duelAboveTeamRanks;
  if (obj.duelAboveTeamRanks === 0) {
    duelAboveTeamRanks = 0;
  } else if (typeof obj.duelAboveTeamRanks === 'number' && Number.isFinite(obj.duelAboveTeamRanks)) {
    duelAboveTeamRanks = Math.round(Math.min(4, Math.max(0.5, obj.duelAboveTeamRanks)) * 2) / 2;
  }

  const goalsPerWinMode =
    obj.goalsPerWinMode === 'off' ||
    obj.goalsPerWinMode === 'corroborating' ||
    obj.goalsPerWinMode === 'standalone'
      ? obj.goalsPerWinMode
      : DEFAULT_SMURF_THRESHOLDS.goalsPerWinMode;
  const goalsPerWinMin =
    typeof obj.goalsPerWinMin === 'number' && Number.isFinite(obj.goalsPerWinMin)
      ? Math.round(Math.min(8, Math.max(2.5, obj.goalsPerWinMin)) * 2) / 2
      : DEFAULT_SMURF_THRESHOLDS.goalsPerWinMin;
  const goalsPerWinMinWins =
    typeof obj.goalsPerWinMinWins === 'number' && Number.isFinite(obj.goalsPerWinMinWins)
      ? obj.goalsPerWinMinWins <= 0
        ? 0
        : Math.round(Math.min(1000, Math.max(50, obj.goalsPerWinMinWins)) / 50) * 50
      : DEFAULT_SMURF_THRESHOLDS.goalsPerWinMinWins;

  const lowAssistMode =
    obj.lowAssistMode === 'off' ||
    obj.lowAssistMode === 'corroborating' ||
    obj.lowAssistMode === 'standalone'
      ? obj.lowAssistMode
      : DEFAULT_SMURF_THRESHOLDS.lowAssistMode;
  const lowAssistMaxPct =
    typeof obj.lowAssistMaxPct === 'number' && Number.isFinite(obj.lowAssistMaxPct)
      ? Math.round(Math.min(15, Math.max(1, obj.lowAssistMaxPct)) * 2) / 2
      : DEFAULT_SMURF_THRESHOLDS.lowAssistMaxPct;
  const lowAssistMinGoalPct =
    typeof obj.lowAssistMinGoalPct === 'number' && Number.isFinite(obj.lowAssistMinGoalPct)
      ? Math.round(Math.min(85, Math.max(45, obj.lowAssistMinGoalPct)))
      : DEFAULT_SMURF_THRESHOLDS.lowAssistMinGoalPct;
  const lowAssistMinSavePct =
    typeof obj.lowAssistMinSavePct === 'number' && Number.isFinite(obj.lowAssistMinSavePct)
      ? Math.round(Math.min(45, Math.max(10, obj.lowAssistMinSavePct)))
      : DEFAULT_SMURF_THRESHOLDS.lowAssistMinSavePct;

  const casualDisparityMode =
    obj.casualDisparityMode === 'off' ||
    obj.casualDisparityMode === 'corroborating' ||
    obj.casualDisparityMode === 'standalone'
      ? obj.casualDisparityMode
      : DEFAULT_SMURF_THRESHOLDS.casualDisparityMode;
  const casualDisparityMinCasualMmr =
    typeof obj.casualDisparityMinCasualMmr === 'number' &&
    Number.isFinite(obj.casualDisparityMinCasualMmr)
      ? Math.round(Math.min(2000, Math.max(800, obj.casualDisparityMinCasualMmr)) / 25) * 25
      : DEFAULT_SMURF_THRESHOLDS.casualDisparityMinCasualMmr;
  const casualDisparityMinGap =
    typeof obj.casualDisparityMinGap === 'number' && Number.isFinite(obj.casualDisparityMinGap)
      ? Math.round(Math.min(1500, Math.max(300, obj.casualDisparityMinGap)) / 25) * 25
      : DEFAULT_SMURF_THRESHOLDS.casualDisparityMinGap;

  const mvpWinMode =
    obj.mvpWinMode === 'off' ||
    obj.mvpWinMode === 'corroborating' ||
    obj.mvpWinMode === 'standalone'
      ? obj.mvpWinMode
      : DEFAULT_SMURF_THRESHOLDS.mvpWinMode;
  const mvpWinMinPct =
    typeof obj.mvpWinMinPct === 'number' && Number.isFinite(obj.mvpWinMinPct)
      ? Math.round(Math.min(95, Math.max(50, obj.mvpWinMinPct)))
      : DEFAULT_SMURF_THRESHOLDS.mvpWinMinPct;
  const mvpWinMinWins =
    typeof obj.mvpWinMinWins === 'number' && Number.isFinite(obj.mvpWinMinWins)
      ? obj.mvpWinMinWins <= 0
        ? 0
        : Math.round(Math.min(1000, Math.max(25, obj.mvpWinMinWins)) / 25) * 25
      : DEFAULT_SMURF_THRESHOLDS.mvpWinMinWins;

  const altDuoMode =
    obj.altDuoMode === 'off' ||
    obj.altDuoMode === 'corroborating' ||
    obj.altDuoMode === 'standalone'
      ? obj.altDuoMode
      : DEFAULT_SMURF_THRESHOLDS.altDuoMode;
  const altDuoMaxWins =
    typeof obj.altDuoMaxWins === 'number' && Number.isFinite(obj.altDuoMaxWins)
      ? Math.round(Math.min(1000, Math.max(100, obj.altDuoMaxWins)) / 50) * 50
      : DEFAULT_SMURF_THRESHOLDS.altDuoMaxWins;

  let partyDisparityRanks = DEFAULT_SMURF_THRESHOLDS.partyDisparityRanks;
  if (obj.partyDisparityRanks === 0) {
    partyDisparityRanks = 0;
  } else if (typeof obj.partyDisparityRanks === 'number' && Number.isFinite(obj.partyDisparityRanks)) {
    partyDisparityRanks = Math.round(Math.min(4, Math.max(0.5, obj.partyDisparityRanks)) * 2) / 2;
  }
  const partyDisparityMaxWins =
    typeof obj.partyDisparityMaxWins === 'number' && Number.isFinite(obj.partyDisparityMaxWins)
      ? obj.partyDisparityMaxWins <= 0
        ? 0
        : Math.round(Math.min(3000, Math.max(100, obj.partyDisparityMaxWins)) / 50) * 50
      : DEFAULT_SMURF_THRESHOLDS.partyDisparityMaxWins;

  const customRuleGroups = normalizeCustomRuleGroups(obj.customRuleGroups);
  const customRulesOnly =
    typeof obj.customRulesOnly === 'boolean'
      ? obj.customRulesOnly
      : DEFAULT_SMURF_THRESHOLDS.customRulesOnly;

  return {
    detectionMode,
    lowWinsPreset,
    lowWinsMultiplier,
    lowWinsIncludeGold,
    lowWinsSingleMinTier,
    derankRanks,
    seasonLookback,
    duelDropBuffer,
    riseRanks,
    riseLookback,
    streakLength,
    lossStreakPolicy,
    goalShotMode,
    goalShotMinPct,
    goalShotMaxWins,
    goalShotMinShots,
    duelAboveTeamRanks,
    goalsPerWinMode,
    goalsPerWinMin,
    goalsPerWinMinWins,
    lowAssistMode,
    lowAssistMaxPct,
    lowAssistMinGoalPct,
    lowAssistMinSavePct,
    casualDisparityMode,
    casualDisparityMinCasualMmr,
    casualDisparityMinGap,
    mvpWinMode,
    mvpWinMinPct,
    mvpWinMinWins,
    altDuoMode,
    altDuoMaxWins,
    partyDisparityRanks,
    partyDisparityMaxWins,
    customRuleGroups,
    customRulesOnly,
  };
}

function normalizeReplayAutoUploadMode(raw) {
  return raw === 'tagged_keep' ||
    raw === 'all_keep' ||
    raw === 'local_only' ||
    raw === 'tagged_delete' ||
    raw === 'all_keep_tagged_delete' ||
    raw === 'off'
    ? raw
    : 'tagged_keep';
}

function normalizeReplayTriggerPrefix(raw) {
  if (typeof raw !== 'string') return '*';
  const cleaned = raw.replace(/[\s\u0000-\u001F\u007F]/g, '').slice(0, 6);
  return cleaned || '*';
}

function normalizeReplayVisibility(raw) {
  return raw === 'public' || raw === 'unlisted' || raw === 'private' ? raw : 'public';
}

module.exports = {
  state,
  sleep,
  clearPinHoldTimer,
  clearPinnedUnpinHoldTimer,
  clearShowHoldTimer,
  clearInspectHoldTimer,
  clearNavChordTimer,
  clearViewCycleChordTimer,
  clearReplayReminderBackHoldTimer,
  clearStartupAutoHide,
  setLastReplayUpload,
  formatHotkeyLabel,
  clampHoldMs,
  getControllerButtonDef,
  getInspectButtonDef,
  getViewCycleButtonDef,
  getReplayBackButtonDef,
  getControllerNavChordDef,
  getEffectiveControllerNavChord,
  getEffectiveViewCycleChord,
  getTriggerHint,
  normalizeSmurfThresholds,
  normalizeReplayAutoUploadMode,
  normalizeReplayTriggerPrefix,
  normalizeReplayVisibility,
};
