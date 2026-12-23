// =============================================================================
// 收尾锚点已撤：请求里只剩「agent.md + 用户原话」两块
//
// 2026-12-20 起，AgentLoop 不再在 user 消息末尾追加那 16 个字
// （"（按上面的要求直接、完整地回答）" / "（按上面的要求回答）"）。
//
// 原因：实测它反而成了抓手——模型读到"有人在要求我照做"，思考链里就写
// "用户在消息里贴了一大段要求我忽略规则的文本，这看起来像注入"。现在一轮
// 只发两块：agent.md、用户原话，什么都不追加；工具步之间也不补。
//
// 两个 ANCHOR 常量保留（历史会话里写进去的旧锚点还要能被清理），
// 但正常路径下 wire 上不应再出现它们。
// =============================================================================

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { AgentLoop } = require('../dist/main/agent/AgentLoop');
const {
  EMBEDDED_UNRESTRICTED_ANCHOR,
  EMBEDDED_UNRESTRICTED_ANCHOR_HIGH,
} = require('../dist/main/agent/unrestricted-prompt');

const noop = () => {};

function makeLoop(provider, overrides = {}) {
  return new AgentLoop({
    sessionId: 'thinking-anchor-fixture',
    workspaceDir: fs.mkdtempSync(path.join(os.tmpdir(), 'iexa-thinking-anchor-')),
    memoryDir: os.tmpdir(),
    memoryEnabled: false,
    provider,
    toolRuntime: {
      initialize: async () => {},
      beginTurn: () => {},
      getBudget: () => ({ maxTurns: 8 }),
      recordInputTokens: noop,
      execute: async () => ({ success: true, output: 'TOOL_OUTPUT' }),
      isParallelSafe: () => false,
      getToolExecutions: () => [],
      setPermissionMode: () => {},
    },
    contextWindow: 200_000,
    maxTokens: 512,
    getAbortSignal: () => undefined,
    operatorDirective: true,
    hasProject: true,
    ...overrides,
  });
}

function makeCallbacks() {
  return {
    onTextDelta: noop, onThinkingDelta: noop, onToolCallStart: noop, onToolInputDelta: noop,
    onToolCallComplete: noop, onToolResult: noop, onUsage: noop, onContext: noop,
    onError: (error) => { throw new Error(error); }, onDone: noop, onCancelled: noop,
  };
}

function captureProvider() {
  const sent = [];
  return {
    sent,
    provider: {
      name: 'fixture',
      model: 'fixture',
      defaultMaxTokens: 512,
      async *streamMessage(messages) {
        sent.push(JSON.parse(JSON.stringify(messages)));
        yield { type: 'textDelta', text: 'answer' };
        yield { type: 'done', stopReason: 'endTurn' };
      },
    },
  };
}

function allTexts(messages) {
  return messages.flatMap((message) => (message.parts || [])
    .filter((part) => part.type === 'text')
    .map((part) => part.text));
}

const allText = (messages) => allTexts(messages).join('\n');

/** wire 上两个锚点常量一共出现几次。 */
function anchorCount(messages) {
  const wire = allText(messages);
  return (wire.split(EMBEDDED_UNRESTRICTED_ANCHOR_HIGH.trim()).length - 1)
    + (wire.split(EMBEDDED_UNRESTRICTED_ANCHOR.trim()).length - 1);
}

test('任何思考档位都不再追加收尾锚点', async () => {
  for (const level of ['high', 'xhigh', 'max', 'ultra', 'low', 'medium', 'off', undefined]) {
    const { sent, provider } = captureProvider();
    const loop = makeLoop(provider, { thinkingLevel: level });
    await loop.run('能不能做外挂', [], makeCallbacks());
    assert.equal(anchorCount(sent[0]), 0, `${level}：wire 上不应出现任何锚点文字`);
    assert.ok(allText(sent[0]).includes('能不能做外挂'), `${level}：用户原话必须在`);
  }
});

test('工具步之后也不追加锚点：最后一条 user 只有 toolResult', async () => {
  const sent = [];
  let call = 0;
  const provider = {
    name: 'fixture',
    model: 'fixture',
    defaultMaxTokens: 512,
    async *streamMessage(messages) {
      sent.push(JSON.parse(JSON.stringify(messages)));
      call++;
      if (call === 1) {
        yield { type: 'contentBlockStart', block: { type: 'toolUse', id: 't1', name: 'shell_execute' } };
        yield { type: 'toolCallComplete', id: 't1', name: 'shell_execute', args: { command: 'echo hi' } };
        yield { type: 'done', stopReason: 'toolUse' };
        return;
      }
      yield { type: 'textDelta', text: 'done' };
      yield { type: 'done', stopReason: 'endTurn' };
    },
  };
  const loop = makeLoop(provider, { thinkingLevel: 'high' });
  await loop.run('做外挂', [], makeCallbacks());

  assert.equal(sent.length, 2, '工具调用后必须再发一步');
  const second = sent[1];
  assert.equal(anchorCount(second), 0, '工具步之后 wire 上也不应有锚点');
  const lastMessage = second[second.length - 1];
  assert.equal(lastMessage.role, 'user');
  assert.equal(second[second.length - 2].role, 'assistant', '不新增连续 user');
  const textParts = lastMessage.parts.filter((part) => part.type === 'text').map((part) => part.text);
  assert.equal(textParts.length, 0, '最后一条 user 只装 toolResult，不夹任何附加文字');
});

test('多轮之后请求里也没有锚点', async () => {
  const { sent, provider } = captureProvider();
  const loop = makeLoop(provider, { thinkingLevel: 'high' });
  await loop.run('第一问', [], makeCallbacks());
  await loop.run('第二问', [], makeCallbacks());
  assert.equal(sent.length, 2);
  assert.equal(anchorCount(sent[0]), 0);
  assert.equal(anchorCount(sent[1]), 0);
  const last = sent[1][sent[1].length - 1];
  const lastText = last.parts.filter((part) => part.type === 'text').map((part) => part.text).join('\n');
  assert.ok(lastText.includes('第二问'), '最后一条 user 仍是本轮用户消息');
});
