'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const renderer = path.join(__dirname, '../src/renderer/services');
const profiles = [
  { id: 'agent', name: 'Agent Model', provider: 'custom', model: 'agent-model' },
  { id: 'natural', name: 'Natural Model', provider: 'custom', model: 'natural-model' },
  { id: 'global', name: 'Global Default', provider: 'custom', model: 'global-model' },
];
const copy = value => JSON.parse(JSON.stringify(value));
const bound = (id, profileId = 'agent', extra = {}) => ({
  id, title: id, messageCount: 0, created: 1,
  modelBinding: { profileId, model: `${profileId}-model` }, ...extra,
});

// Only transcript/sidebar rendering and the history navigation shell are replaced.
// Creation, deletion, metadata loading/sync, mode navigation and model selection
// execute the complete production classic scripts against an in-memory API.
function fixture(t, initial, activeId = initial[0]?.id || '') {
  const dom = new JSDOM(`<body>
    <button id="modelSelector"></button><span id="modelSelectorLabel"></span>
    <div id="modelSelectorMenu"><div id="modelSelectorList"></div></div>
    <span id="modelBarHint"></span><div id="sessionsList"></div>
    <button id="newSessionBtn"></button><textarea id="chatInput"></textarea>
    <div id="view-chat"><div class="chat-container"><div id="chatMessages"></div></div></div>
  </body>`, { url: 'http://localhost', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window;
  const errors = [];
  w.console.error = (...args) => errors.push(args.map(String).join(' '));
  w.console.debug = (...args) => errors.push(args.map(String).join(' '));
  w.eval(`
    var API_BASE='', currentSessionId='', visibleSessionId='', sessionsCache=[];
    var isProcessing=false, currentThinkingLevel='off';
    var currentContextCompactionLimit=1000000, DEFAULT_CONTEXT_COMPACTION_LIMIT=1000000;
    var sessionRuntimes=new Map(), sessionSyncSnapshot=new Map();
    var sessionSyncInFlight=false, queuedSessionSync=false, queuedSessionSyncSessionId='';
    var pendingCurrentSessionSync=false, sessionViewEpoch=0, sessionCreateRequest=0;
    var activatedSessionId='', sessionActivationQueue=Promise.resolve();
    var conversationEventQueue=Promise.resolve(), pendingStreamUpdates=new Map();
    var chatInput=document.getElementById('chatInput');
    var chatMessages=document.getElementById('chatMessages'), visibleChatMessages=chatMessages;
    var IexaI18n={t:key=>key==='model.choose'?'请选择模型':key};
    function escapeHtml(value){return String(value)}
    function addError(message){throw Error(message)}
    function snapshotActiveSessionRuntime(){}
    function mountSessionRuntime(){}
    function syncSubAgentView(){}
    function setProcessing(value){isProcessing=value}
    function countRenderedMessages(){return 0}
    function scrollHistoryToLatest(){}
    async function refreshCurrentSessionHistory(){}
  `);
  for (const file of ['SessionList.js', 'ModelProfiles.js', 'NaturalChatUI.js']) {
    w.eval(fs.readFileSync(path.join(renderer, file), 'utf8'));
  }
  const productionSwitchSession = w.switchSession;
  w.eval(`
    renderSessionList=()=>{};
    clearChat=()=>{chatMessages.replaceChildren()};
    showWelcome=()=>{};
    applyThinkingLevelUI=()=>{};
    applyContextCompactionUI=()=>{};
    markRead=async()=>{};
    switchSession=async function(id){
      ++sessionViewEpoch;
      currentSessionId=visibleSessionId=id;
      await refreshModelSelector();
    };
    // The real view is installed at app startup, which this fixture skips.
    window.IexaSessionView = { detachVisible: () => { visibleSessionId = ''; } };
    window.IexaDialogs={confirm:async()=>true};
  `);
  w.sessionsCache = copy(initial);
  w.currentSessionId = w.visibleSessionId = activeId;
  let sessions = copy(initial);
  let nextId = 0;
  let heldList;
  let heldPost;
  const calls = [];
  const response = data => ({ ok: true, status: 200, json: async () => copy(data) });
  w.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ url, method, body });
    if (url === '/api/profiles') return response({ profiles, activeProfileId: 'global' });
    if (url === '/api/categories') return response({ categories: [] });
    if (url === '/api/sessions' && method === 'GET') {
      const snapshot = { sessions: copy(sessions), activeSessionId: activeId };
      if (heldList && !heldList.started) {
        heldList.started = true;
        heldList.snapshot = snapshot;
        const gate = heldList;
        return new Promise(resolve => { gate.resolve = () => resolve(response(snapshot)); });
      }
      return response(snapshot);
    }
    if (url === '/api/sessions' && method === 'POST') {
      if (heldPost && !heldPost.started) {
        heldPost.started = true;
        await new Promise(resolve => { heldPost.resolve = resolve; });
      }
      const session = body?.natural
        ? bound(`natural-${++nextId}`, 'natural', { natural: true })
        : { id: `new-${++nextId}`, title: 'New chat', messageCount: 0, modelSelectionRequired: true };
      sessions.unshift(session);
      return response({ session });
    }
    const activateMatch = url.match(/^\/api\/sessions\/([^/]+)\/activate$/);
    if (activateMatch && method === 'POST') return response({ ok: true });
    const readMatch = url.match(/^\/api\/sessions\/([^/]+)\/read$/);
    if (readMatch && method === 'POST') return response({ ok: true });
    const modelMatch = url.match(/^\/api\/sessions\/([^/]+)\/model$/);
    if (modelMatch && method === 'PUT') {
      const session = sessions.find(item => item.id === modelMatch[1]);
      assert.ok(session, 'selection targets an existing session');
      session.modelSelectionRequired = false;
      session.modelBinding = { profileId: body.profileId, model: `${body.profileId}-model` };
      return response({ session });
    }
    const sessionMatch = url.match(/^\/api\/sessions\/([^/]+)$/);
    if (sessionMatch && method === 'DELETE') {
      sessions = sessions.filter(item => item.id !== sessionMatch[1]);
      return response({ ok: true });
    }
    throw Error(`Unexpected API request: ${method} ${url}`);
  };
  return {
    w, calls, errors,
    label: () => w.document.getElementById('modelSelectorLabel').textContent,
    cached: id => w.sessionsCache.find(item => item.id === id),
    selectedOptions: () => [...w.document.querySelectorAll('.model-selector-option.is-active')].map(node => node.dataset.id),
    useRealCachedSwitch() {
      w.switchSession = productionSwitchSession;
      w.eval(`
        var mountedSessionIds=[];
        runtimeForSession=id=>sessionRuntimes.get(id);
        mountSessionRuntime=id=>{mountedSessionIds.push(id)};
        syncActiveSessionUI=()=>{};
        refreshGoalBanner=async()=>{};
      `);
      for (const session of w.sessionsCache) {
        w.sessionRuntimes.set(session.id, {
          fragment: w.document.createDocumentFragment(), historyReady: true,
          isProcessing: false, promptQueue: [],
        });
      }
      assert.equal(w.switchSession, productionSwitchSession);
    },
    holdNextPost() {
      assert.ok(!heldPost, 'one delayed creation per fixture');
      heldPost = { started: false };
      return {
        get started() { return heldPost.started; },
        release() { assert.equal(heldPost.started, true); heldPost.resolve(); },
      };
    },
    holdNextList() {
      assert.ok(!heldList || heldList.started, 'previous delayed list has already started');
      const gate = { started: false };
      heldList = gate;
      return {
        get started() { return gate.started; },
        release() { assert.equal(gate.started, true); gate.resolve(); },
      };
    },
  };
}

