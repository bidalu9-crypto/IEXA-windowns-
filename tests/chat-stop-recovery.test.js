const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs'), path = require('node:path');
const { functions } = require('./helpers/transcript-harness.cjs');

function fixture(fetchImpl) {
  const runtimes = new Map([['owner', { activeChatTurnToken: 4, isProcessing: true }], ['other', { activeChatTurnToken: 9, isProcessing: true }]]);
  const timers = [], cancelled = [], errors = [], calls = [];
  const sandbox = {
    currentSessionId: 'owner', visibleSessionId: 'owner', activeChatTurnToken: 4,
    API_BASE: '', Date, AbortSignal,
    runtimeForSession: id => runtimes.get(id),
    withSessionRuntime(id, callback) {
      const previous = sandbox.currentSessionId; sandbox.currentSessionId = id;
      try { return callback(); } finally { sandbox.currentSessionId = previous; }
    },
    setTimeout: callback => { timers.push(callback); return timers.length; }, clearTimeout() {},
    fetch: async (route, options) => { calls.push({ route, options }); return fetchImpl(route, options); },
    stopBtn: { disabled: false, setAttribute() {}, removeAttribute() {} },
    setStatusText(value) { sandbox.status = value; },
    protectLiveTurnDom() {}, flushStreamUpdates() {}, hideWaitingIndicator() {}, snapshotActiveSessionRuntime() {},
    addError: value => errors.push(value),
    handleCancelled(token) { cancelled.push({ sessionId: sandbox.currentSessionId, token }); runtimes.get(sandbox.currentSessionId).turnStopPending = false; },
  };
  vm.createContext(sandbox);
  vm.runInContext(functions(['recoverStoppedChatTurn', 'stopProcessing', 'requestImmediateQueueHandoff']), sandbox);
  return { sandbox, runtimes, timers, cancelled, errors, calls };
}
const response = body => ({ ok: true, json: async () => body });

test('a lost cancellation terminal frame recovers from actual non-running server state', async () => {
  const f = fixture(async route => response(route.includes('/api/cancel') ? { ok: true, settled: false } : { running: false }));
  await f.sandbox.stopProcessing();
  assert.equal(f.runtimes.get('owner').turnStopPending, true);
  assert.equal(f.cancelled.length, 0, 'an acknowledgement alone never pretends the command stopped');
  await f.timers.shift()();
  assert.deepEqual(f.cancelled, [{ sessionId: 'owner', token: 4 }]);
  assert.ok(f.calls[1].route.includes('/api/agent/state?sessionId=owner'));
});

test('an acknowledgement delayed across a session switch settles only its owning session', async () => {
  let resolve;
  const f = fixture(() => new Promise(done => { resolve = done; }));
  const stopping = f.sandbox.stopProcessing();
  f.sandbox.currentSessionId = 'other'; f.sandbox.visibleSessionId = 'other'; f.sandbox.activeChatTurnToken = 9;
  resolve(response({ ok: true, settled: true })); await stopping;
  assert.deepEqual(f.cancelled, [{ sessionId: 'owner', token: 4 }]);
  assert.equal(f.runtimes.get('other').isProcessing, true);
});

test('repeated Stop sends one cancellation and a late response cannot settle a newer turn', async () => {
  let resolve;
  const f = fixture(() => new Promise(done => { resolve = done; }));
  const first = f.sandbox.stopProcessing(); await f.sandbox.stopProcessing();
  assert.equal(f.calls.length, 1);
  f.runtimes.get('owner').activeChatTurnToken = 5;
  resolve(response({ ok: true, settled: true })); await first;
  assert.deepEqual(f.cancelled, []);
});

test('unreachable stop endpoint restores retry without claiming that execution finished', async () => {
  const f = fixture(async () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); });
  await f.sandbox.stopProcessing();
  assert.equal(f.runtimes.get('owner').turnStopPending, false);
  assert.equal(f.runtimes.get('owner').isProcessing, true);
  assert.equal(f.sandbox.stopBtn.disabled, false);
  assert.deepEqual(f.cancelled, []);
  assert.match(f.errors[0], /超时/);
});

