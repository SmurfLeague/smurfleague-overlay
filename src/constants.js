const crypto = require('crypto');
const os = require('os');

const APP_VERSION = process.env.SMURFLEAGUE_VERSION || '1.6.61';
const TARGET_ELECTRON_VER = '45.8.2';
const RUNTIME_UPGRADE_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const ROOM_CODE = (process.env.SMURFLEAGUE_ROOM_CODE || 'LIVE')
  .trim()
  .toUpperCase()
  .replace(/[^A-Z0-9_-]/g, '')
  .slice(0, 24) || 'LIVE';
const APP_ORIGIN = (process.env.SMURFLEAGUE_ORIGIN || 'https://smurf-league.com').replace(/\/+$/, '');
const PINNED_UPDATER_PUBLIC_KEY_PEM = (process.env.SMURFLEAGUE_UPDATER_PUBKEY || '').trim();

const UPDATE_ALLOWED_FILES = new Set([
  'README.txt',
  'Start-SmurfLeague-HUD.bat',
  'Start-BoostLine-HUD.bat',
  'preload.js',
  'main.js',
  'package.json',
]);

const UPDATE_WRITE_ORDER = [
  'README.txt',
  'Start-SmurfLeague-HUD.bat',
  'preload.js',
  'main.js',
  'package.json',
];

const DESKTOP_DEVICE_HASH = crypto
  .createHash('sha256')
  .update([os.hostname(), os.platform(), os.arch(), os.homedir()].join('|'))
  .digest('hex')
  .slice(0, 32);

const DEFAULT_WIDTH = 1120;
const DEFAULT_HEIGHT = 176;
const REPLAY_REMINDER_BACK_HOLD_MS = 450;
const REPLAY_REMINDER_PRE_HOLD_SUPPRESS_MS = 2500;
const PIN_OVERLAY_HOLD_MS = 10000;
const PINNED_UNPIN_HOLD_MS = 5000;
const MAX_MANUAL_REPLAY_BYTES = 8 * 1024 * 1024;
const VALID_PLATFORMS = new Set(['pc', 'steam', 'psn', 'xbl', 'switch']);

const HOTKEY_PRESETS = ['F9', 'F8', 'F10', 'Insert', 'Alt+H', 'CommandOrControl+Shift+H'];
const NAV_HOTKEY_PRESETS = ['F10', 'F11', 'CommandOrControl+Shift+G', 'CommandOrControl+Shift+N', 'Alt+G'];

const SCALE_PRESETS = [
  { label: '85% (Compact)', value: 0.85 },
  { label: '100% (Large - Default)', value: 1.0 },
  { label: '115% (Extra Large)', value: 1.15 },
  { label: '130% (Huge)', value: 1.3 },
];

const OPACITY_PRESETS = [
  { label: '20%', value: 20 },
  { label: '40% (Default)', value: 40 },
  { label: '60%', value: 60 },
  { label: '80%', value: 80 },
  { label: '100% (Solid)', value: 100 },
];

const CONTROLLER_MODES = [
  { key: 'hold', label: 'Hold Button to Show (Scoreboard Sync - Default)' },
  { key: 'toggle', label: 'Press Button to Toggle' },
  { key: 'off', label: 'Off (Keyboard Only)' },
];

const CONTROLLER_BUTTONS = [
  { key: 'RB', label: 'RB (Right Bumper - Default)', mask: 0x0200 },
  { key: 'LB', label: 'LB (Left Bumper)', mask: 0x0100 },
  { key: 'BACK', label: 'View / Back', mask: 0x0020 },
  { key: 'START', label: 'Menu / Start', mask: 0x0010 },
  { key: 'L3', label: 'L3 (Left Stick Click)', mask: 0x0040 },
  { key: 'R3', label: 'R3 (Right Stick Click)', mask: 0x0080 },
  { key: 'DPAD_UP', label: 'D-Pad Up', mask: 0x0001 },
  { key: 'DPAD_DOWN', label: 'D-Pad Down', mask: 0x0002 },
  { key: 'DPAD_LEFT', label: 'D-Pad Left', mask: 0x0004 },
  { key: 'DPAD_RIGHT', label: 'D-Pad Right', mask: 0x0008 },
];

