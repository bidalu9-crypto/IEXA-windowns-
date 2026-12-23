/* Thin DOM adapter. Existing app controls remain the single action authority. */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const forward = (from, to) => $(from)?.addEventListener('click', () => $(to)?.click());
  forward('shellNewThread', 'newSessionBtn');
  function syncView() {
    const active = document.querySelector('.nav-btn.active');
    document.querySelectorAll('.nav-btn').forEach((button) => {
      if (button === active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    // Keep the parent visually selected without making it a second active route.
    $('settingsHomeBtn')?.classList.toggle('is-parent', !!active?.closest('#view-settings-home'));
  }
  function isNaturalMode() {
    return window.IexaNaturalChat?.currentChatMode?.() === 'natural';
  }

  /** 她正在说话：模型在生成，或者已经生成完、正一句一句往外吐。 */
  function isSheSpeaking() {
    try {
      return window.IexaSessionView?.isNaturalSpeakingNow?.() === true;
    } catch {
      return false;
    }
  }

  const title = $('chatViewTitle');
  const typing = $('shellTyping');
  function syncChatHeading() {
    const natural = isNaturalMode();
    if (title) {
      const session = typeof visibleSessionId === 'string' && typeof sessionsCache !== 'undefined'
        ? sessionsCache.find(item => item.id === visibleSessionId)
        : null;
      const name = natural ? IexaI18n.t('wb.naturalName') : String(session?.title || '').trim() || IexaI18n.t('nav.newTask');
      if (title.textContent !== name) title.textContent = name;
      if (title.title !== name) title.title = name;
    }
    // Speaking can start or end between bubbles, without a DOM change.
    const hidden = !natural || !isSheSpeaking();
    if (typing && typing.hidden !== hidden) typing.hidden = hidden;
  }
  const observer = new MutationObserver(() => { syncView(); syncChatHeading(); });
  document.querySelectorAll('.nav-btn').forEach((el) => observer.observe(el, { attributes: true, attributeFilter: ['class'] }));
  observer.observe(document.body, { attributes: true, attributeFilter: ['data-chat-mode'] });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  const sessionList = $('sessionsList');
  if (sessionList) observer.observe(sessionList, { childList: true, subtree: true });
  const typingTimer = window.setInterval(syncChatHeading, 700);
  syncView(); syncChatHeading();
  window.addEventListener('pagehide', () => { observer.disconnect(); window.clearInterval(typingTimer); }, { once: true });
})();
