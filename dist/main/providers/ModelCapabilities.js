"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isGptReasoningModel = isGptReasoningModel;
exports.isGpt6AstraModel = isGpt6AstraModel;
exports.isGlm53FlashModel = isGlm53FlashModel;
exports.modelLikelySupportsVision = modelLikelySupportsVision;
exports.modelSupportsVision = modelSupportsVision;
exports.shouldUseVisionProxy = shouldUseVisionProxy;
exports.claudeThinkingCap = claudeThinkingCap;
exports.maxThinkingLevel = maxThinkingLevel;
exports.clampThinkingLevel = clampThinkingLevel;
exports.thinkingLevelsFor = thinkingLevelsFor;
exports.thinkingWire = thinkingWire;
const ORDER = ['off', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
/** Match GPT family ids (including GPT-6 Astra), provider-prefixed and dated aliases.
 * Deliberately avoid GPT-4/4o and other chat-only families. */
function isGptReasoningModel(model) {
    const id = String(model || '').toLowerCase().replace(/[._]/g, '-');
    // GPT-5+ reasoning capability is a family contract, not an Astra-only suffix.
    const family = id.match(/(?:^|[/:-])(gpt-?(?:[5-9]|[1-9][0-9]+)(?:-[a-z0-9]+)*)(?:$|[/:-])/);
    if (!family)
        return false;
    // GPT-6+ variants are treated uniformly; retain only the known GPT-5
    // chat-only exclusions so ordinary GPT-5 chat aliases stay unchanged.
    return !/(?:^|[/:-])gpt-5-(?:chat|mini|nano|codex)(?:$|[/:-])/.test(id);
}
/** Backward-compatible named matcher for existing call sites. */
function isGpt6AstraModel(model) {
    const id = String(model || '').toLowerCase().replace(/[._]/g, '-');
    return /(?:^|[/:-])gpt-6-astra(?:$|[/:-])/.test(id);
}
/** Match GLM 5.3 Flash and the common transposed `falsh` catalog alias. */
function isGlm53FlashModel(model) {
    const id = String(model || '').toLowerCase().replace(/[._]/g, '-');
    return /(?:^|[/:-])glm-5-3-(?:flash|falsh)(?:$|[/:-])/.test(id);
}
/** Shared native-vision gate used by attachment routing and profile metadata. */
function modelLikelySupportsVision(provider, model) {
    const p = String(provider || '').toLowerCase();
    const m = String(model || '').toLowerCase();
    return p === 'anthropic' || p === 'gemini' || isGpt6AstraModel(m) || isGlm53FlashModel(m) ||
        /gpt-4o|gpt-4\.1|gpt-5|claude|gemini|vision|vl|llava|qwen2\.5-vl|qwen3-vl/.test(m);
}
/** Explicit per-profile capability overrides heuristics for private gateway aliases. */
function modelSupportsVision(provider, model, capability = 'auto') {
    if (capability === 'native')
        return true;
    if (capability === 'text')
        return false;
    return modelLikelySupportsVision(provider, model);
}
/** Native image input wins; a separately configured profile is a fallback for text-only chats. */
function shouldUseVisionProxy(activeProvider, activeModel, hasVisionProfile, sameProfile, capability = 'auto') {
    return hasVisionProfile && !sameProfile && !modelSupportsVision(activeProvider, activeModel, capability);
}
/** Claude family policy precedes gateway hints such as `-thinking`. Undefined
 * leaves non-Claude models to their own provider-specific rules. */
function claudeThinkingCap(provider, model) {
    const id = String(model || '').toLowerCase().replace(/[._\s]/g, '-');
    const isClaude = /claude|anthropic/.test(id) || /^(?:anthropic|claude)$/i.test(provider);
    if (!isClaude)
        return undefined;
    // Claude models support thinking across the family, including Haiku/Fable.
    return 'max';
}
/** Conservative model-id capability registry. Unknown models stay off so a
 * gateway is never sent unsupported reasoning fields by guesswork. */
function maxThinkingLevel(provider, model) {
    const p = String(provider || '').toLowerCase();
    const m = String(model || '').toLowerCase().replace(/[._]/g, '-');
    const claude = claudeThinkingCap(p, m);
    if (claude)
        return claude;
    // DeepSeek V4's selector exposes exactly off/low/medium/high. The gateway
    // still accepts legacy xhigh/max, but they are invisible to the picker and
    // made message badges disagree with the chosen level. Cap to the ladder it
    // actually shows so clamp/record/send agree.
    if (m.includes('deepseek-v4'))
        return 'high';
    const gpt6Model = m.match(/(?:^|[/:-])gpt-?6-(astra|sol|luna)(?:$|[/:-])/);
    if (gpt6Model)
        return gpt6Model[1] === 'astra' ? 'xhigh' : 'max';
    if (isGptReasoningModel(m))
        return /gpt-5-6/.test(m) ? 'max' : 'xhigh';
    if (isGlm53FlashModel(m))
        return 'high';
    const knownDeepSeekThinkingModel = /(^|[/:-])deepseek-(?:chat|reasoner|r1)(?:[/:-]|$)/.test(m) ||
        /(^|[/:-])deepseek-ai[/:-]deepseek-(?:r1|v3)(?:[/:-]|$)/.test(m) ||
        m.includes('deepseek-v4');
    // iOS explicitly allows xAI/OpenRouter-compatible reasoning models even
    // when the model catalog does not annotate the id with "reasoning".
    if (p === 'xai' || /(^|-)grok(?:-|$)/.test(m))
        return 'xhigh';
    if (knownDeepSeekThinkingModel || /reasoner|qwq|qwen3-thinking|(^|-)o[1-9](?:-|$)|gpt-5|grok.*reason/.test(m) || (/thinking/.test(m) && !m.includes('deepseek')) || (p === 'deepseek' && knownDeepSeekThinkingModel)) {
        if (/gpt-5-6|o1-pro|o3-pro/.test(m))
            return 'max';
        if (/gemini-2-5|deepseek/.test(m))
            return 'high';
        return 'xhigh';
    }
    if (p === 'gemini' && /gemini-2-5/.test(m))
        return 'high';
    return 'off';
}
function clampThinkingLevel(level, provider, model) {
    const requested = ORDER.includes(level) ? level : 'off';
    const cap = maxThinkingLevel(provider, model);
    return ORDER.indexOf(requested) <= ORDER.indexOf(cap) ? requested : cap;
}
/**
 * The exact level list the selector may offer for this model.
 *
 * One entry = one wire value. The selector used to derive its range from
 * `maxThinkingLevel` and slice the global ORDER, which produced two kinds of
 * lie: a level could appear that the request builder folded into another value
 * (DeepSeek V4 sent `high` as `medium`, GPT sent `xhigh` as `high`), or a level
 * that the gateway accepts could be missing entirely because the cap was set
 * below it.
 *
 * Rules per contract:
 *   unsupported   — only `off`; the control stays inert.
 *   model-decides — `off` plus the three descriptive steps the UI documents,
 *                   even though no level is serialised.
 *   levels        — the exact ladder this model's request builder understands.
 */
function thinkingLevelsFor(provider, model) {
    const p = String(provider || '').toLowerCase();
    const m = String(model || '').toLowerCase().replace(/[._]/g, '-');
    const wire = thinkingWire(p, m);
    if (wire === 'unsupported')
        return ['off'];
    if (wire === 'model-decides')
        return ['off', 'low', 'medium', 'high'];
    // DeepSeek V4 accepts low/medium/high/xhigh/max, but its gateway folds the
    // ladder onto four distinct values, so the selector exposes exactly four and
    // each one is transmitted verbatim.
    if (m.includes('deepseek-v4'))
        return ['off', 'low', 'medium', 'high'];
    // GLM 5.3 Flash speaks the GLM-native switch: disabled or enabled+effort.
    if (isGlm53FlashModel(m))
        return ['off', 'low', 'medium', 'high'];
    // GPT / OpenAI 推理模型的顶档在客户端叫 Ultra。`max` 与 `ultra` 在线上是
    // 同一个值（网关只认 max），所以列表里只出现一次——用 Ultra，因为产品对
    // 顶档的称呼就是它。两个都列出来就是重复档，等于又回到「选了没区别」。
    if (isGptReasoningModel(m) || /(?:^|-)o[1-9](?:-|$)/.test(m)) {
        const gptCap = ORDER.indexOf(maxThinkingLevel(p, m));
        if (gptCap <= 0)
            return ['off'];
        return [...ORDER.slice(0, gptCap + 1).filter((level) => level !== 'max'), 'ultra'];
    }
    const cap = maxThinkingLevel(p, m);
    const end = ORDER.indexOf(cap);
    if (end <= 0)
        return ['off'];
    return ORDER.slice(0, end + 1);
}
/**
 * Whether a chosen level reaches the model at all.
 *
 * The selector used to show seven steps for every model, so a level could look
 * selected while the provider sent nothing. This mirrors each provider's actual
 * request builder:
 *   levels        — the level is serialised into the request
 *   model-decides — the provider sends no level; the model picks its own depth
 *   unsupported   — the model has no reasoning mode, so the control is inert
 */
function thinkingWire(provider, model) {
    const p = String(provider || '').toLowerCase();
    const m = String(model || '').toLowerCase().replace(/[._]/g, '-');
    const claude = claudeThinkingCap(p, m);
    if (claude)
        return claude === 'off' ? 'unsupported' : 'levels';
    if (p === 'gemini')
        return 'levels';
    if (m.includes('deepseek-v4'))
        return 'levels';
    if (isGlm53FlashModel(m))
        return 'levels';
    // Pre-V4 DeepSeek leaves the request body untouched: the model decides. This
    // has to run before the generic "reason" match, or `deepseek-reasoner` would
    // be reported as if the level were transmitted.
    if (/(^|[/:-])deepseek-(?:chat|reasoner|r1)(?:[/:-]|$)/.test(m) ||
        /(^|[/:-])deepseek-ai[/:-]deepseek-(?:r1|v3)(?:[/:-]|$)/.test(m) ||
        p === 'deepseek')
        return 'model-decides';
    const reasoningModel = isGptReasoningModel(m) ||
        /(?:^|[/:-])o[1-9](?:-|$)/.test(m) ||
        m.includes('gpt-5') ||
        m.includes('grok') ||
        m.includes('qwq') ||
        m.includes('reason') ||
        (m.includes('thinking') && !m.includes('deepseek')) ||
        (m.includes('r1') && !m.includes('deepseek')) ||
        (m.includes('think') && !m.includes('deepseek')) ||
        p === 'xai';
    if (reasoningModel)
        return 'levels';
    return 'unsupported';
}
//# sourceMappingURL=ModelCapabilities.js.map