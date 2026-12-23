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

test('real browser: live reasoning and its rail stay open until the next step', { skip: !browser, timeout: 60000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iexa-activity-fold-'));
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
  const frame = (event, data) => `${JSON.stringify({ event, data })}`;

  await cdp('Runtime.enable');
  await cdp('Page.enable');
  await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/#login=${code}` });
  await wait("typeof sendMessage === 'function' && typeof currentSessionId !== 'undefined'");
  await wait("currentSessionId");
  // The compact rail only exists as a feature when the setting is on.
  await evaluate("applyConsecutiveToolFoldSetting(true); document.documentElement.dataset.motion = 'full'; true");

  await evaluate(String.raw`(() => {
    const session = sessionsCache.find(item => item.id === currentSessionId);
    session.modelBinding = { profileId: 'fold-fixture' };
    session.modelSelectionRequired = false;
    window.__realFetch = window.fetch;
    window.fetch = async (input, init) => {
      if (String(input) === '/api/chat') {
        return new Response(new ReadableStream({
          start(controller) {
            window.__pushChat = (text) => controller.enqueue(new TextEncoder().encode(text));
            controller.enqueue(new TextEncoder().encode('event: turn_started\ndata: {"thinkingLevel":"medium"}\n\n'));
          },
        }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      }
      return window.__realFetch(input, init);
    };
  })()`);

  await evaluate("chatInput.value='progressive fold'; void sendMessage(); true");
  await wait("isProcessing === true && typeof window.__pushChat === 'function'");

  // 1. Reasoning streams expanded so the user can read it.
  await evaluate(`window.__pushChat(${JSON.stringify('event: thinking\ndata: {"content":"第一段思考"}\n\n')}); true`);
  await wait("document.querySelectorAll('.thinking-block').length === 1 && document.querySelector('.thinking-block').open === true");
  await wait("!document.querySelector('.thinking-content .stream-reveal')");
  // Seek the browser's real animations instead of depending on frame rates.
  const fade = await evaluate(`(() => {
    const pre = document.querySelector('.thinking-content'), prefix = pre.firstChild;
    const sample = '，接下来检查窗口的布局和换行。';
    for (const char of sample) queueStreamUpdate('thinking', { content: char }, activeChatTurnToken);
    flushStreamUpdates(currentSessionId);
    const runs = [...pre.querySelectorAll('.stream-reveal')];
    const opacity = run => parseFloat(getComputedStyle(run).opacity);
    const timeline = runs.map(run => {
      const animation = run.getAnimations()[0];
      const timing = animation.effect.getTiming();
      animation.pause();
      animation.currentTime = 0;
      const start = opacity(run);
      animation.currentTime = timing.delay + timing.duration * .5;
      const middle = opacity(run);
      animation.finish();
      return { start, middle, end: opacity(run), delay: timing.delay };
    });
    return { timeline, stable: pre.firstChild === prefix && prefix.data === '第一段思考',
      complete: pre.textContent === '第一段思考' + sample && pre._fullText === pre.textContent };
  })()`);
  assert.ok(fade.stable && fade.complete, 'the old text stays in place and new text is immediately copyable');
  assert.ok(fade.timeline.length >= 2 && fade.timeline.length <= 4);
  for (const run of fade.timeline) assert.ok(run.start < .15 && run.start < run.middle && run.middle < run.end && run.end === 1);
  assert.ok(fade.timeline[0].delay === 0 && fade.timeline[1].delay > 0);
  await wait("document.querySelector('.thinking-content').childNodes.length === 1");

  // 2. The first tool call closes reasoning and opens its rail.
  await evaluate(`window.__pushChat(${JSON.stringify('event: thinking\ndata: {"content":"收尾。"}\n\n')}); true`);
  await evaluate(`window.__pushChat(${JSON.stringify('event: tool_start\ndata: {"id":"t1","name":"file_read"}\n\n')}); true`);
  await wait("document.querySelector('.thinking-block').open === false");
  assert.equal(await evaluate("document.querySelector('.thinking-content').textContent"), '第一段思考，接下来检查窗口的布局和换行。收尾。');
  assert.equal(await evaluate("document.querySelector('.thinking-content').childElementCount"), 0);
  await wait("document.querySelector('.tool-steps') && document.querySelector('.tool-steps').dataset.autoOpen === 'true'");
  assert.equal(await evaluate("document.querySelector('.tool-steps').classList.contains('is-collapsed')"), false,
    'a running rail must be expanded');
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.tool-block')).display !== 'none'"), true,
    'the tool capsule is still hidden inside a folded rail');
  const railStyle = `(() => {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;left:-9999px;background:var(--rail-line)';
    document.body.appendChild(probe);
    const expected = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { rail: getComputedStyle(document.querySelector('.tool-steps')).borderLeftColor, expected };
  })()`;
  const defaultRail = await evaluate(railStyle);
  assert.equal(defaultRail.rail, defaultRail.expected, 'the rail takes the theme accent');
  const oldAccent = await evaluate('getAccent()');
  await evaluate("setAccent('green')");
  const greenRail = await evaluate(railStyle);
  assert.equal(greenRail.rail, greenRail.expected);
  assert.notEqual(greenRail.rail, defaultRail.rail, 'switching the accent repaints the rail');
  await evaluate(`setAccent(${JSON.stringify(oldAccent)})`);
  await evaluate(`window.__pushChat(${JSON.stringify('event: tool_complete\ndata: {"id":"t1","name":"file_read","args":{"path":"a.ts"}}\n\n')}); true`);
  await evaluate(`window.__pushChat(${JSON.stringify('event: tool_result\ndata: {"id":"t1","output":"ok","success":true,"executionStatus":"completed"}\n\n')}); true`);

  // 3. New reasoning folds the finished rail and shows itself.
  await evaluate(`window.__pushChat(${JSON.stringify('event: thinking\ndata: {"content":"第二段思考"}\n\n')}); true`);
  await wait("document.querySelectorAll('.thinking-block').length === 2 && document.querySelectorAll('.thinking-block')[1].open === true");
  assert.equal(await evaluate("document.querySelectorAll('.tool-steps')[0].classList.contains('is-collapsed')"), true,
    'reasoning must fold the rail it superseded');

  // Sample the real, zoomed layout. Start with a soft wrap, then cross the
  // height limit and add more lines while the inner viewport is catching up.
  const flow = await evaluate(String.raw`(async () => {
    const pre = document.querySelectorAll('.thinking-content')[1];
    const tick = () => new Promise(requestAnimationFrame);
    const append = content => {
      queueStreamUpdate('thinking', { content }, activeChatTurnToken);
      flushStreamUpdates(currentSessionId);
    };
    const heights = [], offsets = [];
    const bottom = () => pre.scrollHeight - pre.clientHeight;
    const sample = async (values, read) => {
      values.push(read());
      for (let i = 0; i < 120 && pre._thinkingFlow; ++i) {
        await tick();
        values.push(read());
      }
    };
    const start = pre.getBoundingClientRect().height;
    const width = pre.clientWidth;
    append('正在验证自动换行'.repeat(Math.ceil(width / 75)));
    await sample(heights, () => pre.getBoundingClientRect().height);
    const settled = pre.getBoundingClientRect().height;
    const stable = pre.clientWidth === width && !pre.style.height && !pre.scrollTop;
    append('\n填满文本框'.repeat(15));
    await sample([], () => pre.clientHeight);
    const from = pre.scrollTop;
    append('\n开始滚动');
    await tick();
    const first = pre.scrollTop;
    append('\n继续阅读'.repeat(4));
    await sample(offsets, () => pre.scrollTop);
    const target = bottom(), end = pre.scrollTop;
    append('\n更多内容'.repeat(6));
    await tick();
    pre.scrollTop = 5;
    await tick();
    const parked = pre.scrollTop;
    append('\n手动回看');
    await tick();
    const manual = !pre._thinkingFlow && pre.dataset.followLatest === 'false' && pre.scrollTop === parked && parked < 7;
    pre.scrollTop = pre.scrollHeight;
    await tick();
    document.documentElement.dataset.motion = 'reduced';
    append('\n减少动效');
    const instant = !pre._thinkingFlow && Math.abs(pre.scrollTop - bottom()) <= 1;
    document.documentElement.dataset.motion = 'full';
    return { start, heights, settled, stable, from, first, offsets, target, end, manual, instant };
  })()`);
  const detail = JSON.stringify(flow);
  assert.ok(Math.abs(flow.heights[0] - flow.start) < 1 && flow.stable, detail);
  assert.ok(flow.heights.some(h => h > flow.start + 1 && h < flow.settled - 1), detail);
  assert.ok(flow.heights.every((h, i, a) => !i || h >= a[i - 1] - 1), detail);
  assert.ok(flow.from > 0 && flow.first > flow.from && flow.first < flow.target, detail);
  assert.ok(flow.offsets.some(y => y > flow.first && y < flow.target - 1), detail);
  assert.ok(flow.offsets.every((y, i, a) => !i || y >= a[i - 1]) && Math.abs(flow.end - flow.target) <= 1, detail);
  assert.ok(flow.manual && flow.instant, detail);

  const paging = await evaluate(`(async () => {
    const pre = document.querySelectorAll('.thinking-content')[1];
    handleThinkingDelta('前'.repeat(16000) + '末尾');
    pre._pager.previous.click();
    const page = pre.textContent;
    handleThinkingDelta('新到达');
    await new Promise(requestAnimationFrame);
    return { unchanged: pre.textContent === page && pre._page === 0 && !pre._thinkingFlow,
      updated: pre._fullText.endsWith('新到达') };
  })()`);
  assert.ok(paging.unchanged && paging.updated, 'browsing a previous page pauses following but keeps incoming text');

  // Check the actual layout and opacity in both directions. Seek transitions
  // synchronously to keep this independent of the test machine's frame rate.
  const railMotion = await evaluate(`(() => {
    const rail = document.querySelector('.tool-steps');
    const row = rail.querySelector('.tool-block');
    const bar = rail.querySelector('.task-summary');
    const sample = () => [rail.offsetHeight, row.offsetHeight, Number(getComputedStyle(row).opacity)];
    function measure(action) {
      sample();
      action();
      const start = sample();
      const transitions = row.getAnimations().filter(a => a instanceof CSSTransition);
      const seek = fraction => transitions.forEach(a => {
        a.pause(); a.currentTime = a.effect.getTiming().duration * fraction;
      });
      seek(.4);
      const middle = sample();
      refreshToolGroupSummary(rail);
      const stable = row.getAnimations().includes(transitions[0]);
      transitions.forEach(a => a.finish());
      return { start, middle, end: sample(), stable, expanded: bar.ariaExpanded,
        properties: transitions.map(a => a.transitionProperty), header: row.querySelector('.tool-header').offsetHeight };
    }
    const open = measure(() => expandToolGroup(rail));
    const close = measure(() => collapseActiveToolGroups());
    const manualOpen = measure(() => bar.click());
    const manualClose = measure(() => bar.click());
    bar.click(); sample();
    for (const a of row.getAnimations()) { a.pause(); a.currentTime = 105; }
    const before = sample(); bar.click(); const reversed = sample();
    document.documentElement.dataset.motion = 'reduced';
    bar.click(); const instant = sample();
    const reduced = row.getAnimations().length;
    bar.click();
    document.documentElement.dataset.motion = 'full';
    return { open, close, manualOpen, manualClose, before, reversed, instant, reduced };
  })()`);
  for (const [name, sign] of [['open',1], ['close',-1], ['manualOpen',1], ['manualClose',-1]]) {
    const { start, middle, end, expanded, stable } = railMotion[name];
    const info = name + ': ' + JSON.stringify(railMotion[name]);
    assert.equal(expanded, String(sign > 0), info);
    assert.ok(stable, info);
    for (const i of [0, 1, 2]) assert.ok((middle[i]-start[i])*sign > 0 && (end[i]-middle[i])*sign > 0, info);
  }
  assert.ok(railMotion.before[1] > 0 && Math.abs(railMotion.reversed[1] - railMotion.before[1]) <= 1, JSON.stringify(railMotion));
  assert.equal(railMotion.reduced, 0);
  assert.equal(railMotion.instant[1], railMotion.open.end[1]);

  // 4. The next tool opens a fresh rail in its real position.
  await evaluate(`window.__pushChat(${JSON.stringify('event: tool_start\ndata: {"id":"t2","name":"grep"}\n\n')}); true`);
  await wait("document.querySelectorAll('.tool-steps').length === 2");
  await wait("document.querySelectorAll('.tool-steps')[1].dataset.autoOpen === 'true'");
  assert.equal(await evaluate("document.querySelectorAll('.thinking-block')[1].open"), false);
  assert.equal(await evaluate("document.querySelectorAll('.tool-steps')[1].classList.contains('is-collapsed')"), false);

  // 5. Answer text folds the last rail.
  await evaluate(`window.__pushChat(${JSON.stringify('event: text\ndata: {"content":"最终回答"}\n\n')}); true`);
  await wait("document.querySelectorAll('.tool-steps')[1].classList.contains('is-collapsed') === true");

  // 6. A user's explicit click wins over the automatic rule.
  await evaluate("document.querySelectorAll('.task-summary')[1].click(); true");
  assert.equal(await evaluate("document.querySelectorAll('.tool-steps')[1].classList.contains('is-collapsed')"), false);
  await evaluate(`window.__pushChat(${JSON.stringify('event: thinking\ndata: {"content":"第三段思考"}\n\n')}); true`);
  await wait("document.querySelectorAll('.thinking-block').length === 3");
  assert.equal(await evaluate("document.querySelectorAll('.tool-steps')[1].classList.contains('is-collapsed')"), false,
    'an explicitly opened rail must stay open');

  // 7. A manually folded reasoning block is not reopened by later deltas.
  await evaluate("(() => { const block = document.querySelectorAll('.thinking-block')[2]; block.open = true; block.querySelector('summary').click(); return true; })()");
  await wait("document.querySelectorAll('.thinking-block')[2].open === false");
  await evaluate(`window.__pushChat(${JSON.stringify('event: thinking\ndata: {"content":"继续思考"}\n\n')}); true`);
  await wait("document.querySelectorAll('.thinking-block')[2]._reasoning.includes('继续思考')");
  assert.equal(await evaluate("document.querySelectorAll('.thinking-block')[2].open"), false,
    'a user who collapsed live reasoning should not have it forced open');
  assert.equal(await evaluate("document.querySelectorAll('.thinking-content')[2].childElementCount"), 0);

  await evaluate(`window.__pushChat(${JSON.stringify('event: done\ndata: {"stopReason":"endTurn"}\n\n')}); true`);
  await wait("isProcessing === false");
  assert.equal(await evaluate("[...document.querySelectorAll('.tool-steps')].every(host => host.dataset.autoOpen !== 'true')"), true,
    'a finished turn leaves no rail waiting for a successor');
});
