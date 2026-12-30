const { globalShortcut } = require('electron');
const { spawn, execFile } = require('child_process');

const {
  REPLAY_REMINDER_BACK_HOLD_MS,
  PIN_OVERLAY_HOLD_MS,
  PINNED_UNPIN_HOLD_MS,
  HOTKEY_PRESETS,
  NAV_HOTKEY_PRESETS,
  INSPECT_CONTROLLER_BUTTONS,
  CONTROLLER_NAV_CHORDS,
} = require('./constants');
const {
  state,
  clearPinHoldTimer,
  clearPinnedUnpinHoldTimer,
  clearShowHoldTimer,
  clearInspectHoldTimer,
  clearNavChordTimer,
  clearViewCycleChordTimer,
  clearReplayReminderBackHoldTimer,
  clearStartupAutoHide,
  formatHotkeyLabel,
  clampHoldMs,
  getControllerButtonDef,
  getInspectButtonDef,
  getReplayBackButtonDef,
  getEffectiveControllerNavChord,
  getEffectiveViewCycleChord,
} = require('./state');
const { saveConfig, pushDesktopState } = require('./configStore');
const {
  raiseWindowAboveOverlay,
  showHudOverlay,
  hideHudOverlay,
  toggleHudVisibility,
} = require('./windowLayout');
const { isMatchOrLobbyActive } = require('./taStatsRelay');

function notifyMenuAndTooltip() {
  if (state.hooks.updateTrayTooltip) state.hooks.updateTrayTooltip();
  if (state.hooks.rebuildTrayMenu) state.hooks.rebuildTrayMenu();
}

function setControllerMode(nextMode) {
  state.controllerMode = nextMode;
  state.lastControllerPressed = false;
  state.lastInspectPressed = false;
  clearPinHoldTimer();
  clearPinnedUnpinHoldTimer();
  state.pinHoldLatched = false;
  state.pinnedUnpinLatched = false;
  clearStartupAutoHide();
  if (state.controllerMode === 'hold' && !state.manualPinned && !state.isAuthMode) {
    hideHudOverlay();
  }
  saveConfig();
  pushDesktopState();
  notifyMenuAndTooltip();
}

function setControllerButton(nextButton) {
  state.controllerButton = nextButton;
  state.lastControllerPressed = false;
  state.lastInspectPressed = false;
  clearPinHoldTimer();
  clearPinnedUnpinHoldTimer();
  state.pinHoldLatched = false;
  state.pinnedUnpinLatched = false;
  saveConfig();
  pushDesktopState();
  notifyMenuAndTooltip();
}

function setControllerInspectButton(nextButton) {
  if (!INSPECT_CONTROLLER_BUTTONS.some((b) => b.key === nextButton)) return;
  state.controllerInspectButton = nextButton;
  state.lastInspectPressed = false;
  const hudWin = state.hudWin;
  if (state.controllerInspectButton === 'OFF' && hudWin && !hudWin.isDestroyed()) {
    try {
      hudWin.webContents.send('boostline:clear-inspect-player');
    } catch {
      // Ignore
    }
  }
  saveConfig();
  pushDesktopState();
  notifyMenuAndTooltip();
}

function setControllerNavChord(nextChord) {
  if (!CONTROLLER_NAV_CHORDS.some((c) => c.key === nextChord)) return;
  state.controllerNavChord = nextChord;
  clearNavChordTimer();
  state.navChordLatched = false;
  saveConfig();
  pushDesktopState();
  notifyMenuAndTooltip();
}

