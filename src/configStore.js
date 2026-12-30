const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const {
  ROOM_CODE,
  APP_ORIGIN,
  REPLAY_REMINDER_BACK_HOLD_MS,
  PIN_OVERLAY_HOLD_MS,
  PINNED_UNPIN_HOLD_MS,
  NAV_HOTKEY_PRESETS,
  OPACITY_PRESETS,
  CONTROLLER_BUTTONS,
  INSPECT_CONTROLLER_BUTTONS,
  CONTROLLER_NAV_CHORDS,
} = require('./constants');
const {
  state,
  formatHotkeyLabel,
  clampHoldMs,
  getTriggerHint,
  normalizeSmurfThresholds,
  normalizeReplayAutoUploadMode,
  normalizeReplayTriggerPrefix,
  normalizeReplayVisibility,
} = require('./state');

function getConfigPath() {
  return path.join(app.getPath('userData'), 'hud-config.json');
}

function getAppBaseDir() {
  const mainDir = require.main && require.main.filename ? path.dirname(require.main.filename) : __dirname;
  return fs.existsSync(path.join(mainDir, 'package.json')) ? mainDir : path.resolve(__dirname, '..');
}

function loadBundledBetaInviteFile() {
  try {
    const invitePath = path.join(getAppBaseDir(), 'beta-invite.json');
    if (!fs.existsSync(invitePath)) return '';
    const parsed = JSON.parse(fs.readFileSync(invitePath, 'utf8'));
    if (
      parsed &&
      typeof parsed.inviteCode === 'string' &&
      /^SL-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(parsed.inviteCode.trim())
    ) {
      return parsed.inviteCode.trim().toUpperCase();
    }
  } catch {
    // Optional invite file missing or unreadable
  }
  return '';
}

const INVITE_CODE_PATTERN = /^SL-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/i;

function normalizeInviteCodeCandidate(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().toUpperCase();
  return INVITE_CODE_PATTERN.test(cleaned) ? cleaned : '';
}

function extractInviteCodeFromArgs(argv) {
  if (!Array.isArray(argv)) return '';
  for (const rawArg of argv) {
    if (typeof rawArg !== 'string') continue;
    const arg = rawArg.trim();
    if (!arg) continue;
    if (arg.toLowerCase().startsWith('--invite=')) {
      const code = normalizeInviteCodeCandidate(arg.slice('--invite='.length));
      if (code) return code;
    }
    if (arg.toLowerCase().startsWith('smurfleague://')) {
      try {
        const parsed = new URL(arg);
        const fromQuery =
          normalizeInviteCodeCandidate(parsed.searchParams.get('code') || '') ||
          normalizeInviteCodeCandidate(parsed.searchParams.get('invite') || '');
        if (fromQuery) return fromQuery;
        const pathParts = (parsed.pathname || '').split('/').filter(Boolean);
        for (const seg of pathParts) {
          const fromSeg = normalizeInviteCodeCandidate(decodeURIComponent(seg));
          if (fromSeg) return fromSeg;
        }
      } catch {
        // Ignore malformed protocol argument
      }
    }
  }
  return '';
}

state.betaInviteCode = extractInviteCodeFromArgs(process.argv) || loadBundledBetaInviteFile();

function isGenericRoomCode(code) {
  const c = String(code || '').trim().toUpperCase();
  return !c || c === 'LIVE' || c === 'RL-LIVE';
}

