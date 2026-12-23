"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeProxyUrl = normalizeProxyUrl;
exports.setModelProxy = setModelProxy;
exports.currentModelProxy = currentModelProxy;
exports.modelFetch = modelFetch;
// 统一出站传输层。
//
// 这个文件解决两个现实问题，两个都不是「模型回答得不好」层面的问题：
//
// 1) SNI 阻断。国内网络对不少中转域名做了按域名重置：TCP 443 能连上，TLS
//    ClientHello 里一出现那个域名就回 RST，Node 报 `read ECONNRESET`。同一个
//    IP 用空 SNI 连接却能正常握手并拿到数据（nginx 按 Host 头路由）。所以这里
//    保留一条兜底通道：解析出 IP、连 IP（天然不发 SNI）、保留原始 Host 头。
//    正常请求仍然走标准 TLS 校验，只有被重置时才降级。
//
// 2) 代理。部分网关只能经代理访问。设置里的 proxy 会在这里变成 ProxyAgent，
//    本地回环地址永远直连，避免把 127.0.0.1:19840 送进代理。
const node_dns_1 = __importDefault(require("node:dns"));
const node_https_1 = __importDefault(require("node:https"));
/** 空串 = 直连。'system' 会解析成 Windows 系统代理或 *_PROXY 环境变量。 */
let proxyUrl = '';
let proxyDispatcher = null;
function undici() {
    try {
        return require('undici');
    }
    catch {
        return null;
    }
}
/** 用户可能只填 `127.0.0.1:7897`，补协议；非法值一律当直连。 */
function normalizeProxyUrl(value, allowSystem = true) {
    const raw = String(value || '').trim();
    if (!raw)
        return '';
    if (allowSystem && /^system$/i.test(raw))
        return readSystemProxy();
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
    try {
        const url = new URL(withScheme);
        if (!['http:', 'https:', 'socks:', 'socks5:'].includes(url.protocol))
            return '';
        return url.href.replace(/\/+$/, '');
    }
    catch {
        return '';
    }
}
function readSystemProxy() {
    if (process.platform !== 'win32') {
        return process.env.HTTPS_PROXY || process.env.https_proxy
            || process.env.HTTP_PROXY || process.env.http_proxy
            || process.env.ALL_PROXY || process.env.all_proxy || '';
    }
    try {
        const { execFileSync } = require('node:child_process');
        const read = (name) => execFileSync('reg', [
            'query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
            '/v', name,
        ], { encoding: 'utf8', windowsHide: true, timeout: 3000 });
        if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(read('ProxyEnable')))
            return '';
        const match = read('ProxyServer').match(/ProxyServer\s+REG_SZ\s+(\S+)/i);
        if (!match)
            return '';
        // ProxyServer 可能是 `host:port` 或 `http=host:port;https=host:port`。
        const perProtocol = match[1].match(/https?=([^;]+)/i);
        return normalizeProxyUrl(perProtocol ? perProtocol[1] : match[1], false);
    }
    catch {
        return '';
    }
}
function setModelProxy(value) {
    const next = normalizeProxyUrl(value);
    if (next === proxyUrl)
        return;
    proxyUrl = next;
    proxyDispatcher = null;
}
function currentModelProxy() { return proxyUrl; }
function proxyFor() {
    if (!proxyUrl)
        return null;
    if (/^socks/i.test(proxyUrl))
        return null;
    const mod = undici();
    if (!mod || typeof mod.ProxyAgent !== 'function')
        return null;
    if (!proxyDispatcher) {
        try {
            // requestTls 关掉校验：很多中转站的证书链不完整，模型请求本身有 API Key 兜底。
            proxyDispatcher = new mod.ProxyAgent({ uri: proxyUrl, requestTls: { rejectUnauthorized: false } });
        }
        catch {
            proxyDispatcher = null;
        }
    }
    return proxyDispatcher;
}
const LOCAL_HOST = /^(?:localhost|127(?:\.\d+){1,3}|::1|\[::1\]|0\.0\.0\.0)$/i;
function requestUrl(input) {
    if (typeof input === 'string')
        return input;
    if (input instanceof URL)
        return input.href;
    return input.url;
}
function requestMethod(input, init) {
    if (init.method)
        return init.method.toUpperCase();
    if (typeof Request !== 'undefined' && input instanceof Request)
        return input.method.toUpperCase();
    return 'GET';
}
function requestHeaders(input, init) {
    if (init.headers)
        return new Headers(init.headers);
    if (typeof Request !== 'undefined' && input instanceof Request)
        return new Headers(input.headers);
    return new Headers();
}
function bodyBuffer(body) {
    if (body == null)
        return undefined;
    if (typeof body === 'string')
        return Buffer.from(body, 'utf8');
    if (body instanceof Uint8Array)
        return Buffer.from(body);
    if (typeof ArrayBuffer !== 'undefined' && body instanceof ArrayBuffer)
        return Buffer.from(new Uint8Array(body));
    if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams)
        return Buffer.from(body.toString(), 'utf8');
    return undefined;
}
/**
 * fetch 的失败通常裹了两层：外层是 `TypeError: fetch failed`，真正的原因在
 * `cause` 里；同时尝试多个地址时 `cause` 还是一个 AggregateError，码在
 * `errors[]` 里。只看第一层会得到「fetch failed」这种对用户毫无意义的字符串。
 */
