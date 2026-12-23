const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const {JSDOM}=require('jsdom');
const root=path.join(__dirname,'..'),service=fs.readFileSync(path.join(root,'src/renderer/services/UiScale.js'),'utf8'),initial=fs.readFileSync(path.join(root,'src/renderer/services/InitialAppearance.js'),'utf8');
function fixture(t){const dom=new JSDOM('<!doctype html><input id="uiFontScale"><output id="uiFontScaleValue"></output><input id="uiIconScale"><output id="uiIconScaleValue"></output>',{url:'http://localhost/',runScripts:'outside-only'});t.after(()=>dom.window.close());dom.window.eval(service);return dom.window;}
test('font/icon preferences independently clamp invalid values and survive storage exceptions',t=>{
 const w=fixture(t);w.IexaUiScale.apply({fontScale:140,iconScale:160});assert.equal(w.document.documentElement.style.getPropertyValue('--ui-font-scale'),'1.4');assert.equal(w.localStorage.getItem('iexa-icon-scale'),'160');
 w.IexaUiScale.apply({fontScale:100,iconScale:140});assert.equal(w.IexaUiScale.current().fontScale,100);assert.equal(w.IexaUiScale.current().iconScale,140);
 for(const [value, expected] of [[{fontScale:'invalid',iconScale:{}},125],[{fontScale:null,iconScale:null},125],[{fontScale:-50,iconScale:0},100]]){w.IexaUiScale.apply(value);assert.equal(w.IexaUiScale.current().fontScale,expected);assert.equal(w.IexaUiScale.current().iconScale,100);}
 Object.defineProperty(w,'localStorage',{get(){throw Error('blocked')}});assert.doesNotThrow(()=>w.IexaUiScale.apply({fontScale:180,iconScale:160}));w.IexaUiScale.sync();assert.equal(w.document.getElementById('uiFontScale').getAttribute('aria-valuetext'),'180%');
});
test('prepaint uses persisted desktop size, browser fallback and defaults without a size flash',t=>{
 const w=fixture(t);w.localStorage.setItem('iexa-font-scale','150');w.localStorage.setItem('iexa-icon-scale','130');w.eval(initial);assert.equal(w.IexaUiScale.current().fontScale,150);assert.equal(w.IexaUiScale.current().iconScale,130);
 w.iexaDesktop={initialAppearance:{fontScale:120,iconScale:160}};w.eval(initial);assert.equal(w.IexaUiScale.current().fontScale,120);assert.equal(w.IexaUiScale.current().iconScale,160);
 w.iexaDesktop.initialAppearance={fontScale:100,iconScale:100};w.eval(initial);assert.equal(w.IexaUiScale.current().fontScale,125);
 w.iexaDesktop.initialAppearance.scaleVersion=2;w.eval(initial);assert.equal(w.document.documentElement.dataset.uiScaled,'false');
});
test('HTTP and Electron share the 125% first paint, including old defaults and unavailable storage', t => {
 for (const desktop of [false,true]) {
  const w=fixture(t);
  if(desktop) w.iexaDesktop={initialAppearance:{}};
  w.eval(initial);
  assert.equal(w.IexaUiScale.current().fontScale,125);
  assert.equal(w.document.documentElement.style.getPropertyValue('--workbench-scale'),'1.2');
  assert.equal(w.IexaUiScale.current().iconScale,100);
  if (!desktop) {
    w.localStorage.setItem('iexa-font-scale','100');w.eval(initial);
    assert.equal(w.IexaUiScale.current().fontScale,125);
    w.IexaUiScale.apply({fontScale:100,iconScale:100});w.eval(initial);
    assert.equal(w.IexaUiScale.current().fontScale,100);
  }
  Object.defineProperty(w,'localStorage',{get(){throw Error('blocked')}});w.eval(initial);
  assert.equal(w.IexaUiScale.current().fontScale,125);
 }
});
test('server defaults to 125 percent and preserves explicit font and icon settings',()=>{
 const part=fs.readFileSync(path.join(root,'src/main/appearance/AppearanceSchema.ts'),'utf8').replace(/^export\s+/gm,'');const c={};vm.runInNewContext(ts.transpile(part+'\nglobalThis.normalize=normalizeAppearance;', {target:ts.ScriptTarget.ES2022}),c);
 assert.equal(c.normalize({}).fontScale,125);assert.equal(c.normalize({}).iconScale,100);
 assert.equal(c.normalize({fontScale:100,iconScale:100}).fontScale,125);
 assert.equal(c.normalize({fontScale:100,iconScale:130}).fontScale,100);
 assert.equal(c.normalize({...c.normalize({}),fontScale:100}).fontScale,100);
 assert.equal(c.normalize({fontScale:1000,iconScale:999}).fontScale,180);assert.equal(c.normalize({fontScale:1000,iconScale:999}).iconScale,160);
 assert.equal(c.normalize({fontScale:'bad',iconScale:'bad'}).fontScale,125);assert.equal(c.normalize({fontScale:130,iconScale:140}).iconScale,140);
});
