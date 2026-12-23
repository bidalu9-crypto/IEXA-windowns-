/** 用户可能只填 `127.0.0.1:7897`，补协议；非法值一律当直连。 */
export declare function normalizeProxyUrl(value: string | null | undefined, allowSystem?: boolean): string;
export declare function setModelProxy(value: string | null | undefined): void;
export declare function currentModelProxy(): string;
/**
 * 所有模型 API 请求的唯一出口。
 *
 * 顺序：配置了代理 → 走代理；否则标准 fetch。标准 fetch 被掐断且没有代理时，
 * 才走「连 IP、无 SNI、保留 Host」的兜底通道，再失败就把错误翻译成人话。
 */
export declare function modelFetch(input: string | URL | Request, init?: RequestInit & {
    userAgent?: string;
}): Promise<Response>;
//# sourceMappingURL=ModelTransport.d.ts.map