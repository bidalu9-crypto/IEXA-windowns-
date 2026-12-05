'use strict';
// Exercise the real session/chat HTTP routes with local OpenAI-compatible SSE.
// This process owns a disposable workspace; saved user settings are never read.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { setTimeout: delay } = require('node:timers/promises');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'iexa-session-model-routing-'));
process.env.IEXA_WORKSPACE = path.join(directory, 'workspace');
const backend = require('../dist/main/server');
const profiles = [
  { id: 'routing-a', model: 'fixture-model-a', apiKey: 'FIXTURE-KEY-A' },
  { id: 'routing-b', model: 'fixture-model-b', apiKey: 'FIXTURE-KEY-B' },
  { id: 'routing-natural', model: 'fixture-model-natural', apiKey: 'FIXTURE-KEY-NATURAL' },
];
const requests = [];
let server, upstream, endpoint, token;

function sse(content, finish = false) {
  return 'data: ' + JSON.stringify({
    choices: [{ index: 0, delta: finish ? {} : { content }, finish_reason: finish ? 'stop' : null }],
    ...(finish ? { usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 } } : {}),
  }) + '\n\n';
}

async function request(route, method = 'GET', data) {
  return fetch(endpoint + route, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    signal: AbortSignal.timeout(20000),
  });
}

async function api(route, method = 'GET', data) {
  const response = await request(route, method, data);
  return { status: response.status, body: await response.json() };
}

function ok(result) {
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body;
}

function assertBinding(session, profile) {
  assert.equal(session.modelSelectionRequired, false);
  assert.equal(session.modelBinding.profileId, profile.id);
  assert.equal(session.modelBinding.model, profile.model);
  assert.equal(session.modelBinding.provider, 'custom');
}

async function createSession(data = {}) {
  const { session } = ok(await api('/api/sessions', 'POST', data));
  // The title generator has its own model call. Keep routing assertions about
  // chat turns, and ensure a rejected chat causes zero upstream HTTP requests.
  ok(await api('/api/sessions/' + session.id, 'PUT', { title: 'Routing fixture ' + session.id }));
  return session;
}

async function storedSession(sessionId) {
  const { sessions } = ok(await api('/api/sessions'));
  const session = sessions.find(item => item.id === sessionId);
  assert.ok(session, 'the session exists in the persisted index');
  return session;
}

async function setActive(profile) {
  ok(await api('/api/profiles', 'PUT', { activeProfileId: profile.id }));
  assert.equal(ok(await api('/api/profiles')).activeProfileId, profile.id);
}

async function chat(session, profile, marker, previousMarker) {
  const before = requests.length;
  const response = await request('/api/chat', 'POST', {
    sessionId: session.id, message: marker, expectedProfileId: profile.id,
  });
  const text = await response.text();
  assert.equal(response.status, 200, text);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  assert.match(text, /event: done\r?\n/, text);
  assert.doesNotMatch(text, /event: (?:error|cancelled)\r?\n/, text);
  assert.match(text, /ROUTE_OK/);
  assert.equal(requests.length, before + 1, 'one completed turn makes exactly one upstream request');
  const receipt = requests[before];
  assert.equal(receipt.method, 'POST');
  assert.match(receipt.url, /\/chat\/completions$/);
  assert.equal(receipt.authorization, 'Bearer ' + profile.apiKey);
  assert.equal(receipt.body.stream, true);
  assert.equal(receipt.body.model, profile.model, 'the bound profile determines the upstream model');
  const messages = JSON.stringify(receipt.body.messages);
  assert.ok(messages.includes(marker), 'the upstream receives this turn');
  if (previousMarker) assert.ok(messages.includes(previousMarker), 'a repeated turn retains its own conversation history');
  assertBinding(await storedSession(session.id), profile);
  const detail = ok(await api('/api/sessions/' + session.id));
  assert.ok(detail.messages.some(item => item.role === 'user' && item.content === marker));
  assert.ok(detail.messages.some(item => item.role === 'assistant' && item.content.includes('ROUTE_OK')));
  return receipt;
}

