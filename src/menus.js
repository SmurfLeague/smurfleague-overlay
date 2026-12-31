const { app, Menu } = require('electron');

const { createTrayIcon } = require('./appIcon');
const {
  APP_VERSION,
  HOTKEY_PRESETS,
  NAV_HOTKEY_PRESETS,
  SCALE_PRESETS,
  OPACITY_PRESETS,
  CONTROLLER_MODES,
  CONTROLLER_BUTTONS,
  CONTROLLER_NAV_CHORDS,
  SMURF_LOW_WINS_PRESETS,
  SMURF_DERANK_OPTIONS,
  SMURF_LOOKBACK_OPTIONS,
  SMURF_RISE_OPTIONS,
  SMURF_RISE_LOOKBACK_OPTIONS,
  SMURF_STREAK_OPTIONS,
  DEFAULT_SMURF_THRESHOLDS,
} = require('./constants');
const {
  state,
  formatHotkeyLabel,
  getControllerButtonDef,
  getInspectButtonDef,
  getEffectiveControllerNavChord,
  getTriggerHint,
  normalizeSmurfThresholds,
  normalizeReplayAutoUploadMode,
  normalizeReplayTriggerPrefix,
  normalizeReplayVisibility,
} = require('./state');
const { saveConfig, getOverlayUrl, pushDesktopState } = require('./configStore');
const { maskBallchasingKey, openSafeExternalUrl } = require('./security');
const PATREON_MEMBERSHIP_URL = 'https://www.patreon.com/c/smurfleague/membership';
const {
  getCurrentCardScaledSize,
  underMatchTimerBounds,
  aboveScoreboardBounds,
  centerTopBounds,
  setHudPositionProgrammatic,
  applyHudSize,
  hideHudOverlay,
  toggleHudVisibility,
} = require('./windowLayout');
const { isMatchOrLobbyActive } = require('./taStatsRelay');
const {
  setControllerMode,
  setControllerButton,
  setControllerNavChord,
  toggleControllerNavMode,
  registerToggleHotkey,
  registerControllerNavHotkey,
} = require('./xinputController');
const {
  scanReplayFolders,
  stopReplayWatcher,
  startReplayWatcher,
} = require('./replayWatcher');
const { closeReplayReminderWindow } = require('./replayReminder');
const {
  openSmurfSettingsDialog,
  openReplaySettingsDialog,
  openDisplaySettingsDialog,
  openControlsSettingsDialog,
  openGettingStartedDialog,
} = require('./windows');
const { checkForAppUpdate } = require('./updater');

function updateTrayTooltip() {
  if (!state.tray) return;
  const kb = formatHotkeyLabel(state.toggleHotkey);
  const navKb = formatHotkeyLabel(state.controllerNavHotkey);
  const effNavChord = getEffectiveControllerNavChord();
  const navTrigger = effNavChord.mask ? effNavChord.shortLabel + ' / ' + navKb : navKb;
  const btn = getControllerButtonDef().key;
  const inspectBtn = getInspectButtonDef().key;
  const inspectPart =
    inspectBtn !== 'OFF' && inspectBtn !== btn
      ? state.controllerMode === 'hold'
        ? '+' + inspectBtn + ': Stats · '
        : inspectBtn + ': Stats · '
      : '';
  const ctrlPart =
    state.controllerMode === 'hold'
      ? 'Hold ' + btn + ': Show · ' + inspectPart
      : state.controllerMode === 'toggle'
        ? 'Press ' + btn + ': Toggle · ' + inspectPart
        : '';
  state.tray.setToolTip('SmurfLeague HUD (' + ctrlPart + kb + ': Pin/Hide · ' + navTrigger + ': Nav Focus)');
}

function setHudScale(nextScale) {
  state.hudScale = nextScale;
  if (state.hudWin && !state.hudWin.isDestroyed() && !state.isAuthMode) {
    applyHudSize(state.baseSize.width, state.baseSize.height, true);
  }
  saveConfig();
  pushDesktopState();
  rebuildTrayMenu();
}

