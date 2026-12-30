const { BrowserWindow } = require('electron');

const {
  REPLAY_REMINDER_BACK_HOLD_MS,
  REPLAY_REMINDER_PRE_HOLD_SUPPRESS_MS,
} = require('./constants');
const {
  state,
  clearReplayReminderBackHoldTimer,
  clampHoldMs,
  getReplayBackButtonDef,
} = require('./state');
const { getActiveDisplay } = require('./windowLayout');

function closeReplayReminderWindow() {
  clearReplayReminderBackHoldTimer();
  if (state.replayReminderTimer) {
    clearTimeout(state.replayReminderTimer);
    state.replayReminderTimer = null;
  }
  if (state.replayReminderWin && !state.replayReminderWin.isDestroyed()) {
    try {
      state.replayReminderWin.close();
    } catch {
      // Ignore close errors
    }
  }
  state.replayReminderWin = null;
}

function canShowAutomaticReplayReminder() {
  if (!state.showReplaySaveReminders) return false;
  if (state.replayAutoUploadMode === 'off') return false;
  if (!state.accountAuthToken && !state.ballchasingApiKey) return false;
  return true;
}

function showReplayReminderPopup(payload) {
  if (!payload?.isTest && !canShowAutomaticReplayReminder()) {
    closeReplayReminderWindow();
    return;
  }
  const nowPopupMs = Date.now();
  const activeReplayBackBtn = getReplayBackButtonDef();
  const activeReplayBackHoldMs = clampHoldMs(
    state.controllerReplayBackHoldMs,
    REPLAY_REMINDER_BACK_HOLD_MS,
    3000
  );
  const backAlreadyHeldLongEnough =
    state.backHoldStartedAtMs > 0 &&
    !state.navChordLatched &&
    activeReplayBackBtn &&
    activeReplayBackBtn.mask !== 0 &&
    (state.lastRawControllerMask & activeReplayBackBtn.mask) !== 0 &&
    nowPopupMs - state.backHoldStartedAtMs >= activeReplayBackHoldMs;
  const recentlySavedViaBack =
    state.lastBackSaveDismissAtMs > 0 &&
    nowPopupMs - state.lastBackSaveDismissAtMs < REPLAY_REMINDER_PRE_HOLD_SUPPRESS_MS;
  if (!payload?.isTest && (backAlreadyHeldLongEnough || recentlySavedViaBack)) {
    closeReplayReminderWindow();
    return;
  }
  closeReplayReminderWindow();
  try {
    const display = getActiveDisplay();
    const wa = display.workArea;
    const winW = Math.min(488, Math.max(368, wa.width - 32));
    const winH = 126;
    const x = Math.round(wa.x + (wa.width - winW) / 2);
    const y = Math.round(wa.y + (wa.height - winH) * 0.48);

    const reminderFamily =
      payload?.controllerFamily === 'playstation' || payload?.controllerFamily === 'xbox'
        ? payload.controllerFamily
        : state.detectedControllerFamily === 'playstation'
          ? 'playstation'
          : 'xbox';
    const saveButtonLabel = reminderFamily === 'playstation' ? 'SHARE' : 'VIEW';
    const saveButtonIconSvg =
      reminderFamily === 'playstation'
        ? '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#bae6fd" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v4.2M7.2 4.8l2.2 3.1M16.8 4.8l-2.2 3.1"/><rect x="8.5" y="10.5" width="7" height="10.5" rx="3.5"/></svg>'
        : '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#bae6fd" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M5 14.5H4.5A1.5 1.5 0 0 1 3 13V5.5A1.5 1.5 0 0 1 4.5 4H13a1.5 1.5 0 0 1 1.5 1.5V6"/><rect x="9" y="9" width="12" height="11" rx="1.6"/></svg>';

    let subtitle = 'Capture the match replay now while the lobby is active';
    if (state.replayAutoUploadMode === 'tagged_keep' || state.replayAutoUploadMode === 'tagged_delete') {
      subtitle = '';
    } else if (
      state.replayAutoUploadMode === 'all_keep' ||
      state.replayAutoUploadMode === 'all_keep_tagged_delete'
    ) {
      subtitle = 'Auto-upload is ready — saved replays sync automatically after the match';
    } else if (state.replayAutoUploadMode === 'local_only') {
      subtitle = 'Saved replays will be analyzed locally for mechanics & rank progress';
    }

    const blueG =
      typeof payload?.blueGoals === 'number' && Number.isFinite(payload.blueGoals)
        ? Math.max(0, Math.round(payload.blueGoals))
        : null;
    const orangeG =
      typeof payload?.orangeGoals === 'number' && Number.isFinite(payload.orangeGoals)
        ? Math.max(0, Math.round(payload.orangeGoals))
        : null;
    const scorePill =
      blueG !== null && orangeG !== null
        ? '<span class="score"><b class="b">' +
          blueG +
          '</b><span class="dash">-</span><b class="o">' +
          orangeG +
          '</b></span>'
        : '';

    const sparkSvg =
      '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 1.5L14.3 9.7L22.5 12L14.3 14.3L12 22.5L9.7 14.3L1.5 12L9.7 9.7L12 1.5Z"/></svg>';
    const sparklesHtml =
      '<div class="spark s1">' +
      sparkSvg +
      '</div>' +
      '<div class="spark s2">' +
      sparkSvg +
      '</div>' +
      '<div class="spark s3">' +
      sparkSvg +
      '</div>' +
      '<div class="spark s4">' +
      sparkSvg +
      '</div>' +
      '<div class="spark s5">' +
      sparkSvg +
      '</div>' +
      '<div class="spark s6">' +
      sparkSvg +
      '</div>' +
      '<div class="spark s7">' +
      sparkSvg +
      '</div>' +
      '<div class="spark s8">' +
      sparkSvg +
      '</div>' +
      '<div class="spark s9">' +
      sparkSvg +
      '</div>' +
      '<div class="spark s10">' +
      sparkSvg +
      '</div>' +
      '<div class="spark s11">' +
      sparkSvg +
      '</div>' +
      '<div class="spark s12">' +
      sparkSvg +
      '</div>';
    const stardustHtml =
      '<span class="dot d1"></span><span class="dot d2"></span><span class="dot d3"></span>' +
      '<span class="dot d4"></span><span class="dot d5"></span><span class="dot d6"></span>';

    const html =
      '<!doctype html><html><head><meta charset="utf-8"><style>' +
      '*{box-sizing:border-box;margin:0;padding:0}' +
      'html,body{width:100%;height:100%;overflow:hidden;background:transparent;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;user-select:none}' +
      '@keyframes popInOut{0%{opacity:0;transform:translateY(-10px) scale(.94)}8%{opacity:1;transform:translateY(0) scale(1)}88%{opacity:1;transform:translateY(0) scale(1)}100%{opacity:0;transform:translateY(-6px) scale(.97)}}' +
      '@keyframes pulseGlow{0%,100%{box-shadow:0 0 0 0 rgba(56,189,248,.58)}50%{box-shadow:0 0 0 9px rgba(56,189,248,0)}}' +
      '@keyframes sheenSweep{0%{opacity:0;transform:translateX(-140%) skewX(-20deg)}20%{opacity:.78}100%{opacity:0;transform:translateX(380%) skewX(-20deg)}}' +
      '@keyframes sparkleTwinkle{0%,100%{opacity:.08;transform:scale(.32) rotate(0deg)}32%{opacity:1;transform:scale(1.28) rotate(22deg)}64%{opacity:.78;transform:scale(.86) rotate(42deg)}}' +
      '@keyframes dotTwinkle{0%,100%{opacity:.15;transform:scale(.5)}45%{opacity:1;transform:scale(1.45)}}' +
      '@keyframes progressBar{0%{transform:scaleX(1)}100%{transform:scaleX(0)}}' +
      '.wrap{width:100%;height:100%;padding:24px 18px;display:flex;align-items:center;justify-content:center}' +
      '.stage{position:relative;width:100%;animation:popInOut 6.4s cubic-bezier(.22,1,.36,1) forwards}' +
      '.card{position:relative;overflow:hidden;width:100%;height:76px;border-radius:14px;background:rgba(8,14,28,.96);border:1.5px solid rgba(125,211,252,.8);box-shadow:0 18px 40px rgba(0,0,0,.68),0 0 32px rgba(56,189,248,.38),0 0 14px rgba(253,230,138,.2);display:flex;align-items:center;gap:14px;padding:0 18px}' +
      '.sheen{pointer-events:none;position:absolute;top:0;bottom:0;left:0;width:96px;background:linear-gradient(90deg,transparent,rgba(186,230,253,.28),transparent);animation:sheenSweep 1.45s cubic-bezier(.16,1,.3,1) .18s forwards}' +
      '.sheen2{pointer-events:none;position:absolute;top:0;bottom:0;left:0;width:96px;background:linear-gradient(90deg,transparent,rgba(253,230,138,.24),transparent);animation:sheenSweep 1.55s cubic-bezier(.16,1,.3,1) 2.35s forwards}' +
      '.prog{position:absolute;left:0;right:0;bottom:0;height:2.5px;background:linear-gradient(90deg,#38bdf8,#67e8f9,#fde68a);transform-origin:left center;animation:progressBar 6.4s linear forwards}' +
      '.spark{pointer-events:none;position:absolute;z-index:20;filter:drop-shadow(0 0 8px rgba(125,211,252,.95));animation:sparkleTwinkle 1.85s ease-in-out infinite}' +
      '.spark svg{width:100%;height:100%;display:block}' +
      '.s1{top:-12px;left:12px;width:16px;height:16px;color:#fde68a;animation-duration:1.38s;animation-delay:.08s}' +
      '.s2{top:-8px;left:64px;width:10px;height:10px;color:#ffffff;animation-delay:.64s}' +
      '.s3{top:-14px;left:42%;width:14px;height:14px;color:#a5f3fc;animation-duration:1.38s;animation-delay:.32s}' +
      '.s4{top:-14px;right:34px;width:18px;height:18px;color:#bae6fd;animation-delay:.22s}' +
      '.s5{top:-8px;right:96px;width:12px;height:12px;color:#fde68a;animation-duration:1.38s;animation-delay:.92s}' +
      '.s6{top:12px;left:-12px;width:14px;height:14px;color:#67e8f9;animation-duration:1.38s;animation-delay:.52s}' +
      '.s7{top:8px;right:-12px;width:14px;height:14px;color:#fde68a;animation-duration:1.38s;animation-delay:.60s}' +
      '.s8{bottom:12px;right:-10px;width:10px;height:10px;color:#ffffff;animation-delay:.16s}' +
      '.s9{bottom:-10px;left:36px;width:14px;height:14px;color:#7dd3fc;animation-delay:.41s}' +
      '.s10{bottom:-12px;left:36%;width:12px;height:12px;color:#fde68a;animation-duration:1.38s;animation-delay:.78s}' +
      '.s11{bottom:-10px;right:34%;width:12px;height:12px;color:#a5f3fc;animation-delay:.14s}' +
      '.s12{bottom:-12px;right:56px;width:16px;height:16px;color:#bae6fd;animation-duration:1.38s;animation-delay:.86s}' +
      '.dot{pointer-events:none;position:absolute;z-index:10;width:4px;height:4px;border-radius:9999px;box-shadow:0 0 6px rgba(255,255,255,.9);animation:dotTwinkle 1.55s ease-in-out infinite}' +
      '.d1{top:8px;left:56px;background:#fde68a;animation-delay:.12s}' +
      '.d2{top:6px;left:54%;background:#a5f3fc;animation-delay:.54s}' +
      '.d3{top:10px;right:64px;background:#ffffff;animation-delay:.98s}' +
      '.d4{bottom:8px;left:96px;background:#bae6fd;animation-delay:.36s}' +
      '.d5{bottom:8px;right:112px;background:#fde68a;animation-delay:.74s}' +
      '.d6{bottom:10px;right:28px;background:#a5f3fc;animation-delay:.22s}' +
      '.icon{position:relative;z-index:2;width:40px;height:40px;border-radius:11px;background:rgba(14,165,233,.24);border:1px solid rgba(125,211,252,.65);display:flex;align-items:center;justify-content:center;flex-shrink:0;box-shadow:0 0 18px rgba(56,189,248,.42);animation:pulseGlow 2.1s ease-in-out infinite}' +
      '.body{position:relative;z-index:2;min-width:0;flex:1}' +
      '.top{display:flex;align-items:center;justify-content:space-between;gap:10px}' +
      '.title{font-size:14px;font-weight:700;color:#f8fafc;letter-spacing:.01em;display:flex;align-items:center;gap:6px;white-space:nowrap}' +
      '.kbd{display:inline-flex;align-items:center;justify-content:center;padding:2px 8px;border-radius:6px;background:rgba(56,189,248,.26);border:1px solid rgba(186,230,253,.72);color:#f0f9ff;font-size:11px;font-weight:800;letter-spacing:.05em;box-shadow:0 0 12px rgba(56,189,248,.38)}' +
      '.badge{display:inline-flex;align-items:center;gap:7px;flex-shrink:0;font-size:10.5px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#fde68a}' +
      '.score{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11.5px;font-variant-numeric:tabular-nums;padding:2px 6px;border-radius:5px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.15)}' +
      '.b{color:#60a5fa}.o{color:#fb923c}.dash{color:#64748b;margin:0 2px}' +
      '.sub{margin-top:3px;font-size:11.5px;color:#cbd5e1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '@media(prefers-reduced-motion:reduce){.stage,.sheen,.sheen2,.spark,.dot,.icon,.prog{animation:none !important;opacity:1 !important;transform:none !important}}' +
      '</style></head><body><div class="wrap"><div class="stage">' +
      sparklesHtml +
      '<div class="card"><div class="sheen"></div><div class="sheen2"></div>' +
      stardustHtml +
      '<div class="icon">' +
      saveButtonIconSvg +
      '</div>' +
      '<div class="body"><div class="top"><div class="title">Hold <span class="kbd">' +
      saveButtonLabel +
      '</span> to save replay</div>' +
      '<div class="badge"><span>1st Goal</span>' +
      scorePill +
      '</div></div>' +
      (subtitle ? '<div class="sub">' + subtitle + '</div>' : '') +
      '</div><div class="prog"></div></div></div></div></body></html>';

    const replayReminderWin = new BrowserWindow({
      x,
      y,
      width: winW,
      height: winH,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      hasShadow: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    state.replayReminderWin = replayReminderWin;
    replayReminderWin.setAlwaysOnTop(true, 'screen-saver', 1);
    replayReminderWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    replayReminderWin.setIgnoreMouseEvents(true);
    const winRef = replayReminderWin;
    winRef.once('ready-to-show', () => {
      if (!winRef || winRef.isDestroyed()) return;
      try {
        winRef.setAlwaysOnTop(true, 'screen-saver', 1);
        winRef.showInactive();
        winRef.moveTop();
      } catch {
        // Ignore
      }
    });
    winRef.on('closed', () => {
      if (state.replayReminderWin === winRef) {
        state.replayReminderWin = null;
      }
    });
    winRef.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(() => {});

    const activeBackBtnOnShow = getReplayBackButtonDef();
    const activeBackHoldOnShow = clampHoldMs(
      state.controllerReplayBackHoldMs,
      REPLAY_REMINDER_BACK_HOLD_MS,
      3000
    );
    if (
      state.backHoldStartedAtMs > 0 &&
      !state.navChordLatched &&
      activeBackBtnOnShow &&
      activeBackBtnOnShow.mask !== 0 &&
      (state.lastRawControllerMask & activeBackBtnOnShow.mask) !== 0 &&
      !state.replayReminderBackHoldTimer
    ) {
      const remainingMs = Math.max(16, activeBackHoldOnShow - (Date.now() - state.backHoldStartedAtMs));
      state.replayReminderBackHoldTimer = setTimeout(() => {
        state.replayReminderBackHoldTimer = null;
        const currBackBtn = getReplayBackButtonDef();
        if (
          !state.isAuthMode &&
          !state.controllerNavActive &&
          !state.navChordLatched &&
          currBackBtn &&
          currBackBtn.mask !== 0 &&
          (state.lastRawControllerMask & currBackBtn.mask) !== 0
        ) {
          state.lastBackSaveDismissAtMs = Date.now();
          if (state.replayReminderWin && !state.replayReminderWin.isDestroyed()) {
            closeReplayReminderWindow();
          }
        }
      }, remainingMs);
    }
    state.replayReminderTimer = setTimeout(() => {
      closeReplayReminderWindow();
    }, 6600);
  } catch {
    closeReplayReminderWindow();
  }
}

state.hooks.closeReplayReminderWindow = closeReplayReminderWindow;

module.exports = {
  closeReplayReminderWindow,
  canShowAutomaticReplayReminder,
  showReplayReminderPopup,
};
