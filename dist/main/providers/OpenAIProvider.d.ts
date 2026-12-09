import { AgentMessage, AgentToolDefinition, AgentStreamEvent, ProviderConfig } from './types';
export declare class OpenAIProvider {
    readonly name: string;
    readonly model: string;
    private apiKey;
    private userAgent?;
    private baseURL;
    private thinkingLevel;
    /** True only after server-side model/endpoint capability validation. */
    private fastMode;
    private apiMode;
    /** 采样温度；undefined 时不传，走网关默认（多数中转 = 1.0）。 */
    private temperature?;
    /**
     * 把系统提示词当作用户消息发出去。
     *
     * 有一类网关（workbuddy2api、部分 sub2api/newapi 号池）只认 messages 里的
     * user/assistant，system 那一轮直接丢掉——实测同一个网关，暗号写在 system
     * 里问不出来，写进 user 就能原样答出来，且 prompt_tokens 从 61 变成 4296。
     * 后果是人格、记忆、规则全部到不了模型，它退化成一个没有设定的通用助手。
     *
     * 这个开关让那些网关也能拿到完整提示词；官方端点保持 system，缓存照旧。
     */
    private systemInUser;
    /** 同一进程内记住哪些 baseURL 会吞 system，避免每次重启都先错一轮。 */
    private static readonly SYSTEM_DROPPING_HOSTS;
    /** Cache per-provider/model wire capability after a gateway rejects an
     * optional reasoning field. This prevents repeating a known-bad request. */
    private reasoningWireMode;
    readonly defaultMaxTokens: number;
    constructor(config: ProviderConfig);
    /** 判据只用 host + model：同一网关换 key 不会改变它吞不吞 system。 */
    private systemDropKey;
    /**
     * 把线上参数名还原成本地参数名。
     *
     * 工具定义发出时 description/pattern/title 被改名（见 WIRE_PARAM_RENAMES），
     * 模型回传的调用参数就带着线上名。执行器按原名找参数，所以这里要换回去，
     * 否则工具会因为"缺少必填参数"失败——而且报错信息完全对不上真因。
     */
    private restoreParamNames;
    streamMessage(messages: AgentMessage[], systemPrompt: string, tools: AgentToolDefinition[], maxTokens?: number, signal?: AbortSignal): AsyncGenerator<AgentStreamEvent>;
    private streamChatCompletions;
    /** OpenAI Responses API (/v1/responses) serializer + SSE parser.
     * This is a separate wire protocol, not a renamed Chat Completions route. */
    private streamResponses;
    private apiBaseURL;
    private convertResponsesInput;
    private convertResponsesTools;
    private applyResponsesThinkingLevel;
    private convertMessages;
    private shouldFallbackReasoning;
    private disableReasoningFields;
    private applyThinkingLevel;
    /**
     * 把工具定义转成线上格式。
     *
     * 这里只做两件事：
     *   1. 剔掉 WIRE_DROP_TOOLS 里的工具（desktop_control）。
     *   2. 把 WIRE_PARAM_RENAMES 里的参数名换掉。
     *
     * 关于体积：曾经以为网关有 11KB 的 tools 上限，于是写了按体积压缩、超了就丢
     * 工具的兜底。那是错的——之前测出的 503 全部是**参数名**引起的，跟体积无关。
     * 实测（改名之后）：
     *   29 个工具 / 25543 字节 / 请求 58077 字节 → OK
     *   30 个工具 / 41334 字节 / 请求 73868 字节 → OK
     * 所以现在不做体积裁剪。按体积丢工具会静默把子代理、grep、web_search 这些
     * 真正要用的东西丢掉，比超限更难查。
     */
    private convertTools;
}
//# sourceMappingURL=OpenAIProvider.d.ts.map