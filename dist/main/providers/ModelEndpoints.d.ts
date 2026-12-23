export type ModelRoute = 'models' | 'responses' | 'chat/completions';
/** A bare base uses /v1. A complete route already specifies its API prefix,
 * even when the gateway mounts the protocol without a version segment. */
export declare function modelEndpoint(baseURL: string, route: ModelRoute): string;
//# sourceMappingURL=ModelEndpoints.d.ts.map