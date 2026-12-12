export interface AuthorArticle {
  id: string; author: string; title: string; content: string; url?: string;
  source: 'xueqiu' | 'manual'; publishedAt?: string; importedAt: string;
}
export type AuthorArticleSummary = Omit<AuthorArticle, 'content'>;
export interface AuthorSync {
  at: string; added: number; duplicates: number; authors: { id: string; received: number; skipped: number; error?: string }[];
}
export interface AuthorReviewState {
  articles: AuthorArticleSummary[]; syncing: boolean; error?: string; readOnly?: boolean; lastSync?: AuthorSync;
}
export function timelineText(row: { text?: unknown; description?: unknown }): string {
  for (const value of [row.text, row.description]) {
    if (typeof value !== 'string' || value.length > 200000) continue;
    const text = articleText(value);
    if (text) return text;
  }
  return '';
}

export function articleText(html: string): string {
  return html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\s*(?:br\b[^>]*|\/(?:p|div|li|h[1-6])\s*)>/gi, '\n').replace(/<[^<>]*>/g, '')
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp);/gi, value => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ' }[value.toLowerCase()] || value))
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (value, number) => { const code = number[0].toLowerCase() === 'x' ? parseInt(number.slice(1), 16) : Number(number); return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : value; })
    .replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
export function validateArticle(input: unknown): Omit<AuthorArticle, 'id' | 'importedAt'> {
  const row = input as Partial<AuthorArticle>;
  const text = (value: unknown, max: number, label: string) => {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new Error(`${label}须为1至${max}字`);
    return value.trim();
  };
  const author = text(row?.author, 100, '作者'), title = text(row?.title, 200, '文章标题'), content = text(row?.content, 20000, '文章正文');
  let url: string | undefined;
  if (row.url) {
    if (typeof row.url !== 'string' || row.url.length > 2000) throw new Error('原文链接无效');
    try { const parsed = new URL(row.url); if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error(); parsed.hash = ''; url = parsed.toString(); }
    catch { throw new Error('原文链接须为不含登录信息的 HTTP/HTTPS 地址'); }
  }
  let publishedAt: string | undefined;
  if (row.publishedAt) {
    const time = Date.parse(row.publishedAt);
    if (!Number.isFinite(time)) throw new Error('文章发布时间无效');
    publishedAt = new Date(time).toISOString();
  }
  return { author, title, content, url, publishedAt, source: row.source === 'xueqiu' ? 'xueqiu' : 'manual' };
}
export function articleMarkdown(article: AuthorArticle): string {
  return [`# ${article.title}`, `作者：${article.author} · 来源：${article.source === 'xueqiu' ? '雪球作者同步' : '手动导入'}`,
    `发布时间：${article.publishedAt || '未提供'} · 归档时间：${article.importedAt}`, article.url ? `原文：${article.url}` : '未提供原文链接。',
    '以下为归档的作者内容，仅代表作者观点；归档时间不等于发布时间，未独立核验其中的市场事实。',
    article.source === 'xueqiu' ? '内容来自雪球时间线接口，可能为节选；完整内容请核对原文链接。' : '', article.content].filter(Boolean).join('\n\n');
}
