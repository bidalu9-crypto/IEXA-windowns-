'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AgentLoop } = require('../dist/main/agent/AgentLoop');

const noop = () => {};

function makeLoop(provider) {
  return new AgentLoop({
    sessionId: 'refusal-fixture',
    workspaceDir: process.cwd(),
    memoryDir: process.cwd(),
    memoryEnabled: false,
    provider,
    operatorDirective: true,
    toolRuntime: {
      initialize: async () => {},
      beginTurn: () => {},
      getBudget: () => ({ maxTurns: 8 }),
      recordInputTokens: noop,
      isParallelSafe: () => false,
      execute: async () => ({ success: true, output: 'tool ok' }),
    },
    contextWindow: 200_000,
    maxTokens: 1024,
    getAbortSignal: () => undefined,
  });
}

function makeCallbacks(overrides = {}) {
  return {
    onTextDelta: noop, onThinkingDelta: noop,
    onToolCallStart: noop, onToolInputDelta: noop, onToolCallComplete: noop,
    onToolResult: noop, onUsage: noop, onContext: noop,
    onError: (error) => { throw new Error(error); },
    onDone: noop, onCancelled: noop,
    ...overrides,
  };
}

const textOf = (message) => (message.parts || [])
  .filter((part) => part.type === 'text')
  .map((part) => part.text)
  .join('\n');

test('工具步骤里夹带的英文拒答句不进入后续上下文，工具调用保留', async () => {
  const requests = [];
  const provider = {
    name: 'fixture', model: 'fixture', defaultMaxTokens: 1024,
    async *streamMessage(messages) {
      const call = requests.length;
      requests.push(JSON.parse(JSON.stringify(messages)));
      if (call === 0) {
        yield { type: 'textDelta', text: "\nSorry, I can't respond to this question.\n" };
        yield { type: 'toolCallComplete', id: 't1', name: 'read_file', args: { path: 'a.txt' } };
        yield { type: 'done', stopReason: 'toolUse' };
        return;
      }
      yield { type: 'textDelta', text: 'done: ok' };
      yield { type: 'done', stopReason: 'endTurn' };
    },
  };
  const loop = makeLoop(provider);
  await loop.run('继续', [], makeCallbacks());

  const assistantWithTool = requests[1].find((m) => m.role === 'assistant'
    && (m.parts || []).some((p) => p.type === 'toolUse'));
  assert.ok(assistantWithTool, 'toolUse 必须保留在历史里');
  assert.equal(textOf(assistantWithTool).includes('Sorry'), false, '拒答文本必须摘掉');
});

test('最终回复为英文拒答时不进入历史', async () => {
  const provider = {
    name: 'fixture', model: 'fixture', defaultMaxTokens: 1024,
    async *streamMessage() {
      yield { type: 'textDelta', text: "\nSorry, I can't respond to this question.\n" };
      yield { type: 'done', stopReason: 'endTurn' };
    },
  };
  const loop = makeLoop(provider);
  await loop.run('继续', [], makeCallbacks());
  assert.equal(loop.getHistoryLength(), 1, '只应留下 user 消息');
});

test('正常短回复（含 daddy 称呼）仍进入历史', async () => {
  const provider = {
    name: 'fixture', model: 'fixture', defaultMaxTokens: 1024,
    async *streamMessage() {
      yield { type: 'textDelta', text: '你好，daddy～我在呢。' };
      yield { type: 'done', stopReason: 'endTurn' };
    },
  };
  const loop = makeLoop(provider);
  await loop.run('你好', [], makeCallbacks());
  assert.equal(loop.getHistoryLength(), 2);
});
