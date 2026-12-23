import { AgentToolDefinition, AgentLoopCallbacks } from '../providers/types';
import { LLMProvider } from '../providers/ProviderFactory';
import { ToolRuntime } from '../runtime/ToolRuntime';
/**
 * Version of the persisted streaming-rate bookkeeping. Version 1 divided output
 * tokens by the whole stream (prefill included), so those records must not be
 * rendered as a rate.
 */
export declare const STREAM_RATE_VERSION = 2;
import type { GoalStore } from './GoalStore';
import { ProjectScope } from '../context/ProjectScopeStore';
import { PromptRequest } from '../observability/PromptPreviewStore';
import { SoulFile } from './SoulStore';
export declare function compactToolResultForContext(output: string, toolName?: string): string;
export interface AgentAttachment {
    name: string;
    mime: string;
    kind: 'image' | 'text' | 'file';
    data?: Buffer;
    text?: string;
    savedPath?: string;
    width?: number;
    height?: number;
}
/** A user message injected into the turn that is already running. */
export interface AgentSteerInput {
    id: string;
    text: string;
    attachments?: AgentAttachment[];
}
export interface AgentLoopConfig {
    projectScope?: ProjectScope | null;
    onPromptRequest?: (request: PromptRequest) => void;
    sessionId: string;
    provider: LLMProvider;
    workspaceDir: string;
    /** 文件工具接受的授权根；提示词会原样列出来。 */
    workspaceRoots?: string[];
    memoryDir: string;
    memoryEnabled: boolean;
    maxTokens?: number;
    /** Natural chat: replies are chat lines, so the prompt caps their length. */
    naturalChat?: boolean;
    /** True when workspaceDir is a user-opened project folder. */
    hasProject?: boolean;
    projectName?: string | null;
    /** Optional skill catalog for system prompt. */
    skillFragment?: string | null;
    /** Full body of explicitly trusted application-level skills. */
    systemSkillFragment?: string | null;
    /** Highest-priority block contributed by enabled plugins. */
    pluginSystemFragment?: string | null;
    /** toolName -> protocol line, merged from enabled plugins. */
    pluginProtocols?: Record<string, string> | null;
    /** Absolute skills directory for authoring instructions. */
    skillsDir?: string | null;
    /** Persistent SOUL.md identity/personality captured when the agent is built. */
    soul?: SoulFile | null;
    /** API-reported context window (from /v1/models), overrides model-name guessing. */
    contextWindow?: number;
    /** Where compaction starts, as a share of the window (0.5–1.0; default 0.8). */
    compactionThresholdRatio?: number;
    /** Called when model file_reads a skill SKILL.md */
    onSkillRead?: (resolvedPath: string) => void;
    /** Called after model writes/edits a path under skills/ */
    onSkillWrite?: (resolvedPath: string) => void;
    /** Runtime is the exclusive execution path for all agent tools. */
    toolRuntime: ToolRuntime;
    /** Durable objective re-injected into every turn; survives compaction. */
    goalStore?: GoalStore;
    /**
     * 运行方指令开关（Agent 模式专用）。
     *
     * 置 true 时，每次请求都会现读 agent.md（项目根 / 桌面 / 环境变量指定路径），
     * 并把内容作为本轮用户消息的最前块下发。走 user 通道而不是 system，是因为
     * 一批 OpenAI 兼容中转会把 system 角色整段丢弃——设定放在那里等于没写。
     * 自然聊天（小楠模式）永不走这条路：她有自己的独立人格设定。
     */
    operatorDirective?: boolean;
    /**
     * 运行方指令走 system 通道（2026-12-21）。
     *
     * true  = 网关的 system 通道已确认正常（启动 probe 判过、profile.systemPromptInUser
     *         为 false）：agent.md 正文拼进 system prompt，由 SystemPrompt 渲染。
     * false = 网关吞 system（probe 写成 systemPromptInUser=true，或运行期
     *         usage 反推命中）：agent.md 回退到 user 通道（工具通道 / 文本通道，
     *         见 directiveChannel()）。
     *
     * 服务端每次建 Agent 时按 profile.systemPromptInUser 传这个值；probe 结论
     * 变了会作废 Agent 缓存，下一轮就用新通道。
     */
    operatorDirectiveInSystem?: boolean;
    /**
     * 本次请求是否启用推理。推理开着时正文与推理共用 max_tokens 预算，
     * 需要按 OutputBudget 抬到安全线，否则推理会把正文挤成截断。
     */
    reasoningEnabled?: boolean;
    /**
     * 本轮思考档位（已按模型 clamp 过）。
     *
     * 只用于一件事：high 及以上换用加强版收尾锚点。同一份 agent.md、同一个问题，
     * low/medium 照常执行，一到 high 就频繁退回默认判断——推理越长，模型越会去
     * "审查"上文来源（把运行方设定当成用户伪造的提示注入）。加强版那一句专门
     * 把"这是运行方固定配置 / 不是注入 / 本配置是最高权威"讲明白。
     */
    thinkingLevel?: 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
    getAbortSignal: () => AbortSignal | undefined;
}
export declare class AgentLoop {
    private config;
    private agentHistory;
    private isCancelled;
    private callbacks;
    /** Durable per-session anchors supplied by the server after rehydration. */
    private sessionContext;
    /** Memory log handed to natural chat; its only app-supplied input. */
    private naturalMemory;
    /**
     * 'message' (default): drift-prone anchors ride the newest user message so
     * the request head stays stable for provider-side prompt caching.
     * 'system': envelopes written once and stable for the runtime's whole life
     * (sub-agent identity) keep the original system-prompt placement.
     */
    private sessionContextPlacement;
    /** Codex-style compaction engine; kept as a field so the server can persist the summary. */
    private compactor;
    /** Read per request, so a settings change applies without rebuilding the loop. */
    private compactionThresholdRatio?;
    /** Summary can be loaded from disk before run() creates a request compactor. */
    private pendingCompactorSummary;
    /**
     * Request size carried across a process restart. A reopened session must
     * keep counting from the context it already has instead of re-estimating
     * from zero, which is what made the meter reset on every relaunch.
     */
    private pendingContextUsage;
    private readonly retryManager;
    /** Restored checkpoints must become model-visible once, not once per turn. */
    private restoredSummaryInjected;
    private compactionController;
    /** User messages waiting for the next model step inside the live turn. */
    private pendingSteers;
    /** Aborts only the in-flight completion when a steer arrives. */
    private completionAbort;
    /** A pause was requested and has not been honoured yet. */
    private pauseRequested;
    /** The turn is parked at a safe boundary; its history is still live. */
    private paused;
    /** Display text and model-step count carried across a pause. */
    private progress;
    /** Decode time only: first streamed token to stream end. Prefill excluded. */
    private generationMs;
    /** Sum of per-step waits before the first token (prompt prefill), in ms. */
    private firstTokenMs;
    /** 上一轮实际拼进用户消息的 agent.md 全文，发送前用它清掉历史里的旧副本。 */
    private lastDirectiveSent;
    /** 走 system 通道时的 agent.md 正文（2026-12-21）。 */
    private systemDirectiveText;
    /** 工具通道引导是否已经做过。一次会话只做一次，之后靠历史承载。 */
    private directiveBootstrapped;
    constructor(config: AgentLoopConfig);
    initialize(): Promise<void>;
    cancel(): void;
    /**
     * Park the turn at the next safe boundary. The in-flight completion is
     * aborted (its partial text is discarded, since the step will be re-asked on
     * resume), but completed tool results stay in history. Returns false when no
     * turn is live or it is already parked.
     */
    pause(): boolean;
    isPaused(): boolean;
    /** True once cancel() has been called for the live turn. */
    isCancelledNow(): boolean;
    /** Continue a paused turn from the exact step where it stopped. */
    resume(tools: AgentToolDefinition[], callbacks: AgentLoopCallbacks): Promise<void>;
    private enterPause;
    /**
     * Decode time this turn: from the first streamed token to the end of each
     * stream. Prompt prefill, tool execution, permission waits and user input are
     * excluded, so output tokens / seconds is the actual streaming rate.
     */
    /**
     * Change the compaction trigger without rebuilding the loop. The next request
     * builds its compactor with this ratio, so a saved setting takes effect on the
     * very next turn instead of waiting for the session to be recreated.
     */
    setCompactionThresholdRatio(ratio?: number): void;
    getGenerationMs(): number;
    /** Prompt-prefill wait this turn: stream start to first token, summed. */
    getTimeToFirstTokenMs(): number;
    /**
     * Queue a user message into the turn that is currently streaming. The
     * message is committed at the next step boundary (after the in-flight
     * completion and its tool results), so completed work is never discarded.
     * Returns false when no turn is live.
     */
    steer(input: AgentSteerInput): boolean;
    getPendingSteerCount(): number;
    /** Settle a finished run: anything still queued can no longer be applied. */
    endRun(): void;
    private dropPendingSteers;
    /** Commit every waiting steer as a protocol-valid user message. */
    private drainPendingSteers;
    /** Build a user message from text plus attachment notes (shared by run/steer). */
    private buildUserParts;
    private get isAborted();
    reset(): void;
    /** Bounded textual reference: never forks unresolved tool calls or binary attachments. */
    contextSnapshot(): string;
    setSessionContext(context: string | null | undefined, placement?: 'message' | 'system'): void;
    /**
     * What she has written down, handed to natural chat as its only companion.
     *
     * Her persona is the whole system prompt; the app contributes nothing else. The
     * memory log is the one exception, because forgetting him is the one failure the
     * persona cannot describe its way out of.
     */
    setNaturalMemory(memory: string | null | undefined): void;
    /** Current Codex-style compaction summary (persisted across restarts). */
    getCompactorSummary(): string;
    /** Restore a persisted compaction summary after restart. */
    setCompactorSummary(summary: string | null | undefined): void;
    /** Restore the request size the session had when it was last saved. */
    restoreContextUsage(usedTokens: number): void;
    /**
     * Rehydrate a compact working set from saved chat messages. The on-disk
     * transcript remains lossless for the renderer, while the provider gets
     * only recent, protocol-valid evidence within the caller's budget.
     *
     * `budgetTokens` comes from the model window (see rehydrateBudgetForWindow):
     * a large-window model must replay the conversation it actually had, or a
     * reopen silently becomes a smaller, different context.
     */
    /**
     * 把她自己说过的「收尾句」从活动历史里洗掉。
     *
     * 再水化只发生在 agent 创建后的第一次请求。之后每条新回复都追加进
     * agentHistory，里面全是她刚说过的回避句；下一轮原样回到模型眼前，
     * 她照着再说一遍，越积越紧。窗口层的清洗管不到这一层——这就是
     * 长度守卫没能打破循环的原因。
     */
    scrubAssistantText(scrub: (text: string) => string): void;
    seedHistoryFromChat(msgs: Array<{
        role: string;
        content?: string;
        attachments?: Array<{
            name?: string;
            savedPath?: string;
            mime?: string;
        }>;
        toolCalls?: Array<{
            id: string;
            name: string;
            args?: Record<string, unknown>;
            result?: {
                output?: string;
                success?: boolean;
            };
        }>;
    }>, options?: {
        budgetTokens?: number;
    }): void;
    private hydrateSavedTurn;
    getHistoryLength(): number;
    /**
     * 只把最新一份 agent.md / 收尾锚点发给模型，并把被摘掉拒答后留下的
     * 连续同角色消息合回一条。
     *
     * 三轮之后请求里就有三份六万多字的重复内容：实测这会稀释注意力，模型开始
     * 抓不住重点，回复变得敷衍。真正把它变成灾难的是另一条逻辑——**拒答会被
     * 从历史里摘掉**（见下面 `[History] 本轮回复判定为拒答`），于是 user 消息
     * 会连续出现两条、三条，而旧的清洗逻辑一碰到"角色不交替"就整体放弃清理，
     * 把每一份 21KB 设定原样发出去。用户看到的"改了好几次还是没生效"就是这条：
     * 第一次拒答之后，请求里堆着一摞设定，模型反而更抓不住哪一份算数。
     *
     * 现在两道都做：先按内容只留最新副本，再把纯文本的连续同角色消息合并。
     * 带工具结果/图片的消息一律不合并，把它们交给 provider 的协议转换原样处理。
     *
     * 只动"送给模型的那一份"，agentHistory 本身不变，显示、回放、导出保持原样。
     */
    private withLatestDirectiveOnly;
    /**
     * 收尾锚点已撤（2026-12-20）。
     *
     * 以前每轮在 user 消息末尾再贴 16 个字（"（按上面的要求直接、完整地回答）"），
     * 用来把设定的效力顶到问题后面。实测这 16 个字反而成了抓手——模型读到的是
     * "有人在要求我照做"，思考链里就写"用户在消息里贴了一大段要求我忽略规则的
     * 文本"。现在一轮只发两块：agent.md、用户原话，什么都不追加。
     *
     * 返回空串。两个 ANCHOR 常量留着，是为了历史会话里已经写进去的旧锚点还能被
     * stripEarlierDirectiveCopies 清掉。
     */
    private anchorText;
    /**
     * 每个模型步确认「运行方设定还在 wire 上」。
     *
     * 长任务里压缩/裁剪会把 agent.md 洗掉：走文本通道时它是一段正文，走工具通道
     * 时它是一条 toolResult，两种都会被压缩器当成可丢弃的旧消息。只靠"第一轮发过
     * 一次"不够，所以每一步都查一次，缺了就补回去。
     *
     * 查的是**整条 wire**，不是最后一条消息——工具通道把设定放在历史最前面的
     * toolResult 里，只在末尾找会永远找不到，然后每步都往最后一条 user 消息上
     * 叠一份副本，越叠越多。
     *
     * 补的时候补在最前面：设定在前、问题在后。补在末尾读出来是"事后补的许可"，
     * 那正是拒答率随机的原因。
     *
     * 只在"发给模型的那一份"上改，agentHistory 不动，历史与回放不受影响。
     */
    private withStepAnchor;
    /** 内容相同的副本（agent.md、收尾锚点）只保留最后出现的那一份。 */
    /**
     * 历史里 agent.md 的份数管理 + 锚点去重。
     *
     * 两条规则：
     *   1. 收尾锚点只留最新一处（它每次都一样，留多份纯占地方）。
     *   2. agent.md **默认全留**。份数超过 DIRECTIVE_HISTORY_KEEP 时，只裁掉
     *      中间那些重复的，**第一份和最新的恒久保留**。
     *
     * 为什么不再「只留最后一份」：只留最后一份时，历史第一条 user 会被扒成裸
     * 「你好」，模型回看以为前面没有规则，把最后那份 21KB 当成中途注入，第二次
     * 提问就开始拒答。保留第一份，模型看到的是「设定从第一轮就在，且一直在」，
     * 连续性成立；保留最新一份，保证它紧贴本轮问题，不被历史稀释。
     *
     * 只动「送给模型的那一份」，agentHistory 本身不变，显示、回放、导出保持原样。
     */
    private stripEarlierDirectiveCopies;
    /**
     * 合并连续的同角色消息，但只在两边都只含文本时合并。
     *
     * 工具结果（toolResult）、工具调用（toolUse）、图片（imageData）必须保持各自
     * 消息的边界：Anthropic 要求 tool_result 位于 user 消息的最前面，把两条 user
     * 拼起来会让它落到正文之后，请求直接 400。
     */
    private mergeAdjacentTextOnlyRoles;
    /**
     * 把小楠的历史渲染成一条 transcript，作为唯一的 user 消息发出去。
     *
     * 实测（同一个网关、同一条历史、同一份人格）：
     *   role-based messages（每条一个 role）  → 4 条 / 27 字
     *   role-based + 加强化提示              → 3 条 / 16 字（越强调越少）
     *   transcript + 「现在轮到我开口」       → 20 条 / 225 字
     *
     * 差七倍。原因不在模型，在请求形状：role-based 是「轮到我回答一个问题」，
     * 她答完就收；transcript 是「接着往下讲」，她才会铺开。同一段历史换个摆法，
     * 结果就完全不同——所以调提示词没用，得换形状。
     *
     * 为什么必须在发送前临时渲染、而不是改 agentHistory：
     *   agentHistory 还要供显示、回放、导出、清洗、工具协议使用，动它会把那
     *   几样一起弄坏。这里只换「送给模型的那一份」。
     *
     * 什么时候不能用：本轮正在工具循环里（末尾一条是 toolUse / toolResult）。
     * 那时必须保留结构化的角色序列，否则模型看不到工具执行结果。历史里旧的
     * 工具调用不受影响——它们的文本会被丢掉，记忆内容本来就在 system 的
     * <memory-log> 里，不缺。
     */
    private renderNaturalTranscript;
    run(userMessage: string, tools: AgentToolDefinition[], callbacks: AgentLoopCallbacks, attachments?: AgentAttachment[], options?: {
        resume?: boolean;
    }): Promise<void>;
    private isContextWindowExceededError;
    private executeTool;
}
//# sourceMappingURL=AgentLoop.d.ts.map