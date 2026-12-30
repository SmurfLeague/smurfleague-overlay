const { screen } = require('electron');

const {
  state,
  clearStartupAutoHide,
  clearPinHoldTimer,
  clearPinnedUnpinHoldTimer,
} = require('./state');
const { pushDesktopState } = require('./configStore');

function getActiveDisplay() {
  try {
    const hudWin = state.hudWin;
    if (hudWin && !hudWin.isDestroyed()) {
      const b = hudWin.getBounds();
      if (b && b.width > 0 && b.height > 0) {
        return screen.getDisplayMatching(b);
      }
    }
  } catch {
    // Fallback to primary display
  }
  return screen.getPrimaryDisplay();
}

function getEffectiveHudScale(cssWidth, cssHeight, mode = state.positionMode) {
  const display = getActiveDisplay();
  const workArea = display.workArea;
  const displayBounds = display.bounds;
  let effective = state.hudScale;
  const maxWidthScale = Math.max(0.55, (workArea.width - 16) / Math.max(1, cssWidth));
  if (effective > maxWidthScale) {
    effective = maxWidthScale;
  }
  if (mode === 'scoreboard' && cssHeight > 0) {
    const availableAbove = Math.round(displayBounds.height * 0.285) - 14;
    if (availableAbove > 0 && cssHeight * effective > availableAbove) {
      const maxScoreboardScale = Math.max(0.68, availableAbove / cssHeight);
      effective = Math.min(effective, maxScoreboardScale);
    }
  }
  return Math.round(effective * 1000) / 1000;
}

function getCurrentCardScaledSize(mode = state.positionMode) {
  const workArea = getActiveDisplay().workArea;
  const effScale = getEffectiveHudScale(state.baseSize.width, state.baseSize.height, mode);
  const maxW = Math.max(320, workArea.width - 16);
  return {
    scale: effScale,
    width: Math.min(maxW, Math.round(state.baseSize.width * effScale)),
    height: Math.ceil(state.baseSize.height * effScale),
  };
}

function underMatchTimerBounds(width, height) {
  const displayBounds = getActiveDisplay().bounds;
  const workArea = getActiveDisplay().workArea;
  const timerBottomY = Math.round(displayBounds.y + Math.max(60, displayBounds.height * 0.082));
  const maxX = Math.max(displayBounds.x + 8, displayBounds.x + displayBounds.width - width - 8);
  const centeredX = Math.round(displayBounds.x + (displayBounds.width - width) / 2);
  const maxY = Math.max(workArea.y + 8, workArea.y + workArea.height - height - 8);
  return {
    x: Math.min(Math.max(displayBounds.x + 8, centeredX), maxX),
    y: Math.min(Math.max(workArea.y + 8, timerBottomY), maxY),
  };
}

function aboveScoreboardBounds(width, height) {
  const displayBounds = getActiveDisplay().bounds;
  const scoreboardTopY = Math.round(displayBounds.y + displayBounds.height * 0.285);
  const gapAboveScoreboard = 8;
  const maxX = Math.max(displayBounds.x + 8, displayBounds.x + displayBounds.width - width - 8);
  const centeredX = Math.round(displayBounds.x + (displayBounds.width - width) / 2);
  return {
    x: Math.min(Math.max(displayBounds.x + 8, centeredX), maxX),
    y: Math.max(displayBounds.y + 6, scoreboardTopY - height - gapAboveScoreboard),
  };
}

function centerTopBounds(width, height) {
  const workArea = getActiveDisplay().workArea;
  const maxX = Math.max(workArea.x + 8, workArea.x + workArea.width - width - 8);
  const centeredX = Math.round(workArea.x + (workArea.width - width) / 2);
  return {
    x: Math.min(Math.max(workArea.x + 8, centeredX), maxX),
    y: workArea.y + 24,
  };
}

function clampToWorkArea(x, y, width, height) {
  const workArea = getActiveDisplay().workArea;
  const maxX = Math.max(workArea.x, workArea.x + workArea.width - width);
  const maxY = Math.max(workArea.y, workArea.y + workArea.height - height);
  return {
    x: Math.min(Math.max(workArea.x, Math.round(x)), maxX),
    y: Math.min(Math.max(workArea.y, Math.round(y)), maxY),
  };
}

