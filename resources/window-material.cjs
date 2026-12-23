'use strict';

// Keep Acrylic attached to the HWND. For Windows snap/maximize, suppress only
// DWM's stale thumbnail transition; the system backdrop itself stays live.
const WCA_FORCE_ACTIVEWINDOW_APPEARANCE = 15;
const DWMWA_TRANSITIONS_FORCEDISABLED = 3;
const WM_SYSCOMMAND = 0x0112;
const WM_ENTERSIZEMOVE = 0x0231;
const WM_EXITSIZEMOVE = 0x0232;
const WM_MOVING = 0x0216;
const WM_SIZING = 0x0214;
const SC_MAXIMIZE = 0xf030;
const SC_RESTORE = 0xf120;

function installWindowMaterial(win, nativeTheme) {
  if (process.platform !== 'win32' || typeof win.setBackgroundMaterial !== 'function') return;

  try {
    const koffi = require('koffi');
    const handle = win.getNativeWindowHandle();
    const hwnd = handle.length === 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE());
    const attributeType = koffi.struct('IexaWindowCompositionAttributeData', {
      attribute: 'uint32_t', value: 'void *', size: 'size_t',
    });
    const user32 = koffi.load('user32.dll');
    const setComposition = user32.func('__stdcall', 'SetWindowCompositionAttribute',
      'int32_t', ['uintptr_t', koffi.pointer(attributeType)]);
    const dwmapi = koffi.load('dwmapi.dll');
    const setDwm = dwmapi.func('__stdcall', 'DwmSetWindowAttribute',
      'int32_t', ['uintptr_t', 'uint32_t', 'void *', 'uint32_t']);
    const activeAppearance = Buffer.alloc(4);
    activeAppearance.writeUInt32LE(1);
    const inactiveAppearance = Buffer.alloc(4);
    const suppress = Buffer.alloc(4);
    suppress.writeUInt32LE(1);
    const restore = Buffer.alloc(4);
    let disposed = false;
    let materialEnabled = false;
    let transitionTimer = null;
    let pendingTransition = false;

    function setWindowAppearance(enabled) {
      if (disposed || win.isDestroyed()) return;
      const value = enabled ? activeAppearance : inactiveAppearance;
      setComposition(hwnd, { attribute: WCA_FORCE_ACTIVEWINDOW_APPEARANCE, value, size: value.length });
    }

    function refreshMaterial() {
      if (disposed || win.isDestroyed()) return;
      materialEnabled = !nativeTheme.prefersReducedTransparency && !nativeTheme.shouldUseHighContrastColors;
      try {
        // Set backdrop only on appearance changes. Leave its HWND surface live
        // through inactive focus, DWM Snap, maximize and restore animations.
        win.setBackgroundMaterial(materialEnabled ? 'acrylic' : 'none');
        setWindowAppearance(materialEnabled);
      } catch (error) {
        console.warn('[iExA] Updating Windows Acrylic appearance:', error.message);
      }
    }

    function finishTransition(token) {
      if (disposed || !pendingTransition || token !== transitionTimer) return;
      clearTimeout(transitionTimer);
      transitionTimer = null;
      pendingTransition = false;
      if (!win.isDestroyed()) {
        // DwmSetWindowAttribute(DWMWA_TRANSITIONS_FORCEDISABLED) consumes
        // UINT32*, not the WCA structure. Restore the native default afterwards.
        setDwm(hwnd, DWMWA_TRANSITIONS_FORCEDISABLED, restore, restore.length);
      }
    }

    function prepareNativeTransition() {
      if (disposed || win.isDestroyed() || !materialEnabled || pendingTransition) return;
      const result = setDwm(hwnd, DWMWA_TRANSITIONS_FORCEDISABLED, suppress, suppress.length);
      if (result !== 0) return;
      pendingTransition = true;
      const token = setTimeout(() => finishTransition(token), 1200);
      transitionTimer = token;
    }

    function onWindowFocusChange() {
      // Reassert appearance only: never detach Acrylic to toggle activation.
      setWindowAppearance(materialEnabled);
    }

    function onSystemCommand(wParam) {
      const command = wParam.readUInt32LE() & 0xfff0;
      if (command === SC_MAXIMIZE || command === SC_RESTORE) prepareNativeTransition();
    }

    const onThemeChange = () => refreshMaterial();
    refreshMaterial();
    nativeTheme.on('updated', onThemeChange);
    win.on('blur', onWindowFocusChange);
    win.on('focus', onWindowFocusChange);
    win.on('maximize', prepareNativeTransition);
    win.on('unmaximize', prepareNativeTransition);
    // Windows sends these around caption drag and Snap Layout. Suppress the
    // stale preview before the drag begins, renew during sizing, and release
    // after the compositor has finished its maximize/restore animation.
    win.hookWindowMessage(WM_ENTERSIZEMOVE, onMoveStart);
    win.hookWindowMessage(WM_MOVING, onMoveFrame);
    win.hookWindowMessage(WM_SIZING, onMoveFrame);
    win.hookWindowMessage(WM_EXITSIZEMOVE, onMoveEnd);
    win.hookWindowMessage(WM_SYSCOMMAND, onSystemCommand);

    win.once('closed', () => {
      disposed = true;
      if (transitionTimer) clearTimeout(transitionTimer);
      if (pendingTransition && !win.isDestroyed()) {
        setDwm(hwnd, DWMWA_TRANSITIONS_FORCEDISABLED, restore, restore.length);
      }
      nativeTheme.removeListener('updated', onThemeChange);
      win.removeListener('blur', onWindowFocusChange);
      win.removeListener('focus', onWindowFocusChange);
      win.removeListener('maximize', prepareNativeTransition);
      win.removeListener('unmaximize', prepareNativeTransition);
      win.unhookWindowMessage(WM_ENTERSIZEMOVE);
      win.unhookWindowMessage(WM_MOVING);
      win.unhookWindowMessage(WM_SIZING);
      win.unhookWindowMessage(WM_EXITSIZEMOVE);
      win.unhookWindowMessage(WM_SYSCOMMAND);
    });
  } catch (error) {
    console.warn('[iExA] Using the default Windows Acrylic behaviour:', error.message);
  }
}

module.exports = { installWindowMaterial };
