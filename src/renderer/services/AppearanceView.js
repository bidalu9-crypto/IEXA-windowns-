/* Appearance page controller. Accent dots are rendered by app.js; this view only
   paints accessible scale-slider progress and reports save completion. */
(function () {
  let savedTimer = null;

  function paintRange(input) {
    const min = Number(input.min || 0);
    const max = Number(input.max || 100);
    const value = Number(input.value);
    const span = max - min;
    const percent = span > 0 ? Math.max(0, Math.min(100, ((value - min) / span) * 100)) : 0;
    input.style.setProperty('--range-progress', percent + '%');
  }

  function flashSaved() {
    const pill = document.getElementById('appearanceSaved');
    if (!pill) return;
    pill.hidden = false;
    pill.classList.add('is-visible');
    if (savedTimer) clearTimeout(savedTimer);
    savedTimer = setTimeout(() => {
      pill.classList.remove('is-visible');
      setTimeout(() => { pill.hidden = true; }, 220);
    }, 1400);
  }

  function sync() {
    document.querySelectorAll('.appearance-page input[type="range"]').forEach(paintRange);
  }

  window.IexaAppearanceView = { init: sync, sync, flashSaved };
})();