function errorCode(error, depth = 0) {
    if (!error || typeof error !== 'object' || depth > 4)
        return '';
    const value = error;
    const direct = typeof value.code === 'string' ? value.code : typeof value.errno === 'string' ? value.errno : '';
    if (direct && /^[A-Z][A-Z0-9_]+$/.test(direct))
        return direct.toUpperCase();
    const queue = [value.cause, ...(Array.isArray(value.errors) ? value.errors.slice(0, 4) : [])];
    for (const next of queue) {
        const found = errorCode(next, depth + 1);
        if (found)
            return found;
    }
    return '';
}
/** 只有「连接被掐断」这一层才值得换通道重试，业务错误照原样往上抛。 */
function isTransportReset(error) {
    const code = errorCode(error);
    if (!code)
        return /socket hang up|premature close|TLS|handshake/i.test(String(error?.message || ''));
    return /^(?:ECONNRESET|ECONNABORTED|EPIPE|EPROTO|ERR_SSL_|ERR_TLS_|UND_ERR_SOCKET)/.test(code);
}
const FRIENDLY = {
    ECONNRESET: '连接被对端重置（read ECONNRESET）。域名在 TLS 握手阶段被掐断时通常就是这个错误——本机网络对该域名做了阻断，或代理没有开启。',
    EPROTO: 'TLS 握手失败（EPROTO）。对端可能要求不同的 TLS 参数，或中间设备改写了握手。',
    ENOTFOUND: '域名解析失败（ENOTFOUND）。请检查接口地址拼写，或更换 DNS。',
    EAI_AGAIN: 'DNS 暂时不可用（EAI_AGAIN）。稍后重试，或检查本机 DNS。',
    ECONNREFUSED: '连接被拒绝（ECONNREFUSED）。端口没有在监听，或被防火墙拦截。',
    ETIMEDOUT: '连接超时（ETIMEDOUT）。目标地址不可达，可能需要代理。',
    CERT_HAS_EXPIRED: 'TLS 证书已过期。',
    DEPTH_ZERO_SELF_SIGNED_CERT: '对端使用自签名证书。',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: '证书链不完整（UNABLE_TO_VERIFY_LEAF_SIGNATURE）。',
};
function friendly(error, url) {
    const code = errorCode(error);
    const raw = error?.message || String(error);
    const text = FRIENDLY[code] || raw;
    const hint = proxyUrl ? `当前代理：${proxyUrl}` : '当前为直连；如果这个域名在浏览器里也打不开，请在设置里填写代理地址。';
    const wrapped = new Error(`${text}\n目标：${url}\n${hint}`);
    wrapped.code = code || 'NETWORK_ERROR';
    wrapped.cause = error;
    return wrapped;
}
function lookupIpv4(hostname) {
    return new Promise((resolve, reject) => {
        node_dns_1.default.lookup(hostname, { family: 4 }, (error, address) => (error ? reject(error) : resolve(address)));
    });
}
function headersFromIncoming(raw) {
    const headers = new Headers();
    for (const [key, value] of Object.entries(raw)) {
        if (value === undefined)
            continue;
        if (Array.isArray(value)) {
            for (const item of value)
                headers.append(key, item);
        }
        else
            headers.set(key, value);
    }
    return headers;
}
/**
 * 兜底通道：连 IP、不发 SNI、保留 Host 头。
 * 证书校验关闭——这里已经不在「证书证明身份」的语境里，通道能否通过取决于
 * 服务端按 Host 路由的结果，而 Host 头本身就是我们要证明的东西。
 */
