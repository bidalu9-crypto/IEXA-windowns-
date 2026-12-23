'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { OpenAIProvider } = require('../dist/main/providers/OpenAIProvider');

/* Agent 模式运行期兜底：网关吞掉 system 时，provider 在拿到 usage 的当轮
   自己切到 user 通道，并回调上层把 profile.systemPromptInUser 写回 true。
   小楠路径不传这个回调，请求形状保持 system + 原样。 */

const frame = (payload) => 'data: ' + JSON.stringify(payload) + '\n\n';
const done = 'data: [DONE]\n\n';
const input = [{ role: 'user', parts: [{ type: 'text', text: '你好' }] }];

async function fixture(t, promptTokens) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let source = '';
    for await (const chunk of req) source += chunk;
    requests.push({ path: req.url, body: JSON.parse(source) });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(frame({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })
      + frame({ choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: 2 } })
      + done);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return { baseURL: `http://127.0.0.1:${server.address().port}`, requests };
}

async function drain(provider, systemPrompt) {
  const events = [];
  for await (const event of provider.streamMessage(input, systemPrompt, [], 1024)) events.push(event);
  return events;
}

const longSystem = 'S'.repeat(8000);

test('Agent path: usage 显示 system 未计入输入时，本轮切 user 通道并回报上层', async t => {
  const f = await fixture(t, 40);
  let dropped = 0;
  const provider = new OpenAIProvider({
    model: 'glm-5.4', apiKey: 'k', baseURL: f.baseURL, thinkingLevel: 'off',
    onSystemChannelDropped: () => { dropped += 1; },
  });
  await drain(provider, longSystem);
  assert.equal(dropped, 1, '回调必须触发一次');
  assert.equal(f.requests[0].body.messages[0].role, 'system', '首轮仍然先走 system');
  await drain(provider, longSystem);
  assert.equal(dropped, 1, '同一实例只回报一次');
  assert.equal(f.requests[1].body.messages[0].role, 'user', '后续步骤改走 user 通道');
  const merged = f.requests[1].body.messages[0].content;
  const mergedText = typeof merged === 'string'
    ? merged
    : Array.isArray(merged) ? merged.map((part) => part.text || '').join('') : '';
  assert.ok(mergedText.includes(longSystem), '配置段必须并进同一条 user 消息');
  assert.ok(mergedText.includes('你好'), '原始用户消息也要在同一条 user 里');
  assert.equal(f.requests[1].body.messages.length, 1, '不额外插一条 assistant 回执');
});

test('有缓存回执时不误判为 system 被丢', async t => {
  const server = http.createServer(async (req, res) => {
    let source = ''; for await (const chunk of req) source += chunk;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(frame({ choices: [], usage: { prompt_tokens: 40, completion_tokens: 2, prompt_cache_hit_tokens: 8000 } }) + done);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  let dropped = 0;
  const provider = new OpenAIProvider({
    model: 'glm-5.4', apiKey: 'k', baseURL: `http://127.0.0.1:${server.address().port}`, thinkingLevel: 'off',
    onSystemChannelDropped: () => { dropped += 1; },
  });
  await drain(provider, longSystem);
  assert.equal(dropped, 0);
});

test('小楠路径（不传回调）不切通道', async t => {
  const f = await fixture(t, 40);
  const provider = new OpenAIProvider({
    model: 'glm-5.4', apiKey: 'k', baseURL: f.baseURL, thinkingLevel: 'off',
    systemPromptInUser: false,
  });
  await drain(provider, longSystem);
  await drain(provider, longSystem);
  assert.equal(f.requests[0].body.messages[0].role, 'system');
  assert.equal(f.requests[1].body.messages[0].role, 'system');
});

test('profile.systemPromptInUser=true 时首轮就走 user 通道', async t => {
  const f = await fixture(t, 9000);
  const provider = new OpenAIProvider({
    model: 'glm-5.4', apiKey: 'k', baseURL: f.baseURL, thinkingLevel: 'off',
    systemPromptInUser: true, onSystemChannelDropped: () => { throw new Error('不该触发'); },
  });
  await drain(provider, longSystem);
  assert.equal(f.requests[0].body.messages[0].role, 'user');
  assert.equal(f.requests[0].body.messages[1].role, 'assistant');
});
