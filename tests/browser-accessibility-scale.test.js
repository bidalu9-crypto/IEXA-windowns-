const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const browser=process.env.IEXA_TEST_BROWSER || ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(x=>fs.existsSync(x));

test('real browser: independent accessibility font/icon scales, persistence, bounds and reset', {skip:!browser,timeout:60000},async(t)=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'iexa-browser-'));process.env.IEXA_WORKSPACE=path.join(dir,'workspace');
  const backend=require('../dist/main/server');const server=await backend.startServer(0,false);const port=server.address().port;
  const code=backend.getServerCredentials(server).loginCode;
  const proc=spawn(browser,['--headless=new','--disable-background-timer-throttling','--disable-renderer-backgrounding','--no-first-run','--no-default-browser-check','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',`--user-data-dir=${path.join(dir,'profile')}`,'about:blank'],{windowsHide:true,stdio:['ignore','ignore','pipe']});
  let socket;const exited=once(proc,'exit');
  t.after(async()=>{if(socket){try{socket.close();}catch{}}if(proc.exitCode===null)proc.kill();await Promise.race([exited,new Promise(r=>setTimeout(r,1500))]);server.closeAllConnections();await new Promise(r=>server.close(r));try{assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('iexa-browser-'));await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:120});}catch{}});
  const wsUrl=await new Promise((resolve,reject)=>{let log='';const timeout=setTimeout(()=>reject(new Error('browser startup timeout')),12000);proc.stderr.on('data',d=>{log+=d;const m=log.match(/DevTools listening on (ws:\/\/\S+)/);if(m){clearTimeout(timeout);resolve(m[1]);}});proc.once('error',reject);});
  const endpoint=new URL(wsUrl);const pages=await fetch(`http://${endpoint.host}/json`).then(r=>r.json());
  socket=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);await new Promise((r,j)=>{socket.onopen=r;socket.onerror=j;});
  let sequence=0;const waiting=new Map(),exceptions=[];
  socket.onmessage=event=>{const msg=JSON.parse(event.data);if(msg.method==='Runtime.exceptionThrown')exceptions.push(msg.params.exceptionDetails);const entry=waiting.get(msg.id);if(entry){clearTimeout(entry.timer);waiting.delete(msg.id);entry.resolve(msg);}};
  function cdp(method,params={}){return new Promise((resolve,reject)=>{const id=++sequence;const timer=setTimeout(()=>{waiting.delete(id);reject(new Error('CDP timeout '+method));},8000);waiting.set(id,{resolve,timer});socket.send(JSON.stringify({id,method,params}));});}
  async function evaluate(expression){const result=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.result?.exceptionDetails)throw new Error(JSON.stringify(result.result.exceptionDetails));return result.result?.result?.value;}
  async function wait(expression){for(let i=0;i<80;i++){if(await evaluate(expression))return;await new Promise(r=>setTimeout(r,100));}throw new Error('UI condition timeout: '+expression);}
  await cdp('Runtime.enable');await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride',{width:1175,height:839,deviceScaleFactor:1,mobile:false});
  await cdp('Page.navigate',{url:`http://127.0.0.1:${port}/#login=${code}`});
  await wait("typeof SafeMarkdown !== 'undefined' && document.body.dataset.mobileClient === 'desktop'");

  await wait("typeof currentSessionId !== 'undefined' && document.body.dataset.panelResize === 'ready' && document.getElementById('uiFontScale').getAttribute('aria-valuetext')");
  assert.equal(await evaluate("document.getElementById('uiFontScale').value"),'125');
  assert.equal(await evaluate("document.getElementById('uiFontScaleValue').textContent"),'125%');
  assert.equal(await evaluate("fetch('/api/appearance').then(r=>r.json()).then(v=>v.fontScale)"),125);
  const checkToolbar = async () => {
    const layout = await evaluate(`(() => {
      const toolbar = document.querySelector('.workbench-header');
      const buttons = ['shellTerminalBtn', 'shellOpenProject', 'naturalChatBtn', 'leftPanelToggle'].map(id => toolbar.querySelector('#' + id));
      const header = toolbar.getBoundingClientRect();
      const boxes = buttons.map(button => button.getBoundingClientRect());
      const labels = buttons.slice(0, 3).map(button => button.querySelector('span'));
      return {
        targets: buttons.map(button => button.getAttribute('aria-controls')),
        texts: labels.map(label => label.innerText),
        aligned: Math.abs(boxes[0].left - header.left - parseFloat(getComputedStyle(toolbar).paddingLeft) * (toolbar.currentCSSZoom || 1)) < 1
          && labels.every((label, i) => label.offsetWidth > 0 && label.getBoundingClientRect().right <= boxes[i].right + 1 && Math.abs(boxes[0].top - boxes[i].top) < 1),
        labelled: buttons.every(button => !!button.getAttribute('aria-label')?.trim()),
        visible: boxes.every(box => box.width > 0 && box.height > 0 && box.left >= header.left && box.right <= header.right
          && box.top >= header.top && box.bottom <= header.bottom),
        separate: boxes.every((box, i) => i === 0 || boxes[i - 1].right <= box.left),
        rightGap: innerWidth - document.querySelector('.chat-container').getBoundingClientRect().right,
      };
    })()`);
    assert.deepEqual(layout.targets, ['terminalDialog', 'projectDialog', null, 'sidebar']);
    assert.deepEqual(layout.texts, ['终端', '项目', '小楠']);
    assert.ok(layout.aligned && layout.labelled && layout.visible && layout.separate && Math.abs(layout.rightGap) < 1, JSON.stringify(layout));
  };
  await checkToolbar();
  await t.test('desktop shell fills the viewport with and without glass', async () => {
    const measure = () => evaluate(`(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      const app = getComputedStyle(document.querySelector('.app'));
      const shell = rect('.app');
      return { sidebar:rect('#sidebar').width, top:rect('.workbench-header').height,
        glass: IexaGlass.get(), position: app.position, viewport: [innerWidth, innerHeight],
        gaps: [shell.left, shell.top, innerWidth - shell.right, innerHeight - shell.bottom,
          innerHeight - rect('#sidebar').bottom, innerHeight - rect('.chat-container').bottom] };
    })()`);
    const initial = await measure();
    await evaluate('IexaGlass.toggle()');
    const other = await measure();
    await evaluate(`IexaGlass.set(${initial.glass})`);
    assert.notEqual(initial.glass, other.glass);
    for (const size of [initial, other]) {
      assert.ok(Math.abs(size.sidebar - 315 * 1.2) < 1, JSON.stringify(size));
      assert.ok(Math.abs(size.top - 54 * 1.2) < 1, JSON.stringify(size));
      assert.deepEqual(size.viewport, [1175, 839]);
      assert.ok(size.gaps.every(gap => Math.abs(gap) < 1), JSON.stringify({ initial, other }));
    }
  });

 if(process.env.IEXA_SCALE_SNAPSHOTS) fs.mkdirSync(process.env.IEXA_SCALE_SNAPSHOTS,{recursive:true});
 await evaluate("document.querySelector('[data-view=appearance]').click()");
 const metrics=()=>evaluate("(()=>{const nav=document.querySelector('.nav-btn'),svg=nav.querySelector('svg');return {font:parseFloat(getComputedStyle(nav).fontSize)*(nav.currentCSSZoom||1),icon:svg.getBoundingClientRect().width}})()");
 const original=await metrics();
 const baseFont = original.font / 1.25;
 assert.ok(Math.abs(baseFont - 12)<.1, JSON.stringify(original));
 async function slide(id,value){await evaluate(`(()=>{const s=document.getElementById('${id}');s.value='${value}';s.dispatchEvent(new Event('input',{bubbles:true}));})()`);}
 await slide('uiFontScale',100);
 assert.ok(Math.abs((await metrics()).font - 12) < .1);
 await wait("fetch('/api/appearance').then(r=>r.json()).then(v=>v.scaleVersion===2 && v.fontScale===100)");
 await evaluate('loadAppearanceSettings()');
 assert.equal(await evaluate("document.getElementById('uiFontScale').value"),'100');
 await evaluate("document.getElementById('appearanceResetAll').click()");
 assert.equal(await evaluate("document.getElementById('uiFontScale').value"),'125');
 await slide('uiFontScale',130);let m=await metrics();assert.ok(Math.abs(m.font-baseFont*1.3)<.1);assert.equal(m.icon,original.icon);
 await slide('uiIconScale',150);m=await metrics();assert.ok(Math.abs(m.font-baseFont*1.3)<.1);assert.ok(Math.abs(m.icon-original.icon*1.5)<.1);
 await wait("document.getElementById('uiIconScaleValue').textContent==='150%'");await new Promise(r=>setTimeout(r,300));
 const saved=await evaluate("fetch('/api/appearance').then(r=>r.json())");assert.equal(saved.fontScale,130);assert.equal(saved.iconScale,150);const disk=JSON.parse(fs.readFileSync(path.join(process.env.IEXA_WORKSPACE,'.iexa-appearance.json'),'utf8'));assert.equal(disk.fontScale,130);assert.equal(disk.iconScale,150);
 const reloaded=new Promise((resolve,reject)=>{const timer=setTimeout(()=>{socket.removeEventListener('message',onMessage);reject(new Error('reload timeout'));},8000);const onMessage=event=>{if(JSON.parse(event.data).method==='Page.loadEventFired'){clearTimeout(timer);socket.removeEventListener('message',onMessage);resolve();}};socket.addEventListener('message',onMessage);});
 await cdp('Page.reload');await reloaded;await wait("document.documentElement.dataset.fontScale==='130' && document.documentElement.dataset.iconScale==='150' && document.querySelector('[data-view=appearance]')");
 await evaluate("document.querySelector('[data-view=appearance]').click()");
 assert.equal(await evaluate("document.getElementById('uiFontScale').getAttribute('aria-valuetext')"),'130%');
 await slide('uiFontScale',180);await slide('uiIconScale',160);
 for(const theme of ['light','dark']){
  await evaluate(`document.documentElement.dataset.theme='${theme}'`);await new Promise(r=>setTimeout(r,150));
  const artifact = process.env.IEXA_SCALE_SNAPSHOTS;
  if (artifact) {
    const shot=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(artifact,`accessibility-settings-${theme}.png`),Buffer.from(shot.result.data,'base64'));
  }
  assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true);
 }
 await evaluate("document.querySelector('[data-view=chat]').click();document.querySelector('.welcome')?.remove();addMessage('user','放大后的字体与图标');addMessage('assistant','正文和侧栏文字会一起放大，SVG 图标保持独立调节。');");
 const b=await evaluate("(()=>{const b=document.getElementById('sendBtn').getBoundingClientRect(),i=document.querySelector('#sendBtn .send-icon').getBoundingClientRect();return {button:{left:b.left,right:b.right,top:b.top,bottom:b.bottom},icon:{left:i.left,right:i.right,top:i.top,bottom:i.bottom}}})()");assert.ok(b.icon.left>=b.button.left&&b.icon.right<=b.button.right&&b.icon.top>=b.button.top&&b.icon.bottom<=b.button.bottom,JSON.stringify(b));
 await checkToolbar();
 await t.test('the narrowest desktop leaves room for the native control strip', async () => {
   await cdp('Emulation.setDeviceMetricsOverride',{width:800,height:640,deviceScaleFactor:1,mobile:false});
   await evaluate(`document.documentElement.dataset.windowChrome='custom';
     document.getElementById('windowControls').hidden=false; IexaPanelWidths.set(420); true`);
   await wait("innerWidth===800 && !document.getElementById('sidebar').getAnimations().length");
   await checkToolbar();
   assert.equal(await evaluate(`(() => {
     const controls = document.getElementById('windowControls').getBoundingClientRect();
     return controls.width > 0 && controls.right <= innerWidth && document.getElementById('leftPanelToggle').getBoundingClientRect().right <= controls.left;
   })()`), true);
   await evaluate(`document.getElementById('windowControls').hidden=true; delete document.documentElement.dataset.windowChrome; IexaPanelWidths.set(315); true`);
 });
 for(const width of [900,390]) {
   await cdp('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:width<600});
   await wait(`innerWidth === ${width}`);
   assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true);
   if (width === 900) await checkToolbar();
 }
 await evaluate("document.getElementById('mobileMenuBtn').click()");
 await wait("document.body.classList.contains('mobile-sidebar-open') && !document.getElementById('sidebar').getAnimations().length");
 assert.equal(await evaluate(`(() => {
   const sidebar = document.getElementById('sidebar').getBoundingClientRect();
   return sidebar.left >= -1 && sidebar.width > 0 && sidebar.right < innerWidth && !document.getElementById('mobileDrawerBackdrop').hidden;
 })()`), true, 'the mobile menu overlays chat and keeps its backdrop accessible');
 await evaluate("document.getElementById('mobileDrawerBackdrop').click()");
 await wait("!document.body.classList.contains('mobile-sidebar-open') && document.getElementById('mobileDrawerBackdrop').hidden");
 for (const [trigger, dialog, content] of [
   ['shellOpenProject', 'projectDialog', 'filesPanel'],
   ['shellTerminalBtn', 'terminalDialog', 'terminalPanel'],
 ]) {
   await t.test(`${trigger} opens only ${dialog}, without the navigation backdrop`, async () => {
     assert.equal(await evaluate(`document.getElementById('${trigger}').offsetWidth > 0`), true);
     await evaluate(`document.getElementById('${trigger}').click()`);
     await wait(`document.querySelector('#${dialog}[open] #${content}')?.offsetWidth > 0`);
     assert.equal(await evaluate("document.querySelectorAll('dialog[open]').length"), 1);
     assert.equal(await evaluate("document.getElementById('mobileDrawerBackdrop').hidden && document.getElementById('mobileMenuBtn').ariaExpanded === 'false'"), true);
     await evaluate(`document.getElementById('${dialog}Close').click()`);
     await wait(`!document.getElementById('${dialog}').open`);
   });
 }
 await evaluate("document.querySelector('[data-view=appearance]').click();document.getElementById('uiScaleReset').click()");assert.equal(await evaluate('document.documentElement.dataset.fontScale'),'125');assert.equal(await evaluate('document.documentElement.dataset.iconScale'),'100');
 await evaluate("document.getElementById('uiFontScale').focus()");await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});assert.equal(await evaluate('document.documentElement.dataset.fontScale'),'130');assert.equal(await evaluate('document.documentElement.dataset.iconScale'),'100');
 const invalid=await evaluate("fetch('/api/appearance',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({fontScale:999,iconScale:0,theme:'dark'})}).then(r=>r.json())");assert.equal(invalid.fontScale,180);assert.equal(invalid.iconScale,100);
 assert.deepEqual(exceptions,[]);await cdp('Browser.close').catch(()=>{});
});
