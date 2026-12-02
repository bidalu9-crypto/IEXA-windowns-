// Shared by the browser page and the transparent desktop window.
(() => {
  'use strict';
  const LIMIT = 5, GAP = 8, HOLD_MS = 4400, EXIT_MS = 210;
  const stack = [], waiting = [];
  let region, pending, idle, pumping = false;
  let enabled = true, preferredTheme = 'auto';
  const systemDark = window.matchMedia?.('(prefers-color-scheme: dark)');
  const normalizeTheme = mode => mode === 'light' || mode === 'dark' ? mode : 'auto';
  function paintTheme(entry) {
    entry.card.dataset.noticeTheme = entry.theme === 'auto' ? (systemDark?.matches ? 'dark' : 'light') : entry.theme;
  }
  const onSystemChange = () => stack.filter(e => e.theme === 'auto').forEach(paintTheme);
  if (systemDark?.addEventListener) systemDark.addEventListener('change', onSystemChange);
  else systemDark?.addListener?.(onSystemChange);

  function setPreferences({ noticeEnabled = true, noticeTheme = 'auto' } = {}) {
    enabled = noticeEnabled !== false;
    preferredTheme = normalizeTheme(noticeTheme);
    if (!enabled) {
      clearPending(); waiting.length = 0;
      stack.slice().forEach(leave);
    } else {
      for (const e of waiting) e.theme = preferredTheme;
      for (const e of stack) { e.theme = preferredTheme; paintTheme(e); }
    }
  }
  function clearPending() {
    pending = null;
    document.removeEventListener('visibilitychange', resumeReminder);
  }
  function resumeReminder() { if (pending && !document.hidden) show(pending); }
  function remindIfHidden(title, body) {
    if (!enabled || !document.hidden) return;
    pending = { kind: 'agent', body: `${title}：${body}` };
    document.addEventListener('visibilitychange', resumeReminder);
  }

  // Move the wrapper vertically, independently of the card's horizontal animation.
  function layout() {
    let y = 0;
    for (const { slot } of stack) {
      slot.style.transform = `translateY(${y}px)`;
      y += slot.offsetHeight + GAP;
    }
  }
  const sizes = window.ResizeObserver && new ResizeObserver(layout);
  function show(notice, onIdle) {
    if (!enabled || !notice || !['agent', 'natural'].includes(notice.kind) ||
        typeof notice.body !== 'string' || !notice.body.trim()) return false;
    clearPending();
    idle = () => onIdle?.(notice.seq);
    waiting.push({ notice, theme: normalizeTheme(notice.noticeTheme ?? preferredTheme) });
    if (waiting.length > LIMIT) waiting.shift();
    pump();
    return true;
  }
  function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (waiting.length) {
        if (stack.length < LIMIT) { mount(waiting.shift()); continue; }
        // Exiting cards still occupy a slot. Never paint a sixth card, even mid-animation.
        const live = stack.filter(e => !e.leaving);
        if (live.length + waiting.length <= LIMIT) break;
        leave(live[live.length - 1]);
      }
      if (!stack.length && idle) { const done = idle; idle = null; done(); }
    } finally { pumping = false; }
  }
  function mount(entry) {
    const { notice } = entry;
    if (!region) {
      region = document.createElement('div'); region.className = 'iexa-notice-region';
      region.setAttribute('role', 'log'); region.setAttribute('aria-live', 'polite');
      document.body.append(region);
    }
    const slot = document.createElement('div'); slot.className = 'iexa-notice-slot';
    const card = document.createElement('div'); card.className = 'iexa-notice-card';
    card.dataset.kind = notice.kind;
    const natural = notice.kind === 'natural', icon = document.createElement('img');
    icon.src = natural ? 'avatar.png' : 'mobile-pair-logo.png'; icon.alt = '';
    const copy = document.createElement('div'), title = document.createElement('strong'), body = document.createElement('span');
    title.textContent = natural ? '小楠 (iExA)' : 'iExA 通知信息'; body.textContent = notice.body;
    copy.append(title, body); card.append(icon, copy); slot.append(card);
    Object.assign(entry, { slot, card }); paintTheme(entry);
    region.prepend(slot); stack.unshift(entry); layout(); sizes?.observe(slot);
    entry.timer = setTimeout(() => leave(entry), HOLD_MS);
  }
  function leave(entry) {
    if (entry.leaving) return;
    entry.leaving = true; clearTimeout(entry.timer);
    const { card, slot } = entry, style = getComputedStyle(card);
    card.style.setProperty('--exit-from', style.transform || 'none');
    card.style.setProperty('--exit-opacity', style.opacity || '1');
    card.classList.add('is-leaving');
    function finish() {
      const i = stack.indexOf(entry); if (i < 0) return;
      sizes?.unobserve(slot); slot.remove(); stack.splice(i, 1);
      pump(); layout();
    }
    if (card.getAnimations) {
      const exit = card.getAnimations().find(a => a.animationName === 'iexa-notice-exit');
      if (exit) exit.finished.then(finish, finish); else finish();
    } else setTimeout(finish, window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : EXIT_MS);
  }
  function usePageNotices(notice) {
    if (window.iexaDesktop) return notice?.desktop !== true;
    if (!/^https?:$/.test(location.protocol)) return false;
    const host = location.hostname.toLowerCase().replace(/\.$/, '');
    const loopback = host === 'localhost' || host.endsWith('.localhost') || /^127(?:\.\d+){3}$/.test(host) || host === '[::1]';
    const windows = /windows/i.test(navigator.userAgent) || /^win/i.test(navigator.platform);
    return windows && loopback ? notice?.desktop !== true : notice?.localOnly !== true;
  }
  window.IexaNoticeCard = { show, remindIfHidden, usePageNotices, setPreferences };
})();
