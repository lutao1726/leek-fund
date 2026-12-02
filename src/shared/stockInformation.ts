export type StockInformationKind = 'news' | 'announcements' | 'events' | 'financials' | 'reports' | 'lockups';
export const STOCK_INFORMATION_LABELS: Record<StockInformationKind, string> = { news: '个股新闻', announcements: '公司公告', events: '公司事件', financials: '财报摘要', reports: '机构研报', lockups: '限售解禁' };

export type LockupScope = 'all' | 'upcoming';
export interface LockupDateRange { from: string; to: string }
/** Calendar-day window in Beijing time, independent of the extension host timezone. Both ends inclusive. */
export function upcomingLockupRange(now = Date.now()): LockupDateRange {
  const from = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  return { from, to: new Date(Date.parse(`${from}T00:00:00Z`) + 90 * 86400000).toISOString().slice(0, 10) };
}

/** Latest record of each populated category first, then round-robin older records. Never mutates a snapshot. */
export function sampleCompanyEvents<T extends { category?: string; publishedAt?: string }>(items: readonly T[], limit: number): T[] {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new Error('事件样本数量无效');
  const groups = new Map<string, T[]>();
  const sorted = [...items].sort((a, b) => (b.publishedAt || '').localeCompare(a.publishedAt || ''));
  for (const item of sorted) {
    const key = item.category || '未分类';
    const group = groups.get(key) || []; group.push(item); groups.set(key, group);
  }
  const selected: T[] = [];
  const categories = Array.from(groups.values());
  for (let round = 0; selected.length < limit; round++) {
    let added = false;
    for (const group of categories) {
      if (selected.length === limit) break;
      if (round < group.length) { selected.push(group[round]); added = true; }
    }
    if (!added) break;
  }
  return selected;
}
/** Full market identity is required before converting a symbol to a vendor's bare code. */
export function isMainlandStock(code: unknown): code is string {
  return typeof code === 'string' && /^(?:sh(?:600|601|603|605|688|689|900)\d{3}|sz(?:000|001|002|003|200|300|301)\d{3}|bj(?:4\d{5}|8\d{5}|92\d{4}))$/.test(code);
}
export function assertMainlandStock(code: unknown): string {
  if (!isMainlandStock(code)) throw new Error('仅支持市场与号段一致的沪深北股票代码；指数、基金不适用');
  return code;
}
export interface StockInformationItem {
  id: string;
  title: string;
  summary?: string;
  publishedAt: string;
  dateLabel?: string;
  source: string;
  url?: string;
  category?: string;
  stockCode?: string;
  stockName?: string;
  /** Per-stock snapshot time when combining independently fetched watchlist events. */
  snapshotFetchedAt?: string;
  reportPeriod?: string;
  financialStatement?: 'lrb' | 'llb' | 'fzb';
  currency?: string;
  statementBasis?: string;
  fields?: { label: string; value: string }[];
}
export interface StockInformationPage {
  code: string;
  kind: StockInformationKind;
  page: number;
  items: StockInformationItem[];
  hasMore: boolean;
  fetchedAt: string;
  stale: boolean;
  warning?: string;
  partial?: boolean;
  notes?: string[];
  eventCoverage?: StockEventCoverage[];
  lockupScope?: LockupScope;
  dateRange?: LockupDateRange;
  /** Opaque, process-local reference for exporting exactly the served page. */
  exportId?: string;
}

export interface StockEventCoverage {
  stockCode: string;
  category: string;
  page: number;
  status: 'available' | 'empty' | 'unavailable' | 'unsupported' | 'unknown';
  /** Only known for a successful source response. Failures and unsupported markets are not zero. */
  loaded?: number;
  hasMore?: boolean;
  fetchedAt?: string;
  stale?: boolean;
}

export function eventCoverageText(value: StockEventCoverage): string {
  const scope = `${value.stockCode} · ${value.category} · 来源第${value.page}页`;
  if (value.status === 'unsupported') return `${scope}：来源不覆盖，不代表没有相关记录`;
  if (value.status === 'unknown') return `${scope}：旧快照未保存分类覆盖明细`;
  if (value.status === 'unavailable') return `${scope}：获取失败，条数未知`;
  return `${scope}：${value.loaded ?? 0}条${value.status === 'empty' ? '（本页无记录）' : ''}${value.hasMore ? '；还有后续页' : '；本次来源未提示后续页'}`;
}

export function stockInformationUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2000) return undefined;
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return undefined;
    const host = url.hostname.toLowerCase();
    if (!['eastmoney.com', 'cninfo.com.cn', 'sina.com.cn', 'sina.cn', 'dfcfw.com'].some(domain => host === domain || host.endsWith('.' + domain))) return undefined;
    return url.href;
  } catch { return undefined; }
}
