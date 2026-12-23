"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ProviderError = void 0;
const stream_utils_1 = require("./stream-utils");
const IexaError_1 = require("../errors/IexaError");
const TRANSIENT_CODE = /^(?:ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|EPIPE|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|UND_ERR_(?:CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT|SOCKET)|overloaded_error|server_error|internal_server_error|internal_error|bad_gateway|gateway_timeout|service_unavailable|unavailable|resource_exhausted|rate_limit_exceeded|rate_limit_error|upstream_error|upstream_unavailable|no_available_channel)$/i;
const PERMANENT_CODE = /^(?:invalid_api_key|authentication_error|permission_denied|permission_error|invalid_request_error|invalid_argument|not_found|model_not_found|insufficient_quota|quota_exceeded|billing_hard_limit_reached|account_deactivated|content_policy_violation)$/i;
// 中转站把「它自己到上游」的故障原样透传下来（Upstream HTTP/2 stream failed、
// upstream connect error、stream reset……）。这些是瞬时抖动，重试通常能接上；
// 不归进可重试集合，一次抖动就会让跑了几十分钟的任务停在半路。
const TRANSIENT_MESSAGE = /timeout|timed out|network|socket|econn|connection reset|temporar|overload|stream idle|no response body|premature|fetch failed|\bterminated\b|bad gateway|gateway (?:error|unavailable)|upstream[^.\n]{0,80}(?:failed|reset|error|unavailable|timeout|closed|refused|broken)|http\/2 (?:stream|connection|protocol)|\bstream (?:failed|reset|aborted|interrupted|closed unexpectedly|broken)\b|service unavailable|no (?:available|healthy) (?:channels?|upstreams?)|无可用渠道|渠道.*不可用/i;
function statusNumber(value) {
    if (typeof value !== 'number' && typeof value !== 'string')
        return undefined;
    const n = Number(value);
    return Number.isInteger(n) && n >= 400 && n <= 599 ? n : undefined;
}
/** Inspect causes/aggregate failures without serializing credentials or following cycles. */
function details(error) {
    const result = { codes: [], messages: [], aborted: false };
    const seen = new Set();
    const queue = [error];
    for (let i = 0; i < queue.length && i < 32; i++) {
        const item = queue[i];
        if (!item || seen.has(item))
            continue;
        seen.add(item);
        if (typeof item === 'string') {
            result.messages.push(item);
            continue;
        }
        if (typeof item !== 'object')
            continue;
        const value = item;
        result.aborted ||= (0, stream_utils_1.isAbortError)(value);
        result.status ??= statusNumber(value.status) ?? statusNumber(value.statusCode) ?? statusNumber(value.httpStatus) ?? statusNumber(value.response?.status) ?? statusNumber(value.code);
        for (const code of [value.code, value.type, value.status])
            if (typeof code === 'string')
                result.codes.push(code);
        if (typeof value.message === 'string')
            result.messages.push(value.message);
        for (const cause of [value.error, value.cause, value.response?.error])
            if (cause)
                queue.push(cause);
        if (Array.isArray(value.errors))
            queue.push(...value.errors.slice(0, 16));
    }
    // Only status-labelled numbers are HTTP statuses, never token counts/ports/request IDs.
    if (!result.status)
        for (const message of result.messages) {
            result.status = statusNumber(message.match(/(?:\bHTTP(?:[ /]\d(?:\.\d)?)?[_ :]+|\b(?:API error|status(?: code)?|statusCode)[\s:=]+)([45]\d{2})\b/i)?.[1]);
            if (result.status)
                break;
        }
    return result;
}
class ProviderError extends IexaError_1.IexaError {
    status;
    constructor(code, userMessage, retryable, status, cause) {
        super(code, 'PROVIDER', userMessage, retryable, cause);
        this.status = status;
    }
    static from(error) {
        if (error instanceof ProviderError)
            return error;
        const info = details(error);
        const message = info.messages[0] || 'Provider request failed';
        if (info.aborted)
            return new ProviderError('PROVIDER_ABORTED', message, false, undefined, error);
        const { status } = info;
        // status 有值时不能只看数字：中转站把「它自己到上游」的瞬时故障也塞进 4xx，
        // 例如 tokenfree 的 400 + {"type":"upstream_error"}。只看 status 会把这种
        // 抖动判成永久错误，一次都不重试，长任务直接停在半路。
        // 但 4xx 的文案也不能反过来给认证/参数错误翻案：{status:401,message:'network
        // timeout'} 是密钥问题，不是网络问题。所以文案兜底只在拿不到 status 时生效，
        // 4xx 只认结构化错误码。
        const retryable = !info.codes.some(code => PERMANENT_CODE.test(code)) && ((status !== undefined && (status === 408 || status === 425 || status === 429 || status >= 500))
            || info.codes.some(code => TRANSIENT_CODE.test(code))
            || (status === undefined && info.messages.some(text => TRANSIENT_MESSAGE.test(text))));
        const streamTerminated = /^terminated$/i.test(message.trim()) || /response body.*terminated/i.test(message);
        const idleTimeout = /stream idle timeout/i.test(message);
        const upstreamStream = /upstream[^.\n]{0,80}(?:failed|reset)|http\/2 (?:stream|connection)|stream reset/i.test(message);
        // 上游抖动被包成 4xx 透传（tokenfree 的 400 + upstream_error 就是这种）。
        const upstreamRejected = status !== undefined && status < 500
            && (info.codes.some(code => /^(?:upstream_error|upstream_unavailable|no_available_channel)$/i.test(code))
                || /upstream[^.\n]{0,80}(?:error|failed|rejected)/i.test(message));
        const userMessage = idleTimeout
            ? '模型端点长时间没有任何数据，流式连接被判为空闲超时。网关排队或中间设备挂断都会这样，重试通常能接上。'
            : streamTerminated
                ? '模型的流式连接被服务端或网络代理中途断开，自动重试后仍未恢复。请检查模型端点或网络连接后重试。'
                : upstreamStream
                    ? '中转站到它自己上游的连接断了（Upstream HTTP/2 stream failed）。这一段在服务商侧，不是你本机的问题。自动重试已经试过；已经跑完的工具结果都留在会话里，点「继续」会带着这些结果接着往下跑，不用从头再来。'
                    : upstreamRejected
                        ? '中转站上游这次没接住请求（upstream_error），属于服务商侧的偶发抖动，不是你的配置问题。重试通常就过了；连着多次都这样再换站。'
                        : message;
        return new ProviderError(status ? `HTTP_${status}` : streamTerminated ? 'STREAM_TERMINATED' : idleTimeout ? 'STREAM_IDLE_TIMEOUT' : 'PROVIDER_FAILED', userMessage, retryable, status, error);
    }
    static http(status, body, label = 'Provider') {
        let payload;
        try {
            payload = JSON.parse(body);
        }
        catch {
            payload = undefined;
        }
        // The body is a JSON envelope, not a sentence: showing it verbatim buries the
        // one line the user needs under `type`/`param`/`code`/`request id` noise.
        // Keep the readable part as the message and the raw body as the cause.
        return ProviderError.from({ status, message: ProviderError.describe(status, body, payload, label), error: payload });
    }
    /** A short, human sentence for a failed HTTP response. */
    static describe(status, body, payload, label) {
        const text = (value) => {
            if (typeof value !== 'string')
                return undefined;
            const trimmed = value.replace(/\s+/g, ' ').trim();
            return trimmed || undefined;
        };
        const fromEnvelope = text(payload?.error?.message)
            || text(payload?.message)
            || text(payload?.error)
            || text(payload?.error_msg)
            || text(payload?.detail);
        if (fromEnvelope)
            return fromEnvelope.slice(0, 300);
        const fallback = text(body);
        if (fallback && !/^[[{]/.test(fallback))
            return `${label} API error ${status}: ${fallback.slice(0, 300)}`;
        return `${label} API error ${status}${fallback ? '：' + fallback.slice(0, 300) : ''}`;
    }
    /** A successful HTTP transport can still carry a failed provider response. */
    static throwIfErrorFrame(frame, eventType = '') {
        const type = frame?.type || eventType;
        if (frame?.error || frame?.response?.error || type === 'error' || type === 'response.failed') {
            const payload = frame?.error || frame?.response?.error || frame;
            throw ProviderError.from({
                status: frame?.status_code ?? frame?.status ?? frame?.response?.status_code,
                error: payload,
                message: typeof payload === 'string' ? payload : payload?.message || 'Provider stream failed',
            });
        }
    }
}
exports.ProviderError = ProviderError;
//# sourceMappingURL=ProviderError.js.map