function startXInputWatcher() {
  if (process.platform !== 'win32') return;
  stopXInputWatcher();

  const psScript = [
    "$code = @'",
    'using System;',
    'using System.Diagnostics;',
    'using System.Runtime.InteropServices;',
    'using System.Text;',
    'using System.Threading;',
    'public static class BoostLineXInput {',
    '  [StructLayout(LayoutKind.Sequential)]',
    '  public struct Gamepad {',
    '    public ushort wButtons;',
    '    public byte bLeftTrigger;',
    '    public byte bRightTrigger;',
    '    public short sThumbLX;',
    '    public short sThumbLY;',
    '    public short sThumbRX;',
    '    public short sThumbRY;',
    '  }',
    '  [StructLayout(LayoutKind.Sequential)]',
    '  public struct State {',
    '    public uint dwPacketNumber;',
    '    public Gamepad Gamepad;',
    '  }',
    '  [DllImport("xinput1_4.dll", EntryPoint = "XInputGetState")]',
    '  private static extern uint GetState14(uint dwUserIndex, out State pState);',
    '  [DllImport("xinput9_1_0.dll", EntryPoint = "XInputGetState")]',
    '  private static extern uint GetState910(uint dwUserIndex, out State pState);',
    '  [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();',
    '  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);',
    '  [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool SetForegroundWindow(IntPtr hWnd);',
    '  [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool BringWindowToTop(IntPtr hWnd);',
    '  [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);',
    '  [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool IsIconic(IntPtr hWnd);',
    '  [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool IsWindow(IntPtr hWnd);',
    '  [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);',
    '  [DllImport("user32.dll", CharSet = CharSet.Auto)] private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);',
    '  [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();',
    '  private static bool useFallback = false;',
    '  private static IntPtr lastExternalHwnd = IntPtr.Zero;',
    '  private static IntPtr lastGameHwnd = IntPtr.Zero;',
    '  private static readonly object hwndLock = new object();',
    '  private static uint SafeGetState(uint index, out State state) {',
    '    if (!useFallback) {',
    '      try { return GetState14(index, out state); }',
    '      catch (DllNotFoundException) { useFallback = true; }',
    '    }',
    '    return GetState910(index, out state);',
    '  }',
    '  private static void CaptureForeground(int parentPid) {',
    '    try {',
    '      IntPtr fg = GetForegroundWindow();',
    '      if (fg == IntPtr.Zero) return;',
    '      uint fgPid = 0;',
    '      GetWindowThreadProcessId(fg, out fgPid);',
    '      if ((int)fgPid == parentPid || fgPid == 0) return;',
    '      StringBuilder sb = new StringBuilder(64);',
    '      if (GetClassName(fg, sb, sb.Capacity) > 0) {',
    '        string cls = sb.ToString();',
    '        if (cls == "Shell_TrayWnd" || cls == "Progman" || cls == "WorkerW" || cls == "NotifyIconOverflowWindow") return;',
    '      }',
    '      lock (hwndLock) {',
    '        lastExternalHwnd = fg;',
    '        try {',
    '          Process p = Process.GetProcessById((int)fgPid);',
    '          if (p.ProcessName.IndexOf("RocketLeague", StringComparison.OrdinalIgnoreCase) >= 0) {',
    '            lastGameHwnd = fg;',
    '          }',
    '        } catch {}',
    '      }',
    '    } catch {}',
    '  }',
    '  private static void FocusWindowHandle(IntPtr target) {',
    '    if (target == IntPtr.Zero || !IsWindow(target)) return;',
    '    try {',
    '      if (IsIconic(target)) ShowWindow(target, 9);',
    '      IntPtr fg = GetForegroundWindow();',
    '      uint dummy = 0;',
    '      uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out dummy) : 0;',
    '      uint targetThread = GetWindowThreadProcessId(target, out dummy);',
    '      uint curThread = GetCurrentThreadId();',
    '      bool attachedCur = fgThread != 0 && fgThread != curThread && AttachThreadInput(curThread, fgThread, true);',
    '      bool attachedTarget = fgThread != 0 && targetThread != 0 && fgThread != targetThread && AttachThreadInput(fgThread, targetThread, true);',
    '      BringWindowToTop(target);',
    '      SetForegroundWindow(target);',
    '      if (attachedTarget) AttachThreadInput(fgThread, targetThread, false);',
    '      if (attachedCur) AttachThreadInput(curThread, fgThread, false);',
    '    } catch {}',
    '  }',
    '  private static void RestoreFocus() {',
    '    IntPtr target = IntPtr.Zero;',
    '    lock (hwndLock) {',
    '      if (lastGameHwnd != IntPtr.Zero && IsWindow(lastGameHwnd)) target = lastGameHwnd;',
    '      else if (lastExternalHwnd != IntPtr.Zero && IsWindow(lastExternalHwnd)) target = lastExternalHwnd;',
    '    }',
    '    if (target == IntPtr.Zero || !IsWindow(target)) {',
    '      try {',
    '        Process[] rl = Process.GetProcessesByName("RocketLeague");',
    '        if (rl != null && rl.Length > 0 && rl[0].MainWindowHandle != IntPtr.Zero) target = rl[0].MainWindowHandle;',
    '      } catch {}',
    '    }',
    '    FocusWindowHandle(target);',
    '  }',
    '  public static void Run(int parentPid) {',
    '    Thread cmdThread = new Thread(() => {',
    '      try {',
    '        string line;',
    '        while ((line = Console.In.ReadLine()) != null) {',
    '          string trimmed = line.Trim();',
    '          if (trimmed == "RESTORE") { RestoreFocus(); }',
    '          else if (trimmed.StartsWith("FOCUS:")) {',
    '            long rawHwnd;',
    '            if (long.TryParse(trimmed.Substring(6), out rawHwnd) && rawHwnd != 0) {',
    '              FocusWindowHandle(new IntPtr(rawHwnd));',
    '            }',
    '          }',
    '        }',
    '      } catch {}',
    '    });',
    '    cmdThread.IsBackground = true;',
    '    cmdThread.Start();',
    '    int lastMask = -1;',
    '    int stickDir = 0;',
    '    int trigBits = 0;',
    '    int tick = 0;',
    '    while (true) {',
    '      int combined = 0;',
    '      int lx = 0; int ly = 0; int maxMag = 0;',
    '      int maxLt = 0; int maxRt = 0;',
    '      for (uint i = 0; i < 4; i++) {',
    '        State st;',
    '        if (SafeGetState(i, out st) == 0) {',
    '          combined |= st.Gamepad.wButtons;',
    '          if (st.Gamepad.bLeftTrigger > maxLt) maxLt = st.Gamepad.bLeftTrigger;',
    '          if (st.Gamepad.bRightTrigger > maxRt) maxRt = st.Gamepad.bRightTrigger;',
    '          int absX = Math.Abs((int)st.Gamepad.sThumbLX);',
    '          int absY = Math.Abs((int)st.Gamepad.sThumbLY);',
    '          int mag = Math.Max(absX, absY);',
    '          if (mag > maxMag) { maxMag = mag; lx = st.Gamepad.sThumbLX; ly = st.Gamepad.sThumbLY; }',
    '        }',
    '      }',
    '      int upTh = (stickDir & 0x10000) != 0 ? 14500 : 19000;',
    '      int dnTh = (stickDir & 0x20000) != 0 ? 14500 : 19000;',
    '      int lfTh = (stickDir & 0x40000) != 0 ? 14500 : 19000;',
    '      int rtTh = (stickDir & 0x80000) != 0 ? 14500 : 19000;',
    '      stickDir = 0;',
    '      if (Math.Abs(ly) >= Math.Abs(lx)) {',
    '        if (ly > upTh) stickDir |= 0x10000;',
    '        else if (ly < -dnTh) stickDir |= 0x20000;',
    '      } else {',
    '        if (lx < -lfTh) stickDir |= 0x40000;',
    '        else if (lx > rtTh) stickDir |= 0x80000;',
    '      }',
    '      combined |= stickDir;',
    '      int ltTh = (trigBits & 0x100000) != 0 ? 110 : 170;',
    '      int rtTrigTh = (trigBits & 0x200000) != 0 ? 110 : 170;',
    '      trigBits = 0;',
    '      if (maxLt >= ltTh) trigBits |= 0x100000;',
    '      if (maxRt >= rtTrigTh) trigBits |= 0x200000;',
    '      combined |= trigBits;',
    '      if (combined != lastMask) {',
    '        lastMask = combined;',
    '        Console.WriteLine("M:" + combined);',
    '        Console.Out.Flush();',
    '      }',
    '      if ((tick % 10) == 0) { CaptureForeground(parentPid); }',
    '      tick++;',
    '      if (tick >= 50) {',
    '        tick = 0;',
    '        try { if (Process.GetProcessById(parentPid).HasExited) break; }',
    '        catch { break; }',
    '      }',
    '      Thread.Sleep(20);',
    '    }',
    '  }',
    '}',
    "'@",
    'Add-Type -TypeDefinition $code -Language CSharp',
    '[BoostLineXInput]::Run(' + process.pid + ')',
  ].join('\n');

  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
  try {
    state.xinputProc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }
    );
  } catch {
    state.xinputProc = null;
    return;
  }

  let outBuf = '';
  state.xinputProc.stdout.on('data', (chunk) => {
    outBuf += chunk.toString('utf8');
    const lines = outBuf.split(/\r?\n/);
    outBuf = lines.pop() || '';
    for (const line of lines) {
      if (!line.startsWith('M:')) continue;
      const mask = parseInt(line.slice(2), 10);
      if (Number.isNaN(mask)) continue;
      handleControllerBitmask(mask);
    }
  });

  state.xinputProc.on('exit', () => {
    state.xinputProc = null;
  });

  detectWindowsControllerFamily();
}

