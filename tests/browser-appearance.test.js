'use strict';
// A legacy settings file must preserve the accent, not paint the old surfaces.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launchPage, client } = require('./helpers/browser-page');
const { make, remove } = require('./helpers/temp-dir');
const browser = process.env.IEXA_TEST_BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(file => fs.existsSync(file));

test('appearance keeps only the legacy accent and adapts to a narrow viewport', { skip: !browser, timeout: 30000 }, async t => {
  const dir = make('iexa-appearance-');
  process.env.IEXA_WORKSPACE = path.join(dir, 'workspace');
  fs.mkdirSync(process.env.IEXA_WORKSPACE, { recursive: true });
  fs.writeFileSync(path.join(process.env.IEXA_WORKSPACE, '.iexa-appearance.json'), JSON.stringify({
    theme: 'light', motion: 'reduced', skinPreset: 'custom', accent: 'rose',
    customSkin: { light: { accent: '#0f8a72', canvas: '#123456', surface: '#654321', radius: 19 } },
  }));
  const backend = require('../dist/main/server');
  const server = await backend.startServer(0, false);
  let page;
  t.after(async () => {
    await page?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    remove(dir);
  });
  page = await launchPage({ isolated: true });
  const { send } = client(page.socket);
  const read = async expression => {
    const { result, error } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (error || result.exceptionDetails) throw Error(JSON.stringify(error || result.exceptionDetails));
    return result.result.value;
  };
  const wait = async expression => {
    for (let i = 0; i < 100; i++) {
      if (await read(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    throw Error('Timeout: ' + expression);
  };
  const size = width => send('Emulation.setDeviceMetricsOverride', { width, height: 950, deviceScaleFactor: 1, mobile: width <= 760 });
  await size(1400);
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/#login=${backend.getServerCredentials(server).loginCode}` });
  await wait(`typeof appBootState !== 'undefined' && appBootState === 'done' && !!currentSessionId`);
  await read(`document.querySelector('#sidebarSettingsToggle').click(); true`);
  await wait(`document.querySelector('#sidebarSettings [data-sidebar-view="appearance"]')?.checkVisibility()`);
  await read(`document.querySelector('#sidebarSettings [data-sidebar-view="appearance"]').click(); true`);
  await wait(`!!document.querySelector('#view-appearance.active')`);
  assert.equal(await read(`document.querySelector('#skinAccentHex').value`), '#0f8a72');
  assert.equal(await read(`!!document.querySelector('#skinGrid,#skinCanvas,#skinSurface,#skinRadius,.appearance-preview-window')`), false);
  assert.equal(await read(`document.querySelectorAll('#accentPicker button').length`), 6);
  assert.deepEqual(await read(`['--bg-primary','--bg-secondary','--radius'].map(name => document.documentElement.style.getPropertyValue(name))`), ['', '', '']);
  await read(`document.querySelector('#appearanceResetAll').click(); true`);
  assert.equal(await read(`document.documentElement.style.getPropertyValue('--accent')`), '');
  for (const width of [980, 420]) {
    await size(width);
    await wait(`innerWidth === ${width}`);
    assert.ok(await read(`(() => { const el = document.getElementById('view-appearance'); return el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1; })()`));
  }
});