function saveConfig() {
  try {
    fs.writeFileSync(
      getConfigPath(),
      JSON.stringify(
        {
          x: state.hudBounds.x,
          y: state.hudBounds.y,
          positionMode: state.positionMode,
          clickThrough: state.clickThrough,
          startHidden: state.startHidden,
          useSharedDb: state.useSharedDb,
          useBallchasing: state.useBallchasing,
          showUnrankedPlacements: state.showUnrankedPlacements,
          showPreviousSeasonRanks: state.showPreviousSeasonRanks,
          replayAutoUploadMode: state.replayAutoUploadMode,
          replayTriggerPrefix: state.replayTriggerPrefix,
          replayVisibility: state.replayVisibility,
          showReplaySaveReminders: state.showReplaySaveReminders,
          toggleHotkey: state.toggleHotkey,
          controllerNavHotkey: state.controllerNavHotkey,
          controllerNavChord: state.controllerNavChord,
          navChordMigratedRbL3: state.navChordMigratedRbL3,
          hudScale: state.hudScale,
          bgOpacity: state.bgOpacity,
          controllerMode: state.controllerMode,
          controllerButton: state.controllerButton,
          controllerShowHoldMs: state.controllerShowHoldMs,
          controllerPinHoldMs: state.controllerPinHoldMs,
          controllerUnpinHoldMs: state.controllerUnpinHoldMs,
          controllerNavHoldMs: state.controllerNavHoldMs,
          controllerViewCycleButton: state.controllerViewCycleButton,
          controllerViewCycleHoldMs: state.controllerViewCycleHoldMs,
          controllerInspectButton: state.controllerInspectButton,
          controllerInspectHoldMs: state.controllerInspectHoldMs,
          controllerReplayBackButton: state.controllerReplayBackButton,
          controllerReplayBackHoldMs: state.controllerReplayBackHoldMs,
          controllerOnlyInMatch: state.controllerOnlyInMatch,
          smurfThresholds: state.smurfThresholds,
          localPlayerKeys: state.localPlayerKeys,
          localPlayerName: state.localPlayerName,
          privateRoomCode: state.privateRoomCode,
          welcomeShown: state.welcomeShown,
          welcomeDismissed: state.welcomeDismissed,
          ...(state.betaInviteCode ? { betaInviteCode: state.betaInviteCode } : {}),
        },
        null,
        2
      ),
      'utf8'
    );
  } catch {
    // Non-fatal disk write error
  }
}

function ensurePrivateRoomCode() {
  if (/^[A-Z0-9_-]{6,24}$/i.test(state.privateRoomCode) && !isGenericRoomCode(state.privateRoomCode)) {
    return state.privateRoomCode;
  }
  if (!isGenericRoomCode(ROOM_CODE)) {
    state.privateRoomCode = ROOM_CODE;
    saveConfig();
    return state.privateRoomCode;
  }
  state.privateRoomCode = 'SL-' + crypto.randomBytes(6).toString('hex').toUpperCase();
  saveConfig();
  return state.privateRoomCode;
}