function detectWindowsControllerFamily() {
  if (process.platform !== 'win32') return;
  const cmd =
    "$ps = Get-CimInstance -ClassName Win32_PnPEntity -Property DeviceID,Status -Filter \"Status='OK' AND DeviceID LIKE 'HID%'\" -ErrorAction SilentlyContinue | Where-Object { $_.DeviceID -match '(VID_054C|VID&0002054C).*(PID_0268|PID_05C4|PID_09CC|PID_0BA0|PID_0CE6|PID_0DF2|PID&0268|PID&05C4|PID&09CC|PID&0BA0|PID&0CE6|PID&0DF2)' }; if ($ps) { 'playstation' } else { 'xbox' }";
  try {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', cmd],
      { windowsHide: true, timeout: 4000 },
      (err, stdout) => {
        if (err) return;
        const next = String(stdout || '').trim().toLowerCase() === 'playstation' ? 'playstation' : 'xbox';
        if (next !== state.detectedControllerFamily) {
          state.detectedControllerFamily = next;
          pushDesktopState();
        }
      }
    );
  } catch {
    // Keep default xbox glyphs
  }
}

function stopXInputWatcher() {
  clearNavChordTimer();
  state.navChordLatched = false;
  clearViewCycleChordTimer();
  state.viewCycleChordLatched = false;
  if (state.xinputProc) {
    try {
      state.xinputProc.kill();
    } catch {
      // Ignore kill errors
    }
    state.xinputProc = null;
  }
}

function getControllerNavTargetWindow() {
  if (state.welcomeWin && !state.welcomeWin.isDestroyed() && state.welcomeWin.isVisible()) return state.welcomeWin;
  if (state.gettingStartedWin && !state.gettingStartedWin.isDestroyed() && state.gettingStartedWin.isVisible()) {
    return state.gettingStartedWin;
  }
  if (state.controlsSettingsWin && !state.controlsSettingsWin.isDestroyed() && state.controlsSettingsWin.isVisible()) {
    return state.controlsSettingsWin;
  }
  if (state.displaySettingsWin && !state.displaySettingsWin.isDestroyed() && state.displaySettingsWin.isVisible()) {
    return state.displaySettingsWin;
  }
  if (state.replaySettingsWin && !state.replaySettingsWin.isDestroyed() && state.replaySettingsWin.isVisible()) {
    return state.replaySettingsWin;
  }
  if (state.smurfSettingsWin && !state.smurfSettingsWin.isDestroyed() && state.smurfSettingsWin.isVisible()) {
    return state.smurfSettingsWin;
  }
  if (state.hudWin && !state.hudWin.isDestroyed()) return state.hudWin;
  return null;
}

function isAnyAppWindowFocused() {
  const welcomeWin = state.welcomeWin;
  const smurfSettingsWin = state.smurfSettingsWin;
  const hudWin = state.hudWin;
  if (state.gettingStartedWin && !state.gettingStartedWin.isDestroyed() && state.gettingStartedWin.isFocused()) {
    return true;
  }
  if (state.controlsSettingsWin && !state.controlsSettingsWin.isDestroyed() && state.controlsSettingsWin.isFocused()) {
    return true;
  }
  if (state.displaySettingsWin && !state.displaySettingsWin.isDestroyed() && state.displaySettingsWin.isFocused()) {
    return true;
  }
  if (state.replaySettingsWin && !state.replaySettingsWin.isDestroyed() && state.replaySettingsWin.isFocused()) {
    return true;
  }
  for (const w of [welcomeWin, smurfSettingsWin, hudWin]) {
    if (w && !w.isDestroyed() && w.isFocused()) return true;
  }
  return false;
}

function clearNavRepeat() {
  if (state.navRepeatTimeout) {
    clearTimeout(state.navRepeatTimeout);
    state.navRepeatTimeout = null;
  }
  if (state.navRepeatInterval) {
    clearInterval(state.navRepeatInterval);
    state.navRepeatInterval = null;
  }
}

function sendControllerNavEvent(ev) {
  const target = getControllerNavTargetWindow();
  if (!target || target.isDestroyed()) return;
  try {
    target.webContents.send('boostline:controller-nav-event', ev);
  } catch {
    // Ignore closing race
  }
}

function scheduleNavBlurCheck() {
  if (state.navBlurTimer) clearTimeout(state.navBlurTimer);
  const elapsed = Date.now() - state.navEnteredAtMs;
  const delayMs = elapsed < 450 ? Math.max(180, 450 - elapsed) : 160;
  state.navBlurTimer = setTimeout(() => {
    state.navBlurTimer = null;
    if (state.controllerNavActive && !isAnyAppWindowFocused()) {
      exitControllerNavMode(false);
    }
  }, delayMs);
}

function sendFocusToNativeWindow(win) {
  if (process.platform !== 'win32' || !win || win.isDestroyed()) return;
  const proc = state.xinputProc;
  if (!proc || !proc.stdin || proc.stdin.destroyed) return;
  try {
    const buf = win.getNativeWindowHandle();
    if (!buf || buf.length < 4) return;
    const hwndStr = buf.length >= 8 ? buf.readBigUInt64LE(0).toString() : String(buf.readUInt32LE(0));
    if (hwndStr && hwndStr !== '0') {
      proc.stdin.write('FOCUS:' + hwndStr + '\n');
    }
  } catch {
    // Ignore handle/pipe errors
  }
}