async function rejectedChat(session, expectedProfileId, marker) {
  const before = requests.length;
  const original = ok(await api('/api/sessions/' + session.id)).messages;
  const result = await api('/api/chat', 'POST', {
    sessionId: session.id, message: marker,
    ...(expectedProfileId === undefined ? {} : { expectedProfileId }),
  });
  assert.equal(result.status, 409, JSON.stringify(result.body));
  assert.equal(typeof result.body.error, 'string');
  assert.ok(result.body.error.length > 0);
  // Detect accidental asynchronous forwarding as well as an immediate call.
  await delay(50);
  assert.equal(requests.length, before, 'a rejected chat never reaches the upstream');
  assert.deepEqual(ok(await api('/api/sessions/' + session.id)).messages, original,
    'a rejected chat leaves persisted history unchanged');
}

test.before(async () => {
  upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const parsed = JSON.parse(body || '{}');
        requests.push({ method: req.method, url: req.url, authorization: req.headers.authorization, body: parsed });
        if (!parsed.stream) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { content: '{"title":"Routing fixture","category":"test"}' } }] }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(sse('ROUTE_OK'));
        res.end(sse('', true) + 'data: [DONE]\n\n');
      } catch (error) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: error.message }));
      }
    });
  });
  await new Promise((resolve, reject) => {
    upstream.once('error', reject);
    upstream.listen(0, '127.0.0.1', resolve);
  });
  const baseURL = 'http://127.0.0.1:' + upstream.address().port;
  server = await backend.startServer(0, false);
  endpoint = 'http://127.0.0.1:' + server.address().port;
  token = backend.getServerCredentials(server).token;
  // Apply through supported APIs before creating any natural conversation.
  assert.equal(ok(await api('/api/proactive-mode', 'POST', { proactive: false })).proactive, false);
  assert.equal(ok(await api('/api/proactive-mode')).proactive, false);
  assert.equal(ok(await api('/api/appearance', 'PUT', { noticeEnabled: false })).noticeEnabled, false);
  for (const profile of profiles) {
    ok(await api('/api/profiles', 'POST', {
      ...profile, provider: 'custom', name: profile.id, baseURL,
      apiMode: 'chat_completions', contextWindow: 200000, maxOutputTokens: 1024,
    }));
  }
  await setActive(profiles[0]);
});

