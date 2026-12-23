'use strict';
// The toolbar shares its width with the mobile menu. The natural chat action
// and its live typing mark should stay legible even at 320px.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { launchPage } = require('./helpers/browser-page');

const browser = process.env.IEXA_TEST_BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((file) => fs.existsSync(file));

test('real browser: natural title and typing mark survive the phone header', { skip: !browser, timeout: 90000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iexa-mobile-natural-title-'));
  const workspace = path.join(dir, 'workspace');
  fs.mkdirSync(path.join(workspace, '.iexa-sessions'), { recursive: true });
  const now = Date.now();
  fs.writeFileSync(path.join(workspace, '.iexa-sessions.json'), JSON.stringify({
    activeSessionId: 'sess_nat',
    sessions: [
      { id: 'sess_nat', title: '小楠(Preview)', created: now, updated: now, messageCount: 2, natural: true, projectRoot: '', projectName: '无项目' },
    ],
  }));
  fs.writeFileSync(path.join(workspace, '.iexa-sessions', 'sess_nat.json'), JSON.stringify([
    { role: 'user', content: '在吗', timestamp: now - 60000 },
    { role: 'assistant', content: '在呀', timestamp: now - 59000, status: 'done' },
  ]));
  process.env.IEXA_WORKSPACE = workspace;

  const backend = require('../dist/main/server');
  const server = await backend.startServer(0, false);
  const port = server.address().port;
  const code = backend.getServerCredentials(server).loginCode;

  let page;
  t.after(async () => {
    if (page) await page.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* windows lock */ }
  });

  page = await launchPage();
  const socket = page.socket;
  let sequence = 0;
  const waiting = new Map();
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    const entry = waiting.get(message.id);
    if (entry) { clearTimeout(entry.timer); waiting.delete(message.id); entry.resolve(message); }
  };
  function cdp(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => { waiting.delete(id); reject(new Error('CDP timeout ' + method)); }, 15000);
      waiting.set(id, { resolve, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.result?.exceptionDetails) throw new Error(JSON.stringify(result.result.exceptionDetails).slice(0, 500));
    return result.result?.result?.value;
  }
  async function wait(expression) {
    for (let index = 0; index < 200; index += 1) {
      if (await evaluate(expression)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('UI condition timeout: ' + expression);
  }
  const titleState = () => evaluate(`(() => {
    const button = document.getElementById('naturalChatBtn');
    const typing = document.getElementById('shellTyping');
    const title = document.getElementById('chatViewTitle');
    const status = typing.getBoundingClientRect();
    const heading = title.getBoundingClientRect();
    const tabs = document.getElementById('chatViewTabs').getBoundingClientRect();
    const switcher = document.querySelector('.chat-view-switch').getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    const header = document.querySelector('.workbench-header').getBoundingClientRect();
    const buttons = [...document.querySelectorAll('.workbench-header-actions button')];
    let end = document.getElementById('mobileMenuBtn').getBoundingClientRect().right;
    return {
      text: button.innerText,
      labels: buttons.map(b => b.innerText),
      aligned: buttons.every(b => {
        const r = b.getBoundingClientRect(), label = b.querySelector('span').getBoundingClientRect();
        const fits = r.left >= end && r.right <= header.right && r.top >= header.top && r.bottom <= header.bottom
          && r.top === rect.top && label.width > 0 && label.left >= r.left && label.right <= r.right;
        end = r.right;
        return fits;
      }),
      title: title.textContent,
      typingText: typing.innerText,
      typing: status.width,
      fits: heading.left >= tabs.left && status.left >= heading.right && status.right <= switcher.left
        && status.top >= tabs.top && status.bottom <= tabs.bottom && switcher.right <= tabs.right
        && switcher.left > (tabs.left + tabs.right) / 2 && typing.scrollWidth <= typing.clientWidth + 1,
    };
  })()`);

  await cdp('Runtime.enable');
  await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/#login=${code}` });
  await wait("typeof switchSession === 'function' && typeof currentSessionId !== 'undefined'");
  await evaluate("void window.IexaNaturalChat.applyMode('natural')");
  await wait("document.getElementById('naturalChatBtn').ariaPressed === 'true' && sessionRuntimes.has(currentSessionId)");
  await new Promise((resolve) => setTimeout(resolve, 300));

  const quiet = await titleState();
  assert.equal(quiet.text, '小楠');
  assert.deepEqual(quiet.labels, ['终端', '项目', '小楠']);
  assert.ok(quiet.aligned, JSON.stringify(quiet));
  assert.equal(quiet.typing, 0);

  // The real read path: a natural turn in flight sets runtime.isProcessing.
  // Touch the live runtime instead of stubbing the exported reader, so this
  // covers the whole title path without waiting for a model turn.
  await evaluate("sessionRuntimes.get(currentSessionId).isProcessing = true; true");
  await wait("document.getElementById('shellTyping').offsetWidth > 0");
  const speaking = await titleState();
  assert.equal(speaking.typingText, '(对方正在输入...)');
  assert.ok(speaking.aligned && speaking.fits, JSON.stringify(speaking));

  await cdp('Emulation.setDeviceMetricsOverride', { width: 320, height: 720, deviceScaleFactor: 3, mobile: true });
  await new Promise((resolve) => setTimeout(resolve, 200));
  const narrow = await titleState();
  assert.ok(narrow.aligned && narrow.typing > 0 && narrow.fits, JSON.stringify(narrow));
  await evaluate('sessionRuntimes.get(currentSessionId).isProcessing = false; true');
  await wait("document.getElementById('shellTyping').hidden");
  await evaluate("document.getElementById('naturalChatBtn').click(); true");
  await wait("document.body.dataset.chatMode === 'standard' && document.getElementById('naturalChatBtn').ariaPressed === 'false'");
  await evaluate("document.getElementById('naturalChatBtn').click(); true");
  await wait("document.body.dataset.chatMode === 'natural' && document.getElementById('naturalChatBtn').ariaPressed === 'true'");
});