function focusTopNavWindow() {
  for (const popupWin of [
    state.welcomeWin,
    state.gettingStartedWin,
    state.controlsSettingsWin,
    state.displaySettingsWin,
    state.replaySettingsWin,
    state.smurfSettingsWin,
  ]) {
    if (popupWin && !popupWin.isDestroyed()) {
      raiseWindowAboveOverlay(popupWin, true);
      sendFocusToNativeWindow(popupWin);
      return;
    }
  }
  const hudWin = state.hudWin;
  if (hudWin && !hudWin.isDestroyed()) {
    state.manualPinned = true;
    hudWin.setAlwaysOnTop(true, 'screen-saver', 0);
    hudWin.setIgnoreMouseEvents(false);
    hudWin.show();
    hudWin.moveTop();
    hudWin.focus();
    sendFocusToNativeWindow(hudWin);
  }
}

function enterControllerNavMode(overridePrevManualPinned, overridePrevWasVisible) {
  if (state.isAuthMode) return;
  clearStartupAutoHide();
  if (state.navBlurTimer) {
    clearTimeout(state.navBlurTimer);
    state.navBlurTimer = null;
  }
  const hudWin = state.hudWin;
  if (!state.controllerNavActive) {
    state.navPrevManualPinned =
      typeof overridePrevManualPinned === 'boolean' ? overridePrevManualPinned : state.manualPinned;
    state.navPrevWasVisible =
      typeof overridePrevWasVisible === 'boolean'
        ? overridePrevWasVisible
        : Boolean(hudWin && !hudWin.isDestroyed() && hudWin.isVisible());
    state.controllerNavActive = true;
    state.navEnteredAtMs = Date.now();
    state.navLastMask = state.lastRawControllerMask;
    state.lastControllerPressed = false;
    state.lastInspectPressed = false;
    state.navHeldDir = null;
    state.navConfirmHeld = false;
    clearNavRepeat();
  }
  focusTopNavWindow();
  pushDesktopState();
  if (state.hooks.rebuildTrayMenu) state.hooks.rebuildTrayMenu();
  sendControllerNavEvent({ type: 'enter' });
}

function exitControllerNavMode(restoreGameFocus = true) {
  if (state.navBlurTimer) {
    clearTimeout(state.navBlurTimer);
    state.navBlurTimer = null;
  }
  clearNavRepeat();
  state.navHeldDir = null;
  if (state.navConfirmHeld) {
    state.navConfirmHeld = false;
    sendControllerNavEvent({ type: 'confirm-release' });
  }
  const wasActive = state.controllerNavActive;
  state.controllerNavActive = false;

  const hudWin = state.hudWin;
  if (wasActive) {
    state.manualPinned = state.navPrevManualPinned;
    if (hudWin && !hudWin.isDestroyed() && !state.isAuthMode) {
      hudWin.setIgnoreMouseEvents(state.clickThrough, { forward: true });
      if (!state.navPrevManualPinned && (state.controllerMode === 'hold' || !state.navPrevWasVisible)) {
        hideHudOverlay();
      }
    }
  }

  const proc = state.xinputProc;
  if (restoreGameFocus && process.platform === 'win32' && proc && proc.stdin && !proc.stdin.destroyed) {
    try {
      proc.stdin.write('RESTORE\n');
    } catch {
      // Ignore pipe write error
    }
  }

  if (wasActive) {
    pushDesktopState();
    if (state.hooks.rebuildTrayMenu) state.hooks.rebuildTrayMenu();
  }
}

function toggleControllerNavMode() {
  if (state.controllerNavActive) {
    exitControllerNavMode(true);
  } else {
    enterControllerNavMode();
  }
}

