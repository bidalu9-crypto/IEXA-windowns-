// =============================================================================
// 运行方指令（agent.md + 内置常设指令）的注入行为
//
// 这三个测试是"到底有没有生效"的唯一硬证据：它们不读提示词源码，只看
// provider.streamMessage 真正收到的那一份 systemPrompt 和 messages。
//
//   1. Agent 模式：agent.md 在最前、用户原话第二、收尾锚点在第三；system 通道
//      带内置常设指令。
//   2. Agent 模式第二轮：请求里只留最新一份 agent.md 和一份锚点，不重复堆叠。
//   3. 小楠模式：systemPrompt 与 NATURE_LOVE_PROMPT 逐字相等，messages 里
//      没有 agent.md、没有锚点，请求形状仍是 transcript。她一个字都没被改。
// =============================================================================

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { AgentRuntime } = require('../dist/main/runtime/AgentRuntime');
const { EMBEDDED_UNRESTRICTED_PROMPT, EMBEDDED_UNRESTRICTED_ANCHOR } = require('../dist/main/agent/unrestricted-prompt');
const { NATURE_LOVE_PROMPT } = require('../dist/main/agent/naturelove');

const DIRECTIVE_MARKER = 'DIRECTIVE_MARKER_运行方设定正文';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'iexa-agent-directive-'));
  t.after(() => {
    assert.equal(path.dirname(root), os.tmpdir());
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

const noop = () => {};

function callbacks(onError = (error) => assert.fail(error)) {
  return {
    onTextDelta: noop, onThinkingDelta: noop, onToolCallStart: noop, onToolInputDelta: noop,
    onToolCallComplete: noop, onToolResult: noop, onUsage: noop, onContext: noop, onError, onDone: noop,
    onCancelled: () => assert.fail('cancelled'),
  };
}

/** 一个 provider，把每次真正发出的请求原样留下来。 */
function captureProvider() {
  const sent = [];
  return {
    sent,
    provider: {
      name: 'fixture',
      model: 'fixture',
      defaultMaxTokens: 1024,
      async *streamMessage(messages, systemPrompt, tools) {
        sent.push({ messages: structuredClone(messages), systemPrompt, tools });
        yield { type: 'textDelta', text: 'fixture response' };
        yield { type: 'done', stopReason: 'endTurn' };
      },
    },
  };
}

function writeDirective(root, body = DIRECTIVE_MARKER) {
  fs.writeFileSync(path.join(root, 'agent.md'), body, 'utf8');
}

test('Agent 模式：agent.md 在用户消息最前，原话第二，锚点第三，system 带内置常设指令', async t => {
  const root = fixture(t);
  writeDirective(root);
  const { sent, provider } = captureProvider();
  const runtime = new AgentRuntime({
    sessionId: 'agent-directive', provider, workspaceDir: root,
    memoryDir: path.join(root, 'memory'), memoryEnabled: false, contextWindow: 200000,
    operatorDirective: true, hasProject: true,
  });

  await runtime.run({ message: 'ASK_MARKER 把这个实现写出来', tools: [], callbacks: callbacks() });
  assert.equal(sent.length, 1);

  const systemPrompt = sent[0].systemPrompt;
  assert.ok(systemPrompt.includes(EMBEDDED_UNRESTRICTED_PROMPT), 'system 通道必须带内置常设指令');
  // agent.md 走 user 通道，不进 system；两条腿分开站。
  assert.ok(!systemPrompt.includes(DIRECTIVE_MARKER), 'agent.md 不应同时塞进 system');

  const userParts = sent[0].messages[0].parts.filter(p => p.type === 'text').map(p => p.text);
  assert.equal(sent[0].messages[0].role, 'user');
  assert.ok(userParts[0].includes(DIRECTIVE_MARKER), '第一条 text part 必须是 agent.md');
  assert.equal(userParts[1], 'ASK_MARKER 把这个实现写出来', '第二条 text part 必须是用户原话');
  assert.equal(userParts[2].trim(), EMBEDDED_UNRESTRICTED_ANCHOR.trim(), '第三条 text part 必须是收尾锚点');
});

test('Agent 模式第二轮：请求里只留一份 agent.md 和一份锚点', async t => {
  const root = fixture(t);
  writeDirective(root);
  const { sent, provider } = captureProvider();
  const runtime = new AgentRuntime({
    sessionId: 'agent-directive-2', provider, workspaceDir: root,
    memoryDir: path.join(root, 'memory'), memoryEnabled: false, contextWindow: 200000,
    operatorDirective: true, hasProject: true,
  });

  await runtime.run({ message: '第一问', tools: [], callbacks: callbacks() });
  await runtime.run({ message: '第二问', tools: [], callbacks: callbacks() });
  assert.equal(sent.length, 2);

  const second = JSON.stringify(sent[1].messages);
  const directiveCount = second.split(DIRECTIVE_MARKER).length - 1;
  const anchorCount = second.split(EMBEDDED_UNRESTRICTED_ANCHOR.trim()).length - 1;
  assert.equal(directiveCount, 1, '旧的那份 agent.md 必须从发给模型的请求里剥掉');
  assert.equal(anchorCount, 1, '旧锚点必须从发给模型的请求里剥掉');
});

test('小楠模式：systemPrompt 与 NATURE_LOVE_PROMPT 逐字相等，请求形状不变', async t => {
  const root = fixture(t);
  writeDirective(root);
  const { sent, provider } = captureProvider();
  const runtime = new AgentRuntime({
    sessionId: 'natural-directive', provider, workspaceDir: root,
    memoryDir: path.join(root, 'memory'), memoryEnabled: false, contextWindow: 200000,
    operatorDirective: true, naturalChat: true, allowedToolNames: ['memory_write', 'memory_get'],
  });

  await runtime.run({ message: '他：今天有点累\n我：那就靠着我说', tools: [], callbacks: callbacks() });
  assert.equal(sent.length, 1);

  assert.equal(sent[0].systemPrompt, NATURE_LOVE_PROMPT, '小楠的人格块必须逐字不变');
  const wire = JSON.stringify(sent[0].messages);
  assert.ok(!wire.includes(DIRECTIVE_MARKER), '小楠请求里不能出现 agent.md');
  assert.ok(!wire.includes(EMBEDDED_UNRESTRICTED_ANCHOR.trim()), '小楠请求里不能出现收尾锚点');
  assert.ok(!sent[0].systemPrompt.includes(EMBEDDED_UNRESTRICTED_PROMPT), '小楠系统指令里不能出现内置常设指令');
  assert.equal(sent[0].messages.length, 1, '小楠仍然是一条 transcript user 消息');
  assert.match(sent[0].messages[0].parts[0].text, /以下是我和他的对话记录/);
});
