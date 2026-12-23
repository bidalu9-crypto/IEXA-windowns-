"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.OpenAIProvider = void 0;
const DiagnosticDecoder_1 = require("../encoding/DiagnosticDecoder");
const ProviderError_1 = require("./ProviderError");
// =============================================================================
// iExA PC - OpenAI Provider
// Mirrors iOS OpenAIProvider.swift + OpenAIAgentProvider.swift
// Uses OpenAI Chat Completions API with SSE streaming + tool calls
// =============================================================================
const types_1 = require("./types");
const ModelEndpoints_1 = require("./ModelEndpoints");
const stream_utils_1 = require("./stream-utils");
const ModelCapabilities_1 = require("./ModelCapabilities");
// =============================================================================
// 参数名改名表
//
// 本机网关（wb2api / cn:deepseek-v4.1-flash）对三个**参数名**直接返回 503
// `Invalid request parameters`，跟取值、类型、描述都无关——只认名字：
//
//   description / pattern / title
//
// 实测（一个 tool，只带 tool_title + 被测参数，其余完全相同）：
//   {pattern: {type:string, description:"x"}}  → 503
//   {q:       {type:string, description:"正则…"}} → OK
//   {pattern: {type:string}}（连描述都删掉）      → 503
//
// 后果很隐蔽：带这三个名的工具一被塞进 tools 数组，整轮请求就 503，模型根本
// 没被调用，界面上表现为"被拒绝""不生效"。grep/glob（pattern）、ask_user 和
// schedule_create（title）、bot_create（description）五个工具全中。
//
// 所以发送前改名，收到工具调用时再改回来。对模型来说参数叫什么无所谓，
// 对执行器必须原名。
// =============================================================================
const WIRE_PARAM_RENAMES = {
    pattern: 'regex_text',
    title: 'card_title',
    description: 'desc_text',
};
/** 反查表：线上名 → 原名。 */
const LOCAL_PARAM_NAMES = Object.fromEntries(Object.entries(WIRE_PARAM_RENAMES).map(([local, wire]) => [wire, local]));
// =============================================================================
// 不下发给模型的工具
//
// desktop_control 单个 schema 就 15790 字节（62 个参数：三种后端、focusPolicy、
// CDP、OCR、坐标、键盘…），比网关整个可用预算还大，带上它必然 503。
//
// 运行方明确说过：桌面控制是操控桌面的，不是用来看发送的图片的——看图是模型
// 自己多模态的能力。所以这个工具不需要下发给模型。
//
// 注意这只影响「发给模型的工具清单」，本地注册表里它还在，UI 和权限链路不受影响。
// =============================================================================
const WIRE_DROP_TOOLS = new Set(['desktop_control']);
/**
 * 把线上参数名还原成本地参数名。
 *
 * 工具定义发出时 description/pattern/title 被改名（见 WIRE_PARAM_RENAMES），
 * 模型回传的调用参数就带着线上名。执行器按原名找参数，所以这里要换回去，
 * 否则工具会因为"缺少必填参数"失败——而且报错信息完全对不上真因。
 *
 * 写成模块级函数而不是方法：调用点在嵌套的 async 生成器里，`this` 不一定绑到
 * provider 实例上。
 */