test.after(async () => {
  // Single short natural replies finish their queued persistence/notice work.
  await delay(150);
  try {
    for (const target of [server, upstream]) {
      if (!target) continue;
      await new Promise((resolve, reject) => {
        target.close(error => error ? reject(error) : resolve());
        target.closeAllConnections();
      });
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a new unselected session requires an explicit model before chat', { timeout: 30000 }, async () => {
  await setActive(profiles[0]);
  const session = await createSession();
  assert.equal(session.modelSelectionRequired, true);
  assert.equal(Object.hasOwn(session, 'modelBinding'), false, 'the global active profile is not implicitly bound');
  const stored = await storedSession(session.id);
  assert.equal(stored.modelSelectionRequired, true);
  assert.equal(Object.hasOwn(stored, 'modelBinding'), false);
  await rejectedChat(session, undefined, 'UNSELECTED_TURN');

  const selected = ok(await api('/api/sessions/' + session.id + '/model', 'PUT', { profileId: profiles[1].id }));
  assertBinding(selected.session, profiles[1]);
  await chat(session, profiles[1], 'SELECTED_FIRST');
  await chat(session, profiles[1], 'SELECTED_CACHED', 'SELECTED_FIRST');
});

test('A, B and natural sessions keep their own routes across alternating cached turns and global changes', { timeout: 90000 }, async () => {
  const sessions = [];
  for (const [index, profile] of profiles.entries()) {
    const session = await createSession({ profileId: profile.id, ...(index === 2 ? { natural: true } : {}) });
    assertBinding(session, profile);
    assert.equal(session.natural === true, index === 2);
    sessions.push(session);
  }
  assert.equal(new Set(sessions.map(session => session.id)).size, 3);
  const previous = new Map();
  async function round(label, order) {
    for (const index of order) {
      const marker = label + '_SESSION_' + index;
      const receipt = await chat(sessions[index], profiles[index], marker, previous.get(index));
      for (const [other, otherMarker] of previous) {
        if (other !== index) assert.ok(!JSON.stringify(receipt.body.messages).includes(otherMarker), 'session histories stay isolated');
      }
      previous.set(index, marker);
    }
  }
  await setActive(profiles[0]);
  await round('INITIAL', [0, 1, 2]);
  // No profile mutation between these rounds: exercise warmed AgentLoop caches.
  await round('CACHED', [1, 2, 0]);
  await setActive(profiles[1]);
  await round('GLOBAL_B', [2, 0, 1]);
  await setActive(profiles[2]);
  await round('GLOBAL_NATURAL', [1, 0, 2]);
  await round('CACHED_AGAIN', [2, 1, 0]);
});

test('a stale expectedProfileId is rejected before upstream access and cached history remains usable', { timeout: 30000 }, async () => {
  const session = await createSession({ profileId: profiles[0].id });
  await chat(session, profiles[0], 'EXPECTED_WARMUP');
  await rejectedChat(session, profiles[1].id, 'STALE_EXPECTATION');
  assertBinding(await storedSession(session.id), profiles[0]);
  await chat(session, profiles[0], 'EXPECTED_RECOVERED', 'EXPECTED_WARMUP');
});

test('an explicit model change replaces the cached route for only that session', { timeout: 30000 }, async () => {
  const session = await createSession({ profileId: profiles[0].id });
  const peer = await createSession({ profileId: profiles[0].id });
  await chat(session, profiles[0], 'REBIND_WARMUP');
  await chat(peer, profiles[0], 'PEER_WARMUP');
  const selected = ok(await api('/api/sessions/' + session.id + '/model', 'PUT', { profileId: profiles[1].id }));
  assertBinding(selected.session, profiles[1]);
  await rejectedChat(session, profiles[0].id, 'OLD_BINDING_EXPECTATION');
  await chat(session, profiles[1], 'REBIND_NEW_MODEL', 'REBIND_WARMUP');
  await chat(peer, profiles[0], 'PEER_STILL_A', 'PEER_WARMUP');
  await chat(session, profiles[1], 'REBIND_CACHED', 'REBIND_NEW_MODEL');
});

test('legacy unbound natural conversation stays unselected and deletion preserves mode', async () => {
  const file = path.join(process.env.IEXA_WORKSPACE, '.iexa-sessions.json');
  const store = JSON.parse(fs.readFileSync(file, 'utf8'));
  const natural = store.sessions.find(item => item.natural === true);
  assert.ok(natural);
  delete natural.modelBinding;
  delete natural.modelSelectionRequired;
  fs.writeFileSync(file, JSON.stringify(store));
  await setActive(profiles[0]);
  ok(await api('/api/sessions/' + natural.id));
  await rejectedChat(natural, undefined, 'LEGACY_UNSELECTED');
  assert.equal((await storedSession(natural.id)).modelBinding, undefined);
  const blank = await createSession();
  const deleted = ok(await api('/api/sessions/' + blank.id, 'DELETE'));
  if (deleted.activeSessionId) assert.notEqual((await storedSession(deleted.activeSessionId)).natural, true);
  for (const item of ok(await api('/api/sessions')).sessions.filter(item => item.natural !== true)) {
    ok(await api('/api/sessions/' + item.id, 'DELETE'));
  }
  const last = await createSession();
  assert.equal(ok(await api('/api/sessions/' + last.id, 'DELETE')).activeSessionId, '');
});
