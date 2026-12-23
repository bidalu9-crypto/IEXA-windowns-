'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: pause } = require('node:timers/promises');
const { launchPage, client } = require('./helpers/browser-page');
const browser = process.env.IEXA_TEST_BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(file => fs.existsSync(file));

test('PowerShell: inline editing, Enter, history, Ctrl+C, resume and restart on Enter', {
  skip: !browser || process.platform !== 'win32', timeout: 60000,
}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iexa-pty-'));
  const cwd = path.join(dir, 'workspace');
  process.env.IEXA_WORKSPACE = cwd;
  const backend = require('../dist/main/server');
  const server = await backend.startServer(0, false);
  let page;
  t.after(async () => {
    await page?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
  });
  page = await launchPage({ isolated: true });
  const { send } = client(page.socket);
  const read = async expression => {
    const { result, error } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (error || result.exceptionDetails) throw Error(JSON.stringify(error || result.exceptionDetails));
    return result.result.value;
  };
  const wait = async expression => {
    for (let i = 0; i < 160; i++) {
      if (await read(expression)) return;
      await pause(50);
    }
    throw Error(`Timeout: ${expression} (status: ${await read('terminalStatus.textContent')})`);
  };
  const key = async (key, windowsVirtualKeyCode, code = key, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers });
    }
  };
  const type = text => send('Input.insertText', { text });
  const enter = () => key('Enter', 13);
  const interrupt = () => key('c', 67, 'KeyC', 2);
  const command = async text => { await type(text); await enter(); };
  const sessions = () => read(`fetch('/api/terminal/sessions').then(r=>r.json()).then(r=>r.sessions.filter(s=>s.running))`);
  const lines = `Array.from(document.querySelectorAll('#terminalOutput .xterm-rows > div'), el => el.textContent.trimEnd()).filter(Boolean)`;
  const prompt = `${lines}.at(-1)?.endsWith('>')`;
  const focused = `document.activeElement === terminalOutput.querySelector('.xterm-helper-textarea')`;
  const size = width => send('Emulation.setDeviceMetricsOverride', { width, height: 840, mobile: width <= 760, deviceScaleFactor: 1 });
  await size(1440);
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/#login=${backend.getServerCredentials(server).loginCode}` });
  await wait(`typeof currentSessionId !== 'undefined' && currentSessionId && document.body.dataset.panelResize === 'ready' && document.querySelector('.welcome')`);
  assert.deepEqual(await sessions(), []);
  for (const shell of ['cmd', 'bash', 'wsl']) {
    assert.equal(await read(`fetch('/api/terminal/sessions', {method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({shell:'${shell}'})}).then(r=>r.status)`), 400);
  }
  await read(`chatInput.value='saved draft';
    window.__terminalCreates=0;
    window.__terminalFetch=window.fetch.bind(window);
    window.fetch=async (input,init)=>{
      if(!String(input).endsWith('/api/terminal/sessions') || init?.method!=='POST') return window.__terminalFetch(input,init);
      window.__terminalCreates++;
      if(window.__terminalCreates===1) await new Promise(resolve=>{ window.__releaseTerminalStart=resolve; });
      return window.__terminalFetch(input,init);
    };
    shellTerminalBtn.click(); true`);
  await wait(`typeof window.__releaseTerminalStart==='function'`);
  await read(`terminalDialogClose.click(); shellTerminalBtn.click(); true`);
  await wait(focused);
  assert.equal(await read('__terminalCreates'), 1, 'a quick reopen shares the pending start');
  await read('__releaseTerminalStart(); true');
  await wait(`${focused} && ${prompt}`);
  const [first] = await sessions();
  assert.equal(first.shell, 'powershell');
  assert.equal(path.resolve(first.cwd), path.resolve(cwd));
  assert.ok(first.cols > 60 && first.rows > 10);
  assert.equal(await read(`terminalDialog.querySelectorAll('select, .terminal-tabs, .terminal-command-row, .terminal-toolbar').length`), 0);
  assert.equal(await read(`fetch('/api/terminal/sessions').then(r=>r.json()).then(r=>r.sessions.find(s=>s.id==='${first.id}').cwd)`), cwd);
  const backgroundProbe = await read(`(()=>{const area=terminalOutput.getBoundingClientRect(), css=getComputedStyle(terminalOutput.querySelector('.xterm-viewport')).backgroundColor;return {x:Math.floor(area.left+area.width*.45),y:Math.floor(area.bottom-3),dpr:devicePixelRatio,css,canvas:getComputedStyle(terminalOutput.querySelector('.xterm-screen')).backgroundColor}})()`);
  assert.equal(backgroundProbe.css, 'rgb(17, 21, 28)');
  assert.equal(backgroundProbe.canvas, 'rgb(17, 21, 28)');
  const terminalShot = Buffer.from((await send('Page.captureScreenshot', { format:'png' })).result.data, 'base64');
  const terminalPixels = await require('sharp')(terminalShot).removeAlpha().raw().toBuffer({ resolveWithObject:true });
  const pixelOffset = (Math.round(backgroundProbe.y*backgroundProbe.dpr)*terminalPixels.info.width+Math.round(backgroundProbe.x*backgroundProbe.dpr))*3;
  assert.equal(terminalPixels.data.subarray(pixelOffset,pixelOffset+3).toString('hex'), '11151c', 'the bottom terminal viewport must match its canvas');

  // PSReadLine edits the command, not a second browser-managed input line.
  await type('$n = 482');
  await key('ArrowLeft', 37);
  await key('Backspace', 8);
  await key('End', 35);
  await type('; $n * 17');
  await wait(`${lines}.at(-1)?.endsWith('$n = 42; $n * 17')`);
  assert.equal(await read(`${lines}.includes('714')`), false);
  await enter();
  await wait(`${lines}.includes('714') && ${prompt}`);
  await key('ArrowUp', 38);
  await wait(`${lines}.at(-1)?.endsWith('$n = 42; $n * 17')`);
  await interrupt();
  await wait(prompt);
  assert.equal(await read(`${lines}.filter(s=>s==='714').length`), 1);
  await type('Get-Locat');
  await key('Tab', 9);
  await wait(`${lines}.at(-1)?.endsWith('Get-Location')`);
  await interrupt();
  await wait(prompt);
  await command(`'中文' + '输入'`);
  await wait(`${lines}.includes('中文输入') && ${prompt}`);
  // Read-Host waits on the same input stream as PSReadLine.
  await command(`'REPLY-' + (Read-Host 'Input')`);
  await wait(`${lines}.at(-1)?.endsWith('Input:')`);
  await command('42');
  await wait(`${lines}.includes('REPLY-42') && ${prompt}`);
  await command(`'WAIT' + 'ING'; Start-Sleep -Seconds 30`);
  await wait(`${lines}.at(-1)==='WAITING'`);
  await interrupt();
  await wait(prompt);
  await command(`'RESUMED-' + $n`);
  await wait(`${lines}.includes('RESUMED-42') && ${prompt}`);
  await command(`'CLOSE' + '-READY'; Start-Sleep -Seconds 2; 'CLOSED-' + $n`);
  await wait(`${lines}.includes('CLOSE-READY')`);
  await read('terminalDialogClose.click(); true');
  await wait(`!terminalDialog.open && fetch('/api/terminal/sessions/${first.id}').then(r=>r.json()).then(d=>d.chunks.map(c=>c.text).join('').includes('CLOSED-42'))`);
  assert.equal(await read(`${lines}.includes('CLOSED-42')`), false, 'the hidden dialog has paused reading');
  await read('shellTerminalBtn.click(); true');
  await wait(`${focused} && terminalStatus.hidden && ${lines}.includes('CLOSED-42') && ${prompt}`);
  assert.equal(await read(`${lines}.filter(line=>line==='CLOSED-42').length`), 1);
  for (let i = 0; i < 10; i++) {
    await read('terminalDialogClose.click(); true');
    await wait('!terminalDialog.open');
    // Let the dialog's asynchronous close event run before reopening.
    await pause(30);
    await read('shellTerminalBtn.click(); true');
    await wait(`${focused} && terminalStatus.hidden && ${prompt}`);
  }
  assert.equal(await read('__terminalCreates'), 1, 'reopening the same project must not call the start endpoint');
  assert.deepEqual((await sessions()).map(s => s.id), [first.id]);
  await command(`'REOPEN-' + $n`);
  await wait(`${lines}.includes('REOPEN-42') && ${prompt}`);
  assert.equal(await read(`${lines}.filter(s=>s==='RESUMED-42').length`), 1);
  await size(390);
  await wait(`innerWidth === 390 && terminalOutput.querySelector('.xterm-screen').offsetWidth <= terminalOutput.clientWidth`);
  await wait(`fetch('/api/terminal/sessions').then(r=>r.json()).then(r=>r.sessions[0].cols < ${first.cols})`);
  await size(1440);
  await wait(`fetch('/api/terminal/sessions').then(r=>r.json()).then(r=>r.sessions[0].cols === ${first.cols})`);
  await command('exit');
  await wait('!terminalStatus.hidden && terminalStatus.textContent.includes("Enter")');
  assert.deepEqual(await sessions(), []);
  await enter();
  await wait(`terminalStatus.hidden && ${focused} && ${prompt}`);
  const active = await sessions();
  assert.equal(active.length, 1);
  assert.notEqual(active[0].id, first.id);
  await command('exit');
  await wait('!terminalStatus.hidden');
  assert.equal(await read('chatInput.value'), 'saved draft');
});