function beginProgrammaticMove(targetX, targetY) {
  state.isProgrammaticMove = true;
  state.lastProgrammaticPos = { x: Math.round(targetX), y: Math.round(targetY) };
  if (state.programmaticMoveTimer) clearTimeout(state.programmaticMoveTimer);
  state.programmaticMoveTimer = setTimeout(() => {
    state.programmaticMoveTimer = null;
    state.isProgrammaticMove = false;
  }, 300);
}

function setHudBoundsProgrammatic(bounds) {
  const hudWin = state.hudWin;
  if (!hudWin || hudWin.isDestroyed()) return;
  const next = {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height),
  };
  beginProgrammaticMove(next.x, next.y);
  hudWin.setResizable(true);
  hudWin.setBounds(next);
  hudWin.setResizable(false);
}

function setHudPositionProgrammatic(x, y) {
  const hudWin = state.hudWin;
  if (!hudWin || hudWin.isDestroyed()) return;
  const rx = Math.round(x);
  const ry = Math.round(y);
  beginProgrammaticMove(rx, ry);
  hudWin.setPosition(rx, ry);
}

function applyHudSize(cssWidth, cssHeight, force = false, extraBottomHeight) {
  const hudWin = state.hudWin;
  if (!hudWin || hudWin.isDestroyed() || state.isAuthMode) return;
  const prevX = state.hudBounds.x;
  const prevY = state.hudBounds.y;
  const prevW = state.hudBounds.width;
  const prevAppliedScale = state.appliedHudScale;
  state.baseSize.width = Math.max(580, Math.min(1800, Math.round(cssWidth)));
  state.baseSize.height = Math.max(32, Math.min(960, Math.round(cssHeight)));
  if (typeof extraBottomHeight === 'number' && Number.isFinite(extraBottomHeight)) {
    state.hoverExtraBottom = Math.max(0, Math.min(1200, Math.ceil(extraBottomHeight)));
  }
  const workArea = getActiveDisplay().workArea;
  const effectiveScale = getEffectiveHudScale(state.baseSize.width, state.baseSize.height, state.positionMode);
  if (Math.abs(state.appliedHudScale - effectiveScale) > 0.002) {
    state.appliedHudScale = effectiveScale;
    try {
      hudWin.webContents.setZoomFactor(state.appliedHudScale);
    } catch {
      // Window still initializing
    }
  }
  const maxW = Math.max(320, workArea.width - 16);
  const scaledW = Math.min(maxW, Math.round(state.baseSize.width * effectiveScale));
  const cardScaledH = Math.ceil(state.baseSize.height * effectiveScale);
  const rawTotalScaledH = Math.ceil((state.baseSize.height + state.hoverExtraBottom) * effectiveScale);
  const maxTotalH = Math.max(cardScaledH, workArea.height - 16);
  const totalScaledH = Math.min(rawTotalScaledH, maxTotalH);
  if (
    !force &&
    state.hudBounds.width === scaledW &&
    state.hudBounds.height === totalScaledH &&
    Math.abs(prevAppliedScale - effectiveScale) <= 0.002
  ) {
    return;
  }
  state.hudBounds.width = scaledW;
  state.hudBounds.height = totalScaledH;
  if (state.positionMode === 'underTimer') {
    const anchored = underMatchTimerBounds(scaledW, cardScaledH);
    state.hudBounds.x = anchored.x;
    state.hudBounds.y = anchored.y;
  } else if (state.positionMode === 'scoreboard') {
    const anchored = aboveScoreboardBounds(scaledW, cardScaledH);
    state.hudBounds.x = anchored.x;
    state.hudBounds.y = anchored.y;
  } else if (state.positionMode === 'centerTop') {
    const centered = centerTopBounds(scaledW, cardScaledH);
    state.hudBounds.x = centered.x;
    state.hudBounds.y = centered.y;
  } else {
    const prevCenterX = prevX + prevW / 2;
    const nextX = Math.round(prevCenterX - scaledW / 2);
    const clamped = clampToWorkArea(nextX, prevY, scaledW, cardScaledH);
    state.hudBounds.x = clamped.x;
    state.hudBounds.y = clamped.y;
  }
  if (state.hoverExtraBottom > 0) {
    const clampedExpanded = clampToWorkArea(state.hudBounds.x, state.hudBounds.y, scaledW, totalScaledH);
    state.hudBounds.x = clampedExpanded.x;
    state.hudBounds.y = clampedExpanded.y;
  }
  setHudBoundsProgrammatic({
    x: state.hudBounds.x,
    y: state.hudBounds.y,
    width: scaledW,
    height: totalScaledH,
  });
}

