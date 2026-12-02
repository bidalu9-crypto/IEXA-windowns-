// One sidebar scroller; settings destinations live in a separate main view.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const browser = process.env.IEXA_TEST_BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((file) => fs.existsSync(file));

const TITLES = Array.from({ length: 14 }, (_, index) => `会话 ${index + 1}`);

function seedWorkspace(dir) {
  const workspace = path.join(dir, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });
  const now = Date.now();
  fs.writeFileSync(path.join(workspace, '.iexa-sessions.json'), JSON.stringify({
    activeSessionId: 'sess_1',
    sessions: TITLES.map((title, index) => ({
      id: `sess_${index + 1}`,
      title,
      titleSource: 'manual',
      created: now - index * 1000,
      updated: now - index * 1000,
      messageCount: 0,
      projectRoot: 'E:\\IEXA-WIN',
      projectName: 'IEXA-WIN',
      pinned: false,
    })),
  }));
  return workspace;
}

test('real browser: sidebar scrolls as one block, 更多 keeps its own window', { skip: !browser, timeout: 90000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iexa-sidebar-scroll-'));
  process.env.IEXA_WORKSPACE = seedWorkspace(dir);
  const backend = require('../dist/main/server');
  const server = await backend.startServer(0, false);
  const port = server.address().port;
  const code = backend.getServerCredentials(server).loginCode;

  const proc = spawn(browser, [
    '--headless=new',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0',
    `--user-data-dir=${path.join(dir, 'profile')}`,
    'about:blank',
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });

  let socket;
  const exited = once(proc, 'exit');
  t.after(async () => {
    if (socket) { try { socket.close(); } catch { /* closed */ } }
    if (proc.exitCode === null) proc.kill();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1500))]);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* windows lock */ }
  });

  const wsUrl = await new Promise((resolve, reject) => {
    let log = '';
    const timeout = setTimeout(() => reject(new Error('browser startup timeout')), 12000);
    proc.stderr.on('data', (chunk) => {
      log += chunk;
      const match = log.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
    proc.once('error', reject);
  });
  const endpoint = new URL(wsUrl);
  const pages = await fetch(`http://${endpoint.host}/json`).then((response) => response.json());
  socket = new WebSocket(pages.find((page) => page.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });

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
      const timer = setTimeout(() => { waiting.delete(id); reject(new Error('CDP timeout ' + method)); }, 8000);
      waiting.set(id, { resolve, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.result?.exceptionDetails) throw new Error(JSON.stringify(result.result.exceptionDetails).slice(0, 800));
    return result.result?.result?.value;
  }
  async function wait(expression) {
    for (let index = 0; index < 100; index++) {
      if (await evaluate(expression)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('UI condition timeout: ' + expression);
  }
  const wheel = (point, deltaY) => cdp('Input.dispatchMouseEvent', {
    type: 'mouseWheel', x: point.x, y: point.y, deltaX: 0, deltaY, pointerType: 'mouse',
  });
  const centerOf = (selector) => evaluate(`(() => {
    const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);

  await cdp('Runtime.enable');
  await cdp('Page.enable');
  // 720px tall: the shape a non-maximised window has, which is where the old
  // split scroller was worst.
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1400, height: 720, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/#login=${code}` });
  await wait("document.body && document.body.dataset.mobileClient === 'desktop'");
  await wait(`document.querySelectorAll('.session-item').length === ${TITLES.length}`);

  const box = (selector) => `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    const style = getComputedStyle(el);
    return { top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight, width: el.scrollWidth, clientWidth: el.clientWidth, overflowY: style.overflowY };
  })()`;

  const shell = await evaluate(box('#sidebarScroll'));
  assert.equal(shell.overflowY, 'auto', 'the whole column is the scroller');
  assert.ok(shell.height > shell.client + 8, 'fourteen sessions overflow one scroller');
  assert.ok(shell.width <= shell.clientWidth + 1, 'no sideways overflow');

  // Nav and list are ordinary flow: neither keeps a scrollbar of its own.
  for (const selector of ['.sidebar-nav', '.sessions-list']) {
    const part = await evaluate(box(selector));
    assert.equal(part.overflowY, 'visible', `${selector} is not a second scroller`);
    assert.ok(part.height <= part.client + 1, `${selector} never scrolls internally`);
  }

  // Structure: the new-chat button and the list live in the scroller; the footer
  // stays pinned outside it.
  assert.equal(await evaluate("document.getElementById('shellNewThread').parentElement.id"), 'sidebarScroll');
  assert.equal(await evaluate("document.querySelector('.sidebar-footer').parentElement.id"), 'sidebar');

  const listBefore = (await evaluate(box('.sessions-list'))).client;

  await evaluate("document.getElementById('settingsHomeBtn').click()");
  await wait("document.getElementById('view-settings-home').classList.contains('active')");
  assert.equal((await evaluate(box('.sessions-list'))).client, listBefore);
  assert.equal(await evaluate("document.querySelectorAll('.sidebar-nav details').length"), 0);
  assert.ok(await evaluate("document.getElementById('shellNewThread').offsetHeight >= 34"));
  const bars = await evaluate(`(() => {
    const outer = document.getElementById('sidebarScroll'), row = document.querySelector('.session-item');
    const width = outer.offsetWidth - outer.clientWidth;
    return {width, gap: outer.getBoundingClientRect().right - width - row.getBoundingClientRect().right};
  })()`);
  assert.ok(bars.width >= 9 && bars.gap >= 5);
  const routes = await evaluate("Array.from(document.querySelectorAll('#view-settings-home .nav-btn'), b => b.dataset.view)");
  assert.equal(routes.length, 12);
  for (const route of routes) {
    await evaluate(`document.querySelector('#view-settings-home [data-view="${route}"]').click()`);
    await wait(`document.querySelector('.view.active').id === 'view-${route}'`);
    await evaluate("document.getElementById('settingsHomeBtn').click()");
    await wait("document.querySelector('.view.active').id === 'view-settings-home'");
  }
  await wheel(await centerOf('.sidebar-primary'), 240);
  await wait("document.getElementById('sidebarScroll').scrollTop > 0");
});