function loadConfig() {
  try {
    const raw = fs.readFileSync(getConfigPath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (
      parsed.positionMode === 'custom' ||
      parsed.positionMode === 'underTimer' ||
      parsed.positionMode === 'scoreboard' ||
      parsed.positionMode === 'centerTop'
    ) {
      state.positionMode = parsed.positionMode;
    } else {
      state.positionMode = 'underTimer';
    }
    if (state.positionMode === 'custom' && typeof parsed.x === 'number' && typeof parsed.y === 'number') {
      state.hudBounds.x = Math.round(parsed.x);
      state.hudBounds.y = Math.round(parsed.y);
      state.hasSavedPosition = true;
    }
    if (typeof parsed.clickThrough === 'boolean') state.clickThrough = parsed.clickThrough;
    if (typeof parsed.startHidden === 'boolean') state.startHidden = parsed.startHidden;
    if (typeof parsed.useSharedDb === 'boolean') state.useSharedDb = parsed.useSharedDb;
    if (typeof parsed.useBallchasing === 'boolean') state.useBallchasing = parsed.useBallchasing;
    if (typeof parsed.showUnrankedPlacements === 'boolean') {
      state.showUnrankedPlacements = parsed.showUnrankedPlacements;
    }
    if (typeof parsed.showPreviousSeasonRanks === 'boolean') {
      state.showPreviousSeasonRanks = parsed.showPreviousSeasonRanks;
    }
    if (parsed.replayAutoUploadMode) {
      state.replayAutoUploadMode = normalizeReplayAutoUploadMode(parsed.replayAutoUploadMode);
    }
    if (typeof parsed.replayTriggerPrefix === 'string' && parsed.replayTriggerPrefix.trim()) {
      state.replayTriggerPrefix = normalizeReplayTriggerPrefix(parsed.replayTriggerPrefix);
    }
    if (parsed.replayVisibility) {
      state.replayVisibility = normalizeReplayVisibility(parsed.replayVisibility);
    }
    if (typeof parsed.showReplaySaveReminders === 'boolean') {
      state.showReplaySaveReminders = parsed.showReplaySaveReminders;
    }
    if (typeof parsed.toggleHotkey === 'string' && parsed.toggleHotkey.trim()) {
      state.toggleHotkey = parsed.toggleHotkey.trim();
    }
    if (typeof parsed.controllerNavHotkey === 'string' && parsed.controllerNavHotkey.trim()) {
      state.controllerNavHotkey = parsed.controllerNavHotkey.trim();
    }
    if (
      typeof parsed.controllerNavChord === 'string' &&
      CONTROLLER_NAV_CHORDS.some((c) => c.key === parsed.controllerNavChord)
    ) {
      state.controllerNavChord = parsed.controllerNavChord;
    }
    if (formatHotkeyLabel(state.controllerNavHotkey) === formatHotkeyLabel(state.toggleHotkey)) {
      const safeAlt = NAV_HOTKEY_PRESETS.find(
        (hk) => formatHotkeyLabel(hk) !== formatHotkeyLabel(state.toggleHotkey)
      );
      if (safeAlt) state.controllerNavHotkey = safeAlt;
    }
    if (typeof parsed.hudScale === 'number' && parsed.hudScale >= 0.7 && parsed.hudScale <= 1.6) {
      state.hudScale = parsed.hudScale;
    }
    if (OPACITY_PRESETS.some((p) => p.value === parsed.bgOpacity)) {
      state.bgOpacity = parsed.bgOpacity;
    }
    if (
      parsed.controllerMode === 'hold' ||
      parsed.controllerMode === 'toggle' ||
      parsed.controllerMode === 'off'
    ) {
      state.controllerMode = parsed.controllerMode;
    }
    if (
      typeof parsed.controllerButton === 'string' &&
      CONTROLLER_BUTTONS.some((b) => b.key === parsed.controllerButton)
    ) {
      state.controllerButton = parsed.controllerButton;
    }
    if (
      typeof parsed.controllerInspectButton === 'string' &&
      INSPECT_CONTROLLER_BUTTONS.some((b) => b.key === parsed.controllerInspectButton)
    ) {
      state.controllerInspectButton = parsed.controllerInspectButton;
    }
    if (typeof parsed.controllerShowHoldMs === 'number') {
      state.controllerShowHoldMs = clampHoldMs(parsed.controllerShowHoldMs, 0, 3000);
    }
    if (typeof parsed.controllerPinHoldMs === 'number') {
      state.controllerPinHoldMs = clampHoldMs(parsed.controllerPinHoldMs, PIN_OVERLAY_HOLD_MS, 30000);
    }
    if (typeof parsed.controllerUnpinHoldMs === 'number') {
      state.controllerUnpinHoldMs = clampHoldMs(parsed.controllerUnpinHoldMs, PINNED_UNPIN_HOLD_MS, 5000);
    }
    if (typeof parsed.controllerNavHoldMs === 'number') {
      state.controllerNavHoldMs = clampHoldMs(parsed.controllerNavHoldMs, 500, 3000);
    }
    if (typeof parsed.controllerInspectHoldMs === 'number') {
      state.controllerInspectHoldMs = clampHoldMs(parsed.controllerInspectHoldMs, 0, 3000);
    }
    if (
      typeof parsed.controllerViewCycleButton === 'string' &&
      INSPECT_CONTROLLER_BUTTONS.some((b) => b.key === parsed.controllerViewCycleButton)
    ) {
      state.controllerViewCycleButton = parsed.controllerViewCycleButton;
    }
    if (typeof parsed.controllerViewCycleHoldMs === 'number') {
      state.controllerViewCycleHoldMs = clampHoldMs(parsed.controllerViewCycleHoldMs, 0, 3000);
    }
    if (
      typeof parsed.controllerReplayBackButton === 'string' &&
      INSPECT_CONTROLLER_BUTTONS.some((b) => b.key === parsed.controllerReplayBackButton)
    ) {
      state.controllerReplayBackButton = parsed.controllerReplayBackButton;
    }
    if (typeof parsed.controllerReplayBackHoldMs === 'number') {
      state.controllerReplayBackHoldMs = clampHoldMs(
        parsed.controllerReplayBackHoldMs,
        REPLAY_REMINDER_BACK_HOLD_MS,
        3000
      );
    }
    if (typeof parsed.controllerOnlyInMatch === 'boolean') {
      state.controllerOnlyInMatch = parsed.controllerOnlyInMatch;
    }
    if (parsed.smurfThresholds) {
      state.smurfThresholds = normalizeSmurfThresholds(parsed.smurfThresholds);
    }
    if (Array.isArray(parsed.localPlayerKeys)) {
      state.localPlayerKeys = parsed.localPlayerKeys
        .filter((s) => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim().toLowerCase())
        .slice(0, 8);
    }
    if (typeof parsed.localPlayerName === 'string') {
      state.localPlayerName = parsed.localPlayerName.trim().slice(0, 64);
    }
    if (
      typeof parsed.privateRoomCode === 'string' &&
      /^[A-Z0-9_-]{6,24}$/i.test(parsed.privateRoomCode.trim()) &&
      !isGenericRoomCode(parsed.privateRoomCode)
    ) {
      state.privateRoomCode = parsed.privateRoomCode.trim().toUpperCase();
    }
    if (typeof parsed.welcomeShown === 'boolean') state.welcomeShown = parsed.welcomeShown;
    if (typeof parsed.welcomeDismissed === 'boolean') state.welcomeDismissed = parsed.welcomeDismissed;
    if (
      !state.betaInviteCode &&
      typeof parsed.betaInviteCode === 'string' &&
      /^SL-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(parsed.betaInviteCode.trim())
    ) {
      state.betaInviteCode = parsed.betaInviteCode.trim().toUpperCase();
    }
    if (typeof parsed.navChordMigratedRbL3 === 'boolean') {
      state.navChordMigratedRbL3 = parsed.navChordMigratedRbL3;
    }
    if (!state.navChordMigratedRbL3) {
      let didMigrate = false;
      if (state.controllerNavChord === 'SCOREBOARD_L3_R3') {
        state.controllerNavChord = 'SCOREBOARD_L3';
        didMigrate = true;
      }
      if (state.controllerNavChord === 'SCOREBOARD_L3' && state.controllerInspectButton === 'L3') {
        state.controllerInspectButton = 'OFF';
        didMigrate = true;
      }
      state.navChordMigratedRbL3 = true;
      if (didMigrate) saveConfig();
    }
  } catch {
    // First launch uses defaults
  }
  const cliOrBundledCode = extractInviteCodeFromArgs(process.argv) || loadBundledBetaInviteFile();
  if (cliOrBundledCode && cliOrBundledCode !== state.betaInviteCode) {
    state.betaInviteCode = cliOrBundledCode;
    saveConfig();
  }
  ensurePrivateRoomCode();
}

function applyDeepLinkArgs(argv) {
  const code = extractInviteCodeFromArgs(argv);
  if (!code) return { inviteCode: '' };
  const changed = code !== state.betaInviteCode;
  state.betaInviteCode = code;
  if (changed) {
    saveConfig();
  }
  pushDesktopState();
  return { inviteCode: code, changed };
}

function getOverlayUrl() {
  return (
    APP_ORIGIN +
    '/?overlay=1&room=' +
    encodeURIComponent(ensurePrivateRoomCode()) +
    (state.betaInviteCode ? '&invite=' + encodeURIComponent(state.betaInviteCode) : '')
  );
}

function getSmurfSettingsUrl() {
  return APP_ORIGIN + '/?room=' + encodeURIComponent(ensurePrivateRoomCode()) + '&smurfSettings=1';
}

function getReplaySettingsUrl() {
  return APP_ORIGIN + '/?room=' + encodeURIComponent(ensurePrivateRoomCode()) + '&replaySettings=1';
}

function getDisplaySettingsUrl(tab) {
  const safeTab = tab === 'appearance' ? '&tab=appearance' : '';
  return (
    APP_ORIGIN +
    '/?room=' +
    encodeURIComponent(ensurePrivateRoomCode()) +
    '&displaySettings=1' +
    safeTab
  );
}

function getControlsSettingsUrl() {
  return APP_ORIGIN + '/?room=' + encodeURIComponent(ensurePrivateRoomCode()) + '&controlsSettings=1';
}

function getGettingStartedUrl() {
  return APP_ORIGIN + '/?room=' + encodeURIComponent(ensurePrivateRoomCode()) + '&gettingStarted=1';
}

function getWelcomeUrl() {
  return (
    APP_ORIGIN +
    '/?welcome=1' +
    (state.betaInviteCode ? '&invite=' + encodeURIComponent(state.betaInviteCode) : '')
  );
}

function getDashboardUrl() {
  return APP_ORIGIN + '/?view=setup&room=' + encodeURIComponent(ensurePrivateRoomCode());
}

function detectSteamLocalPlayerHint() {
  if (state.cachedSteamHint !== undefined) return state.cachedSteamHint;
  state.cachedSteamHint = null;
  try {
    const candidates = [
      process.env['ProgramFiles(x86)']
        ? path.join(process.env['ProgramFiles(x86)'], 'Steam', 'config', 'loginusers.vdf')
        : '',
      process.env.ProgramFiles
        ? path.join(process.env.ProgramFiles, 'Steam', 'config', 'loginusers.vdf')
        : '',
      'C:\\Program Files (x86)\\Steam\\config\\loginusers.vdf',
    ].filter(Boolean);
    for (const vdfPath of candidates) {
      if (!fs.existsSync(vdfPath)) continue;
      const raw = fs.readFileSync(vdfPath, 'utf8');
      const blockRe = /"(7656119\d{10})"\s*\{([\s\S]*?)\}/g;
      const recentMatches = [];
      let m;
      while ((m = blockRe.exec(raw)) !== null) {
        const steamId = m[1];
        const body = m[2] || '';
        if (/"MostRecent"\s*"1"/i.test(body)) {
          const personaMatch = /"PersonaName"\s*"([^"]*)"/i.exec(body);
          recentMatches.push({
            platform: 'steam',
            platformId: steamId,
            name: personaMatch ? personaMatch[1].trim() : undefined,
          });
        }
      }
      if (recentMatches.length === 1) {
        state.cachedSteamHint = recentMatches[0];
        return state.cachedSteamHint;
      }
    }
  } catch {
    // Optional Steam hint unavailable
  }
  return state.cachedSteamHint;
}