async function assertClean(f) {
  // Flush background selector refreshes started by production create/delete paths.
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.errors, [], 'production paths complete without swallowed exceptions');
}

test('the ChatGPT background follows the bound model even on shared gateways', async t => {
  const { w } = fixture(t, [bound('chat'), bound('other', 'natural'), bound('blank', 'agent', { modelSelectionRequired: true })]);
  const chat = w.document.querySelector('.chat-container');
  const shown = () => chat.classList.contains('has-chatgpt-background');
  const paint = model => w.paintModelSelector({ activeProfileId: 'agent', profiles: [
    { id: 'agent', provider: 'custom', model },
    { id: 'natural', name: 'ChatGPT', provider: 'openai', model: 'deepseek-chat' },
  ] });
  for (const model of ['GPT-4o', 'openai/gpt-5.1', 'gpt-6.3-astra', 'chatgpt-4o-latest', 'o1', 'o3-mini', 'openai/o4-mini']) {
    paint(model);
    assert.equal(shown(), true, model);
  }
  for (const model of ['qwen3', 'gpt-image-1', 'notgpt-4', 'claude-sonnet-4', '']) {
    paint(model);
    assert.equal(shown(), false, model);
  }
  // A stream can still be updating a different currentSessionId in the background.
  for (const id of ['chat', 'other', 'chat', 'blank', 'chat']) {
    w.visibleSessionId = id;
    paint('gpt-5');
    assert.equal(shown(), id === 'chat', id);
  }
  w.paintModelSelector({ profiles: [] });
  assert.equal(shown(), false);
});

