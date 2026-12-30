import Log from '../shared/log';

export interface IndustryEntry {
  /** 东财返回的 6 位数字代码 */
  code: string;
  /** 行业名 */
  industry: string;
}

/**
 * A 股行业缓存：只覆盖 sh/sz/bj 前缀，独立过期与失败重试窗口。
 * 从 StockService 中抽出，便于单独测试与替换数据源。
 */
export class IndustryCache {
  private map = new Map<string, string>();
  private expires = new Map<string, number>();

  /** 命中缓存的行业名（含过期判断）。 */
  get(code: string): string | undefined {
    const until = this.expires.get(code) || 0;
    if (until <= Date.now()) return undefined;
    return this.map.get(code);
  }

  /** 是否有任意代码仍在缓存有效期内（避免整表刷新）。 */
  hasFresh(codes: string[]): boolean {
    const now = Date.now();
    return codes.some(code => (this.expires.get(code) || 0) > now);
  }

  /** 找出未缓存/已过期的 A 股代码（非 sh/sz/bj 前缀直接跳过）。 */
  missing(codes: string[], now = Date.now()): string[] {
    return codes.filter(code => /^(sh|sz|bj)/.test(code) && (this.expires.get(code) || 0) <= now);
  }

  /** 占位：标记为永不过期，避免并发重复请求。 */
  reserve(codes: string[]): void {
    codes.forEach(code => this.expires.set(code, Number.MAX_SAFE_INTEGER));
  }

  /** 成功：按东财 f12/f100 回填行业与过期时间。 */
  apply(rows: IndustryEntry[], requested: string[]): void {
    const now = Date.now();
    rows.forEach(({ code, industry }) => {
      if (!industry) return;
      const original = requested.find(item => item.endsWith(code));
      if (!original) return;
      this.map.set(original, industry);
      this.expires.set(original, now + 24 * 60 * 60 * 1000);
    });
  }

  /** 占位代码的过期时间统一置为 now（调用方通常传 +1min 的重试窗口）。 */
  expire(codes: string[], until: number): void {
    codes.forEach(code => this.expires.set(code, until));
  }

  /** 全部条目（调试/测试用）。 */
  entries(): Array<{ code: string; industry: string }> {
    return Array.from(this.map.entries(), ([code, industry]) => ({ code, industry }));
  }
}

/** 东财行业接口地址。 */
export function industryUrl(secids: string): string {
  return `http://push2.eastmoney.com/api/qt/ulist.np/get?secids=${secids}&fields=f12,f100`;
}

/** 解析东财 ulist.np/get 行业响应。 */
export function parseIndustryRows(raw: any): IndustryEntry[] {
  const rows = raw?.data?.diff;
  if (!Array.isArray(rows)) return [];
  return rows
    .map((item: any) => ({ code: String(item?.f12 ?? ''), industry: String(item?.f100 ?? '') }))
    .filter(item => item.code && item.industry);
}

/** 抓取并回填行业缓存；失败时调用方传入重试窗口。 */
export async function refreshIndustryCache(
  cache: IndustryCache,
  missingCodes: string[],
  fetcher: (url: string) => Promise<any>,
  retryUntil: number
): Promise<void> {
  const secids = missingCodes
    .map(code => {
      if (code.startsWith('sh')) return '1.' + code.substring(2);
      if (code.startsWith('sz') || code.startsWith('bj')) return '0.' + code.substring(2);
      return '';
    })
    .filter(Boolean)
    .join(',');
  if (!secids) return;
  cache.reserve(missingCodes);
  try {
    const raw = await fetcher(industryUrl(secids));
    cache.expire(missingCodes, Date.now() + 5 * 60 * 1000);
    cache.apply(parseIndustryRows(raw), missingCodes);
  } catch (err) {
    // 失败清除占位，允许重试窗口后再试。
    cache.expire(missingCodes, retryUntil);
    Log.error('fetch industry failed', err);
  }
}