function restoreParamNames(args) {
    const out = {};
    let changed = false;
    for (const [key, value] of Object.entries(args || {})) {
        const local = LOCAL_PARAM_NAMES[key];
        if (local) {
            out[local] = value;
            changed = true;
        }
        else
            out[key] = value;
    }
    return changed ? out : args;
}
class OpenAIProvider {
    name;
    model;
    apiKey;
    userAgent;
    baseURL;
    thinkingLevel;
    /** True only after server-side model/endpoint capability validation. */
    fastMode;
    apiMode;
    /** 采样温度；undefined 时不传，走网关默认（多数中转 = 1.0）。 */
    temperature;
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
    systemInUser;
    /** Agent 路径：user 通道下把 system 并入第一条 user，不留「我记住了」那条回执。 */
    mergeSystemIntoUser;
    /** 小楠（自然聊天）：system 未计入输入时只切 user 通道，不切合并投递。 */
    naturalChat;
    /** 运行期发现 system 被丢时通知上层写回配置（Agent 路径）。 */
    onSystemChannelDropped;
    /** 同一 provider 实例只回报一次，避免每一步重复写设置、重复作废缓存。 */
    reportedSystemDrop = false;
    /** Cache per-provider/model wire capability after a gateway rejects an
     * optional reasoning field. This prevents repeating a known-bad request. */
    reasoningWireMode = 'full';
    defaultMaxTokens = 64000;
    constructor(config) {
        this.name = config.name || 'openai';
        this.model = config.model;
        this.apiKey = config.apiKey;
        this.userAgent = config.userAgent;
        this.baseURL = config.baseURL || 'https://api.openai.com';
        this.thinkingLevel = config.thinkingLevel || 'medium';
        this.fastMode = config.fastMode === true;
        this.apiMode = config.apiMode === 'responses' ? 'responses' : 'chat_completions';
        this.temperature = typeof config.temperature === 'number' && Number.isFinite(config.temperature)
            ? Math.min(2, Math.max(0, config.temperature))
            : undefined;
        this.systemInUser = config.systemPromptInUser === true;
        this.mergeSystemIntoUser = config.mergeSystemIntoUser === true;
        this.naturalChat = config.naturalChat === true;
        this.onSystemChannelDropped = config.onSystemChannelDropped;
    }
    /** 粗估历史消息占多少 token（只看文本与工具结果，够做量级判断）。 */
    estimateHistoryTokens(messages) {
        let chars = 0;
        for (const message of messages || []) {
            for (const part of message.parts || []) {
                if (part.type === 'text')
                    chars += String(part.text || '').length;
                else if (part.type === 'toolResult')
                    chars += String(part.content || '').length;
            }
        }
        return Math.ceil(chars / 2);
    }
    /** 判据只用 host + model：同一网关换 key 不会改变它吞不吞 system。 */
    systemDropKey() {
        try {
            return new URL(this.baseURL).host + '|' + this.model;
        }
        catch {
            return this.baseURL + '|' + this.model;
        }
    }
    /**
     * 把线上参数名还原成本地参数名。
     *
     * 工具定义发出时 description/pattern/title 被改名（见 WIRE_PARAM_RENAMES），
     * 模型回传的调用参数就带着线上名。执行器按原名找参数，所以这里要换回去，
     * 否则工具会因为"缺少必填参数"失败——而且报错信息完全对不上真因。
     */
    restoreParamNames(args) {
        const entries = Object.entries(args || {});
        let changed = false;
        const out = {};
        for (const [key, value] of entries) {
            const local = LOCAL_PARAM_NAMES[key];
            if (local) {
                out[local] = value;
                changed = true;
            }
            else
                out[key] = value;
        }
        return changed ? out : args;
    }
    async *streamMessage(messages, systemPrompt, tools, maxTokens = 64000, signal) {
        if (this.apiMode === 'responses') {
            yield* this.streamResponses(messages, systemPrompt, tools, maxTokens, signal);
            return;
        }
        yield* this.streamChatCompletions(messages, systemPrompt, tools, maxTokens, signal);
    }
    async *streamChatCompletions(messages, systemPrompt, tools, maxTokens = 64000, signal) {
        const openaiMessages = this.convertMessages(messages, systemPrompt);
        const openaiTools = this.convertTools(tools);
        const body = {
            model: this.model,
            max_tokens: maxTokens,
            messages: openaiMessages,
            stream: true,
            stream_options: { include_usage: true },
        };
        // 温度：只在明确配置时下发。不传走网关默认，各家默认不同（多数中转 1.0）。
        if (this.temperature !== undefined)
            body.temperature = this.temperature;
        // iOS-style thinking / reasoning effort for OpenAI-compatible APIs
        // (o-series, GPT-5, Grok reasoning, many Chinese reverse proxies)
        this.applyThinkingLevel(body);
        // Codex CLI Fast Mode uses the real wire value `priority`, not `fast`.
        // It is injected only when the session profile explicitly declared endpoint
        // support; unsupported gateways must reject it visibly rather than silently
        // pretending the request ran in Fast mode.
        if (this.fastMode)
            body.service_tier = 'priority';
        if (openaiTools.length > 0) {
            body.tools = openaiTools;
            body.tool_choice = 'auto';
        }
        const apiURL = (0, ModelEndpoints_1.modelEndpoint)(this.baseURL, 'chat/completions');
        let response = await (0, stream_utils_1.fetchWithRetry)(apiURL, {
            method: 'POST',
            userAgent: this.userAgent,
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${this.apiKey}`,
            },
            body: JSON.stringify(body),
            signal,
        });
        if (!response.ok) {
            let errorText = await (0, DiagnosticDecoder_1.readDiagnosticResponse)(response);
            if (this.shouldFallbackReasoning(response.status, errorText, body)) {
                this.disableReasoningFields(body);
                response = await (0, stream_utils_1.fetchWithRetry)(apiURL, {
                    method: 'POST',
                    userAgent: this.userAgent,
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${this.apiKey}`,
                    },
                    body: JSON.stringify(body),
                    signal,
                });
                if (response.ok) {
                    // The gateway accepted the same request after removing optional
                    // reasoning fields; keep the successful mode cached for this profile.
                }
                else {
                    errorText = await (0, DiagnosticDecoder_1.readDiagnosticResponse)(response);
                }
            }
            if (!response.ok) {
                if (this.fastMode && [400, 422].includes(response.status) && /service[_ ]?tier|priority|tier/i.test(errorText)) {
                    throw new ProviderError_1.ProviderError(`HTTP_${response.status}`, `Fast 模式请求被当前模型端点拒绝（service_tier: priority）：${errorText}`, false, response.status);
                }
                throw ProviderError_1.ProviderError.http(response.status, errorText, 'OpenAI');
            }
        }
        const reader = response.body?.getReader();
        if (!reader)
            throw new Error('No response body');
        let currentToolId = null;
        let currentToolName = null;
        let currentToolArgs = '';
        let inputTokens = 0;
        let outputTokens = 0;
        let startedText = false;
        let reasoningContent = '';
        let emittedReasoningContent = false;
        // Wait for the terminal [DONE]/stream close: usage may arrive after the
        // chunk that contains finish_reason.
        let pendingStopReason = null;
        // Track tool calls by index
        const toolCalls = new Map();
        try {
            for await (const frame of (0, stream_utils_1.readSSEFrames)(reader, signal)) {
                const data = frame.data;
                if (data === '[DONE]') {
                    for (const [, entry] of toolCalls) {
                        if (!entry.id || !entry.name || entry.completed)
                            continue;
                        entry.completed = true;
                        let args = {};
                        let parseError;
                        try {
                            const parsed = JSON.parse(entry.args || '{}');
                            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
                                throw new Error('tool arguments must be a JSON object');
                            args = parsed;
                        }
                        catch (error) {
                            parseError = error.message || 'invalid JSON';
                        }
                        yield { type: 'toolCallComplete', id: entry.id, name: entry.name, args: restoreParamNames(args), ...(parseError ? { parseError } : {}) };
                    }
                    if (reasoningContent && !emittedReasoningContent) {
                        emittedReasoningContent = true;
                        yield { type: 'reasoningContent', content: reasoningContent };
                    }
                    yield { type: 'done', stopReason: pendingStopReason || 'endTurn' };
                    return;
                }
                try {
                    const event = JSON.parse(data);
                    ProviderError_1.ProviderError.throwIfErrorFrame(event, frame.event);
                    // OpenAI-compatible APIs commonly put cumulative usage in the final
                    // SSE frame with an empty `choices` array. Process usage before
                    // ignoring non-content frames so it reaches the persistent ledger.
                    if (event.usage) {
                        const reportedInput = Number(event.usage.prompt_tokens || event.usage.input_tokens || 0);
                        // 运行期自检：system 明明在场，网关报的 prompt_tokens 却连「历史 +
                        // system」应占的一小部分都不够，说明 system 那一截没被算进去。
                        //
                        // 为什么 Agent 模式需要这条：probeSystemChannel 只在启动/保存时探一次，
                        // 探失败（网络抖动）或网关换行为时不会重试；AgentRuntime 又把 provider
                        // 缓存在 agentCache 里，探到之后也未必读得到新配置。实测表现为
                        // 「同一网关、同一问题，有时喊爸爸、有时拒绝」——system 被吞的那一轮
                        // 整份设定到不了模型，它把 user 里的大段规则当成越狱注入。
                        //
                        // 判定必须防缓存误伤：命中缓存时 prompt_tokens 只算未命中部分，所以
                        // 有 cache 回执直接跳过。判定后再看一次 reportedInput 是否真的小得
                        // 离谱（少于总估算的三成），太小才是吞了。
                        const cachedInput = Number(event.usage.prompt_cache_hit_tokens
                            ?? event.usage.prompt_tokens_details?.cached_tokens
                            ?? event.usage.cache_read_input_tokens
                            ?? 0);
                        if (!this.systemInUser && !this.reportedSystemDrop && systemPrompt.length > 1500
                            && reportedInput > 0 && cachedInput <= 0 && this.onSystemChannelDropped) {
                            const expected = Math.ceil(systemPrompt.length / 2) + this.estimateHistoryTokens(messages);
                            if (reportedInput < expected * 0.3) {
                                this.reportedSystemDrop = true;
                                this.systemInUser = true;
                                // 只有 Agent 路径才顺手切「合并投递」；小楠的请求形状保持原样
                                // （user(systemPrompt) + assistant 回执 + user(transcript)，之前验过）。
                                if (!this.naturalChat)
                                    this.mergeSystemIntoUser = true;
                                console.warn(`[OpenAIProvider] ${this.systemDropKey()} 本轮 system 未被计入输入 `
                                    + `(prompt_tokens=${reportedInput} < 估算 ${expected} 的 30%)，`
                                    + '本实例后续步骤改走 user 通道，并通知上层写回配置。');
                                try {
                                    this.onSystemChannelDropped?.();
                                }
                                catch { /* 写回失败不影响本轮 */ }
                            }
                        }
                        outputTokens = event.usage.completion_tokens || event.usage.output_tokens || 0;
                        // Cache receipts: DeepSeek reports prompt_cache_hit_tokens; OpenAI
                        // and most compatible gateways use prompt_tokens_details.cached_tokens.
                        // Surfacing the number end-to-end makes a dead prefix cache visible
                        // instead of silently re-billing the full prompt on every call.
                        const cacheHint = event.usage.prompt_cache_hit_tokens
                            ?? event.usage.prompt_tokens_details?.cached_tokens
                            ?? event.usage.cache_read_input_tokens;
                        if (typeof cacheHint === 'number' && Number.isFinite(cacheHint) && cacheHint >= 0) {
                            // inputTokens is the WHOLE prompt with the cached span inside it,
                            // which is the same meaning Anthropic is normalised to, so the
                            // cache share is simply cache / input.
                            const cacheRead = Math.min(cacheHint, reportedInput || cacheHint);
                            inputTokens = reportedInput;
                            yield { type: 'usage', usage: { inputTokens, outputTokens, cacheReadInputTokens: cacheRead } };
                        }
                        else {
                            inputTokens = reportedInput;
                            yield { type: 'usage', usage: { inputTokens, outputTokens } };
                        }
                    }
                    const choice = event.choices?.[0];
                    if (!choice)
                        continue;
                    const delta = choice.delta || {};
                    // Handle tool calls — emit contentBlockStart ASAP so UI shows a live step
                    // (mirrors iOS ToolCapsule / contentBlockStart.toolUse behaviour).
                    if (delta.tool_calls) {
                        for (const tc of delta.tool_calls) {
                            const idx = tc.index;
                            if (!toolCalls.has(idx)) {
                                const provisionalId = tc.id || ('openai_tool_' + idx + '_' + Date.now());
                                toolCalls.set(idx, {
                                    id: provisionalId,
                                    name: tc.function?.name || '',
                                    args: '',
                                    started: false,
                                    completed: false,
                                });
                            }
                            const entry = toolCalls.get(idx);
                            // Freeze id after the live step is created so UI can bind continuously.
                            if (tc.id && !entry.started)
                                entry.id = tc.id;
                            if (tc.function?.name)
                                entry.name = tc.function.name;
                            // Fire start once we know the tool name
                            if (!entry.started && entry.name) {
                                entry.started = true;
                                yield {
                                    type: 'contentBlockStart',
                                    block: { type: 'toolUse', id: entry.id, name: entry.name },
                                };
                            }
                            if (tc.function?.arguments) {
                                entry.args += tc.function.arguments;
                                if (!entry.started && entry.name) {
                                    entry.started = true;
                                    yield {
                                        type: 'contentBlockStart',
                                        block: { type: 'toolUse', id: entry.id, name: entry.name },
                                    };
                                }
                                if (entry.name) {
                                    yield {
                                        type: 'toolInputDelta',
                                        name: entry.name,
                                        accumulated: entry.args,
                                        id: entry.id,
                                    };
                                }
                            }
                        }
                    }
                    // Legacy Chat Completions gateways stream a single function call
                    // as `delta.function_call` instead of the newer tool_calls array.
                    // Normalize it into the same index-0 accumulator so old models
                    // still execute through the common AgentLoop path.
                    if (delta.function_call) {
                        const fc = delta.function_call;
                        if (!toolCalls.has(0)) {
                            toolCalls.set(0, {
                                id: 'openai_function_' + Date.now(),
                                name: fc.name || '',
                                args: '',
                                started: false,
                                completed: false,
                            });
                        }
                        const entry = toolCalls.get(0);
                        if (fc.name)
                            entry.name = fc.name;
                        if (!entry.started && entry.name) {
                            entry.started = true;
                            yield { type: 'contentBlockStart', block: { type: 'toolUse', id: entry.id, name: entry.name } };
                        }
                        if (fc.arguments) {
                            entry.args += fc.arguments;
                            if (entry.name)
                                yield { type: 'toolInputDelta', name: entry.name, accumulated: entry.args, id: entry.id };
                        }
                    }
                    // Reasoning / thinking deltas (OpenAI o-series, DeepSeek-R1, Grok, proxies)
                    const reasoningText = (typeof delta.reasoning_content === 'string' && delta.reasoning_content) ||
                        (typeof delta.reasoning === 'string' && delta.reasoning) ||
                        (typeof delta.thinking === 'string' && delta.thinking) ||
                        '';
                    if (typeof delta.reasoning_content === 'string')
                        reasoningContent += delta.reasoning_content;
                    else if (typeof delta.reasoning === 'string')
                        reasoningContent += delta.reasoning;
                    else if (typeof delta.thinking === 'string')
                        reasoningContent += delta.thinking;
                    // Some OpenAI-compatible gateways emit reasoning_content even when
                    // their disable flag is ignored. "off" is a local hard boundary:
                    // never forward that stream to the application/UI.
                    if (reasoningText && this.thinkingLevel !== 'off') {
                        yield { type: 'thinkingDelta', text: reasoningText };
                    }
                    // Handle text content
                    if (delta.content) {
                        if (!startedText) {
                            startedText = true;
                            yield { type: 'contentBlockStart', block: { type: 'text' } };
                        }
                        yield { type: 'textDelta', text: delta.content };
                    }
                    // Handle finish
                    if (choice.finish_reason) {
                        if (choice.finish_reason === 'tool_calls' || choice.finish_reason === 'function_call') {
                            // Emit toolCallComplete for each completed tool call
                            for (const [, entry] of toolCalls) {
                                if (entry.id && entry.name && !entry.completed) {
                                    entry.completed = true;
                                    let args = {};
                                    let parseError;
                                    try {
                                        const parsed = JSON.parse(entry.args || '{}');
                                        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
                                            throw new Error('tool arguments must be a JSON object');
                                        args = parsed;
                                    }
                                    catch (error) {
                                        parseError = error.message || 'invalid JSON';
                                    }
                                    yield { type: 'toolCallComplete', id: entry.id, name: entry.name, args: restoreParamNames(args), ...(parseError ? { parseError } : {}) };
                                }
                            }
                        }
                        // Do not end the generator here. With `include_usage`, many
                        // OpenAI-compatible APIs send usage in the following empty-choice
                        // SSE frame. It is handled above before this stream terminates.
                        pendingStopReason = 'endTurn';
                        if (choice.finish_reason === 'tool_calls' || choice.finish_reason === 'function_call')
                            pendingStopReason = 'toolUse';
                        else if (choice.finish_reason === 'length')
                            pendingStopReason = 'maxTokens';
                    }
                }
                catch (e) {
                    if (e instanceof SyntaxError)
                        continue;
                    throw e;
                }
            }
            // Gracefully handle providers that close the stream without [DONE].
            for (const [, entry] of toolCalls) {
                if (!entry.id || !entry.name || entry.completed)
                    continue;
                entry.completed = true;
                let args = {};
                let parseError;
                try {
                    const parsed = JSON.parse(entry.args || '{}');
                    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
                        throw new Error('tool arguments must be a JSON object');
                    args = parsed;
                }
                catch (error) {
                    parseError = error.message || 'invalid JSON';
                }
                yield { type: 'toolCallComplete', id: entry.id, name: entry.name, args: restoreParamNames(args), ...(parseError ? { parseError } : {}) };
            }
            if (reasoningContent && !emittedReasoningContent) {
                emittedReasoningContent = true;
                yield { type: 'reasoningContent', content: reasoningContent };
            }
            if (pendingStopReason)
                yield { type: 'done', stopReason: pendingStopReason };
            else
                throw new ProviderError_1.ProviderError('STREAM_TERMINATED', 'Provider stream terminated before completion', true);
        }
        finally {
            reader.releaseLock();
        }
    }
    /** OpenAI Responses API (/v1/responses) serializer + SSE parser.
     * This is a separate wire protocol, not a renamed Chat Completions route. */
    async *streamResponses(messages, systemPrompt, tools, maxTokens, signal) {
        const body = {
            model: this.model,
            input: this.convertResponsesInput(messages),
            stream: true,
            store: false,
            parallel_tool_calls: true,
        };
        if (systemPrompt)
            body.instructions = systemPrompt;
        if (maxTokens > 0)
            body.max_output_tokens = maxTokens;
        if (this.fastMode)
            body.service_tier = 'priority';
        this.applyResponsesThinkingLevel(body);
        const responseTools = this.convertResponsesTools(tools);
        if (responseTools.length) {
            body.tools = responseTools;
            body.tool_choice = 'auto';
        }
        let response = await (0, stream_utils_1.fetchWithRetry)((0, ModelEndpoints_1.modelEndpoint)(this.baseURL, 'responses'), {
            method: 'POST',
            userAgent: this.userAgent,
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${this.apiKey}` },
            body: JSON.stringify(body),
            signal,
        });
        if (!response.ok) {
            let errorText = await (0, DiagnosticDecoder_1.readDiagnosticResponse)(response);
            if (this.shouldFallbackReasoning(response.status, errorText, body)) {
                this.disableReasoningFields(body);
                response = await (0, stream_utils_1.fetchWithRetry)((0, ModelEndpoints_1.modelEndpoint)(this.baseURL, 'responses'), {
                    method: 'POST',
                    userAgent: this.userAgent,
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${this.apiKey}` },
                    body: JSON.stringify(body),
                    signal,
                });
                if (!response.ok)
                    errorText = await (0, DiagnosticDecoder_1.readDiagnosticResponse)(response);
            }
            if (!response.ok) {
                if (this.fastMode && [400, 422].includes(response.status) && /service[_ ]?tier|priority|tier/i.test(errorText)) {
                    throw new ProviderError_1.ProviderError(`HTTP_${response.status}`, `Fast 模式请求被当前模型端点拒绝（service_tier: priority）：${errorText}`, false, response.status);
                }
                throw ProviderError_1.ProviderError.http(response.status, errorText, 'OpenAI Responses');
            }
        }
        const reader = response.body?.getReader();
        if (!reader)
            throw new Error('No response body');
        let startedText = false;
        let emittedDone = false;
        // A completed reasoning item repeats the entire summary after streaming
        // deltas. Retain this flag to use it only as a fallback, not duplicate UI.
        let sawReasoningDelta = false;
        const calls = new Map();
        const ensureCall = (item) => {
            const id = String(item.item_id || item.id || item.call_id || `response_call_${calls.size}_${Date.now()}`);
            let call = calls.get(id);
            if (!call) {
                call = { id, callId: String(item.call_id || id), name: String(item.name || ''), args: '', started: false, completed: false };
                calls.set(id, call);
            }
            if (typeof item.call_id === 'string')
                call.callId = item.call_id;
            if (typeof item.name === 'string')
                call.name = item.name;
            return call;
        };
        const finishCall = async function* (call) {
            if (call.completed || !call.name)
                return;
            call.completed = true;
            let args = {};
            let parseError;
            try {
                const parsed = JSON.parse(call.args || '{}');
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
                    throw new Error('tool arguments must be a JSON object');
                args = parsed;
            }
            catch (error) {
                parseError = error.message || 'invalid JSON';
            }
            // callId is the Responses protocol link; preserve it as the tool ID for replay.
            yield { type: 'toolCallComplete', id: call.callId, name: call.name, args: restoreParamNames(args), ...(parseError ? { parseError } : {}) };
        };
        try {
            for await (const frame of (0, stream_utils_1.readSSEFrames)(reader, signal)) {
                const eventType = frame.event;
                const payload = frame.data;
                if (!payload || payload === '[DONE]')
                    continue;
                let event;
                try {
                    event = JSON.parse(payload);
                }
                catch {
                    continue;
                }
                ProviderError_1.ProviderError.throwIfErrorFrame(event, eventType);
                const type = String(event.type || eventType || '');
                if (type === 'response.output_text.delta') {
                    const delta = String(event.delta || '');
                    if (delta) {
                        if (!startedText) {
                            startedText = true;
                            yield { type: 'contentBlockStart', block: { type: 'text' } };
                        }
                        yield { type: 'textDelta', text: delta };
                    }
                    continue;
                }
                if ((type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') && this.thinkingLevel !== 'off') {
                    const delta = String(event.delta || '');
                    if (delta) {
                        sawReasoningDelta = true;
                        yield { type: 'thinkingDelta', text: delta };
                    }
                    continue;
                }
                if (type === 'response.output_item.added') {
                    const item = (event.item || {});
                    if (item.type === 'function_call') {
                        const call = ensureCall(item);
                        if (!call.started && call.name) {
                            call.started = true;
                            yield { type: 'contentBlockStart', block: { type: 'toolUse', id: call.callId, name: call.name } };
                        }
                    }
                    continue;
                }
                if (type === 'response.function_call_arguments.delta') {
                    const call = ensureCall(event);
                    const delta = String(event.delta || '');
                    call.args += delta;
                    if (!call.started && call.name) {
                        call.started = true;
                        yield { type: 'contentBlockStart', block: { type: 'toolUse', id: call.callId, name: call.name } };
                    }
                    if (call.name)
                        yield { type: 'toolInputDelta', id: call.callId, name: call.name, accumulated: call.args };
                    continue;
                }
                if (type === 'response.function_call_arguments.done') {
                    const call = ensureCall(event);
                    if (typeof event.arguments === 'string')
                        call.args = event.arguments;
                    if (!call.started && call.name) {
                        call.started = true;
                        yield { type: 'contentBlockStart', block: { type: 'toolUse', id: call.callId, name: call.name } };
                    }
                    yield* finishCall(call);
                    continue;
                }
                if (type === 'response.reasoning_summary_text.done' || type === 'response.reasoning_text.done') {
                    // The done event normally repeats the text emitted by delta frames;
                    // use it only when a gateway skipped streaming deltas entirely.
                    const text = String(event.text || event.summary || event.delta || '');
                    if (text && this.thinkingLevel !== 'off' && !sawReasoningDelta) {
                        yield { type: 'thinkingDelta', text };
                    }
                    continue;
                }
                if (type === 'response.output_item.done') {
                    const item = (event.item || {});
                    if (item.type === 'reasoning' && this.thinkingLevel !== 'off' && !sawReasoningDelta) {
                        const summary = Array.isArray(item.summary)
                            ? item.summary.map((part) => String(part?.text || '')).filter(Boolean).join('\n')
                            : String(item.summary || '');
                        if (summary)
                            yield { type: 'thinkingDelta', text: summary };
                    }
                    if (item.type === 'function_call') {
                        const call = ensureCall(item);
                        if (typeof item.arguments === 'string')
                            call.args = item.arguments;
                        if (!call.started && call.name) {
                            call.started = true;
                            yield { type: 'contentBlockStart', block: { type: 'toolUse', id: call.callId, name: call.name } };
                        }
                        yield* finishCall(call);
                    }
                    continue;
                }
                if (type === 'response.completed' || (type === 'response.incomplete' && event.response?.incomplete_details?.reason === 'max_output_tokens')) {
                    const completed = (event.response || {});
                    const usage = completed.usage || event.usage;
                    if (usage) {
                        const responsePromptTokens = Number(usage.input_tokens || usage.prompt_tokens || 0);
                        const responseOutputTokens = Number(usage.output_tokens || usage.completion_tokens || 0);
                        // Responses API exposes cache hits under input_tokens_details. Same
                        // rule as the streaming path: inputTokens is the whole prompt and
                        // the cached span is reported next to it.
                        const cacheHint = usage.input_tokens_details?.cached_tokens ?? usage.prompt_tokens_details?.cached_tokens;
                        if (typeof cacheHint === 'number' && Number.isFinite(cacheHint) && cacheHint >= 0) {
                            const cacheRead = Math.min(cacheHint, responsePromptTokens || cacheHint);
                            yield { type: 'usage', usage: { inputTokens: responsePromptTokens, outputTokens: responseOutputTokens, cacheReadInputTokens: cacheRead } };
                        }
                        else {
                            yield { type: 'usage', usage: { inputTokens: responsePromptTokens, outputTokens: responseOutputTokens } };
                        }
                    }
                    for (const call of calls.values())
                        yield* finishCall(call);
                    emittedDone = true;
                    yield { type: 'done', stopReason: type === 'response.incomplete' ? 'maxTokens' : calls.size ? 'toolUse' : 'endTurn' };
                    return;
                }
            }
            // 网关在最后一个事件之前关连接是常态：不少中转只发到
            // response.output_item.done 就断开，根本不发 response.completed。
            // 只要这一轮没有「已开始但没结束」的工具调用，已经送达的内容就是完整
            // 回复——把它当正常结束，比整轮作废、让用户看着半截回复被抹掉要好。
            if (!emittedDone) {
                const pendingTool = [...calls.values()].some((call) => call.started && !call.completed);
                const delivered = startedText || sawReasoningDelta || calls.size > 0;
                if (pendingTool || !delivered) {
                    throw new ProviderError_1.ProviderError('STREAM_TERMINATED', 'Responses stream terminated before completion', true);
                }
                for (const call of calls.values())
                    yield* finishCall(call);
                yield { type: 'done', stopReason: calls.size ? 'toolUse' : 'endTurn' };
            }
        }
        finally {
            reader.releaseLock();
        }
    }
    convertResponsesInput(messages) {
        const result = [];
        for (const message of messages) {
            const text = [];
            const images = [];
            const calls = [];
            const outputs = [];
            for (const part of message.parts) {
                if (part.type === 'text')
                    text.push(part.text);
                else if (part.type === 'imageData')
                    images.push({ type: 'input_image', image_url: `data:${part.mimeType};base64,${part.data.toString('base64')}` });
                else if (part.type === 'toolUse')
                    calls.push({ type: 'function_call', call_id: part.id, name: part.name, arguments: JSON.stringify(part.input) });
                else if (part.type === 'toolResult')
                    outputs.push({ type: 'function_call_output', call_id: part.id, output: part.content });
            }
            // Function outputs must immediately follow their function calls. Any
            // screenshot produced by that tool is a subsequent user image.
            if (message.role === 'user')
                result.push(...outputs);
            if (text.length || images.length) {
                const content = [];
                if (text.length)
                    content.push({ type: message.role === 'user' ? 'input_text' : 'output_text', text: text.join('') });
                content.push(...images);
                result.push({ role: message.role, content });
            }
            result.push(...calls);
            if (message.role !== 'user')
                result.push(...outputs);
        }
        return result;
    }
    convertResponsesTools(tools) {
        return tools.map((tool) => ({
            type: 'function', name: tool.name, description: tool.description,
            parameters: { type: 'object', properties: Object.fromEntries(Object.entries(tool.parameters).map(([key, param]) => [key, (0, types_1.toolParamSchema)(param)])), required: tool.required },
        }));
    }
    applyResponsesThinkingLevel(body) {
        if (this.reasoningWireMode === 'plain' || this.thinkingLevel === 'off')
            return;
        const model = this.model.toLowerCase();
        const claude = (0, ModelCapabilities_1.claudeThinkingCap)(this.name, model);
        if (claude) {
            if (claude !== 'off')
                body.reasoning = { effort: this.thinkingLevel === 'ultra' ? 'max' : this.thinkingLevel };
            return;
        }
        const isDeepSeekV4 = model.includes('deepseek-v4');
        if (!(0, ModelCapabilities_1.isGptReasoningModel)(model) && !(0, ModelCapabilities_1.isGlm53FlashModel)(model) && !isDeepSeekV4 && !/o[1-9]|reason|codex/.test(model))
            return;
        // 一对一：每个档位发送同名值。以前 xhigh/max/ultra 全部折成 `high`，
        // 界面上「超高」永远选不出效果，档位是装饰。Responses 端点接受
        // minimal/low/medium/high/xhigh/max，不认识的值由 shouldFallbackReasoning
        // 在 400/422 时摘掉推理字段重发，不会把整轮打死。
        const effort = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max', ultra: 'max' };
        // DeepSeek V4 走 Responses 时同样要真的把档位发出去，否则这个模型配
        // Responses 接口就等于没有思考档位。它只认 effort，不认 summary。
        if (isDeepSeekV4) {
            body.reasoning = { effort: effort[this.thinkingLevel] || 'medium' };
            return;
        }
        // Responses does not stream a displayable reasoning trace by default. Ask
        // for the model-produced summary so the UI can render a thinking block,
        // without exposing the encrypted private chain of thought.
        body.reasoning = { effort: effort[this.thinkingLevel] || 'medium', summary: 'auto' };
    }
    convertMessages(messages, systemPrompt) {
        const result = [];
        // Agent 路径合并模式：system 段不单独成轮，直接并进本次请求里第一条 user
        // 消息的开头。模型看到的是一条连续文本（配置 + 运行方设定 + 问题），
        // 不会把孤零零的设定轮当成"别人塞进来的越狱指令"。
        let mergeSystemPending = this.mergeSystemIntoUser ? systemPrompt : '';
        let lastTextUserIndex = -1;
        // System message
        if (systemPrompt && !mergeSystemPending) {
            if (this.systemInUser) {
                // 网关吞 system：把提示词作为第一轮 user 发出去，再补一句极短的
                // assistant 回执，让消息序列仍然从 user 开始、保持 user/assistant 交替。
                // 少了这句回执，有的网关会把「两条 user 相邻」当成格式错误。
                result.push({ role: 'user', content: systemPrompt });
                result.push({ role: 'assistant', content: '嗯，我记住了。' });
            }
            else {
                result.push({ role: 'system', content: systemPrompt });
            }
        }
        for (const msg of messages) {
            if (msg.role === 'user') {
                const contentParts = [];
                const toolResults = [];
                for (const part of msg.parts) {
                    if (part.type === 'text') {
                        contentParts.push({ type: 'text', text: part.text });
                    }
                    else if (part.type === 'toolResult') {
                        toolResults.push({
                            role: 'tool',
                            tool_call_id: part.id,
                            content: part.content,
                        });
                    }
                    else if (part.type === 'imageData') {
                        contentParts.push({
                            type: 'image_url',
                            image_url: {
                                url: `data:${part.mimeType};base64,${part.data.toString('base64')}`,
                            },
                        });
                    }
                }
                for (const tr of toolResults) {
                    result.push(tr);
                }
                if (contentParts.length > 0) {
                    result.push({ role: 'user', content: contentParts });
                    if (mergeSystemPending)
                        lastTextUserIndex = result.length - 1;
                }
            }
            else if (msg.role === 'assistant') {
                // Build assistant message with potential tool_calls
                const contentParts = [];
                const toolCalls = [];
                for (const part of msg.parts) {
                    if (part.type === 'text') {
                        contentParts.push(part.text);
                    }
                    else if (part.type === 'toolUse') {
                        toolCalls.push({
                            id: part.id,
                            type: 'function',
                            function: {
                                name: part.name,
                                arguments: JSON.stringify(part.input),
                            },
                        });
                    }
                }
                const assistantMsg = {
                    role: 'assistant',
                    content: contentParts.join('') || null,
                };
                // Only DeepSeek/R1-style Chat Completions gateways require the opaque
                // reasoning field to be echoed with a tool call. OpenAI's native
                // Chat/Responses contracts reject unknown assistant fields, so do not
                // replay it across unrelated model families.
                if (msg.reasoningContent && /deepseek|(?:^|[-/])r1(?:[-/]|$)|reason(?:ing)?|thinking/.test(this.model.toLowerCase())) {
                    assistantMsg.reasoning_content = msg.reasoningContent;
                }
                if (toolCalls.length > 0) {
                    assistantMsg.tool_calls = toolCalls;
                }
                result.push(assistantMsg);
            }
        }
        // 没有任何 user 消息可挂（例如只有 tool 结果的极端情况）：单独补一条，
        // 保证配置不因合并模式而整段丢失。
        if (mergeSystemPending) {
            if (lastTextUserIndex >= 0) {
                // 合并模式：配置段贴在**最后一条** user 消息最前面。贴第一条会让设定和
                // 问题之间隔着整段会话历史，长对话里衰减得厉害；贴最后一条，模型读到的
                // 顺序永远是「配置 + 运行方设定 + 本轮问题」，每次都是刚出炉的。
                const target = result[lastTextUserIndex];
                if (Array.isArray(target.content)) {
                    target.content = [{ type: 'text', text: systemPrompt }, ...target.content];
                }
            }
            else {
                result.push({ role: 'user', content: [{ type: 'text', text: mergeSystemPending }] });
            }
        }
        return result;
    }
    shouldFallbackReasoning(status, errorText, body) {
        if (this.reasoningWireMode !== 'full' || ![400, 422].includes(status))
            return false;
        const hasReasoningFields = ['reasoning_effort', 'reasoning', 'thinking', 'enable_thinking', 'thinking_budget']
            .some((key) => key in body);
        return hasReasoningFields && /reasoning|thinking|enable_thinking|thinking_budget/i.test(errorText) &&
            /unsupported|unknown|invalid|not supported|not allowed|unexpected|unrecognized|extra|parameter|field/i.test(errorText);
    }
    disableReasoningFields(body) {
        delete body.reasoning_effort;
        delete body.reasoning;
        delete body.thinking;
        delete body.enable_thinking;
        delete body.thinking_budget;
        this.reasoningWireMode = 'plain';
    }
    applyThinkingLevel(body) {
        if (this.reasoningWireMode === 'plain')
            return;
        const level = this.thinkingLevel || 'medium';
        const model = (this.model || '').toLowerCase();
        const provider = (this.name || '').toLowerCase();
        const claude = (0, ModelCapabilities_1.claudeThinkingCap)(provider, model);
        if (claude) {
            // Claude aliases containing `thinking` must not get DeepSeek-specific flags.
            if (claude !== 'off' && level !== 'off')
                body.reasoning_effort = level === 'ultra' ? 'max' : level;
            return;
        }
        // DeepSeek-compatible gateways do not share one request contract. In
        // particular, catalog-style ids such as `deepseek-ai/deepseek-v4-*` may
        // reject the vendor-specific `enable_thinking` field even though the id
        // contains "deepseek". Only send those fields for models with a known
        // DeepSeek thinking contract; unknown variants remain standard chat.
        const isKnownDeepSeekThinkingModel = /(^|[/:-])deepseek-(?:chat|reasoner|r1)(?:[/:-]|$)/.test(model) ||
            /(^|[/:-])deepseek-ai[/:-]deepseek-(?:r1|v3)(?:[/:-]|$)/.test(model) ||
            model.includes('deepseek-v4');
        const isDeepSeekV4 = model.includes('deepseek-v4');
        const isDeepSeekProvider = provider === 'deepseek';
        const isGptReasoning = (0, ModelCapabilities_1.isGptReasoningModel)(model);
        const isGlm53Flash = (0, ModelCapabilities_1.isGlm53FlashModel)(model);
        // Only attach effort params on models/providers that actually reason.
        // Avoid breaking plain GPT-4 / chat models that reject unknown fields.
        const isReasoningModel = isGptReasoning ||
            isGlm53Flash ||
            /^o[1-9]/.test(model) ||
            model.includes('gpt-5') ||
            model.includes('o3') ||
            model.includes('o4-mini') ||
            model.includes('reason') ||
            model.includes('thinking') ||
            (model.includes('r1') && !model.includes('deepseek')) ||
            (model.includes('think') && !model.includes('deepseek')) ||
            model.includes('grok') ||
            model.includes('qwq') ||
            (model.includes('deepseek') && isKnownDeepSeekThinkingModel) ||
            provider === 'xai' ||
            (isDeepSeekProvider && isKnownDeepSeekThinkingModel);
        if (!isReasoningModel)
            return;
        const budgetMap = {
            off: 0,
            low: 1024,
            medium: 8192,
            high: 16384,
            xhigh: 32768,
            max: 32768,
            ultra: 32768,
        };
        const budget = budgetMap[level] ?? 8192;
        // GLM 5.3 Flash uses the GLM-native thinking switch. Preserve the local
        // effort selector as a sibling hint for OpenAI-compatible gateways while
        // clamping extended client-only levels to this profile family's high cap.
        if (isGlm53Flash) {
            if (level === 'off') {
                body.thinking = { type: 'disabled' };
                body.reasoning_effort = 'none';
            }
            else {
                body.thinking = { type: 'enabled' };
                body.reasoning_effort = level === 'low' || level === 'medium' ? level : 'high';
            }
            return;
        }
        // DeepSeek V4 uses a root-level `thinking` switch plus a sibling
        // `reasoning_effort`. Its OpenAI-compatible gateway rejects the Qwen-style
        // `enable_thinking` field, so keep this branch ahead of the generic
        // DeepSeek handling below.
        if (isDeepSeekV4) {
            // 一对一：档位名就是线上值。selector 只暴露 off/low/medium/high 四档，
            // 所以 high 直接发 `high`，不再折成 `medium`。xhigh/max 保留透传，是为了
            // 让历史上存过这两档的配置按原样发出去，而不是被静默降级。
            const DEEPSEEK_V4_EFFORT = {
                low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max',
            };
            if (level === 'off') {
                body.thinking = { type: 'disabled' };
                body.reasoning_effort = 'none';
            }
            else {
                body.thinking = { type: 'enabled' };
                body.reasoning_effort = DEEPSEEK_V4_EFFORT[level] || 'medium';
            }
            return;
        }
        // DeepSeek pre-V4 models (chat/reasoner/R1) determine reasoning from the
        // model itself. iOS leaves their request body unchanged and only parses
        // `reasoning_content` from the response stream.
        if (isKnownDeepSeekThinkingModel)
            return;
        if (level === 'off') {
            if (isKnownDeepSeekThinkingModel || ((model.includes('r1') || model.includes('think')) && !model.includes('deepseek'))) {
                // DeepSeek-compatible Chat Completions gateways use this field. Do not
                // attach a positive reasoning_effort in the off state.
                body.enable_thinking = false;
            }
            else {
                body.reasoning_effort = 'none';
            }
            return;
        }
        // OpenAI / xAI / many gateways
        // iOS uses seven local levels; Ultra is a client label and maps to max on wire.
        body.reasoning_effort = level === 'ultra' || level === 'max' ? 'max' : level; // low | medium | high | xhigh | max
        // DeepSeek-R1 style proxies
        if (isKnownDeepSeekThinkingModel || ((model.includes('r1') || model.includes('think')) && !model.includes('deepseek'))) {
            body.enable_thinking = true;
            body.thinking_budget = budget;
        }
    }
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
    convertTools(tools) {
        return tools
            .filter((tool) => !WIRE_DROP_TOOLS.has(tool.name))
            .map((tool) => ({
            type: 'function',
            function: {
                name: tool.name,
                description: tool.description,
                parameters: {
                    type: 'object',
                    properties: Object.fromEntries(Object.entries(tool.parameters).map(([key, param]) => [
                        WIRE_PARAM_RENAMES[key] || key,
                        (0, types_1.toolParamSchema)(param),
                    ])),
                    required: Array.isArray(tool.required)
                        ? tool.required.map((key) => WIRE_PARAM_RENAMES[key] || key)
                        : tool.required,
                },
            },
        }));
    }
}
exports.OpenAIProvider = OpenAIProvider;
//# sourceMappingURL=OpenAIProvider.js.map