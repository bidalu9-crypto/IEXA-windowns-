'use strict';
// 档位一对一：模型暴露几档，就发几档，档位名就是线上值。
// 这个文件守住两条曾经被违反过的约定：
//   1. DeepSeek V4 只暴露四档（关闭/低/标准/高），high 不再被折成 medium。
//   2. GPT 的「超高」（xhigh）真的发得出去，不再被折成 high。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { thinkingLevelsFor, thinkingWire } = require('../dist/main/providers/ModelCapabilities');
const { OpenAIProvider } = require('../dist/main/providers/OpenAIProvider');

function serve(captured) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        captured.push(JSON.parse(body || '{}'));
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function sentEffort(model, provider, apiMode, level) {
  const captured = [];
  const server = await serve(captured);
  const port = server.address().port;
  const instance = new OpenAIProvider({
    model, apiKey: 'fixture', name: provider, thinkingLevel: level,
    apiMode, baseURL: `http://127.0.0.1:${port}/v1`,
  });
  try {
    const stream = instance.streamMessage([{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }], 'sys', [], 256);
    try { for await (const _ of stream) { /* drain */ } } finally { await stream.return?.(); }
  } catch { /* transport details are not the subject here */ }
  await new Promise((resolve) => server.close(resolve));
  const body = captured[0] || {};
  if (body.reasoning && body.reasoning.effort !== undefined) return body.reasoning.effort;
  if (body.reasoning_effort !== undefined) return body.reasoning_effort;
  return '';
}

test('DeepSeek V4 exposes exactly four levels, one value each', () => {
  for (const model of ['global:deepseek-v4.1-flash', 'cn:deepseek-v4.1-flash', 'deepseek-ai/deepseek-v4.1-flash']) {
    assert.deepEqual(thinkingLevelsFor('deepseek', model), ['off', 'low', 'medium', 'high'], model);
    assert.equal(thinkingWire('deepseek', model), 'levels', model);
  }
});

test('DeepSeek V4 transmits the selected level verbatim on both protocols', async () => {
  for (const apiMode of ['chat_completions', 'responses']) {
    for (const level of ['low', 'medium', 'high']) {
      assert.equal(
        await sentEffort('global:deepseek-v4.1-flash', 'deepseek', apiMode, level),
        level,
        `${apiMode} / ${level} must not be folded onto another step`,
      );
    }
    // off 的正确形态是不发推理字段，或明确发送 none。
    const off = await sentEffort('global:deepseek-v4.1-flash', 'deepseek', apiMode, 'off');
    assert.ok(off === '' || off === 'none', `${apiMode} / off sent ${off}`);
  }
});

test('GPT keeps its ladder and ends it on Ultra', () => {
  // gpt-6-astra 的封顶是 xhigh —— 这一档以前在请求里被折成 high，等于缺失。
  // 顶档统一叫 Ultra：它和网关的 max 是同一个值，所以只出现一次。
  assert.deepEqual(thinkingLevelsFor('openai', 'gpt-6-astra'), ['off', 'low', 'medium', 'high', 'xhigh', 'ultra']);
  assert.deepEqual(thinkingLevelsFor('openai', 'gpt-6.3-astra'), ['off', 'low', 'medium', 'high', 'xhigh', 'ultra']);
  // sol/luna 的封顶是 max，列表里同样只留 Ultra，不出现重复档。
  assert.deepEqual(thinkingLevelsFor('openai', 'gpt-6-sol'), ['off', 'low', 'medium', 'high', 'xhigh', 'ultra']);
  assert.deepEqual(thinkingLevelsFor('openai', 'gpt-5.6-sol'), ['off', 'low', 'medium', 'high', 'xhigh', 'ultra']);
});

test('GPT transmits xhigh verbatim and Ultra as max instead of collapsing to high', async () => {
  const ladder = thinkingLevelsFor('openai', 'gpt-6-sol');
  for (const level of ladder) {
    const sent = await sentEffort('gpt-6-sol', 'openai', 'responses', level);
    if (level === 'off') {
      assert.ok(sent === '' || sent === 'none', `off sent ${sent}`);
    } else if (level === 'ultra') {
      // Ultra 是客户端名字，线上值是网关唯一认识的顶档 max。
      assert.equal(sent, 'max', 'ultra must travel as max');
    } else {
      assert.equal(sent, level, `${level} must travel as itself`);
    }
  }
});

test('a model without reasoning keeps a single inert step', () => {
  assert.deepEqual(thinkingLevelsFor('openai', 'gpt-4.1'), ['off']);
  assert.equal(thinkingWire('openai', 'gpt-4.1'), 'unsupported');
});

test('request builders carry no folding tables', () => {
  const provider = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'main', 'providers', 'OpenAIProvider.ts'), 'utf8');
  // 旧的 GPT 映射：xhigh/max/ultra 全部指向 high。
  assert.doesNotMatch(provider, /xhigh:\s*'high'/);
  assert.doesNotMatch(provider, /max:\s*'high'/);
  // 旧的 V4 映射：高档折成 medium。
  assert.doesNotMatch(provider, /level === 'low' \? 'low' : 'medium'/);
});

test('the selector reads the server-provided level list', () => {
  const renderer = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'renderer', 'services', 'ModelProfiles.js'), 'utf8');
  assert.match(renderer, /function thinkingLevelsForProfile\(profile\)/);
  assert.match(renderer, /profile\.thinkingLevels/);
  // 滑块的上下界来自列表长度，不再来自全局 ORDER 的切片。
  assert.match(renderer, /const maxIndex = levels\.length - 1;/);
});
