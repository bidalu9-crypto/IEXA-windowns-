// Classic script: app.js calls these functions once the shell is mounted.
function initPanelResizers() {
  const root = document.documentElement;
  const panel = document.querySelector('.sidebar');
  const handle = document.getElementById('sidebarResizer');
  if (!panel || !handle) return;

  const min = 315;
  const max = 420;
  const property = '--sidebar-width';
  const storageKey = 'iexa-sidebar-width';
  const layoutScale = () => panel.currentCSSZoom || 1;
  // Keep 400 layout pixels for chat on narrow desktops. The mobile drawer
  // overlays chat, so it never needs to shrink the desktop preference.
  const maxWidth = () => window.innerWidth <= 760 ? max
    : Math.max(min, Math.min(max, Math.floor(window.innerWidth / layoutScale() - 400)));
  const clamp = (value) => Math.round(Math.min(maxWidth(), Math.max(min, value)));

  function readWidth() {
    // An inline width from appearance hydration takes precedence over an older
    // browser preference, even when the panel defines its own CSS default.
    const read = style => Number.parseInt(style.getPropertyValue(property), 10);
    const pinned = read(panel.style);
    if (Number.isFinite(pinned)) return pinned;
    const hydrated = read(root.style);
    if (Number.isFinite(hydrated)) return hydrated;
    try {
      const stored = Number.parseInt(localStorage.getItem(storageKey), 10);
      if (Number.isFinite(stored)) return stored;
    } catch { /* Storage can be unavailable. */ }
    return read(getComputedStyle(panel)) || read(getComputedStyle(root)) || min;
  }

  let preferred = readWidth();
  let width;
  // Scope the property to the sidebar. An inherited :root write would force
  // style recalculation across the entire transcript on every resize.
  function normalize() {
    width = clamp(preferred);
    panel.style.setProperty(property, `${width}px`);
    handle.setAttribute('aria-valuemax', String(maxWidth()));
    handle.setAttribute('aria-valuenow', String(width));
  }
  function commit(value) {
    preferred = clamp(value);
    normalize();
    try { localStorage.setItem(storageKey, String(width)); } catch { /* Keep the server save. */ }
    scheduleAppearanceSave();
  }

  handle.setAttribute('aria-valuemin', String(min));
  normalize();
  root.style.removeProperty(property);
  window.addEventListener('resize', normalize);
  window.IexaPanelWidths = {
    set(sidebar) {
      if (!Number.isFinite(sidebar)) return;
      preferred = sidebar;
      normalize();
    },
  };

  // A single shield keeps the resize cursor without matching a universal
  // selector against the whole document for the duration of the drag.
  let dragShield;
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || handle.classList.contains('is-dragging')) return;
    event.preventDefault();
    if (event.isTrusted) handle.setPointerCapture?.(event.pointerId);
    handle.classList.add('is-dragging');
    // Pin the transcript until release so each frame only lays out the sidebar.
    const chat = document.getElementById('chatMessages');
    const previousWidth = chat?.style.width;
    const previousOverflow = chat?.style.overflowX;
    const pinned = chat && Math.round(chat.getBoundingClientRect().width / layoutScale());
    if (pinned > 0) {
      chat.style.width = `${pinned}px`;
      chat.style.overflowX = 'hidden';
    }
    if (!dragShield) {
      dragShield = document.createElement('div');
      dragShield.className = 'panel-drag-shield';
      dragShield.setAttribute('aria-hidden', 'true');
      document.body.appendChild(dragShield);
    }
    dragShield.hidden = false;

    let pending = null;
    let frame = 0;
    const flush = () => {
      frame = 0;
      panel.style.width = `${clamp(pending)}px`;
    };
    const move = (moveEvent) => {
      if (moveEvent.pointerId !== event.pointerId) return;
      pending = moveEvent.clientX / layoutScale();
      if (!frame) frame = requestAnimationFrame(flush);
    };
    const finish = (endEvent) => {
      if (endEvent.type !== 'blur' && endEvent.pointerId !== event.pointerId) return;
      if (frame) cancelAnimationFrame(frame);
      if (pinned > 0) {
        chat.style.width = previousWidth;
        chat.style.overflowX = previousOverflow;
      }
      handle.classList.remove('is-dragging');
      dragShield.hidden = true;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', finish);
      // A quick release can beat the next frame. Commit the last sample once,
      // even if that live width was never painted.
      if (pending !== null) {
        panel.style.width = '';
        commit(pending);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('blur', finish);
  });

  handle.addEventListener('dblclick', () => commit(min));
  handle.addEventListener('keydown', (event) => {
    let next;
    switch (event.key) {
      case 'Home': next = min; break;
      case 'End': next = maxWidth(); break;
      case 'ArrowLeft': next = width - 16; break;
      case 'ArrowRight': next = width + 16; break;
      default: return;
    }
    event.preventDefault();
    commit(next);
  });
}

function closeMobileDrawers() {
  document.body.classList.remove('mobile-sidebar-open');
  document.getElementById('mobileMenuBtn')?.setAttribute('aria-expanded', 'false');
  const backdrop = document.getElementById('mobileDrawerBackdrop');
  if (backdrop) backdrop.hidden = true;
}

function initMobileDrawers() {
  const menu = document.getElementById('mobileMenuBtn');
  const backdrop = document.getElementById('mobileDrawerBackdrop');
  menu?.setAttribute('aria-controls', 'sidebar');
  menu?.setAttribute('aria-expanded', 'false');
  menu?.addEventListener('click', () => {
    document.body.classList.add('mobile-sidebar-open');
    menu.setAttribute('aria-expanded', 'true');
    if (backdrop) backdrop.hidden = false;
  });
  backdrop?.addEventListener('click', closeMobileDrawers);
  window.addEventListener('resize', () => { if (window.innerWidth > 760) closeMobileDrawers(); });
}
