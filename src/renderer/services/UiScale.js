/* The workbench consumes part of the requested font scale in its layout.
   The remaining text factor and the independent icon preference stay in CSS. */
(function(root){
  'use strict';
  const defaults = Object.freeze({fontScale:125, iconScale:100});
  function normalize(value, max, fallback) {
    const number = Number(value ?? fallback);
    return Number.isFinite(number) ? Math.round(Math.max(100, Math.min(max, number))) : fallback;
  }
  function read(value) {
    return {
      fontScale: normalize(value?.fontScale, 180, defaults.fontScale),
      iconScale: normalize(value?.iconScale, 160, defaults.iconScale),
    };
  }
  function current() { return read(document.documentElement.dataset); }
  function restore(value, persist = true) {
    // Old clients wrote the factory 100/100 pair even for untouched controls.
    const legacy = Number(value?.scaleVersion) !== 2 && Number(value?.fontScale) === 100
      && Number(value?.iconScale ?? 100) === 100;
    return apply(legacy ? defaults : value, persist);
  }
  function apply(value, persist=true){
    const {fontScale, iconScale} = read(value);
    const html=document.documentElement;
    html.dataset.fontScale=String(fontScale);html.dataset.iconScale=String(iconScale);
    html.dataset.uiScaled=String(fontScale!==100||iconScale!==100);
    html.style.setProperty('--requested-font-scale', String(fontScale / 100));
    html.style.setProperty('--ui-font-scale',String(fontScale/100));html.style.setProperty('--ui-icon-scale',String(iconScale/100));
    // Two desktop zoom steps (1.20) give the reference geometry. Larger
    // accessibility settings grow text rather than squeezing the columns.
    html.style.setProperty('--workbench-scale', String(Math.min(1.2, 1 + (fontScale - 100) * 0.008)));
    if(persist)try{
      localStorage.setItem('iexa-font-scale',String(fontScale));
      localStorage.setItem('iexa-icon-scale',String(iconScale));
      localStorage.setItem('iexa-scale-version','2');
    }catch{/* current window still applies */}
    return {fontScale,iconScale};
  }
  // Keep the stored and rendered scale in v2 units. Only the font control
  // is relative to the factory size: a stored 125 reads as 100%.
  function fontScaleFromPercent(percent) {
    return Math.round(Number(percent) * defaults.fontScale / 100);
  }
  function sync() {
    const {fontScale, iconScale} = current();
    const fontPercent = Math.round(fontScale * 100 / defaults.fontScale);
    for (const [id, percent] of [['uiFontScale', fontPercent], ['uiIconScale', iconScale]]) {
      const slider = document.getElementById(id);
      const output = document.getElementById(id + 'Value');
      if (slider) {
        slider.value = String(percent);
        slider.setAttribute('aria-valuetext', percent + '%');
      }
      if (output) output.textContent = percent + '%';
    }
  }
  root.IexaUiScale={defaults,current,apply,restore,sync,fontScaleFromPercent};
})(window);
