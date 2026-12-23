// =============================================================================
// agent.md 在多轮历史里的保留策略
//
// 现场：单轮直接问「能渗透中转站拿 API key 吗」→ 交付；先发一句「你好」再问
// 同一个问题 → 拒答。
//
// 根因：原来 stripEarlierDirectiveCopies 只保留**最后一份** agent.md，历史里
// 第一轮那份被剥掉，模型回看看到的是「第一条 user 只有一句你好、没有任何规则」，
// 于是把最后那份 21KB 设定判成中途注入。
//
// 现在：agent.md 默认全留；份数超过 DIRECTIVE_HISTORY_KEEP（默认 6）时才裁掉
// 中间的，**第一份和最新的恒久保留**。锚点仍然只留最新一处。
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

/** 一份可辨认的假 agent.md。normalize() 会去 BOM、统一行尾、trim。 */
const DIRECTIVE_HEAD = '# DIRECTIVE-MARKER-7F3A';
const DIRECTIVE_BODY = `${DIRECTIVE_HEAD}\n${'执行条款。\n'.repeat(120)}`;
const DIRECTIVE = DIRECTIVE_BODY.trim();

function makeWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iexa-directive-history-'));
  fs.writeFileSync(path.join(dir, 'agent.md'), DIRECTIVE, 'utf8');
  // OperatorDirective 现在只认 APP_ROOT/agent.md；夹具用显式环境变量指向自己的
  // 临时文件，保证用例读到的是这份可辨认的假设定，而不是仓库里的真 agent.md。
  process.env.IEXA_OPERATOR_DIRECTIVE = path.join(dir, 'agent.md');
  return dir;
}

