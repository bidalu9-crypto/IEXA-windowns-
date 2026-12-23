/* One composer popover at a time. Desktop panels follow their buttons inside
 * the chat column. On phones only the compact reasoning picker does so.
 * Owners continue to manage display, focus and aria state. */
(() => {
  'use strict';

  const EDGE = 12;   // never closer than this to a window edge
  const GAP = 6;

  /** Panel id -> the module function that closes it. */
  const OWNERS = {
    modelSelectorMenu: 'setModelMenuOpen',
    thinkingLevelMenu: 'setThinkingMenuOpen',
    contextCompactionMenu: 'setContextCompactionMenuOpen',
    permissionModeMenu: 'setPermissionMenuOpen',
    checkpointPopover: 'setCheckpointOpen',
    proactiveModeMenu: 'setProactiveMenuOpen',
    balancePopover: 'closeBalancePopover',
  };

  let openPanel = null;
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(reposition) : null;

  function stopTracking() {
    observer?.disconnect();
    openPanel = null;
  }

  function menuOf(id) {
    return document.getElementById(id);
  }

  /** Visible means "shown by its owner", which is `display` plus the hidden flag. */
  function visible(menu) {
    return Boolean(menu) && menu.hidden !== true && menu.style.display !== 'none';
  }

  function closePanel(id) {
    const menu = menuOf(id);
    if (!visible(menu)) return;
    // Prefer the owner's own closer so its trigger state resets with it.
    const closer = globalThis[OWNERS[id]];
    if (typeof closer === 'function') closer(false);
    else menu.style.display = 'none';
  }

  /** Close every composer panel except `keepId` (pass '' to close them all). */
  function closeOthers(keepId) {
    for (const id of Object.keys(OWNERS)) {
      if (id === keepId) continue;
      closePanel(id);
    }
    if (openPanel && keepId !== openPanel.menu.id) stopTracking();
  }

  function buttonBounds(button) {
    const rect = button?.getBoundingClientRect();
    if (!rect?.width) return null;
    // Click fires while the press scale is still unwinding around the centre.
    // Recover the resting edges so release never nudges the panel sideways.
    const press = parseFloat(getComputedStyle(button).scale) || 1;
    const dx = rect.width * (1 / press - 1) / 2;
    const dy = rect.height * (1 / press - 1) / 2;
    return { left: rect.left - dx, right: rect.right + dx, top: rect.top - dy };
  }

  function place({ menu, trigger, column, capPx }) {
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const desktop = viewportWidth > 760 && document.body.dataset.mobileClient !== 'paired';
    const picker = menu.id === 'thinkingLevelMenu';
    const anchored = desktop || picker;
    const anchor = anchored ? buttonBounds(trigger) : null;
    const bounds = column?.getBoundingClientRect();
    const borderTop = bounds?.width ? bounds.top : viewportHeight;
    const centerX = bounds?.width ? bounds.left + bounds.width / 2 : viewportWidth / 2;
    const inset = anchored && anchor && bounds?.width;
    const leftEdge = inset ? Math.max(EDGE, bounds.left) : EDGE;
    const rightEdge = desktop && inset ? Math.min(viewportWidth - EDGE, bounds.right) : viewportWidth - EDGE;

    menu.style.position = 'fixed';
    menu.style.right = 'auto';
    menu.style.left = '0px';
    menu.style.top = '0px';
    menu.style.bottom = 'auto';
    // CSS 里为了「没走到这里也能居中」留了 translateX(-50%) 兜底。一旦这里
    // 接管定位，那个位移就会把面板整体左移半个宽度，必须清掉。
    menu.style.transform = 'none';
    menu.style.boxSizing = 'border-box';
    const scale = menu.currentCSSZoom || 1;

    // The chat view carries `content-visibility: hidden`, which implies
    // `contain: paint` - and that makes it the containing block for fixed
    // descendants. Viewport maths therefore landed these panels at the far
    // right of that box, next to the send button. Measuring the containing
    // block's own origin first keeps the maths correct either way: on a plain
    // viewport origin it is 0,0, inside a contained ancestor it is not.
    const availableWidth = desktop ? rightEdge - leftEdge
      : Math.min(viewportWidth - EDGE * 2, inset ? bounds.width : viewportWidth);
    menu.style.maxWidth = `${Math.max(120, availableWidth / scale)}px`;
    const targetBottom = Math.min(anchored && anchor ? anchor.top - GAP * scale : borderTop - GAP, viewportHeight - EDGE);

    // Cap the height before measuring so a tall panel cannot grow past the top.
    const room = (targetBottom - EDGE) / scale;
    const limit = Number(capPx) > 0 ? Math.min(room, Number(capPx)) : room;
    menu.style.maxHeight = `${Math.max(96, Math.round(limit))}px`;

    // A ResizeObserver can run during the entrance animation. Measure the
    // untransformed border box without interrupting the animation timeline.
    menu.classList.add('is-measuring');
    const probe = menu.getBoundingClientRect();
    menu.classList.remove('is-measuring');
    const originX = probe.left;
    const originY = probe.top;
    const width = Math.min(probe.width, viewportWidth - EDGE * 2);
    const height = probe.height;

    // A wrapped control can change sides as the window or sidebar is resized.
    const alignRight = anchored && anchor && (picker || (anchor.left + anchor.right) / 2 > centerX);
    const desiredLeft = !anchor ? centerX - width / 2 : alignRight ? anchor.right - width : anchor.left;
    const targetLeft = Math.max(EDGE, Math.min(Math.max(leftEdge, desiredLeft), rightEdge - width));
    const targetTop = Math.max(EDGE, targetBottom - height);

    menu.style.transformOrigin = desktop && anchor
      ? `${((anchor.left + anchor.right) / 2 - targetLeft) / scale}px bottom` : '';
    menu.style.left = `${Math.round((targetLeft - originX) / scale)}px`;
    menu.style.top = `${Math.round((targetTop - originY) / scale)}px`;
    menu.style.bottom = 'auto';
  }

  /**
   * Place `id` over the composer, closing whatever else was open.
   * `capPx` optionally limits how tall the panel may grow.
   * Call right after the owning module made the panel visible.
   */
  function open(id, triggerId, capPx) {
    const menu = menuOf(id);
    if (!menu) return;
    closeOthers(id);
    const trigger = menuOf(triggerId);
    const column = trigger?.closest('.chat-input-area') || document.querySelector('.chat-input-area');
    openPanel = { menu, trigger, column, capPx: Number(capPx) || 0 };
    place(openPanel);
    // Custom fields, fetched results, and sibling chip widths can all move the
    // target without a window resize. Observe only while this panel is shown.
    observer?.disconnect();
    if (observer) {
      const bar = trigger?.closest('.model-bar');
      for (const element of [menu, trigger, column, ...(bar?.children || [])]) {
        if (element) observer.observe(element);
      }
    }
  }

  function reposition() {
    if (!openPanel) return;
    if (!visible(openPanel.menu)) return stopTracking();
    place(openPanel);
  }

  window.addEventListener('resize', reposition);
  window.addEventListener('orientationchange', reposition);

  // Any click that hides a panel leaves nothing to track. Runs after the
  // click's own handlers so it observes the final state.
  document.addEventListener('click', () => {
    queueMicrotask(() => { if (openPanel && !visible(openPanel.menu)) stopTracking(); });
  }, true);

  globalThis.IexaComposerMenu = { open, closeOthers, reposition, isOpen: (id) => visible(menuOf(id)) };
})();