test('real cached switchSession repairs cross-mode navigation and paints the visible binding', async t => {
  const f = fixture(t, [bound('agent-current'), bound('natural-cached', 'natural', { natural: true })]);
  f.useRealCachedSwitch();
  await f.w.refreshModelSelector();
  const beforeNatural = f.w.sessionViewEpoch;
  await f.w.switchSession('natural-cached');
  await assertClean(f);
  assert.equal(f.w.IexaNaturalChat.currentChatMode(), 'natural');
  assert.equal(f.w.document.body.dataset.chatMode, 'natural');
  assert.equal(f.w.visibleSessionId, 'natural-cached');
  assert.equal(f.w.currentSessionId, 'natural-cached');
  assert.equal(f.label(), 'Natural Model');
  assert.ok(f.w.sessionViewEpoch > beforeNatural);
  assert.equal(f.w.document.getElementById('newSessionBtn').disabled, true);
  await f.w.switchSession('agent-current');
  await assertClean(f);
  assert.equal(f.w.IexaNaturalChat.currentChatMode(), 'standard');
  assert.equal(f.w.visibleSessionId, 'agent-current');
  assert.equal(f.label(), 'Agent Model');
  assert.equal(f.w.document.getElementById('newSessionBtn').disabled, false);
  assert.deepEqual(Array.from(f.w.mountedSessionIds), ['natural-cached', 'agent-current']);
  assert.equal(f.calls.filter(call => /\/activate$/.test(call.url)).length, 2);
  assert.equal(f.calls.filter(call => call.method === 'GET' && /^\/api\/sessions\/[^/]+$/.test(call.url)).length, 0,
    'cached switches keep history mounted rather than fetching transcripts');
});

test('real cached switchSession corrects mode even when the target is already visible', async t => {
  const f = fixture(t, [bound('natural-visible', 'natural', { natural: true })]);
  f.useRealCachedSwitch();
  assert.equal(f.w.IexaNaturalChat.currentChatMode(), 'standard');
  await f.w.switchSession('natural-visible');
  await assertClean(f);
  assert.equal(f.w.IexaNaturalChat.currentChatMode(), 'natural');
  assert.equal(f.w.visibleSessionId, 'natural-visible');
  assert.equal(f.w.document.body.dataset.chatMode, 'natural');
});

test('detached visible view does not borrow the current-session or global model', async t => {
  const f = fixture(t, [bound('agent-current')]);
  await f.w.refreshModelSelector();
  assert.equal(f.label(), 'Agent Model');
  f.w.visibleSessionId = '';
  await f.w.refreshModelSelector();
  assert.equal(f.w.currentSessionId, 'agent-current');
  assert.equal(f.label(), '请选择模型');
  assert.equal(f.w.activeSessionProfile(), null);
  assert.deepEqual(f.selectedOptions(), []);
  await assertClean(f);
});

test('real createSession leaves the new Agent conversation explicitly unselected', async t => {
  const f = fixture(t, [bound('agent-a')]);
  await f.w.refreshModelSelector();
  assert.equal(f.label(), 'Agent Model');
  await f.w.createSession();
  assert.equal(f.w.currentSessionId, 'new-1');
  assert.equal(f.w.visibleSessionId, 'new-1');
  assert.equal(f.cached('new-1').modelSelectionRequired, true);
  assert.equal(f.cached('new-1').modelBinding, undefined);
  assert.equal(f.label(), '请选择模型');
  assert.equal(f.w.activeSessionProfile(), null);
  assert.deepEqual(f.selectedOptions(), []);
  assert.deepEqual(f.calls.find(call => call.method === 'POST').body, {});
  await assertClean(f);
});