function setBgOpacity(nextOpacity) {
  state.bgOpacity = nextOpacity;
  saveConfig();
  pushDesktopState();
  rebuildTrayMenu();
}

function setSmurfThresholds(nextThresholds) {
  state.smurfThresholds = normalizeSmurfThresholds(nextThresholds);
  saveConfig();
  pushDesktopState();
  rebuildTrayMenu();
}

function setShowUnrankedPlacements(enabled) {
  const next = Boolean(enabled);
  if (state.showUnrankedPlacements === next) return;
  state.showUnrankedPlacements = next;
  saveConfig();
  pushDesktopState();
  rebuildTrayMenu();
}

function setShowPreviousSeasonRanks(enabled) {
  const next = Boolean(enabled);
  if (state.showPreviousSeasonRanks === next) return;
  state.showPreviousSeasonRanks = next;
  saveConfig();
  pushDesktopState();
  rebuildTrayMenu();
}

function setUseSharedDb(enabled) {
  const next = Boolean(enabled);
  if (state.useSharedDb === next) return;
  state.useSharedDb = next;
  saveConfig();
  pushDesktopState();
  rebuildTrayMenu();
}

function setUseBallchasing(enabled) {
  const next = Boolean(enabled);
  if (state.useBallchasing === next) return;
  state.useBallchasing = next;
  saveConfig();
  pushDesktopState();
  rebuildTrayMenu();
}

function setReplayUploadConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return;
  if (cfg.mode !== undefined) {
    state.replayAutoUploadMode = normalizeReplayAutoUploadMode(cfg.mode);
  }
  if (cfg.triggerPrefix !== undefined) {
    state.replayTriggerPrefix = normalizeReplayTriggerPrefix(cfg.triggerPrefix);
  }
  if (cfg.visibility !== undefined) {
    state.replayVisibility = normalizeReplayVisibility(cfg.visibility);
  }
  if (cfg.showReminders !== undefined) {
    state.showReplaySaveReminders = Boolean(cfg.showReminders);
  }
  saveConfig();
  if (state.replayAutoUploadMode === 'off') {
    stopReplayWatcher();
    closeReplayReminderWindow();
  } else {
    startReplayWatcher();
  }
  if (!state.showReplaySaveReminders) {
    closeReplayReminderWindow();
  }
  pushDesktopState();
  rebuildTrayMenu();
}

function setClickThroughMode(enabled) {
  state.clickThrough = Boolean(enabled);
  if (state.hudWin && !state.hudWin.isDestroyed() && !state.isAuthMode) {
    state.hudWin.setIgnoreMouseEvents(state.clickThrough, { forward: true });
  }
  saveConfig();
  pushDesktopState();
  rebuildTrayMenu();
}