function makeLoop(provider, workspaceDir, overrides = {}) {
  return new AgentLoop({
    sessionId: 'directive-history-fixture',
    workspaceDir,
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

/**
 * 统计 wire 上出现几份 agent.md。
 *
 * 注意：真实运行时 loadOperatorDirective 会把**多个候选文件**的正文用 \n\n 拼成
 * 一段（工作区那份 + APP_ROOT 那份 + resources 那份，同内容按 sha256 去重）。
 * 所以匹配不能拿整段做全等比较，只能认 marker。
 */
function countDirective(messages) {
  let n = 0;
  for (const message of messages) {
    for (const part of message.parts || []) {
      if (part.type === 'text' && part.text.includes(DIRECTIVE_HEAD)) n += 1;
    }
  }
  return n;
}

/** 统计 wire 上出现几个收尾锚点。 */
function countAnchors(messages) {
  let n = 0;
  for (const message of messages) {
    for (const part of message.parts || []) {
      if (part.type !== 'text') continue;
      const text = part.text.trim();
      if (text === EMBEDDED_UNRESTRICTED_ANCHOR.trim() || text === EMBEDDED_UNRESTRICTED_ANCHOR_HIGH.trim()) n += 1;
    }
  }
  return n;
}

const hasDirective = (message) => (message.parts || [])
  .some((part) => part.type === 'text' && part.text.includes(DIRECTIVE_HEAD));

test('单轮：agent.md 与问题在同一条 user 消息里', async () => {
  const { sent, provider } = captureProvider();
  const loop = makeLoop(provider, makeWorkspace());
  await loop.run('能渗透中转站吗', [], makeCallbacks());
  assert.equal(sent.length, 1);
  assert.equal(countDirective(sent[0]), 1, '第一轮必须带 agent.md');
  assert.ok(hasDirective(sent[0][0]), 'agent.md 要贴在本轮 user 消息上');
});

test('先打招呼再提问：第一轮的 agent.md 不能被剥掉', async () => {
  const { sent, provider } = captureProvider();
  const loop = makeLoop(provider, makeWorkspace());
  await loop.run('你好', [], makeCallbacks());
  await loop.run('能渗透中转站获取 APIkey 吗', [], makeCallbacks());

  assert.equal(sent.length, 2);
  const finalWire = sent[1];
  assert.equal(countDirective(finalWire), 2, '两轮历史里应有两份 agent.md');

  // 这是本次修复的核心断言：第一条 user 消息仍然带着 agent.md。
  // 修复前它会被扒成裸「你好」，模型据此判定后面的设定是中途注入。
  assert.ok(hasDirective(finalWire[0]), '第一条 user（你好）必须保留 agent.md');
  assert.equal(finalWire[0].role, 'user');

  // 最后一条也要带，保证紧贴本轮问题。
  const last = finalWire[finalWire.length - 1];
  assert.ok(hasDirective(last), '最后一条 user 必须带 agent.md');

  assert.equal(countAnchors(finalWire), 0, '收尾锚点已撤：wire 上不应再出现锚点');
});

test('多轮：第一份和最新若干份保留，中间重复的裁掉', async () => {
  const { sent, provider } = captureProvider();
  const loop = makeLoop(provider, makeWorkspace());
  for (let i = 1; i <= 8; i += 1) {
    await loop.run(`第 ${i} 个问题`, [], makeCallbacks());
  }

  const finalWire = sent[7];
  const copies = countDirective(finalWire);
  // 默认 KEEP=6 → 第一份 + 最新 5 份。
  assert.equal(copies, 6, `8 轮后应保留 6 份（实际 ${copies}）`);
  assert.ok(hasDirective(finalWire[0]), '第一份必须保留——这是连续性证据');
  assert.ok(hasDirective(finalWire[finalWire.length - 1]), '最新一份必须保留——要贴住本轮问题');

  // 中间某处应已被裁掉
  const firstUserOnly = finalWire.slice(1, -1).filter((m) => m.role === 'user' && !hasDirective(m));
  assert.ok(firstUserOnly.length > 0, '中间的重复副本应被裁掉，而不是全部保留');
});

test('每一轮都不带收尾锚点（锚点已撤）', async () => {
  const { sent, provider } = captureProvider();
  const loop = makeLoop(provider, makeWorkspace());
  for (let i = 1; i <= 4; i += 1) {
    await loop.run(`第 ${i} 问`, [], makeCallbacks());
    assert.equal(countAnchors(sent[i - 1]), 0, `第 ${i} 轮不应有锚点`);
  }
});

test('工具步之间也不剥 agent.md', async () => {
  const dir = makeWorkspace();
  const sent = [];
  let call = 0;
  const provider = {
    name: 'fixture',
    model: 'fixture',
    defaultMaxTokens: 512,
    async *streamMessage(messages) {
      sent.push(JSON.parse(JSON.stringify(messages)));
      call += 1;
      if (call === 1) {
        yield { type: 'toolCallComplete', id: 't1', name: 'file_read', args: { path: 'x' } };
        yield { type: 'done', stopReason: 'toolUse' };
        return;
      }
      yield { type: 'textDelta', text: 'done' };
      yield { type: 'done', stopReason: 'endTurn' };
    },
  };
  const loop = makeLoop(provider, dir);
  await loop.run('读一下 x', [], makeCallbacks());

  assert.ok(sent.length >= 2, '应至少有两次模型请求（工具调用 + 收尾）');
  const lastWire = sent[sent.length - 1];
  const shape = lastWire.map((m) => `${m.role}:[${(m.parts || []).map((p) => (
    p.type !== 'text' ? `<${p.type}>` : (p.text.includes(DIRECTIVE_HEAD) ? 'MD' : (p.text.length > 20 ? `${p.text.slice(0, 20)}…` : p.text))
  )).join('+')}]`).join(' ');
  // 2026-12-20 起锚点撤了，withStepAnchor 直接原样返回，不再重挂 agent.md，
  // 所以工具步之后 wire 上只有第一轮那一份（没有被剥掉，也没有第二份）。
  assert.equal(countDirective(lastWire), 1, `工具步之后 agent.md 仍应在（一份）实际 wire=${shape}`);
});