function handleControllerBitmask(mask) {
  state.lastRawControllerMask = mask;
  if (state.isAuthMode) return;

  const effNavChord = getEffectiveControllerNavChord();
  if (effNavChord.mask) {
    const chordHeld = (mask & effNavChord.mask) === effNavChord.mask;
    const releaseCheckDown = (mask & effNavChord.releaseMask) !== 0;
    if (!releaseCheckDown) {
      state.navChordLatched = false;
    }
    if (chordHeld) {
      if (!state.navChordLatched && !state.navChordTimer) {
        const triggerNavChord = () => {
          if (state.isAuthMode) return;
          const activeChord = getEffectiveControllerNavChord();
          if (!activeChord.mask) return;
          if (activeChord.holdMs > 0 && (state.lastRawControllerMask & activeChord.mask) !== activeChord.mask) {
            return;
          }
          state.navChordLatched = true;
          if (!state.controllerNavActive) {
            const justPressedPrimary =
              state.controllerMode === 'toggle' &&
              Date.now() - state.lastControllerPressAt < Math.max(350, (activeChord.holdMs || 0) + 350) &&
              (activeChord.mask & getControllerButtonDef().mask) !== 0;
            enterControllerNavMode(
              justPressedPrimary ? state.prePressManualPinned : undefined,
              justPressedPrimary ? state.prePressManualPinned : undefined
            );
          } else {
            exitControllerNavMode(true);
          }
        };
        if (effNavChord.holdMs <= 0) {
          triggerNavChord();
        } else {
          state.navChordTimer = setTimeout(() => {
            state.navChordTimer = null;
            triggerNavChord();
          }, effNavChord.holdMs);
        }
      }
    } else {
      clearNavChordTimer();
    }
  } else {
    clearNavChordTimer();
    state.navChordLatched = false;
  }

  const effViewChord = getEffectiveViewCycleChord();
  if (effViewChord.mask) {
    const l3Down = (mask & 0x0040) !== 0;
    const viewChordHeld =
      (mask & effViewChord.mask) === effViewChord.mask &&
      !l3Down &&
      !state.navChordLatched &&
      !state.navChordTimer;
    const viewReleaseDown = (mask & effViewChord.releaseMask) !== 0;
    if (!viewReleaseDown) {
      state.viewCycleChordLatched = false;
    }
    if (viewChordHeld) {
      if (!state.viewCycleChordLatched && !state.viewCycleChordTimer) {
        const triggerViewChord = () => {
          if (state.isAuthMode) return;
          if (state.navChordLatched || state.navChordTimer) return;
          const activeViewChord = getEffectiveViewCycleChord();
          if (!activeViewChord.mask) return;
          if (activeViewChord.holdMs > 0) {
            if ((state.lastRawControllerMask & activeViewChord.mask) !== activeViewChord.mask) return;
            if ((state.lastRawControllerMask & 0x0040) !== 0) return;
          }
          const matchOk = !state.controllerOnlyInMatch || isMatchOrLobbyActive();
          const hudWin = state.hudWin;
          const hudVis = Boolean(hudWin && !hudWin.isDestroyed() && hudWin.isVisible());
          if (!hudVis && !state.manualPinned && !state.controllerNavActive && !matchOk) return;
          state.viewCycleChordLatched = true;
          const justPressedPrimary =
            !state.controllerNavActive &&
            state.controllerMode === 'toggle' &&
            Date.now() - state.lastControllerPressAt < 350 &&
            (activeViewChord.mask & getControllerButtonDef().mask) !== 0;
          if (justPressedPrimary) {
            state.manualPinned = state.prePressManualPinned;
            if (state.manualPinned) {
              showHudOverlay(true);
            }
          } else if (!hudVis && (matchOk || state.manualPinned || state.controllerNavActive)) {
            showHudOverlay(true);
          }
          if (hudWin && !hudWin.isDestroyed()) {
            hudWin.webContents.send('boostline:cycle-hud-surface', 1);
          }
        };
        if (effViewChord.holdMs <= 0) {
          triggerViewChord();
        } else {
          state.viewCycleChordTimer = setTimeout(() => {
            state.viewCycleChordTimer = null;
            triggerViewChord();
          }, effViewChord.holdMs);
        }
      }
    } else {
      clearViewCycleChordTimer();
    }
  } else {
    clearViewCycleChordTimer();
    state.viewCycleChordLatched = false;
  }

  if (state.controllerNavActive) {
    const rising = mask & ~state.navLastMask;
    const falling = state.navLastMask & ~mask;
    state.navLastMask = mask;

    const up = (mask & (0x0001 | 0x10000)) !== 0;
    const down = (mask & (0x0002 | 0x20000)) !== 0;
    const left = (mask & (0x0004 | 0x40000)) !== 0;
    const right = (mask & (0x0008 | 0x80000)) !== 0;

    const upRise = (rising & (0x0001 | 0x10000)) !== 0;
    const downRise = (rising & (0x0002 | 0x20000)) !== 0;
    const leftRise = (rising & (0x0004 | 0x40000)) !== 0;
    const rightRise = (rising & (0x0008 | 0x80000)) !== 0;

    let nextDir = null;
    if (upRise) nextDir = 'up';
    else if (downRise) nextDir = 'down';
    else if (leftRise) nextDir = 'left';
    else if (rightRise) nextDir = 'right';
    else if (state.navHeldDir === 'up' && up) nextDir = 'up';
    else if (state.navHeldDir === 'down' && down) nextDir = 'down';
    else if (state.navHeldDir === 'left' && left) nextDir = 'left';
    else if (state.navHeldDir === 'right' && right) nextDir = 'right';
    else if (up) nextDir = 'up';
    else if (down) nextDir = 'down';
    else if (left) nextDir = 'left';
    else if (right) nextDir = 'right';

    if (nextDir !== state.navHeldDir) {
      state.navHeldDir = nextDir;
      clearNavRepeat();
      if (nextDir) {
        sendControllerNavEvent({ type: 'move', dir: nextDir });
        state.navRepeatTimeout = setTimeout(() => {
          state.navRepeatTimeout = null;
          if (!state.controllerNavActive || state.navHeldDir !== nextDir) return;
          state.navRepeatInterval = setInterval(() => {
            if (!state.controllerNavActive || !state.navHeldDir) {
              clearNavRepeat();
              return;
            }
            sendControllerNavEvent({ type: 'move', dir: state.navHeldDir });
          }, 115);
        }, 320);
      }
    }

    const bothBumpersHeld = (mask & (0x0100 | 0x0200)) === (0x0100 | 0x0200);
    const triggersHeldForChord =
      (effNavChord.mask & (0x100000 | 0x200000)) !== 0 &&
      (mask & (0x100000 | 0x200000)) !== 0;
    const sticksHeldForScoreboardChord =
      effNavChord.useScoreboardBtn && (mask & effNavChord.releaseMask) !== 0;
    const sticksHeldForViewChord =
      effViewChord.useScoreboardBtn && (mask & effViewChord.releaseMask) !== 0;
    const suppressTab =
      state.navChordLatched ||
      state.viewCycleChordLatched ||
      bothBumpersHeld ||
      triggersHeldForChord ||
      sticksHeldForScoreboardChord ||
      sticksHeldForViewChord;

    if ((rising & 0x1000) !== 0) {
      state.navConfirmHeld = true;
      sendControllerNavEvent({ type: 'confirm', phase: 'down' });
    }
    if ((falling & 0x1000) !== 0 && state.navConfirmHeld) {
      state.navConfirmHeld = false;
      sendControllerNavEvent({ type: 'confirm-release' });
    }
    if ((rising & 0x2000) !== 0) sendControllerNavEvent({ type: 'back' });
    if ((rising & 0x4000) !== 0) sendControllerNavEvent({ type: 'context' });
    if ((rising & 0x8000) !== 0) sendControllerNavEvent({ type: 'menu' });
    if ((rising & 0x0010) !== 0) sendControllerNavEvent({ type: 'share' });
    if (!suppressTab && (rising & 0x0100) !== 0) sendControllerNavEvent({ type: 'tab', delta: -1 });
    if (!suppressTab && (rising & 0x0200) !== 0) sendControllerNavEvent({ type: 'tab', delta: 1 });
    const primaryBtn = getControllerButtonDef();
    if (!state.navChordLatched && (rising & 0x0020) !== 0 && primaryBtn.key !== 'BACK') {
      sendControllerNavEvent({ type: 'back' });
    }
    clearReplayReminderBackHoldTimer();
    clearPinHoldTimer();
    clearPinnedUnpinHoldTimer();
    state.pinHoldLatched = false;
    state.pinnedUnpinLatched = false;
    return;
  }

  state.navLastMask = mask;
  const nowBackMs = Date.now();
  const replayBackBtn = getReplayBackButtonDef();
  const replayBackHoldMs = clampHoldMs(
    state.controllerReplayBackHoldMs,
    REPLAY_REMINDER_BACK_HOLD_MS,
    3000
  );
  const backHeldForSave =
    !state.navChordLatched && replayBackBtn && replayBackBtn.mask !== 0 && (mask & replayBackBtn.mask) !== 0;
  if (backHeldForSave) {
    if (state.backHoldStartedAtMs === 0) {
      state.backHoldStartedAtMs = nowBackMs;
    }
    const elapsedBackMs = nowBackMs - state.backHoldStartedAtMs;
    if (elapsedBackMs >= replayBackHoldMs) {
      state.lastBackSaveDismissAtMs = nowBackMs;
      clearReplayReminderBackHoldTimer();
      if (state.replayReminderWin && !state.replayReminderWin.isDestroyed()) {
        if (state.hooks.closeReplayReminderWindow) state.hooks.closeReplayReminderWindow();
      }
    } else if (state.replayReminderWin && !state.replayReminderWin.isDestroyed()) {
      if (!state.replayReminderBackHoldTimer) {
        const remainingMs = Math.max(16, replayBackHoldMs - elapsedBackMs);
        state.replayReminderBackHoldTimer = setTimeout(() => {
          state.replayReminderBackHoldTimer = null;
          const activeBackBtn = getReplayBackButtonDef();
          if (
            !state.isAuthMode &&
            !state.controllerNavActive &&
            !state.navChordLatched &&
            activeBackBtn &&
            activeBackBtn.mask !== 0 &&
            (state.lastRawControllerMask & activeBackBtn.mask) !== 0
          ) {
            state.lastBackSaveDismissAtMs = Date.now();
            if (state.replayReminderWin && !state.replayReminderWin.isDestroyed()) {
              if (state.hooks.closeReplayReminderWindow) state.hooks.closeReplayReminderWindow();
            }
          }
        }, remainingMs);
      }
    } else {
      clearReplayReminderBackHoldTimer();
    }
  } else {
    if (state.backHoldStartedAtMs > 0 && nowBackMs - state.backHoldStartedAtMs >= replayBackHoldMs) {
      state.lastBackSaveDismissAtMs = nowBackMs;
    }
    state.backHoldStartedAtMs = 0;
    clearReplayReminderBackHoldTimer();
  }

  if (state.navChordLatched) {
    clearPinHoldTimer();
    clearPinnedUnpinHoldTimer();
    clearShowHoldTimer();
    clearInspectHoldTimer();
    state.pinHoldLatched = true;
    state.pinnedUnpinLatched = true;
    state.lastControllerPressed = false;
    state.lastInspectPressed = false;
    return;
  }

  const btn = getControllerButtonDef();
  const pressed = state.controllerMode !== 'off' && (mask & btn.mask) !== 0;
  const matchAllowed = !state.controllerOnlyInMatch || isMatchOrLobbyActive();
  const navChordPendingForPrimary =
    Boolean(state.navChordTimer) ||
    Boolean(state.viewCycleChordTimer) ||
    state.viewCycleChordLatched ||
    (effNavChord.useScoreboardBtn && (mask & effNavChord.releaseMask) !== 0) ||
    (effViewChord.useScoreboardBtn && (mask & effViewChord.releaseMask) !== 0);

  if (!pressed) {
    clearPinHoldTimer();
    clearPinnedUnpinHoldTimer();
    clearShowHoldTimer();
    state.showHoldLatched = false;
    state.pinHoldLatched = false;
    state.pinnedUnpinLatched = false;
  } else if (navChordPendingForPrimary) {
    clearPinHoldTimer();
    clearPinnedUnpinHoldTimer();
  } else if (
    state.manualPinned &&
    !state.pinnedUnpinLatched &&
    state.controllerMode !== 'off'
  ) {
    clearPinHoldTimer();
    if (!state.pinnedUnpinHoldTimer) {
      const effectiveUnpinHold = clampHoldMs(state.controllerUnpinHoldMs, PINNED_UNPIN_HOLD_MS, 5000);
      const executeUnpin = () => {
        const activeBtn = getControllerButtonDef();
        const activeChord = getEffectiveControllerNavChord();
        const activeViewChord = getEffectiveViewCycleChord();
        const stillBlockedByChord =
          Boolean(state.navChordTimer) ||
          state.navChordLatched ||
          Boolean(state.viewCycleChordTimer) ||
          state.viewCycleChordLatched ||
          (activeChord.useScoreboardBtn && (state.lastRawControllerMask & activeChord.releaseMask) !== 0) ||
          (activeViewChord.useScoreboardBtn &&
            (state.lastRawControllerMask & activeViewChord.releaseMask) !== 0);
        if (
          !state.isAuthMode &&
          !state.controllerNavActive &&
          state.manualPinned &&
          state.controllerMode !== 'off' &&
          !stillBlockedByChord &&
          (state.lastRawControllerMask & activeBtn.mask) !== 0
        ) {
          state.pinnedUnpinLatched = true;
          state.pinHoldLatched = true;
          clearPinHoldTimer();
          state.manualPinned = false;
          hideHudOverlay();
          pushDesktopState();
        }
      };
      if (effectiveUnpinHold <= 0) {
        executeUnpin();
      } else {
        state.pinnedUnpinHoldTimer = setTimeout(() => {
          state.pinnedUnpinHoldTimer = null;
          executeUnpin();
        }, effectiveUnpinHold);
      }
    }
  } else if (
    !state.manualPinned &&
    !state.pinHoldLatched &&
    state.controllerMode === 'hold'
  ) {
    clearPinnedUnpinHoldTimer();
    const effectivePinHold = clampHoldMs(state.controllerPinHoldMs, PIN_OVERLAY_HOLD_MS, 30000);
    if (effectivePinHold > 0 && !state.pinHoldTimer) {
      state.pinHoldTimer = setTimeout(() => {
        state.pinHoldTimer = null;
        const activeBtn = getControllerButtonDef();
        const activeChord = getEffectiveControllerNavChord();
        const activeViewChord = getEffectiveViewCycleChord();
        const stillBlockedByChord =
          Boolean(state.navChordTimer) ||
          state.navChordLatched ||
          Boolean(state.viewCycleChordTimer) ||
          state.viewCycleChordLatched ||
          (activeChord.useScoreboardBtn && (state.lastRawControllerMask & activeChord.releaseMask) !== 0) ||
          (activeViewChord.useScoreboardBtn &&
            (state.lastRawControllerMask & activeViewChord.releaseMask) !== 0);
        if (
          !state.isAuthMode &&
          !state.controllerNavActive &&
          !state.manualPinned &&
          state.controllerMode === 'hold' &&
          !stillBlockedByChord &&
          (state.lastRawControllerMask & activeBtn.mask) !== 0
        ) {
          state.pinHoldLatched = true;
          state.pinnedUnpinLatched = true;
          clearStartupAutoHide();
          clearShowHoldTimer();
          state.manualPinned = true;
          showHudOverlay(false);
          pushDesktopState();
        }
      }, effectivePinHold);
    }
  }

  if (state.controllerMode !== 'off' && pressed !== state.lastControllerPressed) {
    state.lastControllerPressed = pressed;
    const effectiveShowHold = clampHoldMs(state.controllerShowHoldMs, 0, 3000);

    if (!matchAllowed) {
      clearShowHoldTimer();
      if (!pressed && state.controllerMode === 'hold' && !state.manualPinned) {
        hideHudOverlay();
      }
    } else if (state.controllerMode === 'hold') {
      if (pressed) {
        if (effectiveShowHold <= 0) {
          clearStartupAutoHide();
          if (!state.manualPinned) showHudOverlay(true);
        } else if (!state.showHoldTimer && !state.showHoldLatched) {
          state.showHoldTimer = setTimeout(() => {
            state.showHoldTimer = null;
            const activeBtn = getControllerButtonDef();
            if (
              !state.isAuthMode &&
              !state.controllerNavActive &&
              state.controllerMode === 'hold' &&
              (state.lastRawControllerMask & activeBtn.mask) !== 0
            ) {
              state.showHoldLatched = true;
              clearStartupAutoHide();
              if (!state.manualPinned) showHudOverlay(true);
            }
          }, effectiveShowHold);
        }
      } else {
        clearShowHoldTimer();
        state.showHoldLatched = false;
        if (!state.manualPinned) hideHudOverlay();
      }
    } else if (state.controllerMode === 'toggle' && pressed) {
      const executeToggle = () => {
        state.prePressManualPinned = state.manualPinned;
        state.lastControllerPressAt = Date.now();
        toggleHudVisibility();
      };
      if (effectiveShowHold <= 0) {
        executeToggle();
      } else if (!state.showHoldTimer && !state.showHoldLatched) {
        state.showHoldTimer = setTimeout(() => {
          state.showHoldTimer = null;
          const activeBtn = getControllerButtonDef();
          if (
            !state.isAuthMode &&
            !state.controllerNavActive &&
            state.controllerMode === 'toggle' &&
            (state.lastRawControllerMask & activeBtn.mask) !== 0
          ) {
            state.showHoldLatched = true;
            executeToggle();
          }
        }, effectiveShowHold);
      }
    }
  }

  const inspectBtn = getInspectButtonDef();
  if (!inspectBtn || inspectBtn.mask === 0) {
    clearInspectHoldTimer();
    state.inspectHoldLatched = false;
    state.lastInspectPressed = false;
    return;
  }

  const inspectRawPressed = (mask & inspectBtn.mask) !== 0;
  const hudWin = state.hudWin;
  const hudVisible = Boolean(hudWin && !hudWin.isDestroyed() && hudWin.isVisible());
  const sameAsPrimary = state.controllerMode !== 'off' && inspectBtn.key === btn.key;
  const chordAllowedContext = matchAllowed || state.manualPinned;
  const chordActive =
    hudVisible &&
    chordAllowedContext &&
    !sameAsPrimary &&
    (state.controllerMode === 'hold' ? pressed : true);

  const stickChordGuard =
    effNavChord.useScoreboardBtn &&
    ((inspectBtn.mask & effNavChord.releaseMask) !== 0 ||
      (inspectBtn.key === 'L3' && (mask & 0x0080) !== 0) ||
      (inspectBtn.key === 'R3' && (mask & 0x0040) !== 0));
  const inspectPressed = inspectRawPressed && chordActive && !stickChordGuard;
  const effectiveInspectHold = clampHoldMs(state.controllerInspectHoldMs, 0, 3000);
  if (inspectPressed && !state.lastInspectPressed) {
    if (effectiveInspectHold <= 0) {
      if (hudWin && !hudWin.isDestroyed()) {
        hudWin.webContents.send('boostline:cycle-inspect-player', 1);
      }
    } else if (!state.inspectHoldTimer && !state.inspectHoldLatched) {
      state.inspectHoldTimer = setTimeout(() => {
        state.inspectHoldTimer = null;
        const activeInspectBtn = getInspectButtonDef();
        if (
          !state.isAuthMode &&
          !state.controllerNavActive &&
          activeInspectBtn &&
          activeInspectBtn.mask !== 0 &&
          (state.lastRawControllerMask & activeInspectBtn.mask) !== 0
        ) {
          state.inspectHoldLatched = true;
          const activeHud = state.hudWin;
          if (activeHud && !activeHud.isDestroyed()) {
            activeHud.webContents.send('boostline:cycle-inspect-player', 1);
          }
        }
      }, effectiveInspectHold);
    }
  } else if (!inspectPressed) {
    clearInspectHoldTimer();
    state.inspectHoldLatched = false;
  }
  state.lastInspectPressed = inspectPressed;
}