function buildSettingsMenu() {
  const smurfThresholds = state.smurfThresholds;
  const hotkeyLabel = formatHotkeyLabel(state.toggleHotkey);
  const navHotkeyLabel = formatHotkeyLabel(state.controllerNavHotkey);
  const effNavChord = getEffectiveControllerNavChord();
  const navTriggerLabel = effNavChord.mask
    ? effNavChord.shortLabel + ' / ' + navHotkeyLabel
    : navHotkeyLabel;
  const btnDef = getControllerButtonDef();
  const winsShort =
    smurfThresholds.lowWinsPreset === 'custom'
      ? smurfThresholds.lowWinsMultiplier.toFixed(2).replace(/\.00$/, '') + 'x'
      : (SMURF_LOW_WINS_PRESETS.find((p) => p.key === smurfThresholds.lowWinsPreset) || {}).shortLabel ||
        'Standard';
  const derankShort =
    smurfThresholds.derankRanks === 0
      ? 'Off'
      : (SMURF_DERANK_OPTIONS.find((o) => o.value === smurfThresholds.derankRanks) || {}).shortLabel ||
        smurfThresholds.derankRanks + '+ Ranks';
  const lookbackShort =
    (SMURF_LOOKBACK_OPTIONS.find((o) => o.value === smurfThresholds.seasonLookback) || {}).shortLabel ||
    'Back 2 Seasons';
  const dropSummary =
    smurfThresholds.derankRanks === 0
      ? 'Off'
      : derankShort +
        ' · ' +
        (smurfThresholds.seasonLookback === 0 ? 'Current' : smurfThresholds.seasonLookback + 'S');
  const riseShort =
    smurfThresholds.riseRanks === 0
      ? 'Off'
      : (SMURF_RISE_OPTIONS.find((o) => o.value === smurfThresholds.riseRanks) || {}).shortLabel ||
        smurfThresholds.riseRanks + '+ Ranks';
  const riseLookbackShort =
    (SMURF_RISE_LOOKBACK_OPTIONS.find((o) => o.value === smurfThresholds.riseLookback) || {}).shortLabel ||
    'Back 1 Season';
  const riseSummary =
    smurfThresholds.riseRanks === 0 ? 'Off' : riseShort + ' · ' + smurfThresholds.riseLookback + 'S';
  const streakShort =
    smurfThresholds.streakLength === 0
      ? 'Off'
      : (SMURF_STREAK_OPTIONS.find((o) => o.value === smurfThresholds.streakLength) || {}).shortLabel ||
        smurfThresholds.streakLength + '+ Games';

  return Menu.buildFromTemplate([
    { label: 'SmurfLeague HUD v' + APP_VERSION + ' (' + getTriggerHint() + ')', enabled: false },
    { type: 'separator' },
    {
      label: 'Getting Started...',
      click: () => openGettingStartedDialog(),
    },
    {
      label: 'Display...',
      click: () => openDisplaySettingsDialog('display'),
    },
    {
      label: 'Pin / Hide Overlay (' + hotkeyLabel + ')',
      click: () => toggleHudVisibility(),
    },
    {
      label: 'Controller Nav Focus Mode (' + navTriggerLabel + ')',
      type: 'checkbox',
      checked: state.controllerNavActive,
      click: () => toggleControllerNavMode(),
    },
    {
      label: 'Controls',
      submenu: [
        {
          label: 'Xbox Controller Mode',
          submenu: CONTROLLER_MODES.map((m) => ({
            label: m.label,
            type: 'radio',
            checked: state.controllerMode === m.key,
            click: () => setControllerMode(m.key),
          })),
        },
        {
          label: 'Xbox Controller Button (' + btnDef.key + ')',
          submenu: CONTROLLER_BUTTONS.map((b) => ({
            label: b.label,
            type: 'radio',
            checked: state.controllerButton === b.key,
            click: () => setControllerButton(b.key),
          })),
        },
        {
          label: 'Controller Focus Combo (' + effNavChord.shortLabel + ')',
          submenu: CONTROLLER_NAV_CHORDS.map((c) => {
            const itemEff = getEffectiveControllerNavChord(c);
            return {
              label: itemEff.label,
              type: 'radio',
              checked: state.controllerNavChord === c.key,
              click: () => setControllerNavChord(c.key),
            };
          }),
        },
        {
          label: 'Controller Only in Match / Lobby',
          type: 'checkbox',
          checked: state.controllerOnlyInMatch,
          click: () => {
            state.controllerOnlyInMatch = !state.controllerOnlyInMatch;
            if (
              state.controllerOnlyInMatch &&
              !isMatchOrLobbyActive() &&
              !state.manualPinned &&
              !state.isAuthMode
            ) {
              hideHudOverlay();
            }
            saveConfig();
            pushDesktopState();
            rebuildTrayMenu();
          },
        },
        { type: 'separator' },
        {
          label: 'Keyboard Toggle Hotkey (' + hotkeyLabel + ')',
          submenu: HOTKEY_PRESETS.map((accel) => ({
            label: formatHotkeyLabel(accel) + (accel === 'F9' ? ' (Default)' : ''),
            type: 'radio',
            checked: state.toggleHotkey === accel,
            click: () => registerToggleHotkey(accel),
          })),
        },
        {
          label: 'Controller Focus Hotkey (' + navHotkeyLabel + ')',
          submenu: NAV_HOTKEY_PRESETS.map((accel) => ({
            label: formatHotkeyLabel(accel) + (accel === 'F10' ? ' (Default)' : ''),
            type: 'radio',
            checked: formatHotkeyLabel(state.controllerNavHotkey) === formatHotkeyLabel(accel),
            click: () => registerControllerNavHotkey(accel),
          })),
        },
      ],
    },
    {
      label: 'Position',
      submenu: [
        {
          label: 'Under Match Timer (Default)',
          type: 'radio',
          checked: state.positionMode === 'underTimer',
          click: () => {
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
            saveConfig();
            pushDesktopState();
            rebuildTrayMenu();
          },
        },
        {
          label: 'Above Tab Scoreboard',
          type: 'radio',
          checked: state.positionMode === 'scoreboard',
          click: () => {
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
            saveConfig();
            pushDesktopState();
            rebuildTrayMenu();
          },
        },
        {
          label: 'Center Top',
          type: 'radio',
          checked: state.positionMode === 'centerTop',
          click: () => {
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
            saveConfig();
            rebuildTrayMenu();
          },
        },
        {
          label: 'Top-Left',
          type: 'radio',
          checked: state.positionMode === 'custom' && state.hudBounds.x === 16 && state.hudBounds.y === 16,
          click: () => {
            state.positionMode = 'custom';
            state.hasSavedPosition = true;
            state.hudBounds.x = 16;
            state.hudBounds.y = 16;
            if (state.hudWin && !state.hudWin.isDestroyed() && !state.isAuthMode) {
              setHudPositionProgrammatic(16, 16);
            }
            saveConfig();
            rebuildTrayMenu();
          },
        },
        { type: 'separator' },
        {
          label: 'Click-Through Lock (Ctrl+Shift+B)',
          type: 'checkbox',
          checked: state.clickThrough,
          click: () => setClickThroughMode(!state.clickThrough),
        },
        {
          label: 'Start Hidden on Launch',
          type: 'checkbox',
          checked: state.startHidden,
          click: () => {
            state.startHidden = !state.startHidden;
            saveConfig();
            pushDesktopState();
            rebuildTrayMenu();
          },
        },
      ],
    },
    {
      label: 'HUD Size',
      submenu: SCALE_PRESETS.map((preset) => ({
        label: preset.label,
        type: 'radio',
        checked: Math.abs(state.hudScale - preset.value) < 0.01,
        click: () => setHudScale(preset.value),
      })),
    },
    {
      label: 'HUD Opacity (' + state.bgOpacity + '%)',
      submenu: OPACITY_PRESETS.map((preset) => ({
        label: preset.label,
        type: 'radio',
        checked: state.bgOpacity === preset.value,
        click: () => setBgOpacity(preset.value),
      })),
    },
    {
      label: 'Controls...',
      click: () => openControlsSettingsDialog(),
    },
    {
      label: 'Data Sources...',
      submenu: [
        {
          label: 'Shared DB (Community Cache)',
          type: 'checkbox',
          checked: state.useSharedDb,
          click: () => setUseSharedDb(!state.useSharedDb),
        },
        {
          label: 'Replay Index (Replay & Rank Fallback)',
          type: 'checkbox',
          checked: state.useBallchasing,
          click: () => setUseBallchasing(!state.useBallchasing),
        },
      ],
    },
    {
      label:
        'Replay Auto-Upload (' +
        state.replayTriggerPrefix +
        ' prefix · ' +
        (state.ballchasingApiKey
          ? 'Personal Key'
          : state.accountAuthToken
            ? 'Server Relay'
            : 'Sign In Needed') +
        ')',
      submenu: [
        {
          label: state.ballchasingApiKey
            ? 'Configure Personal Key Override (' + maskBallchasingKey(state.ballchasingApiKey) + ')...'
            : 'Replay Auto-Upload & Optional Key...',
          click: () => openReplaySettingsDialog(),
        },
        { type: 'separator' },
        {
          label: 'Enrich All Locally + Upload ' + state.replayTriggerPrefix + '-Tagged (Keep Files — Default)',
          type: 'radio',
          checked: state.replayAutoUploadMode === 'tagged_keep',
          click: () => setReplayUploadConfig({ mode: 'tagged_keep' }),
        },
        {
          label: 'Enrich & Upload All Replays (Keep All Local Files)',
          type: 'radio',
          checked: state.replayAutoUploadMode === 'all_keep',
          click: () => setReplayUploadConfig({ mode: 'all_keep' }),
        },
        {
          label: 'Local Header Enrichment Only (No Upload, Keep Files)',
          type: 'radio',
          checked: state.replayAutoUploadMode === 'local_only',
          click: () => setReplayUploadConfig({ mode: 'local_only' }),
        },
        { type: 'separator' },
        {
          label: 'Upload & Auto-Delete ' + state.replayTriggerPrefix + '-Tagged Replays Only',
          type: 'radio',
          checked: state.replayAutoUploadMode === 'tagged_delete',
          click: () => setReplayUploadConfig({ mode: 'tagged_delete' }),
        },
        {
          label: 'Upload All Replays (Auto-Delete ' + state.replayTriggerPrefix + '-Tagged Only)',
          type: 'radio',
          checked: state.replayAutoUploadMode === 'all_keep_tagged_delete',
          click: () => setReplayUploadConfig({ mode: 'all_keep_tagged_delete' }),
        },
        {
          label: 'Off (Disable Replay Folder Watcher)',
          type: 'radio',
          checked: state.replayAutoUploadMode === 'off',
          click: () => setReplayUploadConfig({ mode: 'off' }),
        },
        { type: 'separator' },
        {
          label: 'Upload Visibility: Public (Shared Lobby Stats)',
          type: 'radio',
          checked: state.replayVisibility === 'public',
          click: () => setReplayUploadConfig({ visibility: 'public' }),
        },
        {
          label: 'Upload Visibility: Unlisted',
          type: 'radio',
          checked: state.replayVisibility === 'unlisted',
          click: () => setReplayUploadConfig({ visibility: 'unlisted' }),
        },
        {
          label: 'Upload Visibility: Private',
          type: 'radio',
          checked: state.replayVisibility === 'private',
          click: () => setReplayUploadConfig({ visibility: 'private' }),
        },
        { type: 'separator' },
        {
          label: 'Show Replay Save Reminders',
          type: 'checkbox',
          checked: state.showReplaySaveReminders,
          click: (item) => setReplayUploadConfig({ showReminders: Boolean(item.checked) }),
        },
        { type: 'separator' },
        {
          label: 'Scan Replay Folders Now',
          click: () => {
            void scanReplayFolders(true);
          },
        },
      ],
    },
    {
      label: 'Smurf Flag Thresholds',
      submenu: [
        {
          label: 'Customize Smurf Detection...',
          click: () => openSmurfSettingsDialog(),
        },
        { type: 'separator' },
        {
          label: 'Win / Loss Streak (' + streakShort + ')',
          submenu: SMURF_STREAK_OPTIONS.map((opt) => ({
            label: opt.label,
            type: 'radio',
            checked: smurfThresholds.streakLength === opt.value,
            click: () => setSmurfThresholds({ ...state.smurfThresholds, streakLength: opt.value }),
          })),
        },
        {
          label: 'Low Career Wins (' + winsShort + ')',
          submenu: SMURF_LOW_WINS_PRESETS.map((preset) => ({
            label: preset.label,
            type: 'radio',
            checked: smurfThresholds.lowWinsPreset === preset.key,
            click: () =>
              setSmurfThresholds({
                ...state.smurfThresholds,
                lowWinsPreset: preset.key,
                lowWinsMultiplier:
                  preset.key === 'strict' ? 1.5 : preset.key === 'relaxed' ? 0.5 : 1.0,
              }),
          })),
        },
        {
          label: 'Rank Drop (' + dropSummary + ')',
          submenu: [
            {
              label: 'Ranks (' + derankShort + ')',
              submenu: SMURF_DERANK_OPTIONS.map((opt) => ({
                label: opt.label,
                type: 'radio',
                checked: smurfThresholds.derankRanks === opt.value,
                click: () => setSmurfThresholds({ ...state.smurfThresholds, derankRanks: opt.value }),
              })),
            },
            {
              label: 'Timeframe (' + lookbackShort + ')',
              submenu: SMURF_LOOKBACK_OPTIONS.map((opt) => ({
                label: opt.label,
                type: 'radio',
                checked: smurfThresholds.seasonLookback === opt.value,
                click: () => setSmurfThresholds({ ...state.smurfThresholds, seasonLookback: opt.value }),
              })),
            },
          ],
        },
        {
          label: 'Rank Rise (' + riseSummary + ')',
          submenu: [
            {
              label: 'Ranks (' + riseShort + ')',
              submenu: SMURF_RISE_OPTIONS.map((opt) => ({
                label: opt.label,
                type: 'radio',
                checked: smurfThresholds.riseRanks === opt.value,
                click: () => setSmurfThresholds({ ...state.smurfThresholds, riseRanks: opt.value }),
              })),
            },
            {
              label: 'Timeframe (' + riseLookbackShort + ')',
              submenu: SMURF_RISE_LOOKBACK_OPTIONS.map((opt) => ({
                label: opt.label,
                type: 'radio',
                checked: smurfThresholds.riseLookback === opt.value,
                click: () => setSmurfThresholds({ ...state.smurfThresholds, riseLookback: opt.value }),
              })),
            },
          ],
        },
        { type: 'separator' },
        {
          label: 'Reset Thresholds to Default',
          click: () => setSmurfThresholds(DEFAULT_SMURF_THRESHOLDS),
        },
      ],
    },
    { type: 'separator' },
    {
      label: 'Reload HUD',
      click: () => {
        if (state.hudWin && !state.hudWin.isDestroyed()) {
          state.hudWin.loadURL(getOverlayUrl()).catch(() => {});
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Support on Patreon...',
      click: () => {
        openSafeExternalUrl(PATREON_MEMBERSHIP_URL);
      },
    },
    ...(state.accountAuthToken
      ? [
          {
            label: 'Report Bug / Feedback...',
            click: () => {
              if (state.hudWin && !state.hudWin.isDestroyed()) {
                if (!state.hudWin.isVisible()) {
                  state.hudWin.show();
                }
                state.hudWin.focus();
                state.hudWin.webContents.send('boostline:open-feedback-dialog');
              }
            },
          },
        ]
      : []),
    {
      label: 'Check for App Update (v' + APP_VERSION + ')',
      click: () => {
        void checkForAppUpdate(true);
      },
    },
    { type: 'separator' },
    {
      label: 'Quit SmurfLeague HUD',
      click: () => app.quit(),
    },
  ]);
}

function rebuildTrayMenu() {
  if (!state.tray) return;
  state.tray.setContextMenu(buildSettingsMenu());
}

state.hooks.rebuildTrayMenu = rebuildTrayMenu;
state.hooks.updateTrayTooltip = updateTrayTooltip;

module.exports = {
  createTrayIcon,
  updateTrayTooltip,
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
};
