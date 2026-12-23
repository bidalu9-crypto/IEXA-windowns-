'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: pause } = require('node:timers/promises');
const { launchPage, client } = require('./helpers/browser-page');
const { make, remove } = require('./helpers/temp-dir');
const browser = process.env.IEXA_TEST_BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(file => fs.existsSync(file));

test('the source renderer boots, switches themes, saves accent hex and remains interactive after reload', { skip: !browser, timeout: 45000 }, async t => {
  const dir = make('iexa-appearance-accent-');
  process.env.IEXA_WORKSPACE = path.join(dir, 'workspace');
  const backend = require('../dist/main/server');
  const server = await backend.startServer(0, false);
  const base = `http://127.0.0.1:${server.address().port}`;
  const creds = backend.getServerCredentials(server);
  let page;
  t.after(async () => {
    await page?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    remove(dir);
  });
  page = await launchPage({ isolated: true });
  const { send } = client(page.socket);
  await send('Emulation.setDeviceMetricsOverride',{width:1400,height:950,deviceScaleFactor:1,mobile:false});
  const errors = [];
  await send('Runtime.enable');
  const onRuntimeMessage = event => {
    try {
      const message = JSON.parse(event.data);
      if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
    } catch { /* CDP response */ }
  };
  page.socket.addEventListener('message', onRuntimeMessage);
  const read = async expression => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.error || r.result?.exceptionDetails) throw Error(JSON.stringify(r.error || r.result.exceptionDetails));
    return r.result.result.value;
  };
  const wait = async expression => {
    for (let i = 0; i < 120; i++) {
      if (await read(expression)) return;
      await pause(60);
    }
    throw Error('Timeout: ' + expression + '; ' + await read(`JSON.stringify({session:typeof currentSessionId==='undefined'?'undefined':currentSessionId,ready:document.body.dataset.panelResize,main:document.querySelector('.main')?.innerText.slice(0,400)})`));
  };
  await send('Emulation.setFocusEmulationEnabled',{enabled:true});
  const click = async selector => {
    const target = `document.querySelector(${JSON.stringify(selector)})`;
    await wait(`${target}?.checkVisibility() && !${target}.disabled`);
    const point = await read(`(async () => {
      const el = ${target};
      el.scrollIntoView({block:'nearest', inline:'nearest', behavior:'instant'});
      await new Promise(requestAnimationFrame);
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      return el.contains(document.elementFromPoint(x, y)) ? {x,y} : null;
    })()`);
    assert.ok(point, 'Expected a visible click target: ' + selector);
    await send('Input.dispatchMouseEvent', {type:'mouseMoved', ...point});
    await send('Input.dispatchMouseEvent', {type:'mousePressed', button:'left', buttons:1, clickCount:1, ...point});
    await send('Input.dispatchMouseEvent', {type:'mouseReleased', button:'left', buttons:0, clickCount:1, ...point});
  };
  const openAppearance = async () => {
    await click('#sidebarSettingsToggle');
    await wait(`document.getElementById('sidebarSettingsToggle').ariaExpanded === 'true'`);
    await click('#sidebarSettings [data-sidebar-view="appearance"]');
    await wait(`document.querySelector('#view-appearance.active:not(.is-entering)') !== null`);
  };
  const backToChat = async () => {
    await click('#sidebar .nav-btn[data-view="chat"]');
    await wait(`document.querySelector('#view-chat.active:not(.is-entering)') !== null`);
  };
  const profile = await fetch(base + '/api/profiles', {
    method: 'POST', headers: { Authorization: `Bearer ${creds.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id:'accent-fixture', name:'accent-fixture', provider:'openai', model:'gpt-4o', apiMode:'responses', baseURL:'http://127.0.0.1:9/v1', apiKey:'fixture', contextWindow:128000, maxOutputTokens:1024 }),
  });
  assert.ok(profile.ok, await profile.text());
  await send('Page.navigate', { url: `${base}/#login=${creds.loginCode}` });
  await wait(`typeof currentSessionId !== 'undefined' && currentSessionId && sessionRuntimes.get(currentSessionId)?.historyReady && document.body.dataset.panelResize==='ready'`);
  assert.equal(await read(`typeof window.IexaSkins`), 'undefined');
  assert.equal(await read(`!!document.querySelector('#view-chat.active.is-welcome')`), true);
  await openAppearance();

  await click('#themeSeg [data-theme-set="light"]');
  await wait(`document.documentElement.dataset.theme==='light'`);
  await click('#accentPicker [data-accent="green"]');
  await wait(`document.documentElement.dataset.accent==='green'`);
  assert.equal(await read(`getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()`), '#16a34a');

  await click('#skinAccentHex');
  await read(`document.getElementById('skinAccentHex').select()`);
  await send('Input.insertText',{text:'#123456'});
  await wait(`document.documentElement.dataset.accent==='custom' && document.documentElement.style.getPropertyValue('--accent').trim()==='#123456'`);
  await wait(`document.getElementById('skinAccentHex').value==='#123456'`);
  await click('#themeSeg [data-theme-set="dark"]');
  await wait(`document.documentElement.dataset.theme==='dark' && document.documentElement.style.getPropertyValue('--accent').trim()==='#123456'`);
  await pause(300);
  const saved = await read(`fetch('/api/appearance').then(r=>r.json()).then(v=>({theme:v.theme,accent:v.accent,skinPreset:v.skinPreset,customSkin:v.customSkin}))`);
  assert.equal(saved.theme, 'dark');
  assert.equal(saved.accent, '#123456');
  assert.equal(Object.hasOwn(saved, 'skinPreset'), false);
  assert.equal(Object.hasOwn(saved, 'customSkin'), false);

  await backToChat();
  await click('#chatInput');
  assert.ok(await read(`document.activeElement === chatInput && !!document.querySelector('#composerHint .is-current')`));
  const surface = await read(`(() => {
    const area = getComputedStyle(document.querySelector('.chat-input-area'));
    const wrap = getComputedStyle(document.querySelector('.chat-input-wrapper'));
    return { background: area.backgroundColor, image: area.backgroundImage,
      shadow: area.boxShadow, radius: area.borderRadius, blur: area.backdropFilter,
      wrapShadow: wrap.boxShadow };
  })()`);
  assert.notEqual(surface.background, 'rgb(21, 21, 24)', 'the composer keeps a translucent glass surface');
  assert.equal(surface.image, 'none');
  assert.notEqual(surface.shadow, 'none');
  assert.equal(surface.radius, '16px');
  assert.match(surface.blur, /blur/);
  assert.equal(surface.wrapShadow, 'none');

  const before = await read('performance.timeOrigin');
  await send('Page.reload', { ignoreCache: true });
  await wait(`performance.timeOrigin !== ${before} && typeof appBootState !== 'undefined' && appBootState === 'done' && !!currentSessionId && sessionRuntimes.get(currentSessionId)?.historyReady`);
  assert.equal(await read('document.documentElement.dataset.theme'), 'dark');
  assert.equal(await read(`getComputedStyle(document.body).getPropertyValue('--accent').trim()`), '#123456');
  await openAppearance();
  await click('#themeSeg [data-theme-set="light"]');
  await wait(`document.documentElement.dataset.theme==='light'`);
  await backToChat();
  await click('#modelSelector');
  await wait(`document.getElementById('modelSelector').ariaExpanded === 'true' && !document.getElementById('modelSelectorMenu').getAnimations().length`);
  await click('#modelSelectorMenu .model-selector-option[data-id="accent-fixture"]');
  await wait(`activeSessionProfile()?.id==='accent-fixture'`);
  assert.deepEqual(errors, []);
});
