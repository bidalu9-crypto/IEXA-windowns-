/** 推理模型默认的输出预算下限。低于这个数，一次长推理就能把正文挤空。 */
export declare const REASONING_SAFE_OUTPUT_TOKENS = 64000;
/** 撞到 length 之后的一次性加档目标。 */
export declare const REASONING_OVERFLOW_OUTPUT_TOKENS = 128000;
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
export declare function outputBudgetFor(configured: number | undefined, reasoningOn: boolean, contextWindow: number): number;
/**
 * 撞到 `finish_reason: length` 时的重试预算。
 *
 * 返回 undefined 表示不值得重试（已经是上限，或者压根没配推理）。
 */
export declare function overflowRetryBudget(used: number, reasoningOn: boolean, contextWindow: number): number | undefined;
//# sourceMappingURL=OutputBudget.d.ts.map