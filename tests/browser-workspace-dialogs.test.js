'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchPage, client } = require('./helpers/browser-page');
const browser = process.env.IEXA_TEST_BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(file => fs.existsSync(file));

test('project search, preview and terminal stay inside independent modal cards', { skip: !browser, timeout: 60000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iexa-workspace-dialogs-'));
  process.env.IEXA_WORKSPACE = path.join(dir, 'workspace');
  const project = path.join(dir, 'StarAtlas');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.mkdirSync(path.join(project, 'assets'));
  fs.writeFileSync(path.join(project, 'src', 'catalog.js'), [
    'const stars = [', '  "Vega",', '  "Altair",', '  "Deneb"', '];', '',
    'export const atlas = stars.map(name => ({ name }));',
  ].join('\n'));
  fs.writeFileSync(path.join(project, 'README.md'), '# StarAtlas\nA pocket atlas for stargazing.');
  fs.writeFileSync(path.join(project, 'assets', 'star.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><circle cx="50" cy="50" r="32" fill="gold"/></svg>');
  const backend = require('../dist/main/server');
  const server = await backend.startServer(0, false);
  let page;
  t.after(async () => {
    await page?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    // Let ConPTY release the project's directory handle as the server shuts down.
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
  });
  page = await launchPage();
  const { send } = client(page.socket);
  const read = async expression => {
    const { result } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = async expression => {
    for (let i = 0; i < 120; i++) {
      if (await read(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 65));
    }
    throw Error('Timed out: ' + expression);
  };
  const viewport = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width <= 760 });
  const click = selector => read(`document.querySelector(${JSON.stringify(selector)}).click();true`);
  const escape = async () => {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  };
  const search = value => read(`workspaceSearchInput.value=${JSON.stringify(value)}; workspaceSearchInput.dispatchEvent(new Event('input', {bubbles:true}));true`);
  const column = () => read(`['.chat-container','.chat-input-area'].map(q => {const b=document.querySelector(q).getBoundingClientRect();return [b.left,b.right,b.bottom]})`);
  const checkCard = async (id, before) => {
    await wait(`${id}.open && !${id}.getAnimations().length`);
    assert.deepEqual(await column(), before);
    const frame = await read(`(() => {
      const dialog=${id}, b=dialog.getBoundingClientRect();
      return {width:b.width, height:b.height, center:(b.left+b.right-innerWidth)/2, radius:parseFloat(getComputedStyle(dialog).borderRadius),
        inset:Math.min(b.top,b.left,innerHeight-b.bottom,innerWidth-b.right), overflow:dialog.scrollWidth-dialog.clientWidth};
    })()`);
    assert.ok(frame.width>250 && frame.height>240 && Math.abs(frame.center)<1 && frame.radius>=14 && frame.inset>=7 && frame.overflow<=1, JSON.stringify(frame));
  };
  await viewport(1440, 850);
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/#login=${backend.getServerCredentials(server).loginCode}` });
  await wait("typeof currentSessionId !== 'undefined' && currentSessionId && document.body.dataset.panelResize === 'ready' && document.querySelector('.welcome')");
  await read(`applyThemePreference('dark',false);document.documentElement.dataset.glass='on';document.documentElement.dataset.motion='reduced';chatInput.value='retain this draft';true`);
  await wait('filesOpenBtnMain && !projectRoot');
  const before = await column();
  assert.equal(before[0][1], 1440);
  assert.equal(await read("document.querySelector('.workbench-header-actions > #shellTerminalBtn:first-child').getAttribute('aria-controls')"), 'terminalDialog');
  await click('#shellOpenProject');
  await checkCard('projectDialog', before);
  await click('#filesOpenBtnMain');
  await wait("document.querySelector('.iexa-app-dialog[open] input')");
  await read(`document.querySelector('.iexa-app-dialog input').value=${JSON.stringify(project)};document.querySelector('.iexa-app-dialog .btn-primary').click();true`);
  await wait("filesPanelTitle.textContent === 'StarAtlas' && !workspaceSearchInput.disabled && document.querySelector('#filesList [data-path=src]')");
  await click('#filesList [data-path=src]');
  await wait("filesCrumb.textContent.includes('src') && document.querySelector('#filesList [data-type=file]')");
  await search('a');
  await wait("workspaceSearchResults.innerText.includes('2')");
  await search('atlas');
  // Matches are individual lines, including the title and body of README.md.
  await wait("document.querySelectorAll('.workspace-search-result').length===3");
  assert.deepEqual(await read("Array.from(document.querySelectorAll('.workspace-search-result'), b => b.dataset.path+':'+b.dataset.line).sort()"), ['README.md:1', 'README.md:2', 'src/catalog.js:7']);
  await click('.workspace-search-result[data-path$="catalog.js"]');
  await wait("document.querySelector('.code-preview-row.search-match .code-preview-line-number')?.textContent==='7'");
  assert.deepEqual(await column(), before);
  await escape();
  await wait("projectDialog.open && filesPreview.dataset.open==='false' && !workspaceSearchResults.hidden");
  await search('');
  assert.equal(await read("!filesList.hidden && workspaceSearchResults.hidden && filesCrumb.innerText.includes('src')"), true);
  await read("openFilePreview('assets/star.svg')");
  await wait("document.querySelector('.files-preview-image')?.naturalWidth > 0");
  await click('#filesPreviewClose');
  await click('#projectDialogClose');
  await wait('!projectDialog.open');
  assert.deepEqual(await column(), before);
  assert.equal(await read('chatInput.value'), 'retain this draft');
  await click('#shellTerminalBtn');
  await checkCard('terminalDialog', before);
  assert.equal(await read("document.querySelectorAll('#terminalDialog button').length"), 1);
  await wait("terminalOutput.querySelector('.xterm-helper-textarea') === document.activeElement && !projectDialog.open");
  const hasPowerShell = process.platform === 'win32';
  if (hasPowerShell) {
    await send('Input.insertText', { text: 'unsubmitted' });
    await wait(`terminalOutput.querySelector('.xterm-rows').textContent.includes('unsubmitted')`);
    const sessions = await read(`fetch('/api/terminal/sessions').then(r => r.json()).then(r => r.sessions)`);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].shell, 'powershell');
    assert.equal(path.resolve(sessions[0].cwd), path.resolve(project));
  }
  for (const type of ['mousePressed','mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: 5, y: 8, button: 'left', clickCount: 1 });
  await wait('!terminalDialog.open');
  await click('#shellTerminalBtn');
  await wait("terminalOutput.querySelector('.xterm-helper-textarea') === document.activeElement");
  if (hasPowerShell) await wait("terminalStatus.hidden && terminalOutput.querySelector('.xterm-rows').textContent.includes('unsubmitted')");
  await escape();
  await wait('!terminalDialog.open');
  for (const width of [390,320]) {
    await viewport(width, 720);
    await wait(`innerWidth===${width} && shellOpenProject.offsetWidth>0`);
    const mobile = await column();
    await click('#shellOpenProject');
    await checkCard('projectDialog', mobile);
    await search('atlas');
    await wait("document.querySelector('.workspace-search-result')");
    await click('.workspace-search-result');
    await wait("document.querySelector('.code-preview-body') && workspaceSearchResults.offsetWidth===0");
    assert.ok(await read('filesPreview.offsetWidth>250 && filesPreview.scrollWidth<=filesPreview.clientWidth+1'));
    await click('#codePreviewClose');
    assert.ok(await read('workspaceSearchResults.offsetWidth>0'));
    await click('#projectDialogClose');
    await click('#shellTerminalBtn');
    await checkCard('terminalDialog', mobile);
    await click('#terminalDialogClose');
  }
  await click('#shellOpenProject');
  await click('#filesCloseProjectBtn');
  await wait("!projectRoot && document.querySelector('.files-recent-item') && workspaceSearchInput.disabled");
  await click('.files-recent-item');
  await wait("projectName==='StarAtlas' && workspaceSearchInput.value==='' && !filesList.hidden");
  await click('#projectDialogClose');
  assert.equal(await read('chatInput.value'), 'retain this draft');
});