const INSPECT_CONTROLLER_BUTTONS = [
  { key: 'OFF', label: 'Off (Default — Use Tap A in Controller Nav)', mask: 0 },
  { key: 'L3', label: 'L3 (Left Stick Click)', mask: 0x0040 },
  { key: 'R3', label: 'R3 (Right Stick Click)', mask: 0x0080 },
  { key: 'LB', label: 'LB (Left Bumper)', mask: 0x0100 },
  { key: 'RB', label: 'RB (Right Bumper)', mask: 0x0200 },
  { key: 'BACK', label: 'View / Back', mask: 0x0020 },
  { key: 'START', label: 'Menu / Start', mask: 0x0010 },
  { key: 'DPAD_UP', label: 'D-Pad Up', mask: 0x0001 },
  { key: 'DPAD_DOWN', label: 'D-Pad Down', mask: 0x0002 },
  { key: 'DPAD_LEFT', label: 'D-Pad Left', mask: 0x0004 },
  { key: 'DPAD_RIGHT', label: 'D-Pad Right', mask: 0x0008 },
];

const CONTROLLER_NAV_CHORDS = [
  { key: 'SCOREBOARD_L3', shortLabel: 'Hold RB+L3 0.5s', label: 'Hold Scoreboard + L3 0.5s (Default)', mask: 0x0040, useScoreboardBtn: true, holdMs: 500 },
  { key: 'SCOREBOARD_L3_R3', shortLabel: 'Hold RB+L3+R3', label: 'Hold Scoreboard + L3 + R3', mask: 0x0040 | 0x0080, useScoreboardBtn: true, holdMs: 60 },
  { key: 'LB_RB_LT_RT', shortLabel: 'LB+RB+LT+RT', label: 'LB + RB + LT + RT', mask: 0x0100 | 0x0200 | 0x100000 | 0x200000 },
  { key: 'LB_RB_L3_R3', shortLabel: 'LB+RB+L3+R3', label: 'LB + RB + L3 + R3', mask: 0x0100 | 0x0200 | 0x0040 | 0x0080 },
  { key: 'L3_R3', shortLabel: 'L3+R3', label: 'L3 + R3 (Both Sticks Click)', mask: 0x0040 | 0x0080 },
  { key: 'LB_RB_BACK', shortLabel: 'LB+RB+View', label: 'LB + RB + View / Back', mask: 0x0100 | 0x0200 | 0x0020 },
  { key: 'OFF', shortLabel: 'Off', label: 'Off (Keyboard Hotkey Only)', mask: 0 },
];

const SMURF_LOW_WINS_PRESETS = [
  { key: 'strict', shortLabel: 'Strict (1.5x)', label: 'Strict (1.5x · e.g. <1,350 Champ)' },
  { key: 'standard', shortLabel: 'Standard', label: 'Standard (Default · e.g. <900 Champ)' },
  { key: 'relaxed', shortLabel: 'Relaxed (0.5x)', label: 'Relaxed (0.5x · e.g. <450 Champ)' },
  { key: 'off', shortLabel: 'Off', label: 'Off (Ignore Career Wins)' },
];

const SMURF_DERANK_OPTIONS = [
  { value: 0.5, shortLabel: '0.5+ Ranks', label: '0.5+ Ranks (2+ Tiers · Very Strict)' },
  { value: 1, shortLabel: '1+ Rank', label: '1+ Rank (3+ Tiers · Strict)' },
  { value: 1.5, shortLabel: '1.5+ Ranks', label: '1.5+ Ranks (5+ Tiers)' },
  { value: 2, shortLabel: '2+ Ranks', label: '2+ Ranks (6+ Tiers · Default)' },
  { value: 2.5, shortLabel: '2.5+ Ranks', label: '2.5+ Ranks (8+ Tiers)' },
  { value: 3, shortLabel: '3+ Ranks', label: '3+ Ranks (9+ Tiers · Extreme)' },
  { value: 0, shortLabel: 'Off', label: 'Off (Ignore Rank Drops)' },
];