test('a still-running executor stays busy and offers retry when its recovery deadline expires', async () => {
  const f = fixture(async route => response(route.includes('/api/cancel') ? { ok: true } : { running: true }));
  await f.sandbox.stopProcessing();
  f.runtimes.get('owner').stopRecoveryDeadline = Date.now() - 1;
  // Install a recovery attempt using the expired absolute deadline.
  f.sandbox.recoverStoppedChatTurn('owner', 4);
  await f.timers.at(-1)();
  assert.equal(f.runtimes.get('owner').isProcessing, true);
  assert.equal(f.runtimes.get('owner').turnStopPending, false);
  assert.equal(f.sandbox.stopBtn.disabled, false);
  assert.deepEqual(f.cancelled, []);
  assert.match(f.sandbox.status, /重试/);
});

test('a late status response cannot settle a replacement recovery check', async () => {
  let resolve;
  const f = fixture(route => route.includes('/api/cancel') ? response({ settled: false })
    : new Promise(done => { resolve = done; }));
  await f.sandbox.stopProcessing();
  const first = f.timers[0]();
  f.sandbox.recoverStoppedChatTurn('owner', 4);
  resolve(response({ running: false }));
  await first;
  assert.equal(f.runtimes.get('owner').turnStopPending, true);
  assert.equal(f.cancelled.length, 0);
  const second = f.timers[1]();
  resolve(response({ running: false }));
  await second;
  assert.equal(f.cancelled.length, 1);
});

test('failed immediate insert keeps its prompt and lets Stop retry', async () => {
  let attempts = 0;
  const f = fixture(async () => ++attempts === 1 ? { ok: false } : response({ settled: true }));
  const runtime = f.runtimes.get('owner');
  const queue = [{ id: 'insert', sessionId: 'owner' }];
  Object.assign(f.sandbox, {
    promptQueue: queue, suppressQueueDrain: false, followUpStatusText: () => '正在插入',
    IexaI18n: { t: key => key }, console: { warn() {} },
    snapshotActiveSessionRuntime() { runtime.promptQueue = f.sandbox.promptQueue; },
  });
  await f.sandbox.requestImmediateQueueHandoff('owner');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runtime.turnStopPending, false);
  assert.equal(f.sandbox.stopBtn.disabled, false);
  assert.deepEqual(runtime.promptQueue.map(item => item.id), ['insert']);
  await f.sandbox.stopProcessing();
  assert.equal(attempts, 2);
  assert.equal(f.cancelled.length, 1);
});

test('a failed End on an already parked token can be retried', async () => {
  const f = fixture(async () => ({ ok: false }));
  const runtime = f.runtimes.get('owner');
  Object.assign(runtime, { pausedTurn: {}, isProcessing: false, finishedChatTurnToken: 4 });
  await f.sandbox.stopProcessing({ hard: true });
  assert.equal(runtime.turnStopPending, false);
  assert.ok(runtime.pausedTurn);
  await f.sandbox.stopProcessing({ hard: true });
  assert.equal(f.calls.length, 2);
});

function mirroredFixture() {
  const f = fixture(async () => response({ settled: true }));
  const runtime = f.runtimes.get('owner');
  Object.assign(runtime, { isProcessing: false, finishedChatTurnToken: 4 });
  const s = f.sandbox;
  Object.assign(s, {
    sessionRuntimes: f.runtimes, isProcessing: false, currentTaskTimer: null, currentThinkingLevel: 'medium',
    currentAssistantMsg: null, chatMessages: {}, addMessage: () => ({ dataset: {} }),
    showWaitingIndicator() {}, normalizeThinkingLevel: value => value, handleSessionTitle() {},
    setProcessing(value) { runtime.isProcessing = s.isProcessing = value; },
    snapshotActiveSessionRuntime() { runtime.activeChatTurnToken = s.activeChatTurnToken; },
    handleCancelled(token) { if (s.markChatTurnSettled(token)) s.setProcessing(false); },
    handleSSEEvent(frame, token) { if (frame.startsWith('event: cancelled')) s.handleCancelled(token); },
  });
  vm.runInContext(functions(['beginChatTurn', 'beginMirroredTurn', 'applyMirroredStreamEvent', 'markChatTurnSettled']), s);
  return { ...f, runtime, emit: event => s.applyMirroredStreamEvent({ sessionId: 'owner', event, data: {} }) };
}

test('a mirrored turn after local completion accepts Stop and ignores late terminal and title frames', async () => {
  const { sandbox, runtime, emit } = mirroredFixture();
  emit('turn_started');
  emit('text_delta');
  await sandbox.stopProcessing();
  assert.equal(runtime.turnStopPending, false);
  assert.equal(runtime.isProcessing, false);
  assert.equal(runtime.finishedChatTurnToken, 5);
  emit('cancelled');
  emit('session_title');
  assert.equal(runtime.isProcessing, false);
  assert.equal(runtime.activeChatTurnToken, 5);
  emit('text_delta'); // reconnect without turn_started
  assert.equal(runtime.activeChatTurnToken, 6);
  emit('cancelled');
  assert.equal(runtime.isProcessing, false);
});

