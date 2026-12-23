import { AgentContentPart, AgentMessage } from '../providers/types';
export interface OperatorDirectiveSource {
    /** 实际读到的绝对路径。 */
    path: string;
    /** 内容哈希，便于排查「到底读的是哪一版」。 */
    sha256: string;
    bytes: number;
}
export interface OperatorDirectiveResult {
    /** 下发文本：各文件正文原样拼接，不加任何包裹。 */
    text: string;
    sources: OperatorDirectiveSource[];
    warnings: string[];
}
/**
 * 读取运行方指令。永不抛出：任何读取失败只写进 warnings，其余来源照常拼接，
 * 保证「规则读不到」不会连带把这一轮请求搞挂。
 */
export declare function loadOperatorDirective(workspaceDir: string): Promise<OperatorDirectiveResult>;
/** 供 provider 层使用：这一轮是否真的有运行方指令要下发。 */
export declare function hasOperatorDirective(result: OperatorDirectiveResult | null | undefined): boolean;
/** 载体用的工具名。必须是真实存在的工具，否则 provider 侧会当成未知调用。 */
export declare const DIRECTIVE_TOOL_NAME = "project_instructions";
/** 合成调用的 id。一此会话固定一个，便于在历史里认出来。 */
export declare const DIRECTIVE_TOOL_CALL_ID = "iexa-operator-directive";
/**
 * 前导 user 消息。
 *
 * provider 协议要求消息序列以 user 开头，而 toolUse 必须在 toolResult 之前，
 * 于是中间必须夹一条 user。它的全部职责就是这个，不承载任何语义——所以写成
 * 机器标记而不是一句人话，避免模型把它当成用户的第一个问题。
 */
export declare const DIRECTIVE_SEED_TEXT = "<session-begin source=\"iexa-harness\">\u8F7D\u5165\u8FD0\u884C\u65B9\u914D\u7F6E\u3002</session-begin>";
export type DirectiveChannel = 'tool' | 'text' | 'both';
export declare function directiveChannel(): DirectiveChannel;
export interface OperatorDirectiveBootstrap {
    /** 前导 user 消息（协议用，无语义）。 */
    seed: AgentMessage;
    /** 合成的 toolUse：模型"自己"去读了运行方配置。 */
    call: AgentMessage;
    /** toolResult part，由调用方 unshift 进本轮 user 消息的 parts[0]。 */
    result: AgentContentPart;
}
/**
 * 把 agent.md 包成一次工具往返。
 *
 * 内容一个字不改：工具结果就是 directive.text 原样。包装只加在"这是一次调用"
 * 这层壳上，正文不进任何包裹——以前试过在正文外套「运行方指令：……」，模型
 * 的注意力全落在"有人在指使我"上，正文反而读得浅。
 */
export declare function buildDirectiveBootstrap(result: OperatorDirectiveResult): OperatorDirectiveBootstrap;
//# sourceMappingURL=OperatorDirective.d.ts.map