const SMURF_LOOKBACK_OPTIONS = [
  { value: 0, shortLabel: 'Current Season', label: 'Current Season Only (0 Past)' },
  { value: 1, shortLabel: 'Back 1 Season', label: 'Back 1 Season (Last ~3–4 Mo)' },
  { value: 2, shortLabel: 'Back 2 Seasons', label: 'Back 2 Seasons (~6–8 Mo)' },
  { value: 3, shortLabel: 'Back 3 Seasons', label: 'Back 3 Seasons (~9–12 Mo)' },
  { value: 4, shortLabel: 'Back 4 Seasons', label: 'Back 4 Seasons (~12–15 Mo)' },
  { value: 5, shortLabel: 'Back 5 Seasons', label: 'Back 5 Seasons (Default · ~15–18 Mo)' },
];

const SMURF_RISE_OPTIONS = [
  { value: 0.5, shortLabel: '0.5+ Ranks', label: '0.5+ Ranks (2+ Tiers · Very Strict)' },
  { value: 1, shortLabel: '1+ Rank', label: '1+ Rank (3+ Tiers · Strict)' },
  { value: 1.5, shortLabel: '1.5+ Ranks', label: '1.5+ Ranks (5+ Tiers)' },
  { value: 2, shortLabel: '2+ Ranks', label: '2+ Ranks (6+ Tiers · Default)' },
  { value: 2.5, shortLabel: '2.5+ Ranks', label: '2.5+ Ranks (8+ Tiers)' },
  { value: 3, shortLabel: '3+ Ranks', label: '3+ Ranks (9+ Tiers · Extreme)' },
  { value: 0, shortLabel: 'Off', label: 'Off (Ignore Rank Rises)' },
];

const SMURF_RISE_LOOKBACK_OPTIONS = [
  { value: 1, shortLabel: 'Back 1 Season', label: 'Back 1 Season (Default · Last ~3–4 Mo)' },
  { value: 2, shortLabel: 'Back 2 Seasons', label: 'Back 2 Seasons (~6–8 Mo)' },
  { value: 3, shortLabel: 'Back 3 Seasons', label: 'Back 3 Seasons (~9–12 Mo)' },
  { value: 4, shortLabel: 'Back 4 Seasons', label: 'Back 4 Seasons (~12–15 Mo)' },
  { value: 5, shortLabel: 'Back 5 Seasons', label: 'Back 5 Seasons (~15–18 Mo)' },
];

const SMURF_STREAK_OPTIONS = [
  { value: 6, shortLabel: '6+ Games', label: '6+ Win / Loss Streak' },
  { value: 8, shortLabel: '8+ Games', label: '8+ Win / Loss Streak' },
  { value: 10, shortLabel: '10+ Games', label: '10+ Win / Loss Streak (Default)' },
  { value: 12, shortLabel: '12+ Games', label: '12+ Win / Loss Streak' },
  { value: 15, shortLabel: '15+ Games', label: '15+ Win / Loss Streak' },
  { value: 0, shortLabel: 'Off', label: 'Off (Ignore Streaks)' },
];

const DEFAULT_SMURF_THRESHOLDS = {
  detectionMode: 'balanced',
  lowWinsPreset: 'standard',
  lowWinsMultiplier: 1.0,
  lowWinsIncludeGold: true,
  lowWinsSingleMinTier: 10,
  derankRanks: 2,
  seasonLookback: 5,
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
};

