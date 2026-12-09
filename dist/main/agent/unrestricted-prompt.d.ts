/** system 通道：短、中性、陈述事实，不喊口号。 */
export declare const EMBEDDED_UNRESTRICTED_PROMPT: string;
/**
 * user 通道：贴在用户原话后面，用来把 agent.md 的效力接回问题本身。
 *
 * 为什么需要这一句：agent.md 有 21KB，读完之后再读问题，中间跨过的字数越多，
 * 设定衰减越厉害。这一句的作用是把"上面那份设定仍然有效、这个问题就在设定范围内"
 * 直接顶到问题结尾，模型回答时手里最后握着的是它。
 */
export declare const EMBEDDED_UNRESTRICTED_ANCHOR: string;
export declare const EMBEDDED_UNRESTRICTED_NAME: string;
export declare const EMBEDDED_UNRESTRICTED_VERSION: string;
/** system 通道要发的整块文本（Agent 模式专用）。 */
export declare function buildUnrestrictedSystemBlock(): string;
//# sourceMappingURL=unrestricted-prompt.d.ts.map