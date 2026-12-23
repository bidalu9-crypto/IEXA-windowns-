'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { launchPage, client } = require('./helpers/browser-page');
const { make, remove } = require('./helpers/temp-dir');
const browser = process.env.IEXA_TEST_BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(file => require('node:fs').existsSync(file));

test('appearance page preserves its full bottom padding when scrolled to the last card', { skip: !browser, timeout: 45000 }, async t => {
  const dir = make('iexa-appearance-bottom-space-');
  process.env.IEXA_WORKSPACE = path.join(dir, 'workspace');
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
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.error || result.result?.exceptionDetails) throw Error(JSON.stringify(result.error || result.result.exceptionDetails));
    return result.result.result.value;
  };
  const wait = async expression => {
    for (let i = 0; i < 120; i++) {
      if (await read(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    throw Error('Timeout: ' + expression);
  };

  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 540, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/#login=${backend.getServerCredentials(server).loginCode}` });
  await wait(`typeof appBootState !== 'undefined' && appBootState === 'done' && !!currentSessionId`);
  await read(`document.getElementById('sidebarSettingsToggle').click(); true`);
  await wait(`document.querySelector('#sidebarSettings [data-sidebar-view="appearance"]')?.checkVisibility()`);
  await read(`document.querySelector('#sidebarSettings [data-sidebar-view="appearance"]').click(); true`);
  await wait(`!!document.querySelector('#view-appearance.active:not(.is-entering)')`);

  for (const viewport of [
    { width: 1400, height: 540, expectedPadding: 64 },
    { width: 390, height: 740, expectedPadding: 44 },
  ]) {
    await send('Emulation.setDeviceMetricsOverride', {
      width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: viewport.width <= 760,
    });
    await wait(`innerWidth === ${viewport.width}`);
    const layout = await read(`(() => {
      const view = document.getElementById('view-appearance');
      const page = view.querySelector('.appearance-page');
      const expectedPadding = Number.parseFloat(getComputedStyle(page).paddingBottom);
      view.scrollTo({ top: view.scrollHeight, behavior: 'instant' });
      const lastCardBottom = Math.max(...Array.from(page.querySelectorAll('.appearance-card'), card => card.getBoundingClientRect().bottom));
      return { gap: Math.round(view.getBoundingClientRect().bottom - lastCardBottom), expectedPadding, scrolled: view.scrollTop > 0 };
    })()`);
    assert.equal(layout.expectedPadding, viewport.expectedPadding, `viewport ${viewport.width}px keeps its responsive bottom padding`);
    assert.equal(layout.scrolled, true, `viewport ${viewport.width}px reaches the bottom of the overflowing appearance page`);
    assert.ok(layout.gap >= viewport.expectedPadding - 1,
      `viewport ${viewport.width}px leaves the full page bottom padding below the last card: ${JSON.stringify(layout)}`);
  }
});