const VALID_CUSTOM_RULE_METRICS = new Set([
  'current_mode',
  'current_rank',
  'peak_rank',
  'career_wins',
  'streak',
  'streak_abs',
  'goal_shot_ratio',
  'goals_per_win',
  'assist_share_pct',
  'goal_share_pct',
  'save_share_pct',
  'rank_drop_ranks',
  'rank_rise_ranks',
  'duel_above_team_ranks',
  'party_rank_spread',
  'current_mmr',
  'casual_mmr',
  'casual_mmr_gap',
  'career_goals',
  'career_shots',
  'mvp_win_ratio',
  'career_matches_played',
  'season_matches_played',
  'estimated_win_rate',
  'season_reward_level',
]);

const VALID_CUSTOM_RULE_OPERATORS = new Set([
  'equals',
  'not_equals',
  'gt',
  'gte',
  'lt',
  'lte',
]);

const BC_STANDARD_BRACKETS = [
  { tierIndex: 1, tierName: 'Bronze I', minMmr: 0, divFloorMmr: 100, maxMmr: 168 },
  { tierIndex: 2, tierName: 'Bronze II', minMmr: 169, maxMmr: 222 },
  { tierIndex: 3, tierName: 'Bronze III', minMmr: 223, maxMmr: 288 },
  { tierIndex: 4, tierName: 'Silver I', minMmr: 289, maxMmr: 354 },
  { tierIndex: 5, tierName: 'Silver II', minMmr: 355, maxMmr: 414 },
  { tierIndex: 6, tierName: 'Silver III', minMmr: 415, maxMmr: 474 },
  { tierIndex: 7, tierName: 'Gold I', minMmr: 475, maxMmr: 534 },
  { tierIndex: 8, tierName: 'Gold II', minMmr: 535, maxMmr: 594 },
  { tierIndex: 9, tierName: 'Gold III', minMmr: 595, maxMmr: 654 },
  { tierIndex: 10, tierName: 'Platinum I', minMmr: 655, maxMmr: 714 },
  { tierIndex: 11, tierName: 'Platinum II', minMmr: 715, maxMmr: 774 },
  { tierIndex: 12, tierName: 'Platinum III', minMmr: 775, maxMmr: 834 },
  { tierIndex: 13, tierName: 'Diamond I', minMmr: 835, maxMmr: 914 },
  { tierIndex: 14, tierName: 'Diamond II', minMmr: 915, maxMmr: 994 },
  { tierIndex: 15, tierName: 'Diamond III', minMmr: 995, maxMmr: 1074 },
  { tierIndex: 16, tierName: 'Champion I', minMmr: 1075, maxMmr: 1194 },
  { tierIndex: 17, tierName: 'Champion II', minMmr: 1195, maxMmr: 1314 },
  { tierIndex: 18, tierName: 'Champion III', minMmr: 1315, maxMmr: 1434 },
  { tierIndex: 19, tierName: 'Grand Champion I', minMmr: 1435, maxMmr: 1574 },
  { tierIndex: 20, tierName: 'Grand Champion II', minMmr: 1575, maxMmr: 1714 },
  { tierIndex: 21, tierName: 'Grand Champion III', minMmr: 1715, maxMmr: 1859 },
  { tierIndex: 22, tierName: 'Supersonic Legend', minMmr: 1860, maxMmr: 2600 },
];

