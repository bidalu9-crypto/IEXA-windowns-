"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.modelEndpoint = modelEndpoint;
/** A bare base uses /v1. A complete route already specifies its API prefix,
 * even when the gateway mounts the protocol without a version segment. */
function modelEndpoint(baseURL, route) {
    let url;
    try {
        url = new URL(baseURL.trim());
    }
    catch {
        throw new Error('请输入完整的 HTTP 或 HTTPS 接口地址。');
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        throw new Error('接口地址应为 HTTP 或 HTTPS，密钥请单独填写。');
    }
    const path = url.pathname.replace(/\/+$/, '');
    const prefix = path.replace(/\/(?:responses|chat\/completions|models|messages)$/i, '').replace(/\/+$/, '');
    const version = prefix === path && !/\/v\d+(?:beta\d*)?$/i.test(prefix) ? '/v1' : '';
    url.pathname = `${prefix}${version}/${route}`;
    url.hash = '';
    return url.href;
}
//# sourceMappingURL=ModelEndpoints.js.map