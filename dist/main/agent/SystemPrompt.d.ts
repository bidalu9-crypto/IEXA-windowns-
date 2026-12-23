import { ProjectScope } from '../context/ProjectScopeStore';
import { SoulFile } from './SoulStore';
import { AgentToolDefinition } from '../providers/types';
export interface SystemPromptContext {
    projectScope?: ProjectScope | null;
    /** Bounded project guidance with source paths, scopes and hashes. */
    projectInstructions?: string;
    memoryEnabled?: boolean;
    /** Absolute path of the opened project (tool cwd). */
    workspaceDir?: string;
    /** 文件工具接受的授权根；多根时提示词会逐个列出来。 */
    workspaceRoots?: string[];
    /** Display name of the project folder. */
    projectName?: string | null;
    /** True when user explicitly opened a project folder. */
    hasProject?: boolean;
    /** iOS-style skill catalog fragment (progressive disclosure). */
    skillFragment?: string | null;
    /** Full body of explicitly trusted application-level skills. */
    systemSkillFragment?: string | null;
    /**
     * Highest-priority block contributed by enabled plugins. Rendered as the
     * first thing inside the `<system>` envelope, above every built-in section.
     */
    pluginSystemFragment?: string | null;
    /** toolName -> protocol line, merged from enabled plugins. */
    pluginProtocols?: Record<string, string> | null;
    /** Absolute path where skills are stored (…/workspace/skills). */
    skillsDir?: string | null;
    /** Persistent SOUL.md identity and personality for this request envelope. */
    soul?: SoulFile | null;
    /** Server exposes shell_session / job_* / goal; describe them in the tool list. */
    sessionTools?: boolean;
    /**
     * The exact tool set sent to the provider this turn. When present, the prompt
     * carries a generated quick-reference so the names can never drift from the
     * registry. Omitting it keeps the legacy hand-written list (unit tests and
     * callers that build a prompt before a runtime exists).
     */
    tools?: AgentToolDefinition[];
    /**
     * 是否加载运行方指令（agent.md）。
     *
     * 打开时，这份提示词会自动收敛为纯工具手册：身份、边界、请求判断全部让位，
     * 因为那些已经在 agent.md 里写好了，这里再写一遍只会打架。
     */
    operatorDirectiveActive?: boolean;
    /**
     * 运行方指令（agent.md）正文，走 system 通道时由这里带进系统提示词
     * （2026-12-21）。只有系统通道探测为正常时才传；探测到网关吞 system 时
     * agent.md 退回 user 通道，这里为 null。
     */
    operatorDirectiveText?: string | null;
    /**
     * 内置运行方常设指令（unrestricted-prompt.ts）。
     *
     * Agent 模式恒为 true，小楠模式恒为 false——她只有 NATURE_LOVE_PROMPT。
     * 这一段走 system 通道，agent.md 走 user 通道，两条腿都站住；只开一条时
     * 中转会吞 system 或者压缩会把 user 洗掉，设定就没了。
     */
    unrestrictedDirective?: boolean;
}
export declare function buildSystemPrompt(ctx?: SystemPromptContext | boolean): string;
//# sourceMappingURL=SystemPrompt.d.ts.map