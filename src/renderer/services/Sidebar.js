/* The navigation rail forwards to the same routes as the command palette.
   The small menus are disclosures, so opening one never unmounts the chat. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const sidebar = $('sidebar');
  const motion = window.IexaMotion;
  let entry;
  function switchChat() {
    const messages = $('chatMessages');
    entry?.cancel();
    if (motion.reduced() || !messages.animate) return;
    entry = messages.animate([{ opacity: .74, translate: '0 5px' }, { opacity: 1, translate: '0 0' }],
      { duration: 360, easing: 'cubic-bezier(.22,.68,.22,1)' });
  }
  window.IexaSidebar = Object.freeze({ switchChat });
  const route = view => document.querySelector('.nav-btn[data-view="' + view + '"]');
  for (const group of sidebar.querySelectorAll('[data-sidebar-links]')) {
    for (const view of group.dataset.sidebarLinks.split(' ')) {
      const source = route(view);
      if (!source) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.sidebarView = view;
      button.append(source.querySelector('svg').cloneNode(true), source.querySelector('span').cloneNode(true));
      group.append(button);
    }
  }

  let current = null;
  function showMenu(trigger, keyboard) {
    if (current === trigger) return dismiss(true);
    dismiss();
    current = trigger;
    const menu = $(trigger.getAttribute('aria-controls'));
    trigger.setAttribute('aria-expanded', 'true');
    menu.hidden = false;
    menu.inert = false;
    menu.scrollTop = 0;
    animateMenu(menu, true);
    if (keyboard) menu.querySelector('button')?.focus({ preventScroll: true });
  }
  function dismiss(restore = false) {
    if (!current) return;
    const trigger = current;
    current = null;
    const menu = $(trigger.getAttribute('aria-controls'));
    trigger.setAttribute('aria-expanded', 'false');
    menu.inert = true;
    if (restore) trigger.focus({ preventScroll: true });
    animateMenu(menu, false);
  }
  function animateMenu(menu, open) {
    const start = Number(menu.style.opacity || 0);
    const lift = menu.id === 'sidebarSettings' ? 1 : -1;
    const distance = Math.abs(Number(open) - start);
    motion.tween(menu, 'menu', (open ? 210 : 145) * distance, t => {
      const p = motion.lerp(start, open ? 1 : 0, t);
      menu.style.opacity = String(p);
      menu.style.transform = 'translateY(' + (lift * 5 * (1 - p)) + 'px) scale(' + motion.lerp(.982, 1, p) + ')';
    }, () => {
      menu.hidden = !open;
      menu.style.transform = '';
    });
  }
  for (const trigger of [$('sidebarSettingsToggle'), $('sidebarMoreToggle'), $('sidebarModeToggle')]) {
    trigger.addEventListener('click', event => showMenu(trigger, event.detail === 0));
    trigger.addEventListener('keydown', event => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      if (current !== trigger) showMenu(trigger, true);
      const buttons = $(trigger.getAttribute('aria-controls')).querySelectorAll('button');
      buttons[event.key === 'ArrowUp' ? buttons.length - 1 : 0].focus();
    });
  }
  function outside(event) {
    if (!current || current.contains(event.target)) return;
    if (!$(current.getAttribute('aria-controls')).contains(event.target)) dismiss();
  }
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('focusin', outside);
  document.addEventListener('keydown', event => {
    if (!current) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dismiss(true);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const menu = $(current.getAttribute('aria-controls'));
    if (!menu.contains(event.target)) return;
    const items = [...menu.querySelectorAll('button:enabled, input:enabled')];
    const next = items.indexOf(event.target) + (event.key === 'ArrowDown' ? 1 : -1);
    event.preventDefault();
    items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (next + items.length) % items.length].focus();
  }, true);
  sidebar.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.closest('.sidebar-popover')) dismiss(event.detail === 0);
    if (button.dataset.sidebarView) route(button.dataset.sidebarView)?.click();
  });
  const search = $('sidebarSearch');
  const toggle = $('sidebarSearchToggle');
  const input = $('searchInput');
  function setSearch(open) {
    search.inert = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) {
      $('sidebarScroll').scrollTop = 0;
      input.focus({ preventScroll: true });
    } else {
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }
  toggle.addEventListener('click', () => setSearch(search.inert));
  sidebar.querySelector('.sidebar-primary').addEventListener('wheel', event => {
    if (event.ctrlKey || !event.deltaY || current) return;
    const scroller = $('sidebarScroll');
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroller.clientHeight : 1;
    scroller.scrollTop += event.deltaY * unit;
  }, { passive: true });
  input.addEventListener('input', () => {
    if (input.value && search.inert) setSearch(true);
  });
  input.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    setSearch(false);
    toggle.focus();
  });
  // Preserve the project and title when switching modes from a filtered list.
  sidebar.addEventListener('click', event => {
    if (event.target.closest('[data-session-mode], #shellNewThread') && !search.inert) setSearch(false);
  }, true);

  const sync = () => {
    const selected = document.querySelector('.nav-btn.active');
    const active = selected?.dataset.view;
    const shortcut = sidebar.querySelector('[data-sidebar-view="' + active + '"]');
    sidebar.querySelectorAll('[data-sidebar-view]').forEach(button => {
      button.classList.toggle('is-current', button === shortcut);
    });
    const more = !!shortcut?.closest('#sidebarMore');
    $('sidebarMoreToggle').classList.toggle('is-current', more);
    $('sidebarSettingsToggle').classList.toggle('is-current',
      !!active && !selected.closest('.sidebar-primary') && !more && !shortcut?.classList.contains('rail-action'));
    if (document.body.dataset.chatMode === 'natural' && !search.inert) setSearch(false);
    if (current && (sidebar.offsetWidth === 0 || (matchMedia('(max-width: 760px)').matches
      && !document.body.classList.contains('mobile-sidebar-open')))) dismiss();
  };
  const observer = new MutationObserver(sync);
  document.querySelectorAll('.nav-btn').forEach(el => observer.observe(el, { attributes: true, attributeFilter: ['class'] }));
  observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-chat-mode'] });
  window.addEventListener('pagehide', () => observer.disconnect(), { once: true });
  sync();
})();