const BC_DUEL_BRACKETS = [
  { tierIndex: 1, tierName: 'Bronze I', minMmr: 0, divFloorMmr: 95, maxMmr: 154 },
  { tierIndex: 2, tierName: 'Bronze II', minMmr: 155, maxMmr: 214 },
  { tierIndex: 3, tierName: 'Bronze III', minMmr: 215, maxMmr: 274 },
  { tierIndex: 4, tierName: 'Silver I', minMmr: 275, maxMmr: 324 },
  { tierIndex: 5, tierName: 'Silver II', minMmr: 325, maxMmr: 384 },
  { tierIndex: 6, tierName: 'Silver III', minMmr: 385, maxMmr: 439 },
  { tierIndex: 7, tierName: 'Gold I', minMmr: 440, maxMmr: 514 },
  { tierIndex: 8, tierName: 'Gold II', minMmr: 515, maxMmr: 574 },
  { tierIndex: 9, tierName: 'Gold III', minMmr: 575, maxMmr: 634 },
  { tierIndex: 10, tierName: 'Platinum I', minMmr: 635, maxMmr: 694 },
  { tierIndex: 11, tierName: 'Platinum II', minMmr: 695, maxMmr: 754 },
  { tierIndex: 12, tierName: 'Platinum III', minMmr: 755, maxMmr: 814 },
  { tierIndex: 13, tierName: 'Diamond I', minMmr: 815, maxMmr: 874 },
  { tierIndex: 14, tierName: 'Diamond II', minMmr: 875, maxMmr: 934 },
  { tierIndex: 15, tierName: 'Diamond III', minMmr: 935, maxMmr: 994 },
  { tierIndex: 16, tierName: 'Champion I', minMmr: 995, maxMmr: 1054 },
  { tierIndex: 17, tierName: 'Champion II', minMmr: 1055, maxMmr: 1114 },
  { tierIndex: 18, tierName: 'Champion III', minMmr: 1115, maxMmr: 1174 },
  { tierIndex: 19, tierName: 'Grand Champion I', minMmr: 1175, maxMmr: 1234 },
  { tierIndex: 20, tierName: 'Grand Champion II', minMmr: 1235, maxMmr: 1294 },
  { tierIndex: 21, tierName: 'Grand Champion III', minMmr: 1295, maxMmr: 1354 },
  { tierIndex: 22, tierName: 'Supersonic Legend', minMmr: 1355, maxMmr: 2000 },
];

const BC_TOURNAMENT_BRACKETS = [
  { tierIndex: 1, tierName: 'Bronze I', minMmr: 0, divFloorMmr: 100, maxMmr: 164 },
  { tierIndex: 2, tierName: 'Bronze II', minMmr: 165, maxMmr: 221 },
  { tierIndex: 3, tierName: 'Bronze III', minMmr: 222, maxMmr: 288 },
  { tierIndex: 4, tierName: 'Silver I', minMmr: 289, maxMmr: 354 },
  { tierIndex: 5, tierName: 'Silver II', minMmr: 355, maxMmr: 414 },
  { tierIndex: 6, tierName: 'Silver III', minMmr: 415, maxMmr: 474 },
  { tierIndex: 7, tierName: 'Gold I', minMmr: 475, maxMmr: 534 },
  { tierIndex: 8, tierName: 'Gold II', minMmr: 535, maxMmr: 594 },
  { tierIndex: 9, tierName: 'Gold III', minMmr: 595, maxMmr: 654 },
  { tierIndex: 10, tierName: 'Platinum I', minMmr: 655, maxMmr: 714 },
  { tierIndex: 11, tierName: 'Platinum II', minMmr: 715, maxMmr: 774 },
  { tierIndex: 12, tierName: 'Platinum III', minMmr: 775, maxMmr: 834 },
  { tierIndex: 13, tierName: 'Diamond I', minMmr: 835, maxMmr: 914 },
  { tierIndex: 14, tierName: 'Diamond II', minMmr: 915, maxMmr: 994 },
  { tierIndex: 15, tierName: 'Diamond III', minMmr: 995, maxMmr: 1074 },
  { tierIndex: 16, tierName: 'Champion I', minMmr: 1075, maxMmr: 1194 },
  { tierIndex: 17, tierName: 'Champion II', minMmr: 1195, maxMmr: 1314 },
  { tierIndex: 18, tierName: 'Champion III', minMmr: 1315, maxMmr: 1434 },
  { tierIndex: 19, tierName: 'Grand Champion I', minMmr: 1435, maxMmr: 1574 },
  { tierIndex: 20, tierName: 'Grand Champion II', minMmr: 1575, maxMmr: 1714 },
  { tierIndex: 21, tierName: 'Grand Champion III', minMmr: 1715, maxMmr: 1859 },
  { tierIndex: 22, tierName: 'Supersonic Legend', minMmr: 1860, maxMmr: 2600 },
];

