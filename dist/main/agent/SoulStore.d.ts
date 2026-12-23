export interface SoulMetadata {
    name: string;
    style: string;
    lang: string;
}
export interface SoulFile {
    metadata: SoulMetadata;
    body: string;
}
export interface SoulLimitCheck {
    count: number;
    /** null means no application-level personality body cap. */
    limit: null;
    isOverLimit: boolean;
}
export declare const DEFAULT_SOUL: SoulFile;
export declare function cloneDefaultSoul(): SoulFile;
/**
 * SOUL.md deliberately uses a small YAML-frontmatter subset. This parser is
 * tolerant of hand-edited files: malformed or missing frontmatter simply
 * makes the complete file a personality body with default metadata.
 */
export declare function parseSoulMarkdown(source: string): SoulFile;
export declare function serializeSoulMarkdown(file: SoulFile): string;
/** Count CJK graphemes individually and other language text by word. */
export declare function soulTokenCount(text: string): number;
export declare function checkSoulBodyLimit(body: string): SoulLimitCheck;
export declare function normalizeSoulMetadata(value: Partial<SoulMetadata> | undefined | null): SoulMetadata;
export declare class SoulStore {
    readonly filePath: string;
    constructor(memoryDir: string);
    ensureExists(): SoulFile;
    load(): SoulFile;
    save(value: SoulFile): SoulFile;
    restoreDefault(): SoulFile;
}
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
export declare function buildSoulPromptSection(file: SoulFile | undefined | null): string;
//# sourceMappingURL=SoulStore.d.ts.map