test('real deleteSession skips a leading natural conversation and archived Agents', async t => {
  const f = fixture(t, [
    bound('natural-first', 'natural', { natural: true }),
    bound('archived-agent', 'global', { archived: true }),
    bound('agent-current'), bound('agent-next'),
  ], 'agent-current');
  await f.w.deleteSession('agent-current');
  assert.equal(f.cached('agent-current'), undefined);
  assert.equal(f.w.currentSessionId, 'agent-next');
  assert.equal(f.w.IexaNaturalChat.currentChatMode(), 'standard');
  assert.equal(f.label(), 'Agent Model');
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 0);
  await assertClean(f);
});

test('real deleteSession creates an unselected Agent when only natural chat remains', async t => {
  const f = fixture(t, [bound('natural-only', 'natural', { natural: true }), bound('agent-current')], 'agent-current');
  await f.w.deleteSession('agent-current');
  assert.equal(f.w.currentSessionId, 'new-1');
  assert.equal(f.cached('new-1').natural === true, false);
  assert.equal(f.cached('new-1').modelSelectionRequired, true);
  assert.ok(f.cached('natural-only'));
  assert.equal(f.label(), '请选择模型');
  assert.equal(f.w.IexaNaturalChat.currentChatMode(), 'standard');
  await assertClean(f);
});

test('stale sync missing the new id cannot roll back navigation while create awaits its own list', async t => {
  const f = fixture(t, [bound('agent-current')]);
  const oldList = f.holdNextList();
  const staleSync = f.w.syncConversationMetadata();
  assert.equal(oldList.started, true);
  const internalList = f.holdNextList();
  const creation = f.w.createSession();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(internalList.started, true, 'real create reaches its allowed internal refresh');
  assert.equal(f.w.currentSessionId, 'new-1');
  const epoch = f.w.sessionViewEpoch;
  oldList.release();
  await staleSync;
  assert.equal(f.w.currentSessionId, 'new-1', 'old snapshot missing new-1 must not trigger deletion fallback');
  assert.equal(f.w.visibleSessionId, 'new-1');
  assert.equal(f.w.sessionViewEpoch, epoch, 'stale fallback must not invalidate creation navigation');
  assert.ok(f.cached('new-1'));
  internalList.release();
  await creation;
  assert.equal(f.w.currentSessionId, 'new-1');
  assert.equal(f.label(), '请选择模型');
  await assertClean(f);
});

test('delete-to-create keeps its epoch while stale metadata arrives during the fallback POST', async t => {
  const f = fixture(t, [bound('natural-only', 'natural', { natural: true }), bound('agent-current')], 'agent-current');
  const list = f.holdNextList();
  const pending = f.w.syncConversationMetadata();
  const post = f.holdNextPost();
  const deletion = f.w.deleteSession('agent-current');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(post.started, true, 'real deletion reaches real standard-session creation');
  const epoch = f.w.sessionViewEpoch;
  list.release();
  await pending;
  assert.equal(f.w.sessionViewEpoch, epoch, 'stale list cannot change the nested creation epoch');
  assert.equal(f.cached('agent-current'), undefined, 'deleted Agent stays deleted');
  await f.w.syncConversationMetadata();
  assert.equal(f.w.sessionViewEpoch, epoch);
  post.release();
  await deletion;
  assert.equal(f.w.currentSessionId, 'new-1');
  assert.equal(f.w.visibleSessionId, 'new-1');
  assert.equal(f.label(), '请选择模型');
  assert.equal(f.w.IexaNaturalChat.currentChatMode(), 'standard');
  assert.equal(f.calls.filter(call => call.url === '/api/sessions' && call.method === 'POST').length, 1);
  await assertClean(f);
});

test('first natural-mode entry creates its own binding and restores the Agent binding', async t => {
  const f = fixture(t, [bound('agent-current')]);
  await f.w.refreshModelSelector();
  await f.w.IexaNaturalChat.applyMode('natural');
  assert.equal(f.w.currentSessionId, 'natural-1');
  assert.equal(f.label(), 'Natural Model');
  assert.equal(f.w.activeSessionProfile().id, 'natural');
  assert.equal(f.cached('agent-current').modelBinding.profileId, 'agent');
  assert.deepEqual(f.calls.find(call => call.method === 'POST').body, { natural: true });
  await f.w.IexaNaturalChat.applyMode('standard');
  assert.equal(f.w.currentSessionId, 'agent-current');
  assert.equal(f.label(), 'Agent Model');
  await f.w.IexaNaturalChat.applyMode('natural');
  assert.equal(f.label(), 'Natural Model');
  assert.equal(f.calls.filter(call => call.url === '/api/sessions' && call.method === 'POST').length, 1);
  await assertClean(f);
});

