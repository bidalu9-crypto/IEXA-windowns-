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
//# sourceMappingURL=OperatorDirective.d.ts.map