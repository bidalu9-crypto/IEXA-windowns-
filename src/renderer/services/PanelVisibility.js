/* Desktop sidebar visibility is independent of the mobile navigation drawer. */
(() => {
  'use strict';
  function init() {
    const button = document.getElementById('leftPanelToggle');
    const root = document.body;
    const storageKey = 'iexa-panel-visibility';
    let shown = true;
    try { shown = JSON.parse(localStorage.getItem(storageKey))?.left !== false; } catch { /* Default to visible. */ }

    const update = () => {
      root.classList.toggle('left-panel-hidden', !shown);
      if (!button) return;
      const label = IexaI18n.t('panel.toggleLabel', {
        action: IexaI18n.t(shown ? 'panel.hide' : 'panel.show'),
        side: IexaI18n.t('panel.left'),
      });
      button.setAttribute('aria-expanded', String(shown));
      button.setAttribute('aria-label', label);
      button.title = label;
    };
    button?.addEventListener('click', () => {
      shown = !shown;
      update();
      try { localStorage.setItem(storageKey, JSON.stringify({ left: shown })); } catch { /* Keep the in-memory choice. */ }
    });
    IexaI18n.onLocaleChange?.(update);
    update();
  }
  window.IexaPanelVisibility = Object.freeze({ init });
})();