function maskKeyHint(key) {
  const clean = String(key || '').trim();
  if (!clean) return null;
  if (clean.length <= 4) return '••••';
  return '••••' + clean.slice(-4);
}

function pushDesktopState() {
  const matchPhase = state.matchPhase;
  const detectedControllerFamily = state.detectedControllerFamily;
  const payload = {
    toggleHotkey: formatHotkeyLabel(state.toggleHotkey),
    controllerNavHotkey: formatHotkeyLabel(state.controllerNavHotkey),
    controllerNavChord: state.controllerNavChord,
    controllerNavHoldMs: state.controllerNavHoldMs,
    controllerNavActive: state.controllerNavActive,
    manualPinned: state.manualPinned,
    matchPhase,
    controllerFamily: detectedControllerFamily,
    triggerHint: getTriggerHint(),
    controllerMode: state.controllerMode,
    controllerButton: state.controllerButton,
    controllerShowHoldMs: state.controllerShowHoldMs,
    controllerPinHoldMs: state.controllerPinHoldMs,
    controllerUnpinHoldMs: state.controllerUnpinHoldMs,
    controllerViewCycleButton: state.controllerViewCycleButton,
    controllerViewCycleHoldMs: state.controllerViewCycleHoldMs,
    controllerInspectButton: state.controllerInspectButton,
    controllerInspectHoldMs: state.controllerInspectHoldMs,
    controllerReplayBackButton: state.controllerReplayBackButton,
    controllerReplayBackHoldMs: state.controllerReplayBackHoldMs,
    controllerOnlyInMatch: state.controllerOnlyInMatch,
    hudScale: state.hudScale,
    bgOpacity: state.bgOpacity,
    clickThrough: state.clickThrough,
    startHidden: state.startHidden,
    useSharedDb: state.useSharedDb,
    useBallchasing: state.useBallchasing,
    showUnrankedPlacements: state.showUnrankedPlacements,
    showPreviousSeasonRanks: state.showPreviousSeasonRanks,
    hasBallchasingApiKey: Boolean(state.ballchasingApiKey),
    ballchasingKeyHint: maskKeyHint(state.ballchasingApiKey),
    hasAccountSession: Boolean(state.accountAuthToken),
    replayAutoUploadMode: state.replayAutoUploadMode,
    replayTriggerPrefix: state.replayTriggerPrefix,
    replayVisibility: state.replayVisibility,
    showReplaySaveReminders: state.showReplaySaveReminders,
    replayWatchDirs: state.hooks.getReplayWatchDirectories
      ? state.hooks.getReplayWatchDirectories()
      : [],
    lastReplayUpload: state.lastReplayUpload,
    smurfThresholds: state.smurfThresholds,
    localPlayerKeys: state.localPlayerKeys,
    localPlayerName: state.localPlayerName || undefined,
    steamHint: detectSteamLocalPlayerHint(),
    taStatsIniStatus: state.taStatsIniStatus,
    taStatsNeedsRlRestart: state.taStatsNeedsRlRestart,
    betaInviteCode: state.betaInviteCode,
    positionMode: state.positionMode,
    positionPreset:
      state.positionMode === 'underTimer' ||
      state.positionMode === 'scoreboard' ||
      state.positionMode === 'centerTop'
        ? state.positionMode
        : state.positionMode === 'custom' && state.hudBounds.x === 16 && state.hudBounds.y === 16
          ? 'topLeft'
          : undefined,
  };
  for (const targetWin of [
    state.hudWin,
    state.smurfSettingsWin,
    state.replaySettingsWin,
    state.displaySettingsWin,
    state.controlsSettingsWin,
    state.gettingStartedWin,
    state.welcomeWin,
  ]) {
    if (!targetWin || targetWin.isDestroyed()) continue;
    try {
      targetWin.webContents.send('boostline:desktop-state', payload);
    } catch {
      // Window still initializing
    }
  }
}

state.hooks.pushDesktopState = pushDesktopState;

module.exports = {
  getConfigPath,
  getAppBaseDir,
  loadBundledBetaInviteFile,
  extractInviteCodeFromArgs,
  applyDeepLinkArgs,
  isGenericRoomCode,
  ensurePrivateRoomCode,
  loadConfig,
  saveConfig,
  getOverlayUrl,
  getSmurfSettingsUrl,
  getReplaySettingsUrl,
  getDisplaySettingsUrl,
  getControlsSettingsUrl,
  getGettingStartedUrl,
  getWelcomeUrl,
  getDashboardUrl,
  detectSteamLocalPlayerHint,
  pushDesktopState,
};