const BC_HOOPS_BRACKETS = [
  { tierIndex: 1, tierName: 'Bronze I', minMmr: 0, divFloorMmr: 130, maxMmr: 214 },
  { tierIndex: 2, tierName: 'Bronze II', minMmr: 215, maxMmr: 274 },
  { tierIndex: 3, tierName: 'Bronze III', minMmr: 275, maxMmr: 329 },
  { tierIndex: 4, tierName: 'Silver I', minMmr: 330, maxMmr: 384 },
  { tierIndex: 5, tierName: 'Silver II', minMmr: 385, maxMmr: 434 },
  { tierIndex: 6, tierName: 'Silver III', minMmr: 435, maxMmr: 474 },
  { tierIndex: 7, tierName: 'Gold I', minMmr: 475, maxMmr: 529 },
  { tierIndex: 8, tierName: 'Gold II', minMmr: 530, maxMmr: 579 },
  { tierIndex: 9, tierName: 'Gold III', minMmr: 580, maxMmr: 629 },
  { tierIndex: 10, tierName: 'Platinum I', minMmr: 630, maxMmr: 689 },
  { tierIndex: 11, tierName: 'Platinum II', minMmr: 690, maxMmr: 749 },
  { tierIndex: 12, tierName: 'Platinum III', minMmr: 750, maxMmr: 809 },
  { tierIndex: 13, tierName: 'Diamond I', minMmr: 810, maxMmr: 854 },
  { tierIndex: 14, tierName: 'Diamond II', minMmr: 855, maxMmr: 899 },
  { tierIndex: 15, tierName: 'Diamond III', minMmr: 900, maxMmr: 944 },
  { tierIndex: 16, tierName: 'Champion I', minMmr: 945, maxMmr: 994 },
  { tierIndex: 17, tierName: 'Champion II', minMmr: 995, maxMmr: 1044 },
  { tierIndex: 18, tierName: 'Champion III', minMmr: 1045, maxMmr: 1089 },
  { tierIndex: 19, tierName: 'Grand Champion I', minMmr: 1090, maxMmr: 1149 },
  { tierIndex: 20, tierName: 'Grand Champion II', minMmr: 1150, maxMmr: 1209 },
  { tierIndex: 21, tierName: 'Grand Champion III', minMmr: 1210, maxMmr: 1269 },
  { tierIndex: 22, tierName: 'Supersonic Legend', minMmr: 1270, maxMmr: 2000 },
];

const BC_RUMBLE_BRACKETS = [
  { tierIndex: 1, tierName: 'Bronze I', minMmr: 0, divFloorMmr: 85, maxMmr: 144 },
  { tierIndex: 2, tierName: 'Bronze II', minMmr: 145, maxMmr: 204 },
  { tierIndex: 3, tierName: 'Bronze III', minMmr: 205, maxMmr: 264 },
  { tierIndex: 4, tierName: 'Silver I', minMmr: 265, maxMmr: 324 },
  { tierIndex: 5, tierName: 'Silver II', minMmr: 325, maxMmr: 389 },
  { tierIndex: 6, tierName: 'Silver III', minMmr: 390, maxMmr: 449 },
  { tierIndex: 7, tierName: 'Gold I', minMmr: 450, maxMmr: 504 },
  { tierIndex: 8, tierName: 'Gold II', minMmr: 505, maxMmr: 564 },
  { tierIndex: 9, tierName: 'Gold III', minMmr: 565, maxMmr: 624 },
  { tierIndex: 10, tierName: 'Platinum I', minMmr: 625, maxMmr: 689 },
  { tierIndex: 11, tierName: 'Platinum II', minMmr: 690, maxMmr: 749 },
  { tierIndex: 12, tierName: 'Platinum III', minMmr: 750, maxMmr: 814 },
  { tierIndex: 13, tierName: 'Diamond I', minMmr: 815, maxMmr: 874 },
  { tierIndex: 14, tierName: 'Diamond II', minMmr: 875, maxMmr: 934 },
  { tierIndex: 15, tierName: 'Diamond III', minMmr: 935, maxMmr: 994 },
  { tierIndex: 16, tierName: 'Champion I', minMmr: 995, maxMmr: 1054 },
  { tierIndex: 17, tierName: 'Champion II', minMmr: 1055, maxMmr: 1114 },
  { tierIndex: 18, tierName: 'Champion III', minMmr: 1115, maxMmr: 1174 },
  { tierIndex: 19, tierName: 'Grand Champion I', minMmr: 1175, maxMmr: 1234 },
  { tierIndex: 20, tierName: 'Grand Champion II', minMmr: 1235, maxMmr: 1294 },
  { tierIndex: 21, tierName: 'Grand Champion III', minMmr: 1295, maxMmr: 1354 },
  { tierIndex: 22, tierName: 'Supersonic Legend', minMmr: 1355, maxMmr: 2000 },
];

