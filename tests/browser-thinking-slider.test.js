'use strict';
// The reasoning slider draws its own rail: theme accent below the top step, and
// a violet-white sheen with travelling sparks on the last one.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { launchPage } = require('./helpers/browser-page');
const browser = process.env.IEXA_TEST_BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((file) => fs.existsSync(file));

test('real browser: the reasoning slider fills with the accent and shimmers at the top step', { skip: !browser, timeout: 60000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iexa-thinking-slider-'));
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
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 2, mobile: false });
  await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/#login=${code}` });
  await wait("typeof applyThinkingLevelUI === 'function' && typeof currentSessionId !== 'undefined' && currentSessionId");
  // Headless reports reduce, and the app suppresses motion outside full mode.
  await evaluate("document.documentElement.dataset.motion = 'full'; IexaI18n.setLocale('zh-CN'); true");
  await evaluate("document.getElementById('thinkingLevelBtn').click(); true");
  await wait("document.getElementById('thinkingLevelMenu').style.display !== 'none'");

  const read = `(() => {
    const track = document.getElementById('thinkingSliderTrack');
    const fill = track.querySelector('.thinking-slider-fill');
    const sheen = track.querySelector('.thinking-slider-sheen');
    const flow = track.querySelector('.thinking-slider-flow');
    const ticks = document.getElementById('thinkingSliderTicks');
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;left:-9999px;background:var(--action-bg)';
    document.body.appendChild(probe);
    const accentFill = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      atMax: track.dataset.atMax,
      width: getComputedStyle(fill).width,
      background: getComputedStyle(fill).backgroundColor,
      image: getComputedStyle(fill).backgroundImage,
      sheenOpacity: getComputedStyle(sheen).opacity,
      sheenAnimation: getComputedStyle(sheen).animationName,
      flowOpacity: getComputedStyle(flow).opacity,
      flowAnimation: getComputedStyle(flow, '::before').animationName,
      ticksOpacity: getComputedStyle(ticks).opacity,
      accentFill,
    };
  })()`;

  // Below the top step: a plain theme-accent bar, no sheen, no sparks.
  const normal = await evaluate(read);
  assert.equal(normal.atMax, 'false');
  assert.equal(normal.background, normal.accentFill, 'the fill is the theme action colour');
  assert.equal(normal.image, 'none', 'no gradient below the top step');
  assert.equal(normal.flowOpacity, '0', 'sparks stay hidden');
  assert.equal(normal.sheenOpacity, '0', 'the sweep stays hidden');
  assert.equal(normal.ticksOpacity, '1', 'step dots remain visible');

  // Top step: violet-white sheen, travelling sparks, dots give way.
  await evaluate("setThinkingLevel('xhigh', { skipSave: true, keepOpen: true }); true");
  await wait("parseFloat(getComputedStyle(document.querySelector('.thinking-slider-flow')).opacity) > 0.7 && getComputedStyle(thinkingSliderTicks).opacity === '0'");
  const top = await evaluate(read);
  assert.equal(top.atMax, 'true');
  assert.match(top.image, /linear-gradient/, 'the top step paints a gradient: ' + top.image);
  assert.match(top.sheenAnimation, /thinking-max-sheen/, 'the sweep animates: ' + top.sheenAnimation);
  assert.match(top.flowAnimation, /thinking-max-flow/, 'the sparks animate: ' + top.flowAnimation);
  assert.ok(Number(top.flowOpacity) > 0.7, 'the sparks are visible: ' + top.flowOpacity);
  assert.equal(top.ticksOpacity, '0', 'the step dots fade out under the sparks');

  // Back down: the gradient is gone and the bar follows a new accent.
  // Applied skins set inline colour tokens above the accent presets.
  await evaluate("document.documentElement.style.setProperty('--action-bg', '#16a34a'); setThinkingLevel('medium', { skipSave: true, keepOpen: true }); true");
  await wait("document.querySelector('.thinking-slider-fill').getAnimations().length === 0");
  const green = await evaluate(read);
  assert.equal(green.atMax, 'false');
  assert.equal(green.image, 'none');
  assert.equal(green.background, green.accentFill, 'the fill tracks the new accent');
  assert.notEqual(green.background, normal.background, 'a different accent repaints the bar');

  // The compact button carries the top-step tint as well.
  await evaluate("setThinkingLevel('ultra', { skipSave: true, keepOpen: true }); true");
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(await evaluate("document.getElementById('thinkingLevelBtn').dataset.atMax"), 'true');

  // 还没选中具体模型时，选择器只给到默认上限（off…xhigh）。
  assert.deepEqual(await evaluate("(document.getElementById('thinkingLevelSlider').max|0)"), 4);

  // Exercise the real preference endpoint and the visible session's binding.
  // The two local fixtures deliberately have different reasoning ceilings.
  await evaluate(`(async () => {
    for (const [id, name, model] of [['astra', '6.3 Astra', 'gpt-6.3-astra'], ['sol', 'Sol', 'gpt-6-sol']]) {
      const response = await fetch('/api/profiles', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, name, model, provider: 'openai', apiKey: 'TEST', baseURL: 'http://127.0.0.1:9/v1' }),
      });
      if (!response.ok) throw Error('profile fixture failed');
    }
    await refreshModelSelector();
    await selectModelProfile('astra');
    setThinkingMenuOpen(true);
    return true;
  })()`);
  async function click(selector, fraction = .5) {
    const point = await evaluate(`(() => {
      const r = document.querySelector('${selector}').getBoundingClientRect();
      return { x: r.x + r.width * ${fraction}, y: r.y + r.height / 2 };
    })()`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    }
  }
  const savedLevel = () => evaluate(`thinkingLevelSaveQueue.then(() => fetch('/api/thinking-level'))
    .then(response => response.json()).then(data => data.thinkingLevel)`);
  await wait("modelSelectorLabel.textContent === '6.3 Astra' && thinkingLevelMenu.getAnimations().length === 0");
  // 选中 GPT 之后范围扩到六格，顶格就是 Ultra。
  assert.deepEqual(await evaluate("(document.getElementById('thinkingLevelSlider').max|0)"), 5);
  await click('#thinkingLevelSlider', .98);
  assert.equal(await savedLevel(), 'ultra');
  // 顶档就是 Ultra：它和网关的 max 是同一个值，所以只出现一次。
  assert.equal(await evaluate('thinkingSliderValue.textContent'), 'Ultra');
  assert.equal(await evaluate('thinkingSliderDescription.textContent'), '使用额度消耗更快');
  await click('#thinkingSliderInfinity');
  assert.equal(await savedLevel(), 'ultra');
  assert.equal(await evaluate('thinkingSliderValue.textContent'), '持续');
  assert.equal(await evaluate('thinkingSliderModelName.textContent'), '6.3 Astra');
  assert.equal(await evaluate('currentThinkingLevel'), 'ultra');
  await wait("thinkingLevelMenu.getBoundingClientRect().bottom < thinkingLevelBtn.getBoundingClientRect().top");
  assert.ok(await evaluate("Math.abs(thinkingLevelMenu.getBoundingClientRect().right - thinkingLevelBtn.getBoundingClientRect().right) <= 2"),
    'the panel aligns to the pill at desktop scale');
  await wait(`(() => {
    const rail = document.querySelector('.thinking-slider-rail').getBoundingClientRect();
    const infinity = thinkingSliderInfinity.getBoundingClientRect();
    return rail.right > infinity.left + 5;
  })()`);
  await click('#thinkingSliderModel');
  assert.equal(await evaluate("modelSelectorMenu.style.display === 'flex' && thinkingLevelMenu.style.display === 'none'"), true);
  await evaluate("modelSelectorList.querySelector('[data-id=sol]').click(); true");
  await wait("modelSelectorLabel.textContent === 'Sol' && currentThinkingLevel === 'ultra'");
  assert.equal(await evaluate('thinkingLevelLabel.textContent'), '持续');
  await click('#thinkingLevelBtn');
  await wait("thinkingLevelMenu.style.display === 'flex' && thinkingLevelMenu.getAnimations().length === 0");
  await evaluate("IexaI18n.setLocale('en'); document.documentElement.dataset.motion = 'reduced'; true");
  assert.equal(await evaluate('thinkingSliderValue.textContent'), 'Persistent');
  assert.equal(await evaluate('modelSelectorLabel.textContent'), 'Sol');
  assert.equal((await evaluate(read)).flowAnimation, 'none');
  assert.equal((await evaluate(read)).sheenAnimation, 'none');
  await click('#thinkingLevelSlider', .98);
  assert.equal(await savedLevel(), 'ultra', 'clicking the top step exits ∞');
  assert.equal(await evaluate("thinkingSliderInfinity.getAttribute('aria-pressed')"), 'false');
  await click('#thinkingSliderInfinity');
  await click('#thinkingSliderReset');
  assert.equal(await savedLevel(), 'medium');
  assert.equal(await evaluate("localStorage.getItem('iexa-thinking-follow-max')"), 'false');
  await evaluate("thinkingLevelSlider.focus(); true");
  for (const type of ['keyDown', 'keyUp']) {
    await cdp('Input.dispatchKeyEvent', { type, key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  }
  assert.equal(await savedLevel(), 'low');
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  assert.equal(await evaluate("document.activeElement === thinkingLevelBtn && thinkingLevelMenu.style.display === 'none'"), true);

  // Hold a profile response until after a later write. Refreshing the list
  // during a save must not replace a newly selected preference with old data.
  await evaluate(`(async () => {
    const original = window.fetch;
    const old = await original('/api/profiles').then(r => r.json());
    let release;
    const stale = new Promise(resolve => { release = resolve; });
    window.fetch = (url, init) => String(url).endsWith('/api/profiles') ? stale : original(url, init);
    try {
      const save = setThinkingLevel('max', { followMax: true });
      const refresh = refreshModelSelector();
      await save;
      release({ json: async () => old });
      await refresh;
    } finally { window.fetch = original; }
    return true;
  })()`);
  assert.equal(await evaluate("thinkingSliderInfinity.getAttribute('aria-pressed')"), 'true');
  assert.equal(await savedLevel(), 'ultra');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 840, height: 690, deviceScaleFactor: 1, mobile: false });
  await evaluate("IexaI18n.setLocale('zh-CN'); thinkingLevelBtn.click(); true");
  await wait(`(() => {
    const rect = thinkingLevelSlider.getBoundingClientRect();
    return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === thinkingLevelSlider;
  })()`);
  await click('#thinkingLevelSlider', .02);
  assert.equal(await savedLevel(), 'off', 'the range stays interactive above a wrapped toolbar');
});
