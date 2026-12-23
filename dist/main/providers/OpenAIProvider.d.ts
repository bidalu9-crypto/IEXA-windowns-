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
    /** Agent 路径：user 通道下把 system 并入第一条 user，不留「我记住了」那条回执。 */
    private mergeSystemIntoUser;
    /** 小楠（自然聊天）：system 未计入输入时只切 user 通道，不切合并投递。 */
    private readonly naturalChat;
    /** 运行期发现 system 被丢时通知上层写回配置（Agent 路径）。 */
    private onSystemChannelDropped?;
    /** 同一 provider 实例只回报一次，避免每一步重复写设置、重复作废缓存。 */
    private reportedSystemDrop;
    /** Cache per-provider/model wire capability after a gateway rejects an
     * optional reasoning field. This prevents repeating a known-bad request. */
    private reasoningWireMode;
    readonly defaultMaxTokens: number;
    constructor(config: ProviderConfig);
    /** 粗估历史消息占多少 token（只看文本与工具结果，够做量级判断）。 */
    private estimateHistoryTokens;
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