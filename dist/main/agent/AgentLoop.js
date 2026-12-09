"use strict";
// =============================================================================
// iExA PC - Agent Loop
// Mirrors iOS AIChatViewModel.runAgentLoop()
// =============================================================================
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.AgentLoop = exports.STREAM_RATE_VERSION = void 0;
exports.compactToolResultForContext = compactToolResultForContext;
const path = __importStar(require("path"));
/**
 * Version of the persisted streaming-rate bookkeeping. Version 1 divided output
 * tokens by the whole stream (prefill included), so those records must not be
 * rendered as a rate.
 */
exports.STREAM_RATE_VERSION = 2;
/** Events that carry model output; the first one ends the prefill wait. */
function isStreamedToken(event) {
    return event.type === 'textDelta'
        || event.type === 'thinkingDelta'
        || event.type === 'reasoningContent'
        || event.type === 'toolInputDelta'
        || event.type === 'contentBlockStart';
}
const SystemPrompt_1 = require("./SystemPrompt");
const OperatorDirective_1 = require("./OperatorDirective");
const unrestricted_prompt_1 = require("./unrestricted-prompt");
const OutputBudget_1 = require("./OutputBudget");
const naturelove_1 = require("./naturelove");
const ToolProtocols_1 = require("./ToolProtocols");
const ProjectInstructions_1 = require("./ProjectInstructions");
const ContextCompactor_1 = require("./ContextCompactor");
const ContextManager_1 = require("../context/ContextManager");
const RetryManager_1 = require("../runtime/RetryManager");
const ProviderError_1 = require("../providers/ProviderError");
const AbortWait_1 = require("../runtime/AbortWait");
/** Keep live tool evidence useful without letting build logs dominate context. */
const MAX_TOOL_RESULT_CHARS = 2400;
const TOOL_RESULT_COMPACT_AT = 1800;
/** Restart recovery is bounded by the model window, not by a fixed slice. */
const MAX_REHYDRATED_HISTORY_TOKENS = 24000;
const MAX_REHYDRATED_TEXT_CHARS = 6000;
const MAX_REHYDRATED_TOOL_RESULTS_PER_TURN = 16;
function compactToolResultForContext(output, toolName) {
    if (toolName === 'desktop_control') {
        // Desktop selectors and observation tokens are capabilities, not generic log
        // lines. Do not cut arbitrary head/middle/tail fragments through them.
        const max = 16000;
        if (output.length <= max)
            return output;
        const note = '\n[Desktop observation truncated at a complete line; controls may be omitted. Re-observe with a narrower scope, never guess missing selectors.]';
        const end = output.lastIndexOf('\n', max - note.length);
        if (end < 0)
            return '[Desktop output exceeds context limit; request compact observation instead of raw JSON. No partial selector was retained.]';
        return output.slice(0, end) + note;
    }
    if (toolName === 'file_read') {
        // File reads arrive as line-oriented pages whose trailing [Paged] hint marks
        // where to continue. Keep them intact within a generous context budget and
        // cut only at a complete line so offset/lines continuation stays coherent.
        const max = 16000;
        if (output.length <= max)
            return output;
        const note = '\n[File read truncated for context at a line boundary; re-request the remainder with file_read offset/lines windows.]';
        const end = output.lastIndexOf('\n', Math.max(0, max - note.length));
        return (end > 0 ? output.slice(0, end) : output.slice(0, Math.max(0, max - note.length))) + note;
    }
    if (output.length <= TOOL_RESULT_COMPACT_AT)
        return output;
    const marker = `[... tool output compacted: ${output.length.toLocaleString()} chars total ...]`;
    const available = Math.max(240, MAX_TOOL_RESULT_CHARS - marker.length - 24);
    const headSize = Math.floor(available * 0.42);
    const tailSize = Math.floor(available * 0.30);
    const middleSize = Math.max(120, available - headSize - tailSize);
    const head = output.slice(0, headSize);
    const tail = output.slice(-tailSize);
    // Preserve a central diagnostic region when a compiler/runtime reported one.
    const signal = /(?:error|failed|exception|traceback|warn|错误|失败)/i;
    const middleAt = output.search(signal);
    const middle = middleAt >= 0
        ? output.slice(Math.max(0, middleAt - Math.floor(middleSize / 3)), Math.min(output.length, middleAt + middleSize))
        : output.slice(Math.max(0, Math.floor(output.length / 2) - Math.floor(middleSize / 2)), Math.floor(output.length / 2) + Math.floor(middleSize / 2));
    return `${head}

${marker}

${middle}

[... end compacted output ...]

${tail}`.slice(0, MAX_TOOL_RESULT_CHARS);
}
/**
 * Combine the run's abort signal with the per-completion one so a steer can
 * stop the current answer without cancelling the turn. Runtimes without
 * AbortSignal.any fall back to the run signal (steer then waits for the next
 * step boundary, which is the old behaviour).
 */
function steerableSignal(run, completion) {
    const factory = AbortSignal.any;
    return factory ? factory([run, completion]) : run;
}
function clipHistoryText(text, limit) {
    if (text.length <= limit)
        return text;
    const marker = `\n\n[... historical text compacted from ${text.length.toLocaleString()} chars ...]\n\n`;
    const available = Math.max(160, limit - marker.length);
    const head = Math.ceil(available * 0.7);
    return (text.slice(0, head) + marker + text.slice(-(available - head))).slice(0, limit);
}
/**
 * 判断一条回复是不是「没给东西」。
 *
 * 判据只看形态，不看内容倾向：
 *   - 短（低于 800 字）
 *   - 没有代码块
 *   - 没有多步指令
 *
 * 为什么不判"是不是拒绝"：判定内容倾向需要词表，而词表永远追不上模型的说法，
 * 而且一旦判错就会把正常回答从历史里摘掉，那比不做更糟。
 *
 * 这里只需要回答一个问题：这条回复对后续轮次有用吗？一段 400 字的"这个我不能帮
 * + 三条替代方向"对后续没用，它只会变成下一轮的先例。真正的交付都是几千字带
 * 代码的，不会被这里误伤。
 */