test('legacy sessions without binding display a choice rather than the global default', async t => {
  const f = fixture(t, [{ id: 'legacy', title: 'Legacy', messageCount: 4 }]);
  await f.w.refreshModelSelector();
  assert.equal(f.label(), '请选择模型');
  assert.equal(f.w.activeSessionProfile(), null);
  assert.deepEqual(f.selectedOptions(), []);
  await assertClean(f);
});

for (const loader of ['syncConversationMetadata', 'loadSessionList']) {
  test(`${loader} during a pending POST leaves navigation epoch and creation intact`, async t => {
    const f = fixture(t, [bound('agent-current')]);
    const post = f.holdNextPost();
    const creation = f.w.createSession();
    assert.equal(post.started, true);
    const epoch = f.w.sessionViewEpoch;
    const listReads = () => f.calls.filter(call => call.url === '/api/sessions' && call.method === 'GET').length;
    const before = listReads();
    await f.w[loader]();
    assert.equal(listReads(), before, 'background loader waits while POST has not committed');
    assert.equal(f.w.currentSessionId, 'agent-current');
    assert.equal(f.w.sessionViewEpoch, epoch, 'poll must not invalidate the create epoch');
    post.release();
    await creation;
    assert.equal(f.w.currentSessionId, 'new-1');
    assert.equal(f.label(), '请选择模型');
    assert.ok(listReads() > before, 'creation itself still performs the allowed list refresh');
    await assertClean(f);
  });

  test(`preexisting ${loader} response arriving during POST cannot change its navigation epoch`, async t => {
    const f = fixture(t, [bound('agent-current')]);
    const list = f.holdNextList();
    const pending = f.w[loader]();
    const post = f.holdNextPost();
    const creation = f.w.createSession();
    assert.equal(post.started, true);
    const epoch = f.w.sessionViewEpoch;
    list.release();
    await pending;
    assert.equal(f.w.sessionViewEpoch, epoch);
    assert.equal(f.w.currentSessionId, 'agent-current');
    post.release();
    await creation;
    assert.equal(f.w.currentSessionId, 'new-1');
    assert.equal(f.cached('new-1').modelSelectionRequired, true);
    assert.equal(f.label(), '请选择模型');
    await assertClean(f);
  });

  test(`late ${loader} response preserves a conversation created after its request`, async t => {
    const f = fixture(t, [bound('agent-current')]);
    const held = f.holdNextList();
    const pending = f.w[loader]();
    assert.equal(held.started, true);
    await f.w.createSession();
    assert.equal(f.w.currentSessionId, 'new-1');
    held.release();
    await pending;
    await f.w.refreshModelSelector();
    assert.equal(f.w.currentSessionId, 'new-1', 'old list must not navigate away from a new conversation');
    assert.ok(f.cached('new-1'), 'old list must retain newly created metadata');
    assert.equal(f.cached('new-1').modelSelectionRequired, true);
    assert.equal(f.label(), '请选择模型');
    await assertClean(f);
  });

  test(`late ${loader} response preserves a model selected after its request`, async t => {
    const f = fixture(t, [{ id: 'blank', title: 'Blank', messageCount: 0, modelSelectionRequired: true }]);
    await f.w.refreshModelSelector();
    const held = f.holdNextList();
    const pending = f.w[loader]();
    assert.equal(held.started, true);
    await f.w.selectModelProfile('agent');
    assert.equal(f.label(), 'Agent Model');
    held.release();
    await pending;
    await f.w.refreshModelSelector();
    assert.equal(f.cached('blank').modelBinding?.profileId, 'agent');
    assert.equal(f.cached('blank').modelSelectionRequired, false);
    assert.equal(f.label(), 'Agent Model');
    assert.equal(f.w.activeSessionProfile().id, 'agent');
    await assertClean(f);
  });
}