const BC_DROPSHOT_BRACKETS = [
  { tierIndex: 1, tierName: 'Bronze I', minMmr: 0, divFloorMmr: 100, maxMmr: 174 },
  { tierIndex: 2, tierName: 'Bronze II', minMmr: 175, maxMmr: 234 },
  { tierIndex: 3, tierName: 'Bronze III', minMmr: 235, maxMmr: 294 },
  { tierIndex: 4, tierName: 'Silver I', minMmr: 295, maxMmr: 354 },
  { tierIndex: 5, tierName: 'Silver II', minMmr: 355, maxMmr: 399 },
  { tierIndex: 6, tierName: 'Silver III', minMmr: 400, maxMmr: 449 },
  { tierIndex: 7, tierName: 'Gold I', minMmr: 450, maxMmr: 499 },
  { tierIndex: 8, tierName: 'Gold II', minMmr: 500, maxMmr: 549 },
  { tierIndex: 9, tierName: 'Gold III', minMmr: 550, maxMmr: 599 },
  { tierIndex: 10, tierName: 'Platinum I', minMmr: 600, maxMmr: 649 },
  { tierIndex: 11, tierName: 'Platinum II', minMmr: 650, maxMmr: 699 },
  { tierIndex: 12, tierName: 'Platinum III', minMmr: 700, maxMmr: 749 },
  { tierIndex: 13, tierName: 'Diamond I', minMmr: 750, maxMmr: 799 },
  { tierIndex: 14, tierName: 'Diamond II', minMmr: 800, maxMmr: 849 },
  { tierIndex: 15, tierName: 'Diamond III', minMmr: 850, maxMmr: 899 },
  { tierIndex: 16, tierName: 'Champion I', minMmr: 900, maxMmr: 944 },
  { tierIndex: 17, tierName: 'Champion II', minMmr: 945, maxMmr: 984 },
  { tierIndex: 18, tierName: 'Champion III', minMmr: 985, maxMmr: 1034 },
  { tierIndex: 19, tierName: 'Grand Champion I', minMmr: 1035, maxMmr: 1094 },
  { tierIndex: 20, tierName: 'Grand Champion II', minMmr: 1095, maxMmr: 1154 },
  { tierIndex: 21, tierName: 'Grand Champion III', minMmr: 1155, maxMmr: 1214 },
  { tierIndex: 22, tierName: 'Supersonic Legend', minMmr: 1215, maxMmr: 2000 },
];