test('a rendering failure cannot leave a confirmed cancellation stuck on Stop', async () => {
  const { sandbox: s, runtime, emit, calls } = mirroredFixture();
  let drains = 0, warnings = 0;
  Object.assign(s, {
    window: {}, document: { createElement: () => ({}) }, visibleChatMessages: { scrollTop: 0 },
    chatMessages: { appendChild() {} }, shouldFollowLatestMessage: () => true, scrollToBottom() {},
    hidePausedBanner() {}, clearSteerNotes() {}, finishActiveThinkingBlock() {}, finishTaskSummary() {},
    uiIcon: () => '', suppressQueueDrain: false, scheduleQueueDrain() { drains++; },
    flushStreamUpdates() { throw new Error('bad delta'); },
    finalizeAssistantMessage() { throw new Error('bad card'); },
    console: { warn() { warnings++; } },
  });
  vm.runInContext(functions(['handleCancelled']), s);
  emit('turn_started');
  await s.stopProcessing();
  assert.equal(calls.length, 1);
  assert.equal(warnings, 2);
  assert.equal(runtime.isProcessing, false);
  assert.equal(runtime.turnStopPending, false);
  assert.equal(s.stopBtn.disabled, false);
  assert.equal(drains, 1);
});

test('Stop during upload aborts the local work before a chat request can be sent', async () => {
  const { sandbox: s, runtime, calls } = mirroredFixture();
  let uploadStarted;
  const started = new Promise(resolve => { uploadStarted = resolve; });
  Object.assign(s, {
    AbortController, requireSessionModel: () => true, sessionsCache: [], window: {},
    document: { querySelectorAll: () => [] }, MAX_ATTACH_BYTES: 1, UPLOAD_CHUNK_BYTES: 2,
    fetch(route, { signal }) {
      calls.push(route);
      if (route.endsWith('/init')) return Promise.resolve(response({ uploadId: 'fixture' }));
      uploadStarted(signal);
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    },
  });
  vm.runInContext(functions(['runChatTurn', 'prepareAttachmentsForChat', 'uploadLargeAttachment']), s);
  const turn = s.runChatTurn('hello', 'hello', [{ file: new Blob(['abc']) }]);
  const signal = await started;
  await s.stopProcessing();
  assert.equal(signal.aborted, true);
  await turn;
  assert.equal(runtime.isProcessing, false);
  assert.equal(runtime.turnStopPending, false);
  assert.deepEqual(calls, ['/api/uploads/init', '/api/uploads/chunk?uploadId=fixture&offset=0']);
});

test('Stop drops late progress but still accepts cancelled tool states before the terminal turn event', () => {
  const runtime = { turnStopPending: true }, events = [];
  const sandbox = {
    currentSessionId: 'owner', activeChatTurnToken: 4, runtimeForSession: () => runtime,
    window: { IexaPermissionDialog: { closeForTool() {} }, IexaToolLifecycleView: { apply: (_block, data) => events.push(data.status) } },
    currentToolBlocks: { tool: { block: {} } }, setToolStepStatus() {}, handleToolResult: () => events.push('result'),
    handleDone: () => events.push('done'), document: { visibilityState: 'visible' },
  };
  vm.createContext(sandbox); vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/renderer/services/StreamPipeline.js'), 'utf8'), sandbox);
  const emit = (event, data) => sandbox.handleSSEEvent('event: ' + event + '\ndata: ' + JSON.stringify(data), 4);
  emit('text', { content: 'late text' });
  emit('tool_state', { id: 'tool', status: 'running' });
  emit('tool_state', { id: 'tool', status: 'cancelled' });
  emit('tool_result', { id: 'tool', executionStatus: 'cancelled', success: false });
  emit('done', {});
  assert.deepEqual(events, ['cancelled', 'result', 'done']);
  runtime.finishedChatTurnToken = 4; emit('tool_state', { id: 'tool', status: 'running' }); emit('done', {});
  assert.deepEqual(events, ['cancelled', 'result', 'done'], 'finished turns cannot recreate a spinner or run terminal cleanup twice');
});