const HOTKEY_RECLAIM_DELAYS_MS = [1800, 4500];
const hotkeyRetryTimers = { toggle: null, nav: null };

function clearHotkeyRetryTimer(slot) {
  if (hotkeyRetryTimers[slot]) {
    clearTimeout(hotkeyRetryTimers[slot]);
    hotkeyRetryTimers[slot] = null;
  }
}

function tryRegisterShortcut(accel, onTrigger) {
  try {
    return Boolean(globalShortcut.register(accel, onTrigger));
  } catch {
    return false;
  }
}

function safeUnregisterShortcut(accel) {
  if (!accel) return;
  try {
    globalShortcut.unregister(accel);
  } catch {
    // Ignore unregister errors
  }
}

function scheduleHotkeyReclaim(slot, targetHotkey, attemptIdx = 0) {
  clearHotkeyRetryTimer(slot);
  if (attemptIdx >= HOTKEY_RECLAIM_DELAYS_MS.length) return;
  const isNav = slot === 'nav';
  const prefKey = isNav ? 'controllerNavHotkey' : 'toggleHotkey';
  const activeKey = isNav ? 'activeRegisteredNavHotkey' : 'activeRegisteredToggle';
  const handler = isNav ? () => toggleControllerNavMode() : () => toggleHudVisibility();

  const timer = setTimeout(() => {
    hotkeyRetryTimers[slot] = null;
    if (state[prefKey] !== targetHotkey || state[activeKey] === targetHotkey) return;
    if (tryRegisterShortcut(targetHotkey, handler)) {
      if (state[activeKey] && state[activeKey] !== targetHotkey) {
        safeUnregisterShortcut(state[activeKey]);
      }
      state[activeKey] = targetHotkey;
      pushDesktopState();
      notifyMenuAndTooltip();
      return;
    }
    scheduleHotkeyReclaim(slot, targetHotkey, attemptIdx + 1);
  }, HOTKEY_RECLAIM_DELAYS_MS[attemptIdx]);
  if (typeof timer.unref === 'function') timer.unref();
  hotkeyRetryTimers[slot] = timer;
}