function raiseWindowAboveOverlay(win, shouldFocus = false) {
  if (!win || win.isDestroyed()) return;
  try {
    if (win.isMinimized()) win.restore();
    win.setAlwaysOnTop(true, 'screen-saver', 1);
    if (typeof win.setVisibleOnAllWorkspaces === 'function') {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    }
    if (!win.isVisible()) win.show();
    win.moveTop();
    if (shouldFocus) win.focus();
  } catch {
    // Ignore teardown race
  }
}

function scheduleRaiseAboveOverlay(win, shouldFocus = true) {
  if (!win || win.isDestroyed()) return;
  raiseWindowAboveOverlay(win, shouldFocus);
  setTimeout(() => {
    if (win && !win.isDestroyed() && win.isVisible()) {
      raiseWindowAboveOverlay(win, shouldFocus);
    }
  }, 100);
  setTimeout(() => {
    if (win && !win.isDestroyed() && win.isVisible()) {
      raiseWindowAboveOverlay(win, shouldFocus);
    }
  }, 300);
}

function raiseOpenPopupWindows(focusWelcome = false) {
  for (const popupWin of [
    state.smurfSettingsWin,
    state.replaySettingsWin,
    state.displaySettingsWin,
    state.controlsSettingsWin,
    state.gettingStartedWin,
  ]) {
    if (popupWin && !popupWin.isDestroyed() && popupWin.isVisible()) {
      raiseWindowAboveOverlay(popupWin, false);
    }
  }
  if (state.welcomeWin && !state.welcomeWin.isDestroyed() && state.welcomeWin.isVisible()) {
    raiseWindowAboveOverlay(state.welcomeWin, focusWelcome);
  }
  const replayReminderWin = state.replayReminderWin;
  if (replayReminderWin && !replayReminderWin.isDestroyed() && replayReminderWin.isVisible()) {
    try {
      replayReminderWin.setAlwaysOnTop(true, 'screen-saver', 1);
      replayReminderWin.moveTop();
    } catch {
      // Ignore teardown race
    }
  }
}

function showHudOverlay(temporaryClickThrough = false) {
  const hudWin = state.hudWin;
  if (!hudWin || hudWin.isDestroyed()) return;
  hudWin.setAlwaysOnTop(true, 'screen-saver', 0);
  hudWin.showInactive();
  hudWin.moveTop();
  if (!state.isAuthMode) {
    const ignoreMouse = temporaryClickThrough || state.clickThrough;
    hudWin.setIgnoreMouseEvents(ignoreMouse, { forward: true });
  }
  raiseOpenPopupWindows(false);
}

function hideHudOverlay() {
  clearStartupAutoHide();
  state.lastInspectPressed = false;
  const hudWin = state.hudWin;
  if (!hudWin || hudWin.isDestroyed()) return;
  try {
    hudWin.webContents.send('boostline:clear-inspect-player');
  } catch {
    // Ignore closing window
  }
  hudWin.hide();
}

function toggleHudVisibility() {
  const hudWin = state.hudWin;
  if (!hudWin || hudWin.isDestroyed()) return;
  clearStartupAutoHide();
  clearPinHoldTimer();
  clearPinnedUnpinHoldTimer();
  state.pinHoldLatched = false;
  state.pinnedUnpinLatched = false;
  if (hudWin.isVisible()) {
    state.manualPinned = false;
    hideHudOverlay();
  } else {
    state.manualPinned = true;
    showHudOverlay(false);
  }
  pushDesktopState();
}

module.exports = {
  getActiveDisplay,
  getEffectiveHudScale,
  getCurrentCardScaledSize,
  underMatchTimerBounds,
  aboveScoreboardBounds,
  centerTopBounds,
  clampToWorkArea,
  setHudBoundsProgrammatic,
  setHudPositionProgrammatic,
  applyHudSize,
  raiseWindowAboveOverlay,
  scheduleRaiseAboveOverlay,
  raiseOpenPopupWindows,
  showHudOverlay,
  hideHudOverlay,
  toggleHudVisibility,
};