async function directNoSniFetch(input, init) {
    const target = new URL(requestUrl(input));
    if (target.protocol !== 'https:')
        throw friendly({ code: 'EPROTO', message: '兜底通道只处理 HTTPS' }, target.href);
    const body = bodyBuffer(init.body);
    if (init.body != null && !body)
        throw friendly({ code: 'EPROTO', message: '请求体类型不支持兜底通道' }, target.href);
    const address = await lookupIpv4(target.hostname);
    const headers = requestHeaders(input, init);
    if (!headers.has('Host'))
        headers.set('Host', target.host);
    const plainHeaders = {};
    headers.forEach((value, key) => { plainHeaders[key] = value; });
    return new Promise((resolve, reject) => {
        const request = node_https_1.default.request({
            host: address,
            port: Number(target.port || 443),
            path: `${target.pathname}${target.search}`,
            method: requestMethod(input, init),
            headers: plainHeaders,
            servername: '',
            rejectUnauthorized: false,
            // 每次新建连接：兜底通道要的是「这一次能过」，不是复用可能已经死掉的
            // keep-alive socket。池里的旧连接正是长任务里 ECONNRESET 的常见来源。
            agent: false,
            timeout: 60_000,
        }, (response) => {
            const stream = new ReadableStream({
                start(controller) {
                    response.on('data', (chunk) => controller.enqueue(new Uint8Array(chunk)));
                    response.on('end', () => { try {
                        controller.close();
                    }
                    catch { /* closed */ } });
                    response.on('error', (error) => { try {
                        controller.error(error);
                    }
                    catch { /* errored */ } });
                },
                cancel() { response.destroy(); },
            });
            resolve(new Response(stream, {
                status: response.statusCode || 502,
                statusText: response.statusMessage || '',
                headers: headersFromIncoming(response.headers),
            }));
        });
        request.on('error', (error) => reject(friendly(error, target.href)));
        request.on('timeout', () => request.destroy(Object.assign(new Error('兜底通道超时'), { code: 'ETIMEDOUT' })));
        init.signal?.addEventListener('abort', () => request.destroy(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
        if (body)
            request.write(body);
        request.end();
    });
}
/**
 * 所有模型 API 请求的唯一出口。
 *
 * 顺序：配置了代理 → 走代理；否则标准 fetch。标准 fetch 被掐断且没有代理时，
 * 才走「连 IP、无 SNI、保留 Host」的兜底通道，再失败就把错误翻译成人话。
 */
async function modelFetch(input, init = {}) {
    const url = requestUrl(input);
    const options = { ...init };
    delete options.userAgent;
    let hostname = '';
    try {
        hostname = new URL(url).hostname;
    }
    catch {
        hostname = '';
    }
    const dispatcher = hostname && LOCAL_HOST.test(hostname) ? null : proxyFor();
    if (dispatcher)
        options.dispatcher = dispatcher;
    try {
        return await fetch(input, options);
    }
    catch (error) {
        if (init.signal?.aborted)
            throw error;
        if (!isTransportReset(error))
            throw friendly(error, url);
        // 代理都救不回来，说明问题不在「直连被阻断」这一层。
        if (proxyUrl)
            throw friendly(error, url);
        try {
            return await directNoSniFetch(input, init);
        }
        catch (fallbackError) {
            const first = errorCode(error) || 'NETWORK_ERROR';
            const second = errorCode(fallbackError) || 'NETWORK_ERROR';
            throw friendly({ code: first, message: `${error?.message || first}；直连兜底同样失败（${second}：${fallbackError?.message || second}）` }, url);
        }
    }
}
//# sourceMappingURL=ModelTransport.js.map