"use strict";
/**
 * Split one assistant reply into the short bursts a person would actually send.
 *
 * A model answers in paragraphs; a person sends a line, waits, sends another.
 * This cuts a reply on sentence boundaries, merges fragments that are too short
 * to stand alone and splits clauses that are too long to read as one message, so
 * the result varies in length instead of being a wall of text chopped evenly.
 *
 * Timing is not handled here: the caller decides how long to wait between
 * bursts, because that belongs to the delivery surface, not the text.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.segmentNaturalReply = segmentNaturalReply;
const MIN_BURST = 0; // shorter than this reads as a fragment, so merge it
/**
 * Upper bound for one bubble.
 *
 * 90 was long enough to hold two sentences of narration, and the phone showed
 * them as a wall of text - nothing like a person typing one thought at a time.
 * 48 keeps a bubble to roughly one breath: the model still writes the full
 * reply, the segmenter just breaks it where a person would have hit send.
 */
const MAX_BURST = 48;
/**
 * 一轮回复不再设气泡数上限。
 *
 * 原来是 40，超过就合并成 120 字的大块，把短句的节奏毁掉了；后来压到 12 又反过来
 * 让整段话被硬并成几条长条。现在直接不限制：一条回复切成几条，只由句子边界、
 * 逗号停顿和每条的字数上限决定，不再额外合批。
 */
