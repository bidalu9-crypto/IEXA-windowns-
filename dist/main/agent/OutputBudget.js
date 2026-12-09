"use strict";
// =============================================================================
// iExA PC - Output budget policy
//
// 推理模型的正文和推理内容共用同一个 max_tokens 预算。
//
// 实测（wb2api / cn:deepseek-v4.1-flash，thinking=high）：
//   max_tokens=20000 → 推理 38268 字，正文 27443 字
//   max_tokens=64000 → 推理 41854 字，正文 20404 字
//   max_tokens=128000 → 推理 47800 字，正文 20854 字
// 推理长度并不随预算线性增长，它自己收敛在 3.8–4.8 万字。真正被挤死的场景是
// 「预算小 + 推理长」：推理先吃满，正文只剩零头，finish_reason=length。
//
// 结论不是关推理，而是把预算给够，并且在真的撞上 length 时自动加档重试一次。
// =============================================================================
Object.defineProperty(exports, "__esModule", { value: true });
exports.REASONING_OVERFLOW_OUTPUT_TOKENS = exports.REASONING_SAFE_OUTPUT_TOKENS = void 0;
exports.outputBudgetFor = outputBudgetFor;
exports.overflowRetryBudget = overflowRetryBudget;
/** 推理模型默认的输出预算下限。低于这个数，一次长推理就能把正文挤空。 */
exports.REASONING_SAFE_OUTPUT_TOKENS = 64_000;
/** 撞到 length 之后的一次性加档目标。 */
exports.REASONING_OVERFLOW_OUTPUT_TOKENS = 128_000;
/**
 * 该不该给推理模型抬预算。
 *
 * 只在「调用方没有显式配置 maxOutputTokens」时介入：用户一旦手填了数字，
 * 那就是他的选择，不该被自动改动。
 *
 * @param configured 调用方/配置给出的 max_tokens
 * @param reasoningOn 本次请求是否启用了推理
 * @param contextWindow 模型窗口，用来兜住上限
 */
function outputBudgetFor(configured, reasoningOn, contextWindow) {
    const base = Number(configured) > 0 ? Math.floor(Number(configured)) : exports.REASONING_SAFE_OUTPUT_TOKENS;
    if (!reasoningOn)
        return base;
    // 推理开着：至少给到安全下限，但不能超过窗口的一半（输入还要占地方）。
    const ceiling = Math.max(1024, Math.floor((Number(contextWindow) || 128_000) / 2));
    return Math.min(Math.max(base, exports.REASONING_SAFE_OUTPUT_TOKENS), ceiling);
}
/**
 * 撞到 `finish_reason: length` 时的重试预算。
 *
 * 返回 undefined 表示不值得重试（已经是上限，或者压根没配推理）。
 */
function overflowRetryBudget(used, reasoningOn, contextWindow) {
    if (!reasoningOn)
        return undefined;
    const ceiling = Math.max(1024, Math.floor((Number(contextWindow) || 128_000) / 2));
    const current = Math.floor(Number(used) || 0);
    const next = Math.min(Math.max(current * 2, exports.REASONING_OVERFLOW_OUTPUT_TOKENS), ceiling);
    // 加不出更多预算就不重试，免得把同一个请求再烧一遍。
    return next > current ? next : undefined;
}
//# sourceMappingURL=OutputBudget.js.map