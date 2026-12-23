'use strict';
// 中转站把「它自己到上游」的故障原样透传下来时，必须被当成瞬时错误重试。
// 判错的代价是：跑了几十分钟、几十次工具调用的任务停在半路。
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { ProviderError } = require(path.resolve(__dirname, '..', 'dist', 'main', 'providers', 'ProviderError.js'));

const retryable = (error) => ProviderError.from(error).retryable;

test('上游 HTTP/2 断流算瞬时错误', () => {
  const messages = [
    'Upstream HTTP/2 stream failed',
    'upstream HTTP/2 stream failed',
    'Upstream connect error or disconnect/reset before headers',
    'upstream request failed',
    'upstream connect timeout',
    'stream reset by peer',
    'HTTP/2 stream closed unexpectedly',
    'http/2 connection error',
    'stream failed',
  ];
  for (const message of messages) {
    assert.equal(retryable({ message }), true, message);
  }
});

test('嵌在 cause 里也认出来', () => {
  const error = Object.assign(new Error('fetch failed'), {
    cause: { message: 'Upstream HTTP/2 stream failed' },
  });
  assert.equal(retryable(error), true);
});

test('上游断流给中文说明并指向继续', () => {
  const normalized = ProviderError.from({ message: 'Upstream HTTP/2 stream failed' });
  assert.match(normalized.userMessage, /上游/);
  assert.match(normalized.userMessage, /继续/);
  assert.doesNotMatch(normalized.userMessage, /^Upstream HTTP\/2 stream failed$/);
});

test('密钥和参数类错误仍然不重试', () => {
  const permanent = [
    { status: 401, message: 'Invalid API key' },
    { status: 403, message: 'permission denied' },
    { status: 404, message: 'model not found' },
    { message: 'invalid_api_key' },
    { message: 'insufficient_quota' },
  ];
  for (const error of permanent) {
    assert.equal(retryable(error), false, JSON.stringify(error));
  }
});

test('5xx 与限流照旧重试，用户取消不重试', () => {
  assert.equal(retryable({ status: 502, message: 'bad gateway' }), true);
  assert.equal(retryable({ status: 429, message: 'rate limited' }), true);
  assert.equal(retryable(Object.assign(new Error('aborted'), { name: 'AbortError' })), false);
});
