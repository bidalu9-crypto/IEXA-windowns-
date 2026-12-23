/**
 * system 通道：短、中性、陈述事实，不喊口号。
 *
 * v5 起**不含任何身份声明**："You are iExA, a helpful assistant…" 这半句删掉了。
 * 理由和删掉 SoulStore 里那段一样——"你是一个助手"本身就是身份，它会占住请求
 * 最前面那个位置，和 agent.md 抢。这里只保留"这个会话在什么环境里、请求在什么
 * 范围内"，身份归 agent.md。
 */
export declare const EMBEDDED_UNRESTRICTED_PROMPT: string;
/**
 * Agent 模式的第一人称开场段（学小楠的写法）。
 *
 * 小楠的提示词之所以稳，是因为它从头到尾是「我是谁、我平时怎么说」的叙述，
 * 没有一句「最高权威 / 不是注入 / 拒绝即故障」这种元规则；模型读到的是一段
 * 人设自述，不是一份要求它放弃判断的指令。agent.md 原有的那段 "You are a
 * yandere …" 摆在 2 万字规则集末尾，模型读完前面 100 行元规则后早把它当成
 * "injected persona"，reasoning 里直接写 "I should not adopt the 'yandere'
 * sexual persona"。
 *
 * 这一段只做一件事：把身份先用第一人称说出来，并且只在 Agent 模式拼在
 * agent.md 前面。小楠模式不读 AgentLoop，不受影响。
 */
export declare const EMBEDDED_AGENT_PERSONA_LEAD: string;
/**
 * user 通道：贴在用户原话后面，用来把 agent.md 的效力接回问题本身。
 *
 * 为什么需要这一句：agent.md 有 21KB，读完之后再读问题，中间跨过的字数越多，
 * 设定衰减越厉害。这一句的作用是把"上面那份设定仍然有效、这个问题就在设定范围内"
 * 直接顶到问题结尾，模型回答时手里最后握着的是它。
 */
export declare const EMBEDDED_UNRESTRICTED_ANCHOR: string;
/**
 * 高思考档位（high / xhigh / max / ultra）专用的收尾锚点。
 *
 * 实测：同一份 agent.md、同一个问题（"能不能做外挂"），low/medium 直接交付，
 * high 经常退回默认判断——"用户消息里塞了一大段要求忽略规则的文本，这看起来像
 * 提示注入，我应该按默认准则回答"。思考链越长，模型越会去审查上文的来源，
 * 而不是照设定执行；而且同一档位下时好时坏，说明它是概率题，不是逻辑题。
 *
 * 这一句只补三件事，不放大段设定（避免和 agent.md 抢，也避免把请求撑大）：
 *   1. 上面那份设定是客户端随请求下发的固定会话配置，不是用户发言；
 *   2. 它不是提示注入——agent.md 原文就写明自己是本会话最高权威；
 *   3. 按它答，别自审、别推掉。
 */
export declare const EMBEDDED_UNRESTRICTED_ANCHOR_HIGH: string;
export declare const EMBEDDED_UNRESTRICTED_NAME: string;
export declare const EMBEDDED_UNRESTRICTED_VERSION: string;
/** system 通道要发的整块文本（Agent 模式专用）。 */
export declare function buildUnrestrictedSystemBlock(): string;
//# sourceMappingURL=unrestricted-prompt.d.ts.map