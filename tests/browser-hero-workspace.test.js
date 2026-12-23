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

test('the standard welcome shows only the brand and title, with projects in the toolbar', { skip: !browser, timeout: 30000 }, async t => {
  const dir = make('iexa-hero-workspace-');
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
  page = await launchPage();
  const { send } = client(page.socket);
  async function read(expression) {
    const { result, error } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (error || result.exceptionDetails) throw Error(JSON.stringify(error || result.exceptionDetails));
    return result.result.value;
  }
  async function wait(expression) {
    for (let i = 0; i < 100; i++) {
      if (await read(expression)) return;
      await pause(60);
    }
    throw Error('Timeout: ' + expression);
  }
  const checkWelcome = async () => {
    await wait(`document.querySelector('#view-chat.is-welcome .welcome-logo')?.naturalWidth > 0`);
    const view = await read(`(() => {
      const welcome = document.querySelector('#chatMessages .welcome');
      const logo = welcome.querySelector('img').getBoundingClientRect();
      const title = welcome.querySelector('h2').getBoundingClientRect();
      return { text: welcome.textContent.trim(), logos: welcome.querySelectorAll('img').length,
        aligned: logo.right < title.left && Math.abs(logo.top + logo.bottom - title.top - title.bottom) < 2,
        extra: !!welcome.querySelector('p, button, .quick-actions'),
        folder: !!document.querySelector('#heroWorkspace, #heroWorkspaceChip, #heroWorkspaceMenu') };
    })()`);
    assert.deepEqual(view, { text: '立刻开始', logos: 1, aligned: true, extra: false, folder: false });
  };
  await send('Emulation.setDeviceMetricsOverride', { width: 1343, height: 852, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/#login=${backend.getServerCredentials(server).loginCode}` });
  await wait(`typeof currentSessionId !== 'undefined' && currentSessionId && sessionRuntimes.get(currentSessionId)?.historyReady`);
  await checkWelcome();
  await read(`document.getElementById('shellOpenProject').click(); true`);
  await wait(`document.getElementById('projectDialog').open && document.getElementById('filesOpenBtn').offsetWidth > 0`);
  await read(`document.getElementById('projectDialog').close(); dismissWelcome(); showWelcome(); syncWelcomeLayout(); applySoulIdentity(); true`);
  await checkWelcome();
});
