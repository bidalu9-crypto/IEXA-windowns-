// Apply saved appearance before first paint without an inline script.
(function () {
  try {
    var windowState = window.iexaDesktop?.initialWindowState;
    if (windowState?.custom) {
      document.documentElement.dataset.windowChrome = 'custom';
      if (windowState.backgroundMaterial === 'acrylic') document.documentElement.dataset.windowMaterial = 'acrylic';
    }
    var saved = window.iexaDesktop && window.iexaDesktop.initialAppearance;
    var noticeEnabled = saved?.noticeEnabled;
    var noticeTheme = saved?.noticeTheme;
    try {
      if (noticeEnabled === undefined) noticeEnabled = localStorage.getItem('iexa-notice-enabled') !== 'false';
      if (noticeTheme === undefined) noticeTheme = localStorage.getItem('iexa-notice-theme');
    } catch (_) { /* Storage is optional; preload and defaults still apply. */ }
    document.documentElement.dataset.noticeEnabled = String(noticeEnabled !== false);
    document.documentElement.dataset.noticeTheme = ['light', 'dark'].includes(noticeTheme) ? noticeTheme : 'auto';
    var scale = saved;
    if (!scale) {
      try {
        scale = { fontScale: localStorage.getItem('iexa-font-scale'), iconScale: localStorage.getItem('iexa-icon-scale'),
          scaleVersion: localStorage.getItem('iexa-scale-version') };
      } catch (_) { /* Apply the same defaults when storage is unavailable. */ }
    }
    window.IexaUiScale?.restore(scale, false);
    var theme = 'light';
    var accentFromStorage = 'rose';
    var motion = 'system';
    try {
      theme = (saved && saved.theme) || localStorage.getItem('iexa-theme') || 'light';
      accentFromStorage = localStorage.getItem('iexa-accent') || 'rose';
      motion = (saved && saved.motion) || localStorage.getItem('iexa-motion') || 'system';
    } catch (_) {
      theme = (saved && saved.theme) || 'light';
      accentFromStorage = (saved && saved.accent) || 'rose';
      motion = (saved && saved.motion) || 'system';
    }
    var accent = /^#[0-9a-f]{6}$/i.test(accentFromStorage) ? accentFromStorage.toLowerCase() : accentFromStorage;
    if (saved && saved.accent) {
      var savedAccent = String(saved.accent).trim();
      if (/^#[0-9a-f]{6}$/i.test(savedAccent) || /^[a-z][a-z0-9-]*$/i.test(savedAccent)) accent = savedAccent.toLowerCase();
    }
    document.documentElement.setAttribute('data-motion', ['system', 'full', 'reduced'].includes(motion) ? motion : 'system');
    // "auto" is a choice, not a colour: resolve it against the OS before the
    // first frame, or the app paints the wrong palette and then flips. Both
    // attributes go down - data-theme-mode keeps the choice, data-theme is what
    // the stylesheet and the skins actually paint.
    if (['light', 'dark', 'auto'].indexOf(theme) < 0) theme = 'dark';
    var systemDark = false;
    try { systemDark = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches); } catch (_) {}
    var dark = theme === 'auto' ? systemDark : theme === 'dark';
    document.documentElement.setAttribute('data-theme-mode', theme);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    var legacyAccent = { amber: '#ff9845', violet: '#ab83fa', mono: '#85858d', opencode: '#ff9845' };
    if (Object.hasOwn(legacyAccent, accent)) accent = legacyAccent[accent];
    document.documentElement.setAttribute('data-accent', /^#[0-9a-f]{6}$/i.test(accent) ? 'custom' : accent);
    if (/^#[0-9a-f]{6}$/i.test(accent)) {
      document.documentElement.style.setProperty('--accent', accent);
      document.documentElement.style.setProperty('--accent-hover', 'color-mix(in srgb, ' + accent + ' 82%, ' + (dark ? '#ffffff' : '#000000') + ')');
      document.documentElement.style.setProperty('--accent-light', 'color-mix(in srgb, ' + accent + (dark ? ' 18%' : ' 14%') + ', transparent)');
    } else document.documentElement.style.removeProperty('--accent');
    document.documentElement.setAttribute('data-collapse-tools', (saved && saved.collapseConsecutiveTools === true) || localStorage.getItem('iexa-collapse-tools') === 'on' ? 'on' : 'off');
    // Liquid Glass layer. On by default; `styles/glass.css` turns itself into a
    // flat palette when the OS asks for reduced transparency, so an enabled
    // desktop gets the material and a disabled one gets plain surfaces.
    var glass = localStorage.getItem('iexa-glass');
    document.documentElement.setAttribute('data-glass', glass === 'off' ? 'off' : 'on');
    // A switch belongs to the appearance surface, but the attribute has to be
    // settable from anywhere (settings page, console, tests) without reloading
    // the whole window.
    window.IexaGlass = {
      get: function () { return document.documentElement.getAttribute('data-glass') !== 'off'; },
      set: function (value) {
        var on = value !== false && value !== 'off';
        document.documentElement.setAttribute('data-glass', on ? 'on' : 'off');
        try { localStorage.setItem('iexa-glass', on ? 'on' : 'off'); } catch (_) {}
        return on;
      },
      toggle: function () { return window.IexaGlass.set(!window.IexaGlass.get()); },
    };
    // The backend mirrors the chosen language. Seeding localStorage before
    // IexaI18n.init() means the first paint already uses it, even when this
    // renderer origin has never stored anything (a new port is a new origin).
    try {
      var savedLocale = saved && saved.locale;
      if (savedLocale && !localStorage.getItem('iexa-locale')) localStorage.setItem('iexa-locale', savedLocale);
    } catch (_) {}
    /* The saved accent is a valid preset ID or a six-digit hex colour. */
  } catch (_) {}
})();
