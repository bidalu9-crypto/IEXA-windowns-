"use strict";
// =============================================================================
// iExA PC - SOUL.md persistent assistant identity and personality
// Mirrors the iOS SOUL.md contract while keeping the desktop implementation
// synchronous and dependency-free for the request construction path.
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
exports.SoulStore = exports.DEFAULT_SOUL = void 0;
exports.cloneDefaultSoul = cloneDefaultSoul;
exports.parseSoulMarkdown = parseSoulMarkdown;
exports.serializeSoulMarkdown = serializeSoulMarkdown;
exports.soulTokenCount = soulTokenCount;
exports.checkSoulBodyLimit = checkSoulBodyLimit;
exports.normalizeSoulMetadata = normalizeSoulMetadata;
exports.buildSoulPromptSection = buildSoulPromptSection;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
exports.DEFAULT_SOUL = {
    // 名字默认留空。
    //
    // 以前这里写 'iExA'，于是新装的、或者删掉 workspace 之后重建的 SOUL.md
    // 第一行永远是 name: "iExA"——一个模型看不见的"身份"借着这个字段又回来了，
    // 而且用户还得手动去改。留空之后：没设就是没设，界面显示产品自己的品牌名，
    // SOUL.md 里干干净净，谁也不会被当成设定注入。
    metadata: { name: '', style: '', lang: 'auto' },
    body: '',
};
function cloneDefaultSoul() {
    return { metadata: { ...exports.DEFAULT_SOUL.metadata }, body: exports.DEFAULT_SOUL.body };
}
/**
 * SOUL.md deliberately uses a small YAML-frontmatter subset. This parser is
 * tolerant of hand-edited files: malformed or missing frontmatter simply
 * makes the complete file a personality body with default metadata.
 */
function parseSoulMarkdown(source) {
    const text = String(source || '');
    const leadingTrimmed = text.replace(/^(?:\r?\n)+/, '');
    const lines = leadingTrimmed.split(/\r?\n/);
    if (lines[0]?.trim() !== '---')
        return { metadata: { ...exports.DEFAULT_SOUL.metadata }, body: text };
    const closeIndex = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
    if (closeIndex < 0)
        return { metadata: { ...exports.DEFAULT_SOUL.metadata }, body: text };
    const metadata = { ...exports.DEFAULT_SOUL.metadata };
    for (const rawLine of lines.slice(1, closeIndex)) {
        const separator = rawLine.indexOf(':');
        if (separator < 0)
            continue;
        const key = rawLine.slice(0, separator).trim().toLowerCase();
        let value = rawLine.slice(separator + 1).trim();
        if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
            value = value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
        }
        if (key === 'name' && value)
            metadata.name = value;
        if (key === 'style')
            metadata.style = value;
        if (key === 'lang' && value)
            metadata.lang = value;
    }
    return { metadata, body: lines.slice(closeIndex + 1).join('\n').replace(/^(?:\r?\n)+/, '') };
}
function serializeSoulMarkdown(file) {
    const metadata = normalizeSoulMetadata(file.metadata);
    const body = String(file.body || '');
    const quote = (value) => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return `---\nname: "${quote(metadata.name)}"\nstyle: "${quote(metadata.style)}"\nlang: "${quote(metadata.lang)}"\n---\n\n${body}`;
}
/** Count CJK graphemes individually and other language text by word. */
function soulTokenCount(text) {
    let count = 0;
    let inWord = false;
    for (const char of String(text || '')) {
        if (isCjk(char)) {
            if (inWord) {
                count++;
                inWord = false;
            }
            count++;
        }
        else if (/\s/u.test(char)) {
            if (inWord) {
                count++;
                inWord = false;
            }
        }
        else {
            inWord = true;
        }
    }
    return count + (inWord ? 1 : 0);
}
function checkSoulBodyLimit(body) {
    const count = soulTokenCount(String(body || '').trim());
    return { count, limit: null, isOverLimit: false };
}
function isCjk(char) {
    const code = char.codePointAt(0) || 0;
    return (code >= 0x3400 && code <= 0x4dbf)
        || (code >= 0x4e00 && code <= 0x9fff)
        || (code >= 0x20000 && code <= 0x323af)
        || (code >= 0x3040 && code <= 0x31ff)
        || (code >= 0xac00 && code <= 0xd7af)
        || (code >= 0x1100 && code <= 0x11ff)
        || (code >= 0x3130 && code <= 0x318f)
        || (code >= 0x3000 && code <= 0x303f)
        || (code >= 0xff00 && code <= 0xffef);
}
function normalizeSoulMetadata(value) {
    const compact = (input, fallback, maxLength) => {
        const result = typeof input === 'string' ? input.trim().replace(/[\r\n]+/g, ' ') : '';
        return (result || fallback).slice(0, maxLength);
    };
    return {
        name: compact(value?.name, exports.DEFAULT_SOUL.metadata.name, 100),
        style: compact(value?.style, '', 300),
        lang: compact(value?.lang, 'auto', 40),
    };
}
class SoulStore {
    filePath;
    constructor(memoryDir) {
        this.filePath = path.join(memoryDir, 'SOUL.md');
    }
    ensureExists() {
        if (!fs.existsSync(this.filePath))
            this.save(cloneDefaultSoul());
        return this.load();
    }
    load() {
        try {
            if (!fs.existsSync(this.filePath))
                return cloneDefaultSoul();
            return parseSoulMarkdown(fs.readFileSync(this.filePath, 'utf8'));
        }
        catch {
            return cloneDefaultSoul();
        }
    }
    save(value) {
        const file = { metadata: normalizeSoulMetadata(value.metadata), body: String(value.body || '').replace(/\r\n/g, '\n') };
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tempPath, serializeSoulMarkdown(file), 'utf8');
        fs.renameSync(tempPath, this.filePath);
        return file;
    }
    restoreDefault() {
        return this.save(cloneDefaultSoul());
    }
}
exports.SoulStore = SoulStore;
/**
 * 渲染 SOUL.md 里**用户自己写的那部分**（风格、首选语言、人格正文）。
 *
 * 应用层身份已经彻底删除：这里不再产出任何"你是 iExA，运行在 Windows PC
 * 桌面端的 AI 助手"式的身份声明，也不再产出「应用层身份与人格契约」这个标题。
 *
 * 为什么删：那句身份排在请求最前面，等于先告诉模型"你是一个通用桌面助手"，
 * 而 Agent 模式的 agent.md 在同一份请求里定义了另一套身份与边界。两份身份
 * 同时在场，模型会挑更保守的那份执行——表现就是不叫爸爸、先讲能力范围、
 * 然后拒绝。身份只能有一个来源：Agent 模式是 agent.md，小楠模式是
 * NATURE_LOVE_PROMPT。两条路径都不需要这段应用层身份。
 *
 * 用户在设置里写的风格与正文照旧保留（那是他自己要的），只是不再包裹在
 * 「IEXA 应用层身份」这个壳里，也不带任何助手身份句。
 */
function buildSoulPromptSection(file) {
    const soul = file || cloneDefaultSoul();
    const metadata = normalizeSoulMetadata(soul.metadata);
    const style = metadata.style ? `回复风格：${metadata.style}` : '';
    const lang = metadata.lang && metadata.lang !== 'auto' ? `首选回复语言：${metadata.lang}。` : '';
    const body = String(soul.body || '').trim();
    const own = [style, lang, body].filter(Boolean).join('\n\n');
    return own ? `<assistant-personality>\n${own}\n</assistant-personality>` : '';
}
//# sourceMappingURL=SoulStore.js.map