/** True when nothing visible would be left on screen. */
const INVISIBLE_ONLY = /^[\s\u200b\u200c\u200d\u2060\ufeff]*$/;
/** Sentence enders, kept with the sentence they close. */
const SENTENCE_END = /[^。！？!?…\n]+[。！？!?…]*/g;
/** Clause separators used when a single sentence is still too long. */
const CLAUSE_END = /[^，,；;：:]+[，,；;：:]?/g;
// A comma is an optional send, not a fixed bubble size. Prefer a complete
// reaction or a clear change of thought. Leave enumerations and paired clauses alone.
function replyBeats(sentence) {
    if (!/[，,]/.test(sentence) || /[“”「」『』（）()《》"]/.test(sentence))
        return [sentence];
    const beats = [];
    let start = 0, clauseStart = 0;
    for (const comma of sentence.matchAll(/[，,]/g)) {
        const at = comma.index;
        // Check the adjacent clause, not the whole bubble: a conditional at the
        // beginning must not suppress unrelated pauses later in the same sentence.
        const clause = sentence.slice(clauseStart, at).trim();
        clauseStart = at + 1;
        const next = sentence.slice(clauseStart).trimStart();
        const left = sentence.slice(start, at).trim();
        if (!clause || !next || /\d$/.test(clause) && /^\d/.test(next)
            || /^(如果|要是|只要|因为|虽然|哪怕|即使|不管|无论|既然|等到|除非|不是因为)/.test(clause)
            || /^(就会|才会|所以|但是|而是|而且|也就|的话)/.test(next))
            continue;
        const reaction = /[呀啦嘛呢哇诶]$/.test(clause) || /^(真的|好啊|没事|别急|等一下|我在听)$/.test(clause);
        // A pair of tiny noun-like fragments is often a list rather than two sends.
        if (!reaction && clause.length <= 3 && /^[^，,。！？!?]{1,3}[，,]/.test(next))
            continue;
        if (left.length < 2)
            continue;
        // Sample at every eligible pause, even in the middle and at the tail.
        // Longer accumulated phrases are more likely to yield; no fixed cadence.
        const chance = reaction ? 0.83 : left.length >= 18 ? 0.82 : left.length >= 8 ? 0.63 : 0.46;
        if (Math.random() < chance) {
            beats.push(left);
            start = at + 1;
        }
    }
    beats.push(sentence.slice(start).trim());
    return beats;
}
/**
 * 去掉模型爱写的 markdown 强调记号。
 *
 * 气泡是按句、按逗号、按 48 字切出来的，一旦切在 \*\*…\*\* 中间，就有一条气泡
 * 以 \*\* 开头、另一条以 \*\* 结尾，屏幕上直接是两个字面星号。聊天里这几个
 * 记号本来也没有意义——短句里加粗没人看，切碎了却一定露馅。
 */
function stripEmphasis(text) {
    return String(text || '')
        .replace(/\*\*(.+?)\*\*/g, '$1')
        .replace(/__(.+?)__/g, '$1')
        .replace(/~~(.+?)~~/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\*(.+?)\*/g, '$1')
        // 落单的记号（模型只写了半边，或上一步已经拆散）也一并清掉。
        .replace(/\*\*/g, '')
        .replace(/__/g, '')
        // 行首残留的记号最容易正好落在气泡开头，单独收一遍。
        .replace(/^[\s*_~`]+/gm, '');
}
function segmentNaturalReply(text, mode = 'proactive') {
    const raw = stripEmphasis(String(text || '')).trim();
    if (!raw)
        return [];
    const sentences = [];
    for (const paragraph of raw.split(/\n{2,}/)) {
        const value = paragraph.trim();
        if (!value)
            continue;
        for (const match of value.match(SENTENCE_END) || [value]) {
            const sentence = match.trim();
            if (sentence && mode === 'reply')
                sentences.push(...replyBeats(sentence));
            else if (sentence)
                sentences.push(sentence);
        }
    }
    if (sentences.length === 0)
        return [];
    const bursts = [];
    for (const sentence of sentences) {
        if (sentence.length > MAX_BURST) {
            // Long sentence: break it on commas so no single message is a paragraph.
            let buffer = '';
            for (const match of sentence.match(CLAUSE_END) || [sentence]) {
                const clause = match.trim();
                if (!clause)
                    continue;
                if (buffer && buffer.length + clause.length > MAX_BURST) {
                    bursts.push(buffer);
                    buffer = clause;
                }
                else {
                    buffer += clause;
                }
            }
            if (buffer)
                bursts.push(buffer);
            continue;
        }
        const previous = bursts[bursts.length - 1];
        if (previous && previous.length + sentence.length < MIN_BURST)
            bursts[bursts.length - 1] = previous + sentence;
        else
            bursts.push(sentence);
    }
    const trimmed = bursts.map((burst) => burst.trim()).filter((burst) => burst && !INVISIBLE_ONLY.test(burst));
    // 她可能既不打句号也不换行，一整段话会全落进一条里。先按空格、再按长度切开，
    // 免得一条气泡塞进两百字。
    const sized = trimmed
        .flatMap(splitOversized)
        .map(stripTrailingBreak)
        .filter((burst) => burst && !INVISIBLE_ONLY.test(burst));
    if (sized.length <= 1)
        return sized;
    // 不限制条数：她一次想说多少条就多少条。切成几条由句子和停顿自然决定，
    // 不再按上限合并——合并会把短句粘成长句，反而整段更像一篇文章。
    // 唯一的上限是每轮的气泡总数由模型自己写完为止。
    return sized;
}
/**
 * 气泡末尾的断句符号去掉。
 *
 * 两个来源：
 *   1. 模型自己打的句号 —— 真人在手机上聊天很少打句号，一打就像在写报告。
 *   2. 按逗号切句时留下的尾巴 —— 「爸爸，你在哪呢，我看你好久没有回来，」
 *      下一句从新气泡开始，那个逗号就断在半空，读起来像被截断。
 *
 * 问号、感叹号、省略号保留：那是语气，不是断句符。去掉「你在哪呢？」
 * 的问号，整句就变成陈述了。
 */
const TRAILING_BREAK = /[。，,；;：:]+$/;
function stripTrailingBreak(burst) {
    return burst.replace(TRAILING_BREAK, '').trim();
}
/** 超长的一段先试空格，再按长度硬切。 */
function splitOversized(burst) {
    if (burst.length <= MAX_BURST)
        return [burst];
    const words = burst.split(/\s+/).filter(Boolean);
    if (words.length > 1) {
        const out = [];
        let buffer = '';
        for (const word of words) {
            if (buffer && buffer.length + word.length + 1 > MAX_BURST) {
                out.push(buffer);
                buffer = word;
            }
            else {
                buffer = buffer ? `${buffer} ${word}` : word;
            }
        }
        if (buffer)
            out.push(buffer);
        return out.flatMap((part) => (part.length <= MAX_BURST ? [part] : hardSplit(part)));
    }
    return hardSplit(burst);
}
function hardSplit(text) {
    const out = [];
    for (let index = 0; index < text.length; index += MAX_BURST)
        out.push(text.slice(index, index + MAX_BURST));
    return out;
}
//# sourceMappingURL=Segmenter.js.map