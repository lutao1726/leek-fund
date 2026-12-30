const LOCAL_AI_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export type AiEndpointCheck = { ok: true; baseUrl: string } | { ok: false; reason: string };

/**
 * AI 请求会把 API Key 放在 Authorization 头里发送，因此只允许 HTTPS；
 * 明文 HTTP 仅放行本机回环地址，避免密钥被中间人或明文链路截获。
 */
export function validateAiBaseUrl(value: unknown): AiEndpointCheck {
  if (typeof value !== 'string' || !value.trim()) {
    return { ok: false, reason: '请先配置 AI 的 Base URL' };
  }
  const baseUrl = value.trim();
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return { ok: false, reason: 'AI Base URL 格式无效，请填写完整的 https:// 地址' };
  }
  if (url.username || url.password) {
    return { ok: false, reason: 'AI Base URL 不能包含用户名或密码' };
  }
  if (url.protocol === 'https:') return { ok: true, baseUrl };
  if (url.protocol === 'http:' && LOCAL_AI_HOSTS.has(url.hostname)) return { ok: true, baseUrl };
  return { ok: false, reason: 'AI Base URL 须使用 HTTPS；仅本机 localhost / 127.0.0.1 允许 HTTP' };
}
