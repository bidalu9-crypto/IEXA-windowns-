'use strict';
// Exercise actual /api/chat, checkpoints, EventSource, and browser reloads.
// Only the model loop is replaced, so a slow tool can be held at a known point.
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

test('reload attaches to a quiet running tool, retains its plan and consumes the original stream once', { skip: !browser, timeout: 60000 }, async t => {
  const dir = make('iexa-live-reload-');
  process.env.IEXA_WORKSPACE = path.join(dir, 'workspace');
  const { AgentRuntime } = require('../dist/main/runtime/AgentRuntime');
  const backend = require('../dist/main/server');
  const server = await backend.startServer(0, false);
  const base = `http://127.0.0.1:${server.address().port}`;
  const creds = backend.getServerCredentials(server);
  const page = await launchPage({ isolated: true });
  let cb, release, calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  t.mock.method(AgentRuntime.prototype, 'run', async ({ callbacks }) => {
    calls++;
    cb = callbacks;
    cb.onTextDelta('已开始。', '已开始。');
    cb.onToolCallStart('plan', 'todo_write');
    const todos = [{ content: '等待工具完成', status: 'in_progress' }];
    cb.onToolCallComplete('plan', 'todo_write', { todos });
    cb.onToolResult('plan', { success: true, output: 'ready', durationMs: 120, todos });
    cb.onToolCallStart('read', 'file_read');
    cb.onToolCallComplete('read', 'file_read', { path: 'notes.txt' });
    cb.onToolState({ version: 1, id: 'read', name: 'file_read', status: 'running', runId: 'r', sequence: 1, timestamp: Date.now(), startedAt: Date.now() });
    await gate;
    cb.onDone('endTurn');
  });
  t.after(async () => {
    release();
    await page.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    remove(dir);
  });
  const { send } = client(page.socket);
  const api = async (route, body, method = 'POST') => {
    const r = await fetch(base + route, { headers: { Authorization: `Bearer ${creds.token}`, 'Content-Type': 'application/json' },
      ...(body ? { method, body: JSON.stringify(body) } : {}) });
    assert.ok(r.ok, route + ' ' + r.status);
    return r.json();
  };
  const read = async expression => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails || r.error) throw Error(JSON.stringify(r.result?.exceptionDetails || r.error));
    return r.result.result.value;
  };
  const wait = async (expression) => {
    for (let i = 0; i < 120; i++) {
      if (await read(expression)) return;
      await pause(60);
    }
    throw Error(`Timeout: ${expression}; ` + await read(`JSON.stringify({sid:currentSessionId, busy:isProcessing, text:chatMessages.innerText.slice(-300), paused:!pausedBanner.hidden})`));
  };
  await api('/api/profiles', { id: 'reload-fixture', provider: 'custom', model: 'fixture', apiKey: 'fixture', baseURL: 'http://127.0.0.1:9/v1', contextWindow: 128000, maxOutputTokens: 512 });
  // Persist the preference before navigation; a fast reload can precede
  // the appearance pane's debounced save.
  await api('/api/appearance', { collapseConsecutiveTools: true, motion: 'full' }, 'PUT');
  const { session: other } = await api('/api/sessions', { profileId: 'reload-fixture' });
  const { session } = await api('/api/sessions', { profileId: 'reload-fixture' });
  await api('/api/sessions/' + session.id, { title: '执行中刷新验证' }, 'PUT');
  const sid = JSON.stringify(session.id);
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__boot = Math.random(); window.__bannerShown = false;
    new MutationObserver(records => {
      // Reassigning hidden=true can emit a redundant attribute mutation.
      if (records.some(r => r.target.id === 'pausedBanner' && (!r.target.hidden || r.oldValue === null))) window.__bannerShown = true;
    }).observe(document,{attributes:true,attributeFilter:['hidden'],attributeOldValue:true,subtree:true});` });
  const ready = `typeof currentSessionId !== 'undefined' && currentSessionId===${sid} && sessionRuntimes.get(currentSessionId)?.historyReady && conversationEventSource?.readyState===1`;
  const reload = async () => {
    const boot = await read('window.__boot');
    await send('Page.reload', { ignoreCache: true });
    await wait(`window.__boot && window.__boot!==${boot} && ${ready}`);
    const state = await read(`({paused:!pausedBanner.hidden, flash:__bannerShown, busy:isProcessing, disabled:chatInput.disabled, stop:getComputedStyle(stopBtn).display, messages:chatMessages.querySelectorAll('.message.assistant').length, parked:chatMessages.querySelectorAll('[data-parked-turn]').length})`);
    assert.deepEqual(state, { paused:false, flash:false, busy:true, disabled:false, stop:'flex', messages:1, parked:0 });
  };
  await send('Page.navigate', { url: `${base}/#login=${creds.loginCode}` });
  await wait(ready);
  await read(`chatInput.value='执行刷新用例';void sendMessage();true`);
  await wait(`isProcessing && currentToolBlocks.read?.block.dataset.status==='running' && !planDock.hidden`);
  const turn = await read('currentAssistantMsg.dataset.transcriptTurnId');
  const stored = path.join(process.env.IEXA_WORKSPACE, '.iexa-sessions', session.id + '.json');
  for (let i=0; i<100 && !fs.readFileSync(stored,'utf8').includes('"running"'); i++) await pause(30);
  assert.equal((await api('/api/agent/state?sessionId=' + session.id)).running, true);
  // Another tab can change the server's active conversation while this one
  // is still watching a live turn. A reload must restore this tab's view.
  await read('sessionActivationQueue');
  await api('/api/sessions/' + other.id + '/activate', {});
  assert.equal((await api('/api/sessions')).activeSessionId, other.id);
  await reload();
  assert.equal(await read('currentAssistantMsg.dataset.transcriptTurnId'), turn);
  assert.equal(await read(`currentToolBlocks.read?.block.dataset.status`), 'running');
  const progress = await read(`({ visible: !planDock.hidden, current: planDock.querySelector('.dock-current')?.textContent,
    timer: !!currentAssistantMsg.querySelector('.message-usage-duration.is-running') })`);
  assert.deepEqual(progress, { visible: true, current: '等待工具完成', timer: true });
  assert.ok(await read(`currentToolBlocks.read.block.closest('.tool-steps').dataset.autoOpen==='true'`));
  // Hold the history response after the server has taken its snapshot. Frames
  // produced during that gap still have to reach the very same restored row.
  await read(`currentTaskSummary.click(); true`);
  await wait(`currentTaskSummary.ariaExpanded === 'false'`);
  const hold = await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    const nativeRead = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const r = await nativeRead(...args);
      if (String(args[0]) === '/api/sessions/' + ${sid} && !window.releaseHistory) {
        await new Promise(resolve => { window.releaseHistory = resolve; });
      }
      return r;
    };` });
  await send('Page.reload', { ignoreCache: true });
  await wait('typeof window.releaseHistory === "function"');
  cb.onToolResult('read', { success: true, output:'EXACT_RESULT', durationMs: 250 });
  await read('window.releaseHistory(); true');
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: hold.result.identifier });
  await wait(ready);
  await wait(`currentToolBlocks.read?.block.dataset.status==='done' && currentToolBlocks.read.block.textContent.includes('EXACT_RESULT')`);
  assert.equal(await read('currentTaskSummary.ariaExpanded'), 'false', 'a manual fold survives reload');
  assert.equal(await read('__bannerShown'), false);
  await read(`currentTaskSummary.click(); currentToolBlocks.read.block.querySelector('.tool-header').click(); true`);
  cb.onThinkingDelta('第一段');
  await wait(`currentAssistantMsg.querySelector('.thinking-block')?._reasoning==='第一段'`);
  await reload();
  assert.equal(await read('currentTaskSummary.ariaExpanded'), 'true', 'a manual expansion survives reload');
  assert.ok(await read(`currentToolBlocks.read.block.classList.contains('is-expanded') && currentToolBlocks.read.block.dataset.activeToolTab === 'output'`));
  cb.onThinkingDelta('和第二段');
  await wait(`currentAssistantMsg.querySelector('.thinking-block')?._reasoning==='第一段和第二段'`);
  // A long response exercises restoring an actual reading position, not just
  // the bottom of a short transcript. Also check that a new delta follows it.
  const paragraphs = '\n\n' + '这是一段正在输出的回复。\n\n'.repeat(36);
  const prefix = '已开始。接上。' + paragraphs;
  cb.onTextDelta('接上。' + paragraphs, prefix);
  await wait(`currentAssistantMsg?._assistantText.length===${prefix.length} && chatMessages.scrollHeight > chatMessages.clientHeight + 480`);
  const savedTop = await read(`(() => { stopFollowingLatestMessage(); chatMessages.scrollTop=170; return chatMessages.scrollTop; })()`);
  assert.ok(savedTop > 150);
  await reload();
  await pause(500);
  assert.ok(Math.abs(await read('chatMessages.scrollTop') - savedTop) <= 2, 'keep the reader above the bottom');
  const second = JSON.stringify(other.id);
  await read(`switchSession(${second})`);
  await wait(`currentSessionId === ${second} && !isProcessing && !!chatMessages.querySelector('.welcome')`);
  cb.onToolCallStart('verify', 'file_read');
  cb.onToolCallComplete('verify', 'file_read', { path: 'verify.txt' });
  cb.onToolResult('verify', { success: true, output: 'CHECKED', durationMs: 10 });
  cb.onTextDelta('未完成的临时文字', prefix + '未完成的临时文字');
  cb.onTextDelta('', prefix);
  cb.onRetry(1, 0, 'retry fixture');
  cb.onTextDelta('完成。', prefix + '完成。');
  release();
  await wait(`!sessionRuntimes.get(${sid})?.isProcessing && !isProcessing`);
  assert.ok(await read(`currentSessionId === ${second} && !chatMessages.textContent.includes('接上。') && pausedBanner.hidden && stopBtn.style.display === 'none'`));
  await read(`switchSession(${sid})`);
  await wait(`!isProcessing && planDock.hidden && !currentAssistantMsg`);
  const after = await read(`({ text:chatMessages.querySelector('.message.assistant')._assistantText, users:chatMessages.querySelectorAll('.message.user').length, replies:chatMessages.querySelectorAll('.message.assistant').length, tools:chatMessages.querySelectorAll('.tool-block').length, flash:__bannerShown })`);
  assert.deepEqual(after, { text:prefix + '完成。', users:1, replies:1, tools:3, flash:false });
  assert.equal(calls, 1);
  const saved = await api('/api/sessions/' + session.id);
  assert.equal(saved.messages.length, 2);
  assert.equal(saved.messages[1].transcript.turnId, turn);
  assert.equal(saved.messages[1].transcript.status, 'completed');
  assert.equal(saved.messages[1].transcript.valid, true);

  const readOrder = `Array.from(chatMessages.querySelector('.message.assistant').children).flatMap(node => {
    if (node.matches('.message-content')) return [['text', node._markdownSource]];
    if (node.matches('.thinking-block')) return [['thinking', node._reasoning]];
    if (node.matches('.tool-steps')) return [['tools', Array.from(node.querySelectorAll('.tool-block'), row => row.dataset.toolId)]];
    return [];
  })`;
  const order = [['text', '已开始。'], ['tools', ['plan', 'read']],
    ['thinking', '第一段和第二段'], ['text', '接上。' + paragraphs], ['tools', ['verify']], ['text', '完成。']];
  assert.deepEqual(await read(readOrder), order, 'the live turn keeps its paragraphs after retry');

  // Exercise both the new record and the old flag from otherwise intact v1 records.
  for (const legacy of [false, true]) {
    let hook;
    if (legacy) {
      const response = JSON.stringify(saved);
      hook = await send('Page.addScriptToEvaluateOnNewDocument', { source: `
        const originalFetch = window.fetch.bind(window);
        window.fetch = (...args) => {
          if (String(args[0]) !== '/api/sessions/' + ${sid}) return originalFetch(...args);
          const history = ${response};
          Object.assign(history.messages.at(-1).transcript, { valid: false, invalidReason: 'text_replaced' });
          return Promise.resolve(new Response(JSON.stringify(history), { headers: {'Content-Type':'application/json'} }));
        };` });
    }
    const boot = await read('window.__boot');
    await send('Page.reload', { ignoreCache: true });
    await wait(`window.__boot && window.__boot!==${boot} && ${ready} && !isProcessing`);
    const visibility = `Array.from(chatMessages.querySelectorAll('.message.assistant > .message-content')).filter(node => getComputedStyle(node).display !== 'none').map(node => node._markdownSource)`;
    assert.equal(await read(`chatMessages.querySelector('.message.assistant').dataset.transcriptState`), 'ordered');
    assert.deepEqual(await read(visibility), ['完成。']);
    await read(`chatMessages.querySelector('.turn-summary').click(); true`);
    await wait(`(${visibility}).length===3`);
    assert.deepEqual(await read(readOrder), order);
    assert.equal(await read(`chatMessages.querySelector('[data-tool-id="verify"] .tool-result').textContent`), 'CHECKED');
    if (hook) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: hook.result.identifier });
  }
  assert.equal(calls, 1);
});
