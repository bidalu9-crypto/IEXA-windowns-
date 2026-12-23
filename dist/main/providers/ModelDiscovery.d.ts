/** 带 HTTP 状态的可展示错误；status=0 表示根本没拿到响应（网络层）。 */
export declare class ModelListError extends Error {
    readonly status: number;
    constructor(status: number, message: string);
}
/**
 * 拉取一个 OpenAI 兼容（或 Anthropic）网关的模型列表。
 * signal 由调用方控制：用户关掉面板时立刻放弃请求。
 */
export declare function discoverModels(baseURL: string, apiKey: string, isAnthropic?: boolean, userAgent?: string, signal?: AbortSignal): Promise<string[]>;
//# sourceMappingURL=ModelDiscovery.d.ts.map