const SAFE_STANDALONE_KEY_RE = /^(?:F(?:[1-9]|1\d|2[0-4])|Insert|Pause|ScrollLock)$/i;
const SAFE_MODIFIED_ACCEL_RE =
  /^(?:(?:CommandOrControl|Ctrl|Control|Alt)\+)(?:(?:Shift|Alt|CommandOrControl|Ctrl|Control)\+)*(?:F(?:[1-9]|1\d|2[0-4])|[A-Z0-9]|Insert|Delete|Home|End|PageUp|PageDown|Tab|Space|Up|Down|Left|Right)$/i;

function sanitizeGlobalHotkey(rawHotkey, fallback) {
  const safeFallback = fallback || 'F9';
  if (typeof rawHotkey !== 'string') return safeFallback;
  const normalized = rawHotkey.trim().replace(/^Ctrl\+/i, 'CommandOrControl+');
  if (!normalized || normalized.length > 48) return safeFallback;
  if (HOTKEY_PRESETS.includes(normalized) || NAV_HOTKEY_PRESETS.includes(normalized)) {
    return normalized;
  }
  if (SAFE_STANDALONE_KEY_RE.test(normalized) || SAFE_MODIFIED_ACCEL_RE.test(normalized)) {
    return normalized;
  }
  return safeFallback;
}

