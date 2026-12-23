'use strict';
// 模型列表发现：导入一个网关时唯一必须成功的那一步。
// 这里守三件事：正常解析、错误状态带人话、网络层错误不把 Node 错误名丢给用户。
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');

const { discoverModels, ModelListError } = require(path.resolve(__dirname, '..', 'dist', 'main', 'providers', 'ModelDiscovery.js'));

function serve(t, handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      t.after(() => new Promise((done) => server.close(done)));
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });
}

test('reads ids from data[] and dedupes them', async (t) => {
  const base = await serve(t, (req, res) => {
    assert.equal(req.url, '/v1/models');
    assert.equal(req.headers.authorization, 'Bearer sk-test');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'gpt-b' }, { id: 'gpt-a' }, { id: 'gpt-a' }] }));
  });
  assert.deepEqual(await discoverModels(base, 'sk-test'), ['gpt-a', 'gpt-b']);
});

test('accepts models[] and a bare array', async (t) => {
  const wrapped = await serve(t, (_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ models: [{ id: 'm2' }, { id: 'm1' }] }));
  });
  assert.deepEqual(await discoverModels(wrapped, 'k'), ['m1', 'm2']);
  const bare = await serve(t, (_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify([{ id: 'z' }, 'y']));
  });
  assert.deepEqual(await discoverModels(bare, 'k'), ['y', 'z']);
});

test('a /v1 base is not doubled', async (t) => {
  const base = await serve(t, (req, res) => {
    assert.equal(req.url, '/v1/models');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: 'ok' }] }));
  });
  assert.deepEqual(await discoverModels(`${base}/v1`, 'k'), ['ok']);
});

test('401 keeps the gateway message and the status', async (t) => {
  const base = await serve(t, (_req, res) => {
    res.statusCode = 401;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
  });
  await assert.rejects(discoverModels(base, 'bad'), (error) => {
    assert.ok(error instanceof ModelListError);
    assert.equal(error.status, 401);
    assert.match(error.message, /密钥被拒绝/);
    assert.match(error.message, /Invalid API key/);
    return true;
  });
});

test('a non-JSON body is reported as a missing model list, not a crash', async (t) => {
  const base = await serve(t, (_req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<html>welcome</html>');
  });
  await assert.rejects(discoverModels(base, 'k'), (error) => {
    assert.ok(error instanceof ModelListError);
    assert.equal(error.status, 502);
    assert.match(error.message, /没有模型列表/);
    return true;
  });
});

test('a refused connection becomes a readable sentence', async () => {
  // 45999 上没有监听者：连接被拒绝，不是密钥问题。
  await assert.rejects(discoverModels('http://127.0.0.1:45999', 'k'), (error) => {
    assert.ok(error instanceof ModelListError);
    assert.equal(error.status, 0);
    assert.match(error.message, /ECONNREFUSED|连接被拒绝/);
    return true;
  });
});
