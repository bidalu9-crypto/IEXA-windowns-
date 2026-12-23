// The composer stays in one bottom-aligned column as the welcome view disappears.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { launchPage } = require('./helpers/browser-page');
const browser = process.env.IEXA_TEST_BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((file) => fs.existsSync(file));

test('real browser: the composer stays docked with its model picker on the right across the first send', { skip: !browser, timeout: 60000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iexa-landing-'));
  process.env.IEXA_WORKSPACE = path.join(dir, 'workspace');
  const backend = require('../dist/main/server');
  const server = await backend.startServer(0, false);
  const port = server.address().port;
  const code = backend.getServerCredentials(server).loginCode;


  let socket;
  let page;
  t.after(async () => {
    if (socket) { try { socket.close(); } catch { /* closed */ } }
    if (page) await page.close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* windows lock */ }
  });

  page = await launchPage();
  socket = page.socket;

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
    if (result.result?.exceptionDetails) throw new Error(JSON.stringify(result.result.exceptionDetails));
    return result.result?.result?.value;
  }
  async function wait(expression) {
    for (let index = 0; index < 100; index++) {
      if (await evaluate(expression)) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('UI condition timeout: ' + expression);
  }

  await cdp('Runtime.enable');
  await cdp('Page.enable');
  // The reference window is 1899 x 1203 physical pixels at 150% Windows scaling.
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1266, height: 802, deviceScaleFactor: 1.5, mobile: false });
  await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/#login=${code}` });
  await wait("typeof syncWelcomeLayout === 'function' && !!document.querySelector('.welcome')");
  await wait("document.getElementById('view-chat').classList.contains('is-welcome')");
  // Headless reports prefers-reduced-motion: reduce; opt into full motion.
  await evaluate("document.documentElement.dataset.motion = 'full'; true");
  // Fonts and the brand PNG both change the hero size; measure only when settled.
  await evaluate("document.fonts.ready.then(() => true)");
  await wait("document.querySelector('.welcome-logo')?.naturalWidth > 0");
  await new Promise((resolve) => setTimeout(resolve, 200));

  await wait("document.body.dataset.panelResize === 'ready'");
  // A legacy sidebar preference should now open at the desktop minimum.
  await evaluate('IexaPanelWidths.set(243)');
  const landing = await evaluate(`(() => {
    const area = document.querySelector('.chat-input-area');
    const box = area.getBoundingClientRect();
    const chat = document.querySelector('.chat-container').getBoundingClientRect();
    const logo = document.querySelector('.welcome-head .welcome-logo');
    const input = document.getElementById('chatInput').getBoundingClientRect();
    const toolbar = document.getElementById('modelBar').getBoundingClientRect();
    const checkpoint = document.getElementById('checkpointBtn').getBoundingClientRect();
    const model = document.getElementById('modelSelector').getBoundingClientRect();
    return { bottomGap: (chat.bottom - box.bottom) / area.currentCSSZoom, welcome: !!document.querySelector('.welcome'),
      viewportGap: (innerHeight - box.bottom) / area.currentCSSZoom,
      stacked: box.top <= input.top && input.height > 0 && input.bottom <= toolbar.top && toolbar.bottom <= box.bottom,
      singleRow: checkpoint.right <= model.left && Math.max(checkpoint.top, model.top) < Math.min(checkpoint.bottom, model.bottom),
      width: box.width, chatWidth: chat.width,
      zoom: area.currentCSSZoom, physical: [chat.left, innerWidth-chat.right, box.width, box.height, box.top,
        document.querySelector('.workbench-header').getBoundingClientRect().height].map(n => Math.round(n * devicePixelRatio)),
      offset: Math.round((box.left + box.right) / 2 - (chat.left + chat.right) / 2),
      logo: logo ? logo.getAttribute('src') : null, logoLoaded: logo ? logo.naturalWidth > 0 : false };
  })()`);
  t.diagnostic('Physical px: sidebar, right gap, composer width/height/top, header: ' + landing.physical);
  assert.equal(landing.welcome, true);
  // 315px sidebar, 48px composer inset and a 54px header at 1.2x shell
  // zoom and 1.5x display scale. No space is reserved for a project column.
  const [sidebar, rightGap, , , , header] = landing.physical;
  assert.ok(Math.abs(sidebar - 315 * 1.2 * 1.5) <= 2 && Math.abs(header - 54 * 1.2 * 1.5) <= 2, JSON.stringify(landing));
  assert.ok(Math.abs(rightGap) <= 1, 'chat reaches the right edge');
  await t.test('landing remains bottom aligned in the full desktop viewport', () => {
    assert.ok(Math.abs(landing.viewportGap - 14) < 1, JSON.stringify(landing));
    assert.ok(landing.stacked && landing.singleRow, 'input sits above a single toolbar row: ' + JSON.stringify(landing));
  });
  assert.ok(Math.abs(landing.bottomGap - 14) < 1, 'landing bottom gap: ' + landing.bottomGap);
  assert.ok(Math.abs(landing.width - Math.min(780 * landing.zoom, landing.chatWidth - 48 * landing.zoom)) <= 1,
    'the landing composer is a capped column, not the full transcript width: ' + landing.width + '/' + landing.chatWidth);
  assert.ok(Math.abs(landing.offset) <= 2, 'the landing composer is centred in the chat column: ' + landing.offset);
  assert.equal(landing.logo, 'mobile-pair-logo.png', 'the hero uses the gradient brand mark');
  assert.equal(landing.logoLoaded, true);
  const resized = await evaluate(`(() => {
    IexaPanelWidths.set(460);
    const chat = document.querySelector('.chat-container').getBoundingClientRect();
    const input = document.querySelector('.chat-input-area').getBoundingClientRect();
    return { sidebar: document.getElementById('sidebar').offsetWidth, chat: chat.width,
      rightGap: innerWidth - chat.right, composer: input.width, offset: (input.left + input.right - chat.left - chat.right) / 2 };
  })()`);
  assert.equal(resized.sidebar, 420, 'the sidebar grows to its desktop maximum');
  assert.ok(Math.abs(resized.rightGap) < 1 && Math.abs(resized.offset) < 1, JSON.stringify(resized));
  const delta = (420 - 315) * landing.zoom;
  assert.ok(Math.abs(landing.chatWidth - resized.chat - delta) < 1, 'only the left edge of chat moves');
  assert.ok(Math.abs(landing.width - resized.composer - delta) < 1, 'the constrained composer tracks the sidebar');
  await evaluate('IexaPanelWidths.set(315)');

  // A wide column exercises the cap, and has room for the unbound picker on one line.
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1920, height: 900, deviceScaleFactor: 1.5, mobile: false });
  await wait('currentSessionId && sessionsCache.some(s => s.id === currentSessionId)');
  await evaluate(String.raw`(() => {
    window.__profiles = {profiles: [{id: 'landing-fixture', provider: 'openai', model: 'demo', name: 'Demo'}]};
    const session = sessionsCache.find(s => s.id === currentSessionId);
    session.modelSelectionRequired = true;
    paintModelSelector(window.__profiles);
    window.__realFetch = window.fetch;
    window.fetch = async (input, init) => {
      if (String(input) === '/api/chat') {
        return new Response('event: text\ndata: {"content":"ok"}\n\nevent: done\ndata: {}\n\n',
          { headers: { 'content-type': 'text/event-stream' } });
      }
      return window.__realFetch(input, init);
    };
  })()`);

  const layout = () => evaluate(`(() => {
    const rect = s => document.querySelector(s).getBoundingClientRect();
    const box = rect('.chat-input-area'), chat = rect('.chat-container');
    const model = rect('#modelSelector'), group = rect('#modelReasoning'), ring = rect('#contextProgress');
    const zoom = document.querySelector('.chat-input-area').currentCSSZoom || 1;
    return { left: box.left, right: box.right, bottom: box.bottom, width: box.width / zoom,
      gap: (chat.bottom - box.bottom) / zoom, offset: (box.left + box.right - chat.left - chat.right) / 2,
      onRight: model.left > (box.left + box.right) / 2 && model.left > rect('#checkpointBtn').right,
      ringGap: (ring.left - group.right) / zoom, bound: document.getElementById('modelReasoning').dataset.bound };
  })()`);
  const empty = await layout();
  assert.equal(empty.bound, 'false');
  assert.ok(Math.abs(empty.width - 780) < 1 && Math.abs(empty.offset) < 1 && Math.abs(empty.gap - 14) < 1, JSON.stringify(empty));
  assert.ok(empty.onRight && Math.abs(empty.ringGap - 5) < 1, JSON.stringify(empty));
  await evaluate("document.getElementById('modelSelector').click()");
  await wait("document.getElementById('modelSelector').ariaExpanded === 'true' && !document.getElementById('modelSelectorMenu').getAnimations().length");
  assert.ok(await evaluate(`(() => {
    const button = document.getElementById('modelSelector').getBoundingClientRect();
    const menu = document.getElementById('modelSelectorMenu').getBoundingClientRect();
    return menu.width > 0 && menu.bottom < button.top && Math.abs(menu.right - button.right) < 1.5;
  })()`), 'the unbound model menu opens above its right-aligned trigger');
  await evaluate(`setModelMenuOpen(false);
    Object.assign(sessionsCache.find(s => s.id === currentSessionId), {
      modelSelectionRequired: false, modelBinding: { profileId: 'landing-fixture' }
    }); paintModelSelector(window.__profiles); document.documentElement.dataset.motion = 'full'; true`);
  const selected = await layout();
  assert.equal(selected.bound, 'true');
  await evaluate("chatInput.value = 'first message'; void sendMessage(); true");
  await wait("document.querySelector('.message.user') && !document.querySelector('.welcome') && !isProcessing");
  const populated = await layout();
  for (const state of [selected, populated]) {
    assert.ok(state.onRight && Math.abs(state.ringGap - 5) < 1, JSON.stringify(state));
    for (const edge of ['left', 'right', 'bottom']) assert.ok(Math.abs(state[edge] - empty[edge]) < 1, edge + JSON.stringify(state));
  }
});