function registerToggleHotkey(nextHotkey) {
  clearHotkeyRetryTimer('toggle');
  safeUnregisterShortcut(state.activeRegisteredToggle);
  state.activeRegisteredToggle = null;

  const candidate = sanitizeGlobalHotkey(nextHotkey, 'F9');
  state.toggleHotkey = candidate;

  if (formatHotkeyLabel(candidate) === formatHotkeyLabel(state.controllerNavHotkey)) {
    const safeAlt = NAV_HOTKEY_PRESETS.find((hk) => formatHotkeyLabel(hk) !== formatHotkeyLabel(candidate));
    if (safeAlt) registerControllerNavHotkey(safeAlt);
  }
  if (tryRegisterShortcut(candidate, () => toggleHudVisibility())) {
    state.activeRegisteredToggle = candidate;
  } else {
    if (
      candidate !== 'CommandOrControl+Shift+H' &&
      tryRegisterShortcut('CommandOrControl+Shift+H', () => toggleHudVisibility())
    ) {
      state.activeRegisteredToggle = 'CommandOrControl+Shift+H';
    }
    scheduleHotkeyReclaim('toggle', candidate, 0);
  }
  saveConfig();
  pushDesktopState();
  notifyMenuAndTooltip();
}

function registerControllerNavHotkey(nextHotkey) {
  clearHotkeyRetryTimer('nav');
  safeUnregisterShortcut(state.activeRegisteredNavHotkey);
  state.activeRegisteredNavHotkey = null;

  let candidate = sanitizeGlobalHotkey(nextHotkey, 'F10');
  if (formatHotkeyLabel(candidate) === formatHotkeyLabel(state.toggleHotkey)) {
    const safeAlt = NAV_HOTKEY_PRESETS.find(
      (hk) => formatHotkeyLabel(hk) !== formatHotkeyLabel(state.toggleHotkey)
    );
    if (safeAlt) candidate = safeAlt;
  }
  state.controllerNavHotkey = candidate;

  if (tryRegisterShortcut(candidate, () => toggleControllerNavMode())) {
    state.activeRegisteredNavHotkey = candidate;
  } else {
    if (
      candidate !== 'CommandOrControl+Shift+G' &&
      tryRegisterShortcut('CommandOrControl+Shift+G', () => toggleControllerNavMode())
    ) {
      state.activeRegisteredNavHotkey = 'CommandOrControl+Shift+G';
    }
    scheduleHotkeyReclaim('nav', candidate, 0);
  }
  saveConfig();
  pushDesktopState();
  notifyMenuAndTooltip();
}

state.hooks.exitControllerNavMode = exitControllerNavMode;
state.hooks.sendFocusToNativeWindow = sendFocusToNativeWindow;
state.hooks.focusTopNavWindow = focusTopNavWindow;
state.hooks.scheduleNavBlurCheck = scheduleNavBlurCheck;

module.exports = {
  setControllerMode,
  setControllerButton,
  setControllerInspectButton,
  setControllerNavChord,
  startXInputWatcher,
  detectWindowsControllerFamily,
  stopXInputWatcher,
  sendFocusToNativeWindow,
  focusTopNavWindow,
  scheduleNavBlurCheck,
  enterControllerNavMode,
  exitControllerNavMode,
  toggleControllerNavMode,
  handleControllerBitmask,
  sanitizeGlobalHotkey,
  registerToggleHotkey,
  registerControllerNavHotkey,
};
