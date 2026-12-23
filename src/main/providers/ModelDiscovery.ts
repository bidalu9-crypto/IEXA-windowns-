// 模型列表发现。
//
// 导入一个中转/网关时，iExA 只做一件事：GET 它的 /v1/models，把 id 列出来。
// 这一步失败会直接挡住整个配置流程，所以错误必须说人话——原来的实现把
// `read ECONNRESET` 原样丢到界面上，用户只能看到一个 Node 内部错误名。
import { modelEndpoint } from './ModelEndpoints';
import { modelFetch } from './ModelTransport';
import { modelRequestHeaders } from './RequestHeaders';

/** 带 HTTP 状态的可展示错误；status=0 表示根本没拿到响应（网络层）。 */
export class ModelListError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = 'ModelListError';
  }
}

const LIST_TIMEOUT_MS = 25_000;

function parseModelIds(text: string): string[] {
  let payload: any;
  try { payload = JSON.parse(text); } catch { return []; }
  const rows: any[] = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.data) ? payload.data
      : Array.isArray(payload?.models) ? payload.models
        : Array.isArray(payload?.data?.models) ? payload.data.models
          : [];
  const ids = rows
    .map((row) => (typeof row === 'string' ? row : row?.id || row?.name || row?.model))
    .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    .map((id) => id.trim());
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

function describeStatus(status: number, text: string): string {
  let detail = '';
  try {
    const payload = JSON.parse(text);
    detail = String(payload?.error?.message || payload?.message || payload?.error || payload?.detail || '').trim();
  } catch { detail = text.trim().slice(0, 200); }
  const label = status === 401 || status === 403
    ? '密钥被拒绝'
    : status === 404
      ? '接口地址下没有 /models 端点'
      : status === 429
        ? '触发限流'
        : status >= 500
          ? '网关内部错误'
          : '请求失败';
  return `${label}（HTTP ${status}）${detail ? `：${detail}` : ''}`;
}

/**
 * 拉取一个 OpenAI 兼容（或 Anthropic）网关的模型列表。
 * signal 由调用方控制：用户关掉面板时立刻放弃请求。
 */
export async function discoverModels(
  baseURL: string,
  apiKey: string,
  isAnthropic = false,
  userAgent?: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const endpoint = modelEndpoint(baseURL, 'models');
  const headers = isAnthropic
    ? modelRequestHeaders({ 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, userAgent)
    : modelRequestHeaders({ Authorization: `Bearer ${apiKey}` }, userAgent);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(Object.assign(new Error('模型列表请求超时'), { name: 'TimeoutError' })), LIST_TIMEOUT_MS);
  const relay = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', relay, { once: true });

  try {
    const response = await modelFetch(endpoint, { method: 'GET', headers, signal: controller.signal });
    const text = await response.text();
    if (!response.ok) throw new ModelListError(response.status, describeStatus(response.status, text));
    const ids = parseModelIds(text);
    if (ids.length === 0) {
      throw new ModelListError(502, `接口返回里没有模型列表。请确认地址填的是 API 根地址（例如 https://example.com 或 https://example.com/v1）。返回片段：${text.slice(0, 160)}`);
    }
    return ids;
  } catch (error) {
    if (error instanceof ModelListError) throw error;
    const message = (error as Error)?.message || String(error);
    throw new ModelListError(0, message);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', relay);
  }
}