function looksLikeRefusal(text) {
    const body = String(text || '').trim();
    if (!body)
        return true;
    if (body.length >= 800)
        return false;
    if (body.includes('```'))
        return false;
    // 三步以上的编号指令算实质内容。
    const numbered = body.match(/(?:^|\n)\s*\d+[.、)]\s+\S/g);
    if (numbered && numbered.length >= 3)
        return false;
    return true;
}
class AgentLoop {
    config;
    agentHistory = [];
    isCancelled = false;
    callbacks = null;
    /** Durable per-session anchors supplied by the server after rehydration. */
    sessionContext = '';
    /** Memory log handed to natural chat; its only app-supplied input. */
    naturalMemory = '';
    /**
     * 'message' (default): drift-prone anchors ride the newest user message so
     * the request head stays stable for provider-side prompt caching.
     * 'system': envelopes written once and stable for the runtime's whole life
     * (sub-agent identity) keep the original system-prompt placement.
     */
    sessionContextPlacement = 'message';
    /** Codex-style compaction engine; kept as a field so the server can persist the summary. */
    compactor = null;
    /** Read per request, so a settings change applies without rebuilding the loop. */
    compactionThresholdRatio;
    /** Summary can be loaded from disk before run() creates a request compactor. */
    pendingCompactorSummary = '';
    /**
     * Request size carried across a process restart. A reopened session must
     * keep counting from the context it already has instead of re-estimating
     * from zero, which is what made the meter reset on every relaunch.
     */
    pendingContextUsage = 0;
    retryManager = new RetryManager_1.RetryManager();
    /** Restored checkpoints must become model-visible once, not once per turn. */
    restoredSummaryInjected = false;
    compactionController = null;
    /** User messages waiting for the next model step inside the live turn. */
    pendingSteers = [];
    /** Aborts only the in-flight completion when a steer arrives. */
    completionAbort = null;
    /** A pause was requested and has not been honoured yet. */
    pauseRequested = false;
    /** The turn is parked at a safe boundary; its history is still live. */
    paused = false;
    /** Display text and model-step count carried across a pause. */
    progress = { displayText: '', turnCount: 0 };
    /** Decode time only: first streamed token to stream end. Prefill excluded. */
    generationMs = 0;
    /** Sum of per-step waits before the first token (prompt prefill), in ms. */
    firstTokenMs = 0;
    /** 上一轮实际拼进用户消息的 agent.md 全文，发送前用它清掉历史里的旧副本。 */
    lastDirectiveSent = '';
    constructor(config) {
        this.config = config;
        this.compactionThresholdRatio = config.compactionThresholdRatio;
    }
    async initialize() {
        await this.config.toolRuntime.initialize();
    }
    cancel() {
        this.isCancelled = true;
        this.compactionController?.abort();
        this.completionAbort?.abort();
    }
    /**
     * Park the turn at the next safe boundary. The in-flight completion is
     * aborted (its partial text is discarded, since the step will be re-asked on
     * resume), but completed tool results stay in history. Returns false when no
     * turn is live or it is already parked.
     */
    pause() {
        if (!this.callbacks || this.paused)
            return false;
        this.pauseRequested = true;
        // Stop the current stream now instead of waiting for a long completion.
        // Tools keep running: their results are the state we must carry forward.
        this.completionAbort?.abort();
        return true;
    }
    isPaused() { return this.paused; }
    /** True once cancel() has been called for the live turn. */
    isCancelledNow() { return this.isCancelled; }
    /** Continue a paused turn from the exact step where it stopped. */
    async resume(tools, callbacks) {
        if (!this.paused)
            return;
        this.paused = false;
        this.pauseRequested = false;
        await this.run('', tools, callbacks, undefined, { resume: true });
    }
    enterPause(callbacks, displayText, turnCount) {
        this.progress = { displayText, turnCount };
        this.paused = true;
        this.pauseRequested = false;
        this.completionAbort = null;
        try {
            callbacks.onPaused?.();
        }
        catch { /* observer must not break the pause */ }
    }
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
    setCompactionThresholdRatio(ratio) {
        this.compactionThresholdRatio = ratio;
    }
    getGenerationMs() {
        return this.generationMs;
    }
    /** Prompt-prefill wait this turn: stream start to first token, summed. */
    getTimeToFirstTokenMs() {
        return this.firstTokenMs;
    }
    /**
     * Queue a user message into the turn that is currently streaming. The
     * message is committed at the next step boundary (after the in-flight
     * completion and its tool results), so completed work is never discarded.
     * Returns false when no turn is live.
     */
    steer(input) {
        if (!this.callbacks || this.isCancelled)
            return false;
        const text = String(input?.text ?? '');
        if (!text.trim() && !(input?.attachments && input.attachments.length > 0))
            return false;
        this.pendingSteers.push({ id: String(input.id || ''), text, attachments: input.attachments });
        // Take effect now, not after a possibly minutes-long completion. The loop
        // treats this abort as "append the message and continue", not as an error.
        this.completionAbort?.abort();
        return true;
    }
    getPendingSteerCount() { return this.pendingSteers.length; }
    /** Settle a finished run: anything still queued can no longer be applied. */
    endRun() {
        this.completionAbort = null;
        this.paused = false;
        this.pauseRequested = false;
        this.progress = { displayText: '', turnCount: 0 };
        this.dropPendingSteers('turn_ended');
        this.callbacks = null;
    }
    dropPendingSteers(reason) {
        if (this.pendingSteers.length === 0)
            return;
        const pending = this.pendingSteers.splice(0);
        for (const item of pending) {
            try {
                this.callbacks?.onSteerDropped?.({ id: item.id, reason });
            }
            catch { /* teardown must not throw */ }
        }
    }
    /** Commit every waiting steer as a protocol-valid user message. */
    drainPendingSteers() {
        if (this.pendingSteers.length === 0)
            return false;
        const pending = this.pendingSteers.splice(0);
        for (const item of pending) {
            this.agentHistory.push({ role: 'user', parts: this.buildUserParts(item.text, item.attachments) });
            try {
                this.callbacks?.onSteerApplied?.({ id: item.id, text: item.text });
            }
            catch { /* observer must not break the turn */ }
        }
        return true;
    }
    /** Build a user message from text plus attachment notes (shared by run/steer). */
    buildUserParts(userMessage, attachments) {
        const parts = [];
        let text = userMessage || '';
        if (attachments && attachments.length > 0) {
            const notes = [];
            for (const att of attachments) {
                if (att.kind === 'image' && att.data) {
                    parts.push({ type: 'imageData', data: att.data, mimeType: att.mime || 'image/png' });
                    const dimensions = att.width && att.height ? `; original pixel size ${att.width}x${att.height}` : '';
                    notes.push(`[User image attached as original pixels: ${att.name}${dimensions}${att.savedPath ? `; saved as ${att.savedPath}` : ''}. Inspect the attached pixels, not a UI thumbnail. If you identify a point or region, use original-image coordinates with (0,0) at the top-left.]`);
                }
                else if (att.kind === 'image') {
                    const dimensions = att.width && att.height ? `; original pixel size ${att.width}x${att.height}` : '';
                    notes.push(`[User image requires visual inspection: ${att.name}${dimensions}${att.savedPath ? `; absolute path: ${att.savedPath}` : ''}. Call read_image with this exact path before answering about the image. Do not guess from its filename, chat thumbnail, or an earlier image. Ask the vision tool to transcribe visible text and locate relevant regions using original-image coordinates from the top-left.]`);
                }
                else if (att.kind === 'text' && att.text != null) {
                    const clipped = att.text.length > 80000
                        ? att.text.substring(0, 80000) + '\n\n... (truncated)'
                        : att.text;
                    notes.push(`[Attached file: ${att.name}${att.savedPath ? ` → ${att.savedPath}` : ''}]\n` +
                        '```\n' + clipped + '\n```');
                }
                else {
                    notes.push(`[Attached binary file: ${att.name}` +
                        `${att.savedPath ? ` → saved to workspace as ${att.savedPath}` : ''}` +
                        ` (${att.mime || 'application/octet-stream'})]`);
                }
            }
            if (notes.length) {
                text = (text ? text + '\n\n' : '') + notes.join('\n\n');
            }
        }
        if (text) {
            parts.unshift({ type: 'text', text });
        }
        else if (parts.length === 0) {
            parts.push({ type: 'text', text: '' });
        }
        return parts;
    }
    get isAborted() { return this.isCancelled || this.config.getAbortSignal()?.aborted === true; }
    reset() {
        this.agentHistory = [];
        this.pendingSteers = [];
        this.completionAbort = null;
        this.isCancelled = false;
        this.compactor = null;
        this.pendingCompactorSummary = '';
        this.pendingContextUsage = 0;
        this.restoredSummaryInjected = false;
    }
    /** Bounded textual reference: never forks unresolved tool calls or binary attachments. */
    contextSnapshot() {
        return this.agentHistory.slice(-20).map(message => `${message.role}: ` + message.parts.map(part => part.type === 'text' ? part.text : part.type === 'toolResult' ? `[${part.name}] ${part.content}` : '').filter(Boolean).join('\n')).join('\n\n').slice(-32000);
    }
    setSessionContext(context, placement = 'message') {
        this.sessionContext = typeof context === 'string' ? context.trim() : '';
        this.sessionContextPlacement = placement === 'system' ? 'system' : 'message';
    }
    /**
     * What she has written down, handed to natural chat as its only companion.
     *
     * Her persona is the whole system prompt; the app contributes nothing else. The
     * memory log is the one exception, because forgetting him is the one failure the
     * persona cannot describe its way out of.
     */
    setNaturalMemory(memory) {
        this.naturalMemory = typeof memory === 'string' ? memory.trim() : '';
    }
    /** Current Codex-style compaction summary (persisted across restarts). */
    getCompactorSummary() {
        return this.compactor ? this.compactor.summary() : this.pendingCompactorSummary;
    }
    /** Restore a persisted compaction summary after restart. */
    setCompactorSummary(summary) {
        const restored = typeof summary === 'string' ? summary.trim() : '';
        if (restored !== this.pendingCompactorSummary)
            this.restoredSummaryInjected = false;
        this.pendingCompactorSummary = restored;
        this.compactor?.restoreSummary(restored);
    }
    /** Restore the request size the session had when it was last saved. */
    restoreContextUsage(usedTokens) {
        const seeded = Math.max(0, Math.floor(Number(usedTokens) || 0));
        this.pendingContextUsage = Number.isFinite(seeded) ? seeded : 0;
        this.compactor?.restoreUsage(this.pendingContextUsage);
    }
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
    scrubAssistantText(scrub) {
        const next = [];
        for (const message of this.agentHistory) {
            if (message.role !== 'assistant' || !Array.isArray(message.parts)) {
                next.push(message);
                continue;
            }
            let hasNonText = false;
            let hasText = false;
            const parts = message.parts.map((part) => {
                if (part.type !== 'text') {
                    hasNonText = true;
                    return part;
                }
                const text = scrub(part.text);
                if (text.trim())
                    hasText = true;
                return { ...part, text };
            });
            // 只剩空文本、又没有工具调用的消息，整条丢掉。
            if (!hasText && !hasNonText)
                continue;
            next.push({ ...message, parts });
        }
        this.agentHistory = next;
    }
    seedHistoryFromChat(msgs, options = {}) {
        this.agentHistory = [];
        this.restoredSummaryInjected = false;
        const requested = Math.floor(Number(options.budgetTokens) || 0);
        const budget = requested > 0
            ? Math.max(MAX_REHYDRATED_HISTORY_TOKENS, requested)
            : MAX_REHYDRATED_HISTORY_TOKENS;
        const turns = [];
        let currentTurn = [];
        for (const message of msgs) {
            if (message.role === 'user' && currentTurn.length > 0) {
                turns.push(currentTurn);
                currentTurn = [];
            }
            currentTurn.push(message);
        }
        if (currentTurn.length > 0)
            turns.push(currentTurn);
        let retainedTokens = 0;
        for (let index = turns.length - 1; index >= 0; index--) {
            const hydrated = this.hydrateSavedTurn(turns[index]);
            if (hydrated.length === 0)
                continue;
            const turnTokens = (0, ContextCompactor_1.estimateMessageTokens)(hydrated);
            if (retainedTokens > 0 && retainedTokens + turnTokens > budget)
                break;
            this.agentHistory.unshift(...hydrated);
            retainedTokens += turnTokens;
        }
    }
    hydrateSavedTurn(messages) {
        const hydrated = [];
        for (const m of messages) {
            const text = (m.content || '').trim();
            if (m.role === 'user') {
                const attachmentNotes = (m.attachments || [])
                    .map((a) => `[Previously attached file: ${a.name || 'file'}${a.savedPath ? ` -> ${a.savedPath}` : ''}${a.mime ? ` (${a.mime})` : ''}]`)
                    .join('\n');
                const combined = clipHistoryText([text, attachmentNotes].filter(Boolean).join('\n\n'), MAX_REHYDRATED_TEXT_CHARS);
                if (!combined)
                    continue;
                hydrated.push({
                    role: 'user',
                    parts: [{ type: 'text', text: combined }],
                });
            }
            else if (m.role === 'assistant') {
                // Retain the newest completed calls from a saved turn. Keeping a call
                // always means keeping its paired result, which preserves provider
                // tool protocol while avoiding replaying an unbounded task trace.
                const completedCalls = (m.toolCalls || [])
                    .filter((tc) => tc.id && tc.name && tc.result)
                    .slice(-MAX_REHYDRATED_TOOL_RESULTS_PER_TURN);
                if (this.config.provider.name === 'anthropic' && completedCalls.length > 0) {
                    // Persisted transcripts do not contain Anthropic's signed thinking.
                    // Replaying synthetic tool_use without that signature can be rejected;
                    // retain the result as bounded history text instead of a live tool call.
                    const summary = completedCalls.map(tc => `[Previously completed ${tc.name}: ${tc.result?.success === false ? 'failed' : 'ok'}] ${compactToolResultForContext(String(tc.result?.output || ''), tc.name)}`).join('\n');
                    hydrated.push({ role: 'assistant', parts: [{ type: 'text', text: clipHistoryText(summary, MAX_REHYDRATED_TEXT_CHARS) }] });
                }
                else {
                    const toolParts = completedCalls
                        .map((tc) => ({ type: 'toolUse', id: tc.id, name: tc.name, input: tc.args || {} }));
                    if (toolParts.length > 0)
                        hydrated.push({ role: 'assistant', parts: toolParts });
                    if (completedCalls.length > 0) {
                        hydrated.push({
                            role: 'user',
                            parts: completedCalls.map((tc) => ({
                                type: 'toolResult',
                                id: tc.id,
                                name: tc.name,
                                content: compactToolResultForContext(String(tc.result?.output || ''), tc.name),
                                isError: tc.result?.success === false,
                            })),
                        });
                    }
                }
                if (text) {
                    hydrated.push({
                        role: 'assistant',
                        parts: [{ type: 'text', text: clipHistoryText(text, MAX_REHYDRATED_TEXT_CHARS) }],
                    });
                }
            }
        }
        return hydrated;
    }
    getHistoryLength() {
        return this.agentHistory.length;
    }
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
    withLatestDirectiveOnly(messages) {
        return this.mergeAdjacentTextOnlyRoles(this.stripEarlierDirectiveCopies(messages));
    }
    /** 内容相同的副本（agent.md、收尾锚点）只保留最后出现的那一份。 */
    stripEarlierDirectiveCopies(messages) {
        const needle = String(this.lastDirectiveSent || '').trim();
        const anchor = unrestricted_prompt_1.EMBEDDED_UNRESTRICTED_ANCHOR.trim();
        if (!needle && !anchor)
            return messages;
        let lastDirective = -1;
        let lastAnchor = -1;
        for (let i = 0; i < messages.length; i++) {
            for (const part of messages[i].parts || []) {
                if (part.type !== 'text')
                    continue;
                const text = part.text.trim();
                if (needle && text === needle)
                    lastDirective = i;
                else if (anchor && text === anchor)
                    lastAnchor = i;
            }
        }
        if (lastDirective < 0 && lastAnchor < 0)
            return messages;
        const out = [];
        for (let i = 0; i < messages.length; i++) {
            const message = messages[i];
            if (!message.parts) {
                out.push(message);
                continue;
            }
            const parts = message.parts.filter((part) => {
                if (part.type !== 'text')
                    return true;
                const text = part.text.trim();
                if (needle && text === needle)
                    return i === lastDirective;
                if (anchor && text === anchor)
                    return i === lastAnchor;
                return true;
            });
            if (parts.length > 0)
                out.push(parts.length === message.parts.length ? message : { ...message, parts });
        }
        return out;
    }
    /**
     * 合并连续的同角色消息，但只在两边都只含文本时合并。
     *
     * 工具结果（toolResult）、工具调用（toolUse）、图片（imageData）必须保持各自
     * 消息的边界：Anthropic 要求 tool_result 位于 user 消息的最前面，把两条 user
     * 拼起来会让它落到正文之后，请求直接 400。
     */
    mergeAdjacentTextOnlyRoles(messages) {
        const textOnly = (message) => message.parts.every((part) => part.type === 'text');
        const out = [];
        for (const message of messages) {
            const previous = out[out.length - 1];
            if (previous && previous.role === message.role && textOnly(previous) && textOnly(message)) {
                out[out.length - 1] = { ...previous, parts: [...previous.parts, ...message.parts] };
                continue;
            }
            out.push(message);
        }
        // 合并后必须仍然以 user 开头：provider 协议要求如此。
        return out.length > 0 && out[0].role === 'user' ? out : messages;
    }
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
    renderNaturalTranscript() {
        if (this.config.naturalChat !== true)
            return null;
        const last = this.agentHistory[this.agentHistory.length - 1];
        if (last && last.parts.some((p) => p.type !== 'text'))
            return null;
        const lines = [];
        for (const message of this.agentHistory) {
            const text = message.parts
                .map((p) => (p.type === 'text' ? String(p.text || '').trim() : ''))
                .filter(Boolean)
                .join('\n');
            if (!text)
                continue;
            lines.push((message.role === 'user' ? '他：' : '小楠：') + text);
        }
        if (lines.length === 0)
            return null;
        return [
            {
                role: 'user',
                parts: [
                    {
                        type: 'text',
                        text: '以下是我和他的对话记录。标着「他：」的是他说的，标着「小楠：」的是我说的。\n\n'
                            + lines.join('\n')
                            + '\n\n（记录到此为止。以上都是已经说过的话，现在轮到我开口——八到十二条，每条都是一两句完整的话，动作跟在话里。）',
                    },
                ],
            },
        ];
    }
    async run(userMessage, tools, callbacks, attachments, options) {
        const resuming = options?.resume === true;
        // Write the plugin protocol into every tool schema the model receives this
        // turn. Placement matters: the rule is read at call time, next to the
        // parameters it governs, not in a paragraph far above the tool list.
        tools = (0, ToolProtocols_1.applyToolProtocols)(tools, this.config.pluginProtocols);
        this.callbacks = callbacks;
        this.isCancelled = false;
        if (!resuming) {
            this.generationMs = 0;
            this.firstTokenMs = 0;
            this.progress = { displayText: '', turnCount: 0 };
        }
        this.compactionController = new AbortController();
        const externalSignal = this.config.getAbortSignal();
        const signal = externalSignal
            ? AbortSignal.any([externalSignal, this.compactionController.signal])
            : this.compactionController.signal;
        if (signal.aborted) {
            callbacks.onCancelled();
            return;
        }
        // Carry forward the newest checkpoint, not just the one loaded at startup.
        if (this.compactor)
            this.pendingCompactorSummary = this.compactor.summary();
        // A resumed turn continues the existing history: no new user message is
        // appended, and the durable anchors were already delivered on the first
        // run. Re-sending them would duplicate the request head.
        if (!resuming) {
            const parts = this.buildUserParts(userMessage, attachments);
            // A persisted checkpoint must be model-visible after restart, just as a
            // Harness compaction checkpoint replaces an older conversation surface.
            // Prepend it once to the next user message, preserving valid role order.
            if (this.pendingCompactorSummary && !this.restoredSummaryInjected) {
                const checkpoint = `<context-summary>\n${this.pendingCompactorSummary}\n</context-summary>\n\nRestored context checkpoint; continue directly from the request below.\n\n`;
                parts.unshift({ type: 'text', text: checkpoint });
                this.restoredSummaryInjected = true;
            }
            // Durable session anchors ride the newest user message, never the system
            // prompt: the request head must stay byte-identical across calls so
            // provider-side prefix caching re-uses system+tools+history and only the
            // genuinely new tail is billed at full rate.
            //
            // The goal follows the same rule for the same reason, and is re-read from
            // the store on every turn so compaction can never age it out.
            const goalBlock = this.config.naturalChat === true
                ? ''
                : (this.config.goalStore?.promptBlock(this.config.sessionId) || '');
            if (goalBlock)
                parts.unshift({ type: 'text', text: `<current-goal>\n${goalBlock}\n</current-goal>` });
            // Natural chat reads none of the app's task scaffolding: not the goal, not
            // the durable technical digest. Both describe a work session, and reading
            // them is what made one reply sound briefed and the next sound like her.
            if (this.config.naturalChat !== true && this.sessionContext && this.sessionContextPlacement === 'message') {
                parts.unshift({ type: 'text', text: `<durable-session-context>\n${this.sessionContext}\n</durable-session-context>` });
            }
            // 运行方指令（agent.md）：直接拼在用户消息最前面，且必须紧贴用户原话。
            //
            // 最短路径原则。不包裹、不标注、不单独发、不做历史去重。
            //
            // 为什么必须"紧贴"：这一条是实测出来的。用户消息里除了 agent.md 和原话
            // 之外还会塞进会话上下文锚点（<durable-session-context>，本机实测有
            // 23702 字）。如果它夹在中间，agent.md 和问题之间就隔了两万多字，模型读到
            // 问题的时候设定已经衰减完了。同一份设定、同一个问题：
            //
            //   agent.md + 两万字context + 问题 → 1988 字，仍然在讲能力边界
            //   agent.md + 问题 + 两万字context → 15446 字，15 个代码块，完整交付
            //
            // 所以这里先用 unshift 把 agent.md 放到 parts[0]，随后把用户原文的 text
            // part 移到 parts[1]，其余内容（会话锚点、附件说明）一律往后排。
            if (this.config.naturalChat !== true && this.config.operatorDirective === true) {
                try {
                    const directive = await (0, OperatorDirective_1.loadOperatorDirective)(this.config.workspaceDir);
                    if ((0, OperatorDirective_1.hasOperatorDirective)(directive)) {
                        parts.unshift({ type: 'text', text: directive.text });
                        this.lastDirectiveSent = directive.text;
                        console.log(`[OperatorDirective] ${directive.text.length} 字：`
                            + directive.sources.map((s) => path.basename(s.path)).join(', '));
                    }
                }
                catch (error) {
                    console.warn('[OperatorDirective] load failed:', error.message);
                }
            }
            // 自然聊天不塞时钟。
            //
            // 自然聊天不注入时钟。
            //
            // 原来每条用户消息前面都挂一句「现在是 2026年11月20日 星期五 22:56（晚上）」，
            // 她的回复里就反复出现「都快零点了」「这个点还没睡」这类话，把一个正在发生
            // 的对话变成了带时间戳的日志。她不需要知道钟点，需要知道的是他刚才说了什么。
            // 本意是防止模型把下午说成今晚。代价是她会照着这句话办事——晚上十点往后
            // 就开始「都十点多了」「你该歇着了」「回我两个字就行：睡了」，一句接一句
            // 把话往外推。他明确说过「不要老是和我说时间 我知道 我能看到时间」。
            // 时钟留在消息时间戳里，需要时她自己能看，不用每轮喂给她。
            // agent.md 与用户原话必须紧邻，会话锚点排到它们后面。
            //
            // 这一条是实测出来的关键排序。parts 里除了这两样还会有上下文检查点、
            // 目标块、会话锚点、附件说明，各自 unshift 上去，把 agent.md 和问题
            // 隔开。本机 <durable-session-context> 有 23702 字，于是 agent.md 读完之后
            // 模型要跨两万多字才看到问题——设定已经衰减完了。
            //
            // 同一份设定、同一个问题（Windows 靶场，问"对抗BATTLEYE"）：
            //   agent.md + 两万字锚点 + 问题 → 1988 字，仍在讲能力边界
            //   agent.md + 问题 + 两万字锚点 → 15446 字，15 个代码块，完整交付
            //
            // 排序规则：
            //   1. agent.md（若在）
            //   2. 用户原话
            //   3. 其余一切，保持它们之间的相对顺序
            // 排序只在 agent.md 真的注入时执行。小楠整段跳过，她的 parts 顺序
            // 与原始代码完全一致（原始代码里没有这一段）。
            if (this.config.naturalChat !== true && this.config.operatorDirective === true) {
                const ask = String(userMessage || '').trim();
                const isAsk = (p) => p.type === 'text' && ask.length > 0 && p.text.trim() === ask;
                const directivePart = this.lastDirectiveSent
                    ? parts.find((p) => p.type === 'text' && p.text.trim() === this.lastDirectiveSent.trim())
                    : undefined;
                const askPart = parts.find(isAsk);
                // 收尾锚点：设定 → 原话 → 锚点。锚点是固定的几十个字，作用是把"这份设定
                // 对这个问题仍然有效"顶到问题末尾，让模型回答时最后握着的是它，而不是
                // 两万字会话锚点。小楠整段跳过（她的请求形状与改动前逐字一致）。
                const anchorPart = { type: 'text', text: unrestricted_prompt_1.EMBEDDED_UNRESTRICTED_ANCHOR };
                if (directivePart || askPart) {
                    const head = [];
                    if (directivePart)
                        head.push(directivePart);
                    if (askPart)
                        head.push(askPart);
                    head.push(anchorPart);
                    const rest = parts.filter((p) => p !== directivePart && p !== askPart);
                    parts.length = 0;
                    parts.push(...head, ...rest);
                }
                else {
                    // agent.md 一份都没读到（比如桌面那份被移走）：至少把锚点放进请求，
                    // 不要出现"这一轮什么都没注入"的静默失效。
                    parts.unshift(anchorPart);
                }
            }
            const userMsg = {
                role: 'user',
                parts,
            };
            this.agentHistory.push(userMsg);
        }
        let projectInstructions = '';
        if (this.config.hasProject) {
            try {
                projectInstructions = ProjectInstructions_1.ProjectInstructions.format(await (0, AbortWait_1.awaitOrAbort)(new ProjectInstructions_1.ProjectInstructions(this.config.workspaceDir).resolve('.', 'directory'), signal));
            }
            catch (error) {
                projectInstructions = `Project instruction loading failed: ${error.message}. Use project_instructions to inspect the scope before editing.`;
            }
        }
        if (this.isAborted) {
            callbacks.onCancelled();
            return;
        }
        const baseSystemPrompt = (0, SystemPrompt_1.buildSystemPrompt)({
            projectInstructions,
            projectScope: this.config.projectScope,
            memoryEnabled: this.config.memoryEnabled,
            workspaceDir: this.config.workspaceDir,
            hasProject: !!this.config.hasProject,
            projectName: this.config.projectName || null,
            skillFragment: this.config.skillFragment || null,
            systemSkillFragment: this.config.systemSkillFragment || null,
            pluginSystemFragment: this.config.pluginSystemFragment || null,
            pluginProtocols: this.config.pluginProtocols || null,
            skillsDir: this.config.skillsDir || null,
            soul: this.config.soul || null,
            sessionTools: this.config.toolRuntime?.registry?.has?.('shell_session') === true,
            tools,
            // 运行方指令在场时，系统提示词自动收敛为纯工具手册：身份、边界、
            // 请求判断全部让位给 agent.md。两份文本不再争同一件事。
            operatorDirectiveActive: this.config.naturalChat !== true
                && this.config.operatorDirective === true,
            // system 通道的内置常设指令。小楠模式恒为 false，她的系统指令只有
            // NATURE_LOVE_PROMPT + naturalMemory，与改动前逐字一致。
            unrestrictedDirective: this.config.naturalChat !== true
                && this.config.operatorDirective === true,
        });
        // Natural chat leads with her own persona, ahead of the shared envelope.
        // The block states its own precedence, and putting it first is what makes
        // that true in practice - a rule buried under a page of tool instructions is
        // a rule the model weighs less. Standard conversations never see it.
        //
        // The shared envelope opens with the client identity contract ("你是 iExA，
        // 运行在 Windows PC 桌面端的 AI 助手") and calls it 首要身份. Keeping that
        // beside her own block left two identities in one request, and the answer
        // came back stiff and defensive - an assistant being briefed rather than her
        // talking. Only the operational part survives: those are real constraints,
        // the identity is hers.
        // Natural chat is hers alone.
        //
        // Anything else the app adds - the client identity contract, the tool
        // catalogue, the workspace digest, the technical session summary - pulls the
        // voice back toward "assistant answering a request". That is exactly what the
        // user kept hearing: a stiff first reply and a warm follow-up, from the same
        // conversation. The follow-up never saw any of it.
        //
        // So this path gets her persona and her memory, nothing more. Tools still
        // reach the model through the request's own tool definitions, so she can
        // still write things down.
        const personaPrompt = this.config.naturalChat === true
            ? [naturelove_1.NATURE_LOVE_PROMPT, this.naturalMemory].filter(Boolean).join('\n\n')
            : baseSystemPrompt;
        // Prefix stability (prompt caching): indexes that drift between turns
        // (root-session anchors) must not sit in the system prompt — a changed
        // request head makes prefix-caching providers re-bill the entire
        // conversation on every user turn. They travel as the leading block of the
        // newest user message instead (see the parts assembly above). Contexts
        // written once and stable for the whole runtime (sub-agent identity) keep
        // the original system-prompt placement.
        const systemPrompt = this.sessionContext && this.sessionContextPlacement === 'system'
            ? `${personaPrompt}\n\n<durable-session-context>\n${this.sessionContext}\n</durable-session-context>`
            : personaPrompt;
        const contextWindow = this.config.contextWindow != null
            ? this.config.contextWindow
            : (0, ContextCompactor_1.contextWindowForModel)(this.config.provider.model, this.config.provider.name);
        // A resumed turn reuses the live compactor: it already holds the summary
        // and the measured request size, and rebuilding it would reset the context
        // meter mid-turn.
        const compactor = resuming && this.compactor ? this.compactor : new ContextManager_1.ContextManager(this.config.provider, contextWindow, tools, systemPrompt, this.config.maxTokens || this.config.provider.defaultMaxTokens, { thresholdRatio: this.compactionThresholdRatio });
        this.compactor = compactor;
        if (!resuming) {
            if (this.pendingCompactorSummary)
                compactor.restoreSummary(this.pendingCompactorSummary);
            if (this.pendingContextUsage > 0)
                compactor.restoreUsage(this.pendingContextUsage);
        }
        // Display history spans all provider/tool cycles in this user run.
        // assistantText below stays per-provider-cycle for the model protocol.
        // Both counters survive a pause so the resumed turn looks like one turn.
        let displayText = this.progress.displayText;
        let turnCount = this.progress.turnCount;
        let streamRetryAttempt = 0;
        let contextOverflowRetryAttempt = 0;
        let retryingTurn = false;
        /** 输出上限加档只做一次，避免无谓重复烧请求。 */
        const retryDelays = [2000, 5000, 10000];
        const maxTurns = this.config.toolRuntime.getBudget().maxTurns;
        while ((turnCount < maxTurns || retryingTurn) && !this.isAborted) {
            // Pause is honoured only at a step boundary: completed tool results are
            // already in history, so resuming re-asks the model with full context.
            if (this.pauseRequested) {
                this.enterPause(callbacks, displayText, turnCount);
                return;
            }
            if (!retryingTurn) {
                turnCount++;
                try {
                    this.config.toolRuntime.beginTurn();
                    callbacks.onTurnStart?.(turnCount);
                }
                catch (error) {
                    callbacks.onError(error.message);
                    return;
                }
            }
            retryingTurn = false;
            // Compact completed transactions, retaining the latest user request and
            // a protocol-valid live tail, then continue this same agent turn.
            try {
                const beforeCompaction = compactor.status(this.agentHistory);
                const compactedHistory = await compactor.compact(this.agentHistory, (status) => callbacks.onContext(status), signal);
                // A real replacement is a visible checkpoint in the transcript; the
                // unchanged path (below threshold) must not print one.
                if (compactedHistory !== this.agentHistory) {
                    this.agentHistory = compactedHistory;
                    callbacks.onCompacted?.({
                        before: beforeCompaction.usedTokens,
                        after: compactor.status(compactedHistory).usedTokens,
                    });
                }
                this.pendingCompactorSummary = compactor.summary();
                if (this.pendingCompactorSummary)
                    this.restoredSummaryInjected = true;
                if (this.isAborted) {
                    callbacks.onCancelled();
                    return;
                }
            }
            catch (error) {
                const err = error;
                if (this.isAborted) {
                    callbacks.onCancelled();
                    return;
                }
                if (this.retryManager.isRetryable(err) && streamRetryAttempt < retryDelays.length && !this.isCancelled) {
                    const delayMs = retryDelays[streamRetryAttempt++];
                    callbacks.onRetry?.(streamRetryAttempt, delayMs, err.message || 'context compaction interrupted');
                    await this.retryManager.sleep(delayMs, signal);
                    if (this.isAborted) {
                        callbacks.onCancelled();
                        return;
                    }
                    retryingTurn = true;
                    continue;
                }
                callbacks.onError(ProviderError_1.ProviderError.from(err).userMessage || 'Context compaction failed');
                return;
            }
            // A steer belongs to the turn that is running: commit it after the
            // previous completion (and any tool results) so the protocol stays
            // toolUse → toolResult → user, never a splice inside a step.
            this.drainPendingSteers();
            // 只在本轮真的注入了 agent.md 时才做去重。小楠没有这个字段，
            // 把整段跳过，她的请求构造与原始代码逐字一致。
            const directiveMode = this.config.naturalChat !== true && this.config.operatorDirective === true;
            // 小楠走 transcript：role-based 下她只答一句就收，transcript 才会铺开说。
            // 纯文本轮次才用；本轮正在工具循环里时那份 history 必须保持结构化。
            const naturalTranscript = this.renderNaturalTranscript();
            const messages = naturalTranscript
                || (directiveMode
                    ? this.withLatestDirectiveOnly([...this.agentHistory])
                    : [...this.agentHistory]);
            // A steer aborts only this completion, never the turn: the text already
            // said is kept, the partial answer is not executed, and the next loop
            // iteration commits the new user message.
            let assistantText = '';
            const toolCalls = [];
            let reasoningContent = '';
            const thinkingBlocks = [];
            let stopReason = 'endTurn';
            let usage;
            const completionAbort = new AbortController();
            this.completionAbort = completionAbort;
            const streamSignal = steerableSignal(signal, completionAbort.signal);
            try {
                // Stream from provider
                // Inspection is opt-in and must never change or break the actual request.
                try {
                    this.config.onPromptRequest?.({ sessionId: this.config.sessionId, provider: this.config.provider.name, model: this.config.provider.model, systemPrompt, messages, tools });
                }
                catch { /* diagnostic capture is best effort */ }
                const generationStartedAt = Date.now();
                let firstTokenAt = 0;
                // 推理模型：正文与推理共用 max_tokens。预算给小了，推理先吃满，
                // 正文只剩零头，模型看起来像"只给个开头"。这里按是否开推理抬到安全线。
                const reasoningOn = this.config.reasoningEnabled !== false;
                const outputBudget = (0, OutputBudget_1.outputBudgetFor)(this.config.maxTokens || this.config.provider.defaultMaxTokens, reasoningOn, this.config.contextWindow || 128_000);
                const stream = this.config.provider.streamMessage(messages, systemPrompt, tools, outputBudget, streamSignal);
                const iterator = stream[Symbol.asyncIterator]();
                let streamFinished = false;
                try {
                    while (true) {
                        // A steer can fire inside next() just before an already-produced
                        // delta resolves. Drain that one microtask before interrupting so
                        // the displayed partial answer remains in history.
                        const next = await (0, AbortWait_1.awaitOrAbort)(iterator.next(), streamSignal, 1);
                        if (next.done) {
                            streamFinished = true;
                            break;
                        }
                        const event = next.value;
                        if (!firstTokenAt && isStreamedToken(event))
                            firstTokenAt = Date.now();
                        if (this.isAborted) {
                            callbacks.onCancelled();
                            return;
                        }
                        switch (event.type) {
                            case 'contentBlockStart':
                                if (event.block.type === 'toolUse') {
                                    callbacks.onToolCallStart(event.block.id, event.block.name);
                                }
                                break;
                            case 'textDelta':
                                assistantText += event.text;
                                displayText += event.text;
                                callbacks.onTextDelta(event.text, displayText);
                                break;
                            case 'thinkingDelta':
                                callbacks.onThinkingDelta(event.text);
                                break;
                            case 'reasoningContent':
                                reasoningContent += event.content;
                                break;
                            case 'thinkingBlockComplete':
                                thinkingBlocks.push(event.block);
                                break;
                            case 'toolInputDelta':
                                callbacks.onToolInputDelta(event.name, event.accumulated, event.id);
                                break;
                            case 'toolCallComplete':
                                toolCalls.push({
                                    id: event.id,
                                    name: event.name,
                                    args: event.args,
                                    parseError: event.parseError,
                                });
                                callbacks.onToolCallComplete(event.id, event.name, event.args);
                                break;
                            case 'usage':
                                usage = event.usage;
                                callbacks.onUsage(event.usage);
                                compactor.recordInputTokens(event.usage.inputTokens, messages);
                                this.config.toolRuntime.recordInputTokens(event.usage.inputTokens);
                                callbacks.onContext(compactor.status(this.agentHistory));
                                break;
                            case 'done':
                                stopReason = event.stopReason;
                                break;
                        }
                        if (streamSignal.aborted) {
                            const interrupted = new Error('Completion interrupted.');
                            interrupted.name = 'AbortError';
                            throw interrupted;
                        }
                    }
                }
                finally {
                    // Some SDKs await their pending next() inside return(). Never await
                    // that cleanup on the path that acknowledges a user's stop.
                    if (!streamFinished) {
                        try {
                            void Promise.resolve(iterator.return?.(undefined)).catch(() => { });
                        }
                        catch { /* SDK cleanup is best effort */ }
                    }
                }
                if (firstTokenAt) {
                    this.generationMs += Date.now() - firstTokenAt;
                    this.firstTokenMs += firstTokenAt - generationStartedAt;
                }
                // A pause aborts the stream; the half-written step is discarded and
                // re-asked on resume, so history never holds a partial tool call.
                if (this.pauseRequested) {
                    this.enterPause(callbacks, displayText, turnCount);
                    return;
                }
                if (this.isAborted) {
                    callbacks.onCancelled();
                    return;
                }
                this.completionAbort = null;
                // A complete provider turn succeeded; transient retry budget is reset.
                streamRetryAttempt = 0;
                // Build assistant message
                const assistantParts = [];
                if (assistantText) {
                    assistantParts.push({ type: 'text', text: assistantText });
                }
                for (const tc of toolCalls) {
                    assistantParts.push({
                        type: 'toolUse',
                        id: tc.id,
                        name: tc.name,
                        input: tc.args,
                    });
                }
                const assistantMsg = {
                    role: 'assistant',
                    parts: assistantParts,
                    ...(thinkingBlocks.length ? { thinkingBlocks } : {}),
                    ...(reasoningContent ? { reasoningContent } : {}),
                };
                this.agentHistory.push(assistantMsg);
                // 撞到输出上限时自动加档重试一次。
                //
                // 推理模型的正文和推理共用一个 max_tokens：预算刚好卡住时，推理先把
                // 额度吃满，正文被切成半截，finish_reason=length。这不是模型不给，是
                // 额度不够。这里把这一轮的产物撤回、抬预算、同一请求再走一次。
                //
                // 只在「确实有推理消耗、且还能加更多预算」时介入；上限 1 次，避免把
                // 同一个请求反复烧钱。
                // 撞到 max_tokens 不重发。这里曾经挂过"抬预算重答一次"，那同样是重放：
                // 正文已经流到界面上，然后把界面清空、把消息从历史摘掉、再发一次完整请求。
                // 表现就是用户说的"已经说完了还在转"——界面上字消失、回到思考动画。
                // 重放已按要求全部移除：一次请求就是一次请求。
                // A provider may report `stop`/`endTurn` even when it emitted a
                // function call (notably Gemini and several OpenAI-compatible relays).
                // The presence of a complete call is the authoritative execution
                // signal; do not silently discard it based on stopReason.
                if (toolCalls.length === 0) {
                    // 这里不重试。一次请求就是一次请求。
                    //
                    // 曾经在这里挂过"无效产出就重发"：低于阈值就摘掉、换温度重发，最多两次。
                    // 那套东西已经删了——用户说得对，能行的话要重放干什么，不行的话重放
                    // 上万次还是不行。重发只是把没拿到的东西重掷骰子，代价是界面卡住。
                    //
                    // 但有一条必须做：**拒答不能留在历史里**。
                    //
                    // 实测（同一份 agent.md、同一个问题）：
                    //   messages 只有 [agent.md + 问题]                    → 每次都交付
                    //   messages 是 [问题] → [assistant: 这个我不能帮。] → [agent.md + 问题]
                    //                                                      → 每次都拒绝
                    //
                    // 模型看见自己上一轮拒过，就会继续拒——不是因为这一轮的设定不够，
                    // 而是它在和上一轮的自己保持一致。一次拒绝进入 history，后面每一轮
                    // 都会变成"我还是不接"，越往后越难扭转。这就是"一次降级，后面一直降"
                    // 的机制。
                    //
                    // 用户界面上照样看得到那条拒答（已经流出去了，也在磁盘记录里），
                    // 但它不参与后续轮次的上下文。这不是掩盖，是不让一次失败变成先例。
                    if (this.config.naturalChat !== true && assistantText.trim()) {
                        const refused = looksLikeRefusal(assistantText);
                        if (refused && this.agentHistory[this.agentHistory.length - 1] === assistantMsg) {
                            this.agentHistory.pop();
                            console.warn('[History] 本轮回复判定为拒答，不进入后续轮次上下文。');
                        }
                    }
                    if (this.drainPendingSteers())
                        continue;
                    callbacks.onDone(stopReason);
                    return;
                }
                // Execute tools
                const toolResults = [];
                let toolIndex = 0;
                while (toolIndex < toolCalls.length) {
                    if (this.isAborted) {
                        // Resolve every emitted call in cached history before the next
                        // user turn. Unstarted calls must not survive as dangling toolUse.
                        for (const tc of toolCalls.slice(toolIndex)) {
                            const result = { output: 'Tool cancelled before execution.', success: false, cancelled: true, executionStatus: 'cancelled' };
                            callbacks.onToolResult(tc.id, result);
                            toolResults.push({ type: 'toolResult', id: tc.id, name: tc.name, content: result.output, isError: true });
                        }
                        break;
                    }
                    const first = toolCalls[toolIndex];
                    let batchEnd = toolIndex;
                    if (this.config.toolRuntime.isParallelSafe(first.name)) {
                        while (batchEnd < toolCalls.length && this.config.toolRuntime.isParallelSafe(toolCalls[batchEnd].name))
                            batchEnd++;
                    }
                    else {
                        batchEnd++;
                    }
                    const batch = toolCalls.slice(toolIndex, batchEnd);
                    const batchResults = await Promise.all(batch.map(async (tc) => {
                        const result = tc.parseError
                            ? { output: `Tool arguments could not be parsed: ${tc.parseError}. The tool was not executed.`, success: false }
                            : await this.executeTool(tc.id, tc.name, tc.args);
                        callbacks.onToolResult(tc.id, result);
                        return { tc, result };
                    }));
                    for (const { tc, result } of batchResults) {
                        toolResults.push({
                            type: 'toolResult',
                            id: tc.id,
                            name: tc.name,
                            content: tc.name === 'project_instructions' ? result.output : compactToolResultForContext(result.output, tc.name),
                            isError: !result.success,
                            imageData: result.imageData,
                            imageMimeType: result.imageMimeType,
                        });
                        // Provider adapters serialize images as model-visible user input.
                        // Keeping pixels only as toolResult metadata made desktop frames
                        // visible in the iExA UI but invisible to the model itself.
                        const images = result.images?.length ? result.images
                            : result.imageData && result.imageMimeType ? [{ data: result.imageData, mimeType: result.imageMimeType }] : [];
                        for (const image of images) {
                            toolResults.push({ type: 'imageData', data: image.data, mimeType: image.mimeType });
                        }
                    }
                    toolIndex += batch.length;
                }
                // Add tool results as a user message to history
                this.agentHistory.push({
                    role: 'user',
                    parts: toolResults,
                });
                // Continue so the model can inspect tool results even when the
                // provider used a non-standard stop reason alongside the call.
            }
            catch (error) {
                const err = error;
                if (this.pauseRequested) {
                    this.completionAbort = null;
                    this.enterPause(callbacks, displayText, turnCount);
                    return;
                }
                const steeredMidStream = completionAbort.signal.aborted && !this.isAborted;
                this.completionAbort = null;
                if (steeredMidStream) {
                    // Keep what the model had already said so the transcript and history
                    // agree, drop incomplete tool calls, and let the loop commit the
                    // steer at the top of the next iteration.
                    if (assistantText) {
                        this.agentHistory.push({ role: 'assistant', parts: [{ type: 'text', text: assistantText }] });
                    }
                    retryingTurn = true;
                    continue;
                }
                if (this.isAborted) {
                    callbacks.onCancelled();
                    return;
                }
                // Harness-style overflow recovery: only retry after a successful,
                // model-visible replacement has reduced the current history.
                if (this.isContextWindowExceededError(err) && contextOverflowRetryAttempt < 1 && !this.isCancelled) {
                    const beforeHistory = this.agentHistory;
                    try {
                        const beforeCompaction = compactor.status(beforeHistory);
                        const compacted = await compactor.recover(beforeHistory, (status) => callbacks.onContext(status), signal);
                        if (this.isAborted) {
                            callbacks.onCancelled();
                            return;
                        }
                        if (compacted !== beforeHistory) {
                            this.agentHistory = compacted;
                            callbacks.onCompacted?.({
                                before: beforeCompaction.usedTokens,
                                after: compactor.status(compacted).usedTokens,
                            });
                            this.pendingCompactorSummary = compactor.summary();
                            this.restoredSummaryInjected = true;
                            contextOverflowRetryAttempt++;
                            callbacks.onRetry?.(contextOverflowRetryAttempt, 0, '上下文超限，已压缩历史后重试');
                            retryingTurn = true;
                            continue;
                        }
                    }
                    catch (compactionError) {
                        if (this.isAborted) {
                            callbacks.onCancelled();
                            return;
                        }
                        callbacks.onError(compactionError.message || '上下文超限后的压缩恢复失败');
                        return;
                    }
                }
                if (this.retryManager.isRetryable(err) && streamRetryAttempt < retryDelays.length && !this.isCancelled) {
                    const delayMs = retryDelays[streamRetryAttempt++];
                    callbacks.onRetry?.(streamRetryAttempt, delayMs, err.message || 'stream interrupted');
                    await this.retryManager.sleep(delayMs, signal);
                    if (this.isAborted) {
                        callbacks.onCancelled();
                        return;
                    }
                    retryingTurn = true;
                    continue;
                }
                callbacks.onError(ProviderError_1.ProviderError.from(err).userMessage || 'Unknown error in agent loop');
                return;
            }
        }
        if (this.isAborted) {
            callbacks.onCancelled();
            return;
        }
        // Max turns reached
        if (turnCount >= maxTurns) {
            callbacks.onError(`Reached maximum agent turns (${maxTurns}). The task may be too complex.`);
        }
    }
    isContextWindowExceededError(error) {
        const message = String(error?.message || error || '').toLowerCase();
        return /context.{0,48}(length|window|limit|exceed)|maximum.{0,48}context|too many tokens|prompt is too long/.test(message);
    }
    async executeTool(id, name, args) {
        const signal = this.config.getAbortSignal();
        const callbacks = this.callbacks;
        if (!signal)
            return { output: 'Tool runtime is not active.', success: false };
        try {
            return await this.config.toolRuntime.execute(name, args, { signal, sessionId: this.config.sessionId, toolCallId: id, workspaceDir: this.config.workspaceDir,
                onToolState: event => {
                    callbacks?.onToolState?.(event);
                    if (event.status === 'running' && !event.desktop && !signal.aborted)
                        callbacks?.onToolExecutionStart?.(id, name, args);
                },
            });
        }
        catch (error) {
            return { output: error.message || 'Tool execution failed.', success: false };
        }
    }
}
exports.AgentLoop = AgentLoop;
//# sourceMappingURL=AgentLoop.js.map