// Webview 只能通过消息桥请求这些行情/资讯来源，避免页面被注入后把扩展宿主当作任意网络代理。
export const BRIDGE_ALLOWED_HOSTS = ['proxy.finance.qq.com', 'www.iwencai.com'] as const;

const BRIDGE_ALLOWED_METHODS = new Set(['GET', 'POST']);
const BRIDGE_ALLOWED_RESPONSE_TYPES = new Set(['json', 'text', 'arraybuffer']);

export function isAllowedBridgeUrl(value: unknown): boolean {
  if (typeof value !== 'string' || !value.trim()) return false;
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  if (url.username || url.password) return false;
  if (!['https:', 'http:'].includes(url.protocol)) return false;
  return (BRIDGE_ALLOWED_HOSTS as readonly string[]).includes(url.hostname.toLowerCase());
}

/** 禁止页面覆盖这些会改变请求目标或身份的头。 */
const BRIDGE_FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'cookie', 'authorization', 'origin', 'referer']);

export interface BridgeRequest {
  url: string;
  method: string;
  headers?: Record<string, string>;
  params?: Record<string, unknown>;
  data?: unknown;
  responseType?: 'json' | 'text' | 'arraybuffer';
}

/** 只保留白名单内的字段；baseURL、proxy、socketPath 等可改变目的地址的选项一律丢弃。 */
export function sanitizeBridgeRequest(input: unknown): BridgeRequest | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const raw = input as Record<string, unknown>;
  if (!isAllowedBridgeUrl(raw.url)) return undefined;
  const method = String(raw.method || 'GET').toUpperCase();
  if (!BRIDGE_ALLOWED_METHODS.has(method)) return undefined;
  const safe: BridgeRequest = { url: String(raw.url), method };
  if (raw.headers && typeof raw.headers === 'object' && !Array.isArray(raw.headers)) {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(raw.headers as Record<string, unknown>)) {
      if (typeof value === 'string' && /^[a-z0-9-]+$/i.test(name) && !BRIDGE_FORBIDDEN_HEADERS.has(name.toLowerCase())) headers[name] = value;
    }
    safe.headers = headers;
  }
  if (raw.params && typeof raw.params === 'object' && !Array.isArray(raw.params)) safe.params = raw.params as Record<string, unknown>;
  if (raw.data !== undefined) safe.data = raw.data;
  if (typeof raw.responseType === 'string' && BRIDGE_ALLOWED_RESPONSE_TYPES.has(raw.responseType)) {
    safe.responseType = raw.responseType as BridgeRequest['responseType'];
  }
  return safe;
}

/**
 * 本地东财代理的请求来源校验：
 * - 无 Origin：iframe 导航、图片等普通子资源请求；
 * - null：沙箱化 Webview；
 * - vscode-webview*：VS Code Webview；
 * - 本机代理自身的同源请求。
 * 其它网页来源（例如 https://evil.example）一律拒绝。
 */
export function isAllowedProxyOrigin(origin: unknown): boolean {
  if (origin === undefined || origin === null || origin === '') return true;
  const value = String(origin).trim();
  if (!value) return true;
  if (value === 'null') return true;
  if (/^vscode-webview(-resource)?:\/\//i.test(value)) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(value);
}
