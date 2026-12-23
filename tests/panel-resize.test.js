// Regression guard for the panel resizer.
//
// The drag used to write --sidebar-width on :root. That property is inherited,
// so every pointermove invalidated the style of the whole document: on a real
// 34k-node transcript a single write measured 128ms and a 240-move drag spent
// 23s in style recalculation (201 of 264 frames over 32ms).
//
// The fix is behavioural, so that is what this test asserts:
//   1. moving the pointer must not touch the :root custom property,
//   2. the transcript keeps its pre-drag width while the drag is in flight,
//   3. the width is committed and persisted exactly once, on release,
//   4. double-click and arrow keys keep working.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { normalizeAppearance } = require('../dist/main/appearance/AppearanceSchema');
const browser = process.env.IEXA_TEST_BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(candidate => fs.existsSync(candidate));

function panelFixture(t, { sidebar, storedSidebar, pinnedSidebar, zoom = 1 } = {}) {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM(`
    <style>:root, .sidebar { --sidebar-width: 315px }</style>
    <aside class="sidebar" id="sidebar"></aside><div id="sidebarResizer"></div>
    <main id="chatMessages"></main>`, { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const w = dom.window;
  const panel = w.document.getElementById('sidebar');
  const handle = w.document.getElementById('sidebarResizer');
  const chat = w.document.getElementById('chatMessages');
  panel.currentCSSZoom = zoom;
  w.innerWidth = 1600;
  let saves = 0;
  w.scheduleAppearanceSave = () => { saves++; };
  if (sidebar) w.document.documentElement.style.setProperty('--sidebar-width', sidebar + 'px');
  if (pinnedSidebar) panel.style.setProperty('--sidebar-width', pinnedSidebar + 'px');
  if (storedSidebar) w.localStorage.setItem('iexa-sidebar-width', String(storedSidebar));
  w.eval(fs.readFileSync(path.join(__dirname, '../src/renderer/services/ShellLayout.js'), 'utf8'));
  w.initPanelResizers();
  const width = () => panel.style.getPropertyValue('--sidebar-width');
  const resize = value => { w.innerWidth = value; w.dispatchEvent(new w.Event('resize')); };
  const key = key => handle.dispatchEvent(new w.KeyboardEvent('keydown', { key, cancelable: true }));
  const pointer = (type, clientX) => handle.dispatchEvent(new w.MouseEvent(type, { clientX, bubbles: true }));
  return { w, panel, handle, chat, width, resize, key, pointer, saves: () => saves };
}

test('hydrated sidebar width takes precedence over CSS and older local storage without another save', t => {
  const f = panelFixture(t, { sidebar: 416, storedSidebar: 256 });
  assert.equal(f.width(), '416px');
  assert.equal(f.w.document.documentElement.style.getPropertyValue('--sidebar-width'), '', 'the hydrated width moves to the panel');
  assert.equal(f.saves(), 0);
  f.key('ArrowRight');
  assert.equal(f.width(), '420px');
  assert.equal(f.w.localStorage.getItem('iexa-sidebar-width'), '420');
  assert.equal(f.saves(), 1);
});

test('sidebar uses stored width without appearance hydration and respects an already pinned width', t => {
  const stored = panelFixture(t, { storedSidebar: 416 });
  assert.equal(stored.width(), '416px');
  assert.equal(stored.saves(), 0);
  const pinned = panelFixture(t, { sidebar: 416, storedSidebar: 256, pinnedSidebar: 352 });
  assert.equal(pinned.width(), '352px');
  assert.equal(pinned.saves(), 0);
});

test('only chat constrains the sidebar; resizing and hydration preserve the desktop choice', t => {
  const f = panelFixture(t, { storedSidebar: 180 });
  assert.equal(f.width(), '315px');
  f.w.IexaPanelWidths.set(460);
  assert.equal(f.width(), '420px');
  f.resize(900);
  assert.equal(f.width(), '420px', 'there is room for the full sidebar and 400px of chat');
  f.w.IexaPanelWidths.set(400);
  f.resize(770);
  assert.equal(f.width(), '370px');
  f.resize(390);
  f.resize(1600);
  assert.equal(f.width(), '400px');
  assert.equal(f.saves(), 0, 'layout passes must not overwrite preferences');
  assert.equal(f.w.localStorage.getItem('iexa-sidebar-width'), '180');
});

test('sidebar keyboard controls and accessible range follow the zoomed viewport', t => {
  const f = panelFixture(t, { zoom: 1.2 });
  f.resize(900);
  f.key('End');
  assert.equal(f.width(), '350px');
  assert.equal(f.handle.getAttribute('aria-valuemax'), '350');
  f.resize(1600);
  f.key('End');
  assert.equal(f.width(), '420px');
  assert.equal(f.handle.getAttribute('aria-valuemax'), '420');
  f.key('ArrowLeft');
  assert.equal(f.width(), '404px');
  assert.equal(f.handle.getAttribute('aria-valuenow'), '404');
  f.key('Home');
  f.key('ArrowLeft');
  assert.equal(f.width(), '315px');
  assert.equal(f.handle.getAttribute('aria-valuemin'), '315');
  assert.equal(f.w.localStorage.getItem('iexa-sidebar-width'), '315');
});

test('drag pins the transcript, coalesces zoomed moves and commits the last sample exactly once', async t => {
  const f = panelFixture(t, { zoom: 1.2 });
  f.chat.getBoundingClientRect = () => ({ width: 960 });
  f.pointer('pointerdown', 378);
  assert.equal(f.chat.style.width, '800px');
  assert.equal(f.chat.style.overflowX, 'hidden');
  f.pointer('pointermove', 384);
  f.pointer('pointermove', 444);
  assert.equal(f.panel.style.width, '', 'no synchronous layout write for each sample');
  await new Promise(resolve => f.w.requestAnimationFrame(resolve));
  assert.equal(f.panel.style.width, '370px');
  assert.equal(f.width(), '315px');
  assert.equal(f.w.document.documentElement.style.getPropertyValue('--sidebar-width'), '');
  assert.equal(f.saves(), 0);
  f.pointer('pointermove', 560);
  f.pointer('pointerup', 560);
  f.w.dispatchEvent(new f.w.Event('blur'));
  await new Promise(resolve => f.w.requestAnimationFrame(resolve));
  assert.equal(f.panel.style.width, '');
  assert.equal(f.chat.style.width, '');
  assert.equal(f.chat.style.overflowX, '');
  assert.equal(f.width(), '420px');
  assert.equal(f.w.localStorage.getItem('iexa-sidebar-width'), '420');
  assert.equal(f.saves(), 1);
  f.pointer('pointerdown', 504);
  f.pointer('pointercancel', 504);
  assert.equal(f.saves(), 1, 'a press without motion leaves storage unchanged');
  assert.equal(f.w.document.querySelector('.panel-drag-shield').hidden, true);
  f.handle.dispatchEvent(new f.w.MouseEvent('dblclick'));
  assert.equal(f.width(), '315px');
  assert.equal(f.saves(), 2);
});

test('appearance normalization restricts sidebar width to the reference range', () => {
  assert.equal(normalizeAppearance({}).sidebarWidth, 315);
  assert.equal(normalizeAppearance({ sidebarWidth: 180 }).sidebarWidth, 315);
  assert.equal(normalizeAppearance({ sidebarWidth: 370 }).sidebarWidth, 370);
  assert.equal(normalizeAppearance({ sidebarWidth: 460 }).sidebarWidth, 420);
});

test('real browser: panel drag writes stay scoped and commit once', { skip: !browser, timeout: 90000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iexa-resize-'));
  process.env.IEXA_WORKSPACE = path.join(dir, 'workspace');
  const backend = require('../dist/main/server');
  const server = await backend.startServer(0, false);
  const port = server.address().port;
  const code = backend.getServerCredentials(server).loginCode;

  const proc = spawn(browser, [
    '--headless=new', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--no-first-run', '--no-default-browser-check', '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0', `--user-data-dir=${path.join(dir, 'profile')}`, 'about:blank',
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });

  let socket;
  const exited = once(proc, 'exit');
  t.after(async () => {
    if (socket) { try { socket.close(); } catch { /* already closed */ } }
    if (proc.exitCode === null) proc.kill();
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 1500))]);
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  });

  const wsUrl = await new Promise((resolve, reject) => {
    let log = '';
    const timeout = setTimeout(() => reject(new Error('browser startup timeout')), 12000);
    proc.stderr.on('data', chunk => {
      log += chunk;
      const match = log.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
    proc.once('error', reject);
  });
  const endpoint = new URL(wsUrl);
  const pages = await fetch(`http://${endpoint.host}/json`).then(response => response.json());
  socket = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });

  let sequence = 0;
  const waiting = new Map();
  const exceptions = [];
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails);
    const entry = waiting.get(message.id);
    if (entry) { clearTimeout(entry.timer); waiting.delete(message.id); entry.resolve(message); }
  };
  function cdp(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`CDP timeout ${method}`)); }, 8000);
      waiting.set(id, { resolve, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.result?.exceptionDetails) throw new Error(JSON.stringify(result.result.exceptionDetails));
    return result.result?.result?.value;
  }
  async function wait(expression, message) {
    for (let i = 0; i < 120; i++) {
      try {
        if (await evaluate(expression)) return;
      } catch { /* not ready yet */ }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`UI condition timeout: ${message || expression}`);
  }

  await cdp('Runtime.enable');
  await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1500, height: 839, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/#login=${code}` });
  await wait("document.body && document.body.dataset.mobileClient === 'desktop' && document.body.dataset.panelResize === 'ready'", 'app shell');

  const start = await evaluate(`(() => {
    const handle = document.getElementById('sidebarResizer');
    const box = handle.getBoundingClientRect();
    return {
      x: Math.round(box.left + box.width / 2),
      y: Math.round(box.top + 200),
      chatWidth: document.getElementById('chatMessages').offsetWidth,
      width: document.getElementById('sidebar').offsetWidth,
      rootVar: document.documentElement.style.getPropertyValue('--sidebar-width'),
      stored: localStorage.getItem('iexa-sidebar-width'),
    };
  })()`);
  assert.equal(start.width, 315, 'a fresh profile starts at the sidebar minimum');

  // 1. Press and move 40px to the right, without releasing yet.
  const mid = await evaluate(`(() => {
    const handle = document.getElementById('sidebarResizer');
    const x = ${start.x}, y = ${start.y};
    const fire = (type, clientX) => handle.dispatchEvent(new PointerEvent(type, {
      pointerId: 1, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY: y,
      bubbles: true, cancelable: true, pointerType: 'mouse', isPrimary: true,
    }));
    fire('pointerdown', x);
    for (let i = 1; i <= 20; i++) fire('pointermove', x + i * 2);
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve({
      sidebar: document.getElementById('sidebar').offsetWidth,
      rootVar: document.documentElement.style.getPropertyValue('--sidebar-width'),
      panelVar: document.getElementById('sidebar').style.getPropertyValue('--sidebar-width'),
      inlineWidth: document.getElementById('sidebar').style.width,
      chatWidth: document.getElementById('chatMessages').style.width,
      shield: document.querySelectorAll('.panel-drag-shield').length,
      dragging: handle.classList.contains('is-dragging'),
      stored: localStorage.getItem('iexa-sidebar-width'),
    }))));
  })()`);

  // 2. During the drag: the document-level property is untouched, the panel
  //    carries the live width, and nothing has been persisted yet.
  assert.equal(mid.rootVar, start.rootVar, 'drag must not write the inherited :root property');
  assert.equal(mid.panelVar, `${start.width}px`, 'the panel property is committed only on release');
  assert.equal(mid.chatWidth, `${start.chatWidth}px`, 'the transcript is pinned in layout pixels');
  assert.equal(mid.dragging, true, 'handle should report an active drag');
  assert.equal(mid.shield, 1, 'drag shield keeps the resize cursor over the UI');
  assert.ok(Math.abs(mid.sidebar * 1.2 - (start.x + 40)) < 1, 'the divider tracks the pointer in viewport pixels');
  assert.equal(mid.inlineWidth, `${mid.sidebar}px`, 'live width is written on the panel itself');
  assert.equal(mid.stored, start.stored, 'nothing is persisted mid-drag');

  // 3. Release: one commit, persisted.
  const end = await evaluate(`(() => {
    const handle = document.getElementById('sidebarResizer');
    handle.dispatchEvent(new PointerEvent('pointerup', {
      pointerId: 1, button: 0, buttons: 0, clientX: ${start.x + 40}, clientY: ${start.y},
      bubbles: true, cancelable: true, pointerType: 'mouse', isPrimary: true,
    }));
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve({
      sidebar: document.getElementById('sidebar').offsetWidth,
      rootVar: document.documentElement.style.getPropertyValue('--sidebar-width'),
      panelVar: document.getElementById('sidebar').style.getPropertyValue('--sidebar-width'),
      inlineWidth: document.getElementById('sidebar').style.width,
      dragging: handle.classList.contains('is-dragging'),
      chatWidth: document.getElementById('chatMessages').style.width,
      shieldHidden: document.querySelector('.panel-drag-shield')?.hidden !== false,
      stored: localStorage.getItem('iexa-sidebar-width'),
    }))));
  })()`);

  assert.equal(end.dragging, false, 'drag state is cleared');
  assert.equal(end.chatWidth, '', 'chat reflows once after release');
  assert.equal(end.shieldHidden, true, 'drag shield is hidden after release');
  assert.equal(end.inlineWidth, '', 'inline width is dropped in favour of the custom property');
  assert.equal(end.panelVar, `${end.sidebar}px`, 'final width is committed on the panel');
  assert.equal(end.rootVar, start.rootVar, 'the :root fallback stays as it was, so inheritance never repaints the document');
  assert.equal(end.stored, String(end.sidebar), 'final width is persisted once');

  // 4. Double-click restores the default; ArrowRight nudges by 16.
  const interactions = await evaluate(`(() => {
    const handle = document.getElementById('sidebarResizer');
    const read = () => document.getElementById('sidebar').offsetWidth;
    handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    const afterReset = read();
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    const afterArrow = read();
    return { afterReset, afterArrow };
  })()`);
  assert.equal(interactions.afterReset, 315, 'double-click restores the default width');
  assert.equal(interactions.afterArrow, 331, 'arrow key nudges by 16px');

  // 5. The width has to survive a reload, which means currentAppearance() must
  //    read the panel-scoped property (the :root one is now only a fallback).
  const persisted = await evaluate(`(async () => {
    const handle = document.getElementById('sidebarResizer');
    for (let i = 0; i < 10; i++) handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    const width = document.getElementById('sidebar').offsetWidth;
    await new Promise(resolve => setTimeout(resolve, 500));
    const response = await fetch('/api/appearance', { cache: 'no-store' });
    const value = await response.json();
    return { width, saved: value.sidebarWidth };
  })()`);
  assert.equal(persisted.width, 420, 'the sidebar can grow by one third');
  assert.equal(persisted.saved, persisted.width, `server stores the committed width (${persisted.saved} vs ${persisted.width})`);

  // Page.reload acknowledges navigation before replacing the old document. Its
  // ready flags can still pass for one poll and disappear before the next read.
  const previousTimeOrigin = await evaluate('performance.timeOrigin');
  await cdp('Page.reload', { ignoreCache: false });
  await wait(`performance.timeOrigin !== ${JSON.stringify(previousTimeOrigin)} && document.body && document.body.dataset.mobileClient === 'desktop' && document.body.dataset.panelResize === 'ready' && document.getElementById('sidebar') && document.getElementById('sidebarResizer')`, 'interactive panel restore in the new document after reload');
  const restored = await evaluate(`(() => {
    const width = document.getElementById('sidebar').offsetWidth;
    return width;
  })()`);
  assert.equal(restored, persisted.width, 'width is restored after reload');

  // The only divider straddles the sidebar/chat seam. A hidden project dialog
  // must not leave either a second divider or an empty column on the right.
  const divider = await evaluate(`(() => {
    const sidebar = document.getElementById('sidebar');
    const chat = document.querySelector('.chat-container');
    const handle = document.getElementById('sidebarResizer');
    const line = getComputedStyle(handle, '::before');
    const box = handle.getBoundingClientRect();
    const column = chat.getBoundingClientRect();
    return {
      handles: Array.from(document.querySelectorAll('.panel-resizer'), el => el.id),
      borders: [getComputedStyle(sidebar).borderRightWidth, getComputedStyle(chat).borderLeftWidth,
        getComputedStyle(chat).borderRightWidth],
      width: parseFloat(line.width), left: line.left,
      seam: [sidebar.getBoundingClientRect().right, box.left + box.width / 2, column.left].map(Math.round),
      rightGap: innerWidth - column.right,
    };
  })()`);
  assert.deepEqual(divider.handles, ['sidebarResizer']);
  assert.deepEqual(divider.borders, ['0px', '0px', '0px']);
  // Blink rounds zoomed CSS lengths to internal layout units (1/64 px).
  assert.ok(Math.abs(divider.width - 1) <= 1 / 64, `one hairline: ${divider.width}`);
  assert.equal(divider.left, '4px');
  assert.equal(new Set(divider.seam).size, 1, `divider sits on the seam: ${divider.seam}`);
  assert.ok(Math.abs(divider.rightGap) < 1, `chat reaches the right edge: ${divider.rightGap}`);

  assert.deepEqual(exceptions, [], 'no renderer exceptions during the drag');
});