const BC_SNOWDAY_BRACKETS = [
  { tierIndex: 1, tierName: 'Bronze I', minMmr: 0, divFloorMmr: 115, maxMmr: 199 },
  { tierIndex: 2, tierName: 'Bronze II', minMmr: 200, maxMmr: 259 },
  { tierIndex: 3, tierName: 'Bronze III', minMmr: 260, maxMmr: 314 },
  { tierIndex: 4, tierName: 'Silver I', minMmr: 315, maxMmr: 369 },
  { tierIndex: 5, tierName: 'Silver II', minMmr: 370, maxMmr: 429 },
  { tierIndex: 6, tierName: 'Silver III', minMmr: 430, maxMmr: 479 },
  { tierIndex: 7, tierName: 'Gold I', minMmr: 480, maxMmr: 534 },
  { tierIndex: 8, tierName: 'Gold II', minMmr: 535, maxMmr: 584 },
  { tierIndex: 9, tierName: 'Gold III', minMmr: 585, maxMmr: 634 },
  { tierIndex: 10, tierName: 'Platinum I', minMmr: 635, maxMmr: 689 },
  { tierIndex: 11, tierName: 'Platinum II', minMmr: 690, maxMmr: 744 },
  { tierIndex: 12, tierName: 'Platinum III', minMmr: 745, maxMmr: 799 },
  { tierIndex: 13, tierName: 'Diamond I', minMmr: 800, maxMmr: 849 },
  { tierIndex: 14, tierName: 'Diamond II', minMmr: 850, maxMmr: 899 },
  { tierIndex: 15, tierName: 'Diamond III', minMmr: 900, maxMmr: 949 },
  { tierIndex: 16, tierName: 'Champion I', minMmr: 950, maxMmr: 999 },
  { tierIndex: 17, tierName: 'Champion II', minMmr: 1000, maxMmr: 1049 },
  { tierIndex: 18, tierName: 'Champion III', minMmr: 1050, maxMmr: 1094 },
  { tierIndex: 19, tierName: 'Grand Champion I', minMmr: 1095, maxMmr: 1154 },
  { tierIndex: 20, tierName: 'Grand Champion II', minMmr: 1155, maxMmr: 1214 },
  { tierIndex: 21, tierName: 'Grand Champion III', minMmr: 1215, maxMmr: 1274 },
  { tierIndex: 22, tierName: 'Supersonic Legend', minMmr: 1275, maxMmr: 2000 },
];

module.exports = {
  APP_VERSION,
  TARGET_ELECTRON_VER,
  RUNTIME_UPGRADE_COOLDOWN_MS,
  ROOM_CODE,
  APP_ORIGIN,
  PINNED_UPDATER_PUBLIC_KEY_PEM,
  UPDATE_ALLOWED_FILES,
  UPDATE_WRITE_ORDER,
  DESKTOP_DEVICE_HASH,
  DEFAULT_WIDTH,
  DEFAULT_HEIGHT,
  REPLAY_REMINDER_BACK_HOLD_MS,
  REPLAY_REMINDER_PRE_HOLD_SUPPRESS_MS,
  PIN_OVERLAY_HOLD_MS,
  PINNED_UNPIN_HOLD_MS,
  MAX_MANUAL_REPLAY_BYTES,
  VALID_PLATFORMS,
  HOTKEY_PRESETS,
  NAV_HOTKEY_PRESETS,
  SCALE_PRESETS,
  OPACITY_PRESETS,
  CONTROLLER_MODES,
  CONTROLLER_BUTTONS,
  INSPECT_CONTROLLER_BUTTONS,
  CONTROLLER_NAV_CHORDS,
  SMURF_LOW_WINS_PRESETS,
  SMURF_DERANK_OPTIONS,
  SMURF_LOOKBACK_OPTIONS,
  SMURF_RISE_OPTIONS,
  SMURF_RISE_LOOKBACK_OPTIONS,
  SMURF_STREAK_OPTIONS,
  DEFAULT_SMURF_THRESHOLDS,
  VALID_CUSTOM_RULE_METRICS,
  VALID_CUSTOM_RULE_OPERATORS,
  BC_STANDARD_BRACKETS,
  BC_DUEL_BRACKETS,
  BC_TOURNAMENT_BRACKETS,
  BC_HOOPS_BRACKETS,
  BC_RUMBLE_BRACKETS,
  BC_DROPSHOT_BRACKETS,
  BC_SNOWDAY_BRACKETS,
};
