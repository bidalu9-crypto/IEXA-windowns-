const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const {functions}=require('./helpers/transcript-harness.cjs');
const root=path.resolve(__dirname,'../src/renderer');
function setup(t){const dom=new JSDOM(fs.readFileSync(path.join(root,'index.html'),'utf8'),{runScripts:'outside-only',url:'http://localhost/'});t.after(()=>dom.window.close());require('./helpers/install-i18n')(dom.window);return dom.window;}

test('one project button serves both layouts; folder selection is inside the modal',t=>{
 const d=setup(t).document;
 const triggers=d.querySelectorAll('button[aria-controls="projectDialog"]');
 assert.equal(triggers.length,1);
 const b=triggers[0];
 assert.equal(b.id,'shellOpenProject');assert.equal(b.textContent.trim(),'项目');
 assert.equal(b.type,'button');assert.equal(b.getAttribute('aria-haspopup'),'dialog');
 assert.ok(b.getAttribute('aria-label'));
 assert.equal(b.querySelector('use').getAttribute('href'),'#ui-folder');
 const folder=d.querySelector('#projectDialog #filesOpenBtn');
 assert.equal(folder.getAttribute('aria-label'),'打开项目文件夹');
 assert.equal(folder.querySelector('use').getAttribute('href'),'#ui-folder-plus');
 assert.equal(folder.parentElement.closest('button'),null);
});

test('shared toolbar icon buttons have accessible names and all symbols resolve',t=>{
 const w=setup(t),d=w.document;const buttons=d.querySelectorAll('.ui-icon-button');assert.ok(buttons.length>=10);
 for(const b of buttons){assert.ok(b.getAttribute('aria-label')||b.textContent.trim(),b.id);assert.ok(b.querySelector('svg'),b.id);assert.doesNotMatch(b.textContent.trim(),/^[+×↻✕]$/,b.id);}
 for(const use of d.querySelectorAll('use'))assert.ok(d.querySelector(use.getAttribute('href')),use.getAttribute('href'));
});

test('opening the project tool alone never invokes the native folder picker',t=>{
 const w=setup(t),d=w.document;
 w.eval(fs.readFileSync(path.join(root,'services/WorkbenchShell.js'),'utf8'));
 w.eval(fs.readFileSync(path.join(root,'services/FilesPanel.js'),'utf8'));
 w.installPluginWorkspaceBridge=()=>{};w.matchMedia=()=>({matches:false});
 const dialog=d.getElementById('projectDialog');dialog.showModal=()=>dialog.open=true;
 let calls=0;w.iexaDesktop={pickFolder:async()=>{calls++;return null;}};
 w.initFilesPanel();d.getElementById('shellOpenProject').click();
 assert.equal(dialog.open,true);assert.equal(calls,0);
 const picker=d.getElementById('filesOpenBtn');picker.click();assert.equal(calls,1);
 picker.disabled=true;picker.click();assert.equal(calls,1);
});

test('special folder categories retain semantic labels without overlapping black-fill fallback paths',t=>{
 const w=setup(t);w.eval(functions(['fileIcon']));
 for(const name of ['src','scripts','tests','node_modules','docs','.git','workspace']){const host=w.document.createElement('div');host.innerHTML=w.fileIcon({name,type:'dir'});assert.equal(host.querySelectorAll('svg use').length,1);assert.equal(host.querySelector('use').getAttribute('href'),'#ui-folder');assert.equal(host.querySelector('path'),null);assert.ok(host.querySelector('[role="img"]').getAttribute('aria-label'));assert.equal(host.querySelector('.file-type-icon-badge'),null);}
 for(const [name,icon] of [['example.ts','code'],['hello.py','code'],['run.ps1','terminal'],['README.md','file'],['backup.zip','box']]){const host=w.document.createElement('div');host.innerHTML=w.fileIcon({name,type:'file'});assert.equal(host.querySelector('use').getAttribute('href'),'#ui-'+icon);}
});

test('dynamic action templates use vector icons, while diff +/- remains literal code content',()=>{
 const app=require('./helpers/renderer-bundle').source;
 assert.doesNotMatch(app,/<button[^>]*>\s*[×↻]\s*<\/button>/);
 assert.match(app,/<span>\+<\/span>\$\{escapeHtml\(line\)\}/);
 // "重置到此处" branches the conversation, so it uses the branch glyph. The
 // circular retry arrow means "regenerate the answer" and belongs to the
 // assistant-side action, not to a branch point.
 assert.match(app,/data-action="reset"[^>]*>\$\{uiIcon\('branch'\)\}/);
 assert.doesNotMatch(app,/data-action="reset"[^>]*>\$\{uiIcon\('retry'\)\}/);
 // "重新发送" replays an earlier prompt as a fresh turn.
 assert.match(app,/data-action="resend"[^>]*>\$\{uiIcon\('send'\)\}/);
});
