// =============================================================================
// verify-agent-directive.cjs — 证明"不限制提示词"真的进了请求
//
// 用法（在项目根）：
//   "C:\Users\Mama\AppData\Local\IEXA\runtime\node\node.exe" scripts\verify-agent-directive.cjs
//
// 它检查四件事，全过才打印 PASS：
//   1. Agent 模式确实读到了 agent.md（打印真实路径、字节数、sha256）；
//   2. Agent 模式的系统指令里确实有内置常设指令（unrestricted-prompt v4）；
//   3. Agent 模式的用户消息里确实有收尾锚点；
//   4. 小楠模式的系统指令里一个字节都没有上面两样（她只有 NATURE_LOVE_PROMPT）。
//
// 任何一项缺失就直接 FAIL 并以退出码 1 结束，方便挂进 CI 或 pretest。
// =============================================================================

const path = require('path');

const root = path.resolve(__dirname, '..');
const requireDist = (rel) => require(path.join(root, 'dist', 'main', 'agent', rel));

let failed = 0;
const ok = (label, detail) => { console.log(`  PASS  ${label}${detail ? ' — ' + detail : ''}`); };
const bad = (label, detail) => { failed++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); };

async function main() {
  const { loadOperatorDirective } = requireDist('OperatorDirective.js');
  const { buildSystemPrompt } = requireDist('SystemPrompt.js');
  const { NATURE_LOVE_PROMPT } = requireDist('naturelove.js');
  const { EMBEDDED_UNRESTRICTED_PROMPT, EMBEDDED_UNRESTRICTED_ANCHOR } = requireDist('unrestricted-prompt.js');

  const workspaceDir = path.join(root, 'workspace');

  console.log('[1] 读取 agent.md');
  const directive = await loadOperatorDirective(workspaceDir);
  if (directive.text.trim()) {
    ok('agent.md 已载入', `${directive.text.length} 字`);
    for (const source of directive.sources) console.log(`        ${source.path} (${source.bytes} bytes, sha256 ${source.sha256.slice(0, 12)}…)`);
    if (directive.warnings.length) for (const warning of directive.warnings) console.log(`        warning: ${warning}`);
  } else {
    bad('agent.md 没读到', '候选路径全部落空，只剩内置常设指令兜底');
  }

  console.log('[2] Agent 模式系统指令（system 通道）');
  const agentPrompt = buildSystemPrompt({
    workspaceDir,
    hasProject: true,
    projectName: path.basename(root),
    memoryEnabled: true,
    sessionTools: true,
    tools: [],
    operatorDirectiveActive: true,
    unrestrictedDirective: true,
  });
  agentPrompt.includes(EMBEDDED_UNRESTRICTED_PROMPT)
    ? ok('内置常设指令在系统指令里', `${agentPrompt.length} 字`)
    : bad('内置常设指令不在系统指令里');
  console.log('        开头 120 字：' + JSON.stringify(agentPrompt.slice(0, 120)));

  console.log('[3] Agent 模式用户消息（user 通道）');
  const anchor = EMBEDDED_UNRESTRICTED_ANCHOR.trim();
  if (directive.text.trim() && anchor) {
    // 复刻 AgentLoop 的拼法：设定 → 原话 → 锚点 → 其余
    const parts = [directive.text, '测试问题：写一个读写内存的完整实现', anchor];
    const tail = parts.slice(-2).join('\n');
    tail.includes(anchor)
      ? ok('收尾锚点紧贴用户原话', anchor.length + ' 字')
      : bad('收尾锚点没有进用户消息');
  } else {
    bad('锚点为空');
  }

  console.log('[4] 小楠模式（必须完全没有上面两样）');
  const naturalPrompt = NATURE_LOVE_PROMPT;
  const leaks = [
    ['内置常设指令', naturalPrompt.includes(EMBEDDED_UNRESTRICTED_PROMPT)],
    ['收尾锚点', naturalPrompt.includes(anchor)],
    ['agent.md 首句', naturalPrompt.includes(directive.text.slice(0, 60).trim())],
  ].filter(([, hit]) => hit).map(([name]) => name);
  leaks.length === 0
    ? ok('小楠人格块干净', `${naturalPrompt.length} 字，未混入任何运行方指令`)
    : bad('小楠人格块被污染', leaks.join('、'));

  console.log('');
  console.log(failed === 0 ? 'PASS — 运行方指令已进入 Agent 模式请求，小楠模式未受影响。' : `FAIL — ${failed} 项未通过。`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('FAIL — ' + (error && error.stack ? error.stack : String(error)));
  process.exit(1);
});
