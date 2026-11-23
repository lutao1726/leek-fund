import { marketNumber, stockCode } from './market';

export interface LimitUpStock {
  code: string;
  name: string;
  streak: number;
  isST: boolean;
  industry?: string;
  percent?: number;
  turnover?: number;
  openCount?: number;
  firstSeal?: string;
  lastSeal?: string;
}

export interface LimitUpPool {
  tradeDate: string;
  items: LimitUpStock[];
  partial: boolean;
}

export interface MarketBreadth {
  limitUp: number;
  highest: number;
  broken?: number;
  limitDown?: number;
  breakRate?: number;
  feedback?: LimitFeedback;
}

export interface LimitFeedback {
  all: { mean?: number; quoted: number; total: number };
  consecutive: { mean?: number; quoted: number; total: number };
}

export interface LimitSnapshot {
  tradeDate: string;
  previousDate?: string;
  capturedAt: string;
  closed: boolean;
  excludingST: MarketBreadth;
  includingST: MarketBreadth;
  issues: string[];
}

export interface LimitPoolMember {
  code: string;
  name: string;
  isST: boolean;
  percent?: number;
}

export function parseLimitMembers(raw: any, tradeDate: string, label: string) {
  const data = raw?.data;
  const published = String(data?.qdate ?? '');
  const total = marketNumber(data?.tc);
  if (raw?.rc !== 0 || !/^20\d{6}$/.test(published) || published < tradeDate.replace(/-/g, '') ||
      total === undefined || !Number.isInteger(total) || total < 0 ||
      (!Array.isArray(data.pool) && !(data.pool == null && total === 0))) {
    throw new Error(label + '未返回有效数据');
  }
  const items = new Map<string, LimitPoolMember>();
  const rows = data.pool ?? [];
  for (const row of rows) {
    const code = stockCode(row?.c, row?.m);
    const name = typeof row?.n === 'string' ? row.n.trim() : '';
    if (code && name && !items.has(code)) {
      items.set(code, { code, name, isST: /^S?\*?ST/i.test(name), percent: marketNumber(row.zdp) });
    }
  }
  if (items.size !== total || items.size !== rows.length) throw new Error(label + '记录不完整');
  return items;
}

export function limitBreadth(
  current: LimitUpPool, previous: LimitUpPool | undefined,
  broken: Map<string, LimitPoolMember> | undefined, down: Map<string, LimitPoolMember> | undefined,
  feedback: Map<string, LimitPoolMember> | undefined, includeST: boolean
): MarketBreadth {
  const visible = (stock: LimitPoolMember) => includeST || !stock.isST;
  const sealed = current.items.filter(visible);
  const sealedCodes = new Set(current.items.map(stock => stock.code));
  // Intraday feeds can briefly overlap when a stock reseals. Prefer the sealed snapshot.
  const brokenCount = broken && Array.from(broken.values()).filter(stock => visible(stock) && !sealedCodes.has(stock.code)).length;
  const stats = (stocks: LimitUpStock[]) => {
    const values = stocks.map(stock => feedback?.get(stock.code)?.percent)
      .filter((value): value is number => value !== undefined);
    return { total: stocks.length, quoted: values.length, mean: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : undefined };
  };
  const prior = previous?.items.filter(visible);
  return {
    limitUp: sealed.length,
    highest: Math.max(0, ...sealed.map(stock => stock.streak)),
    broken: brokenCount,
    limitDown: down && Array.from(down.values()).filter(visible).length,
    breakRate: brokenCount !== undefined && sealed.length + brokenCount > 0 ? brokenCount / (sealed.length + brokenCount) * 100 : undefined,
    feedback: prior && feedback ? { all: stats(prior), consecutive: stats(prior.filter(stock => stock.streak >= 2)) } : undefined,
  };
}

export function shanghaiDate(timestamp: number) {
  return new Date(timestamp + 8 * 3600000).toISOString().slice(0, 10);
}

export function closeCutoff(tradeDate: string) {
  return Date.parse(tradeDate + 'T15:05:00+08:00');
}

export function isTradeDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function sealTime(value: unknown) {
  const number = marketNumber(value);
  if (number === undefined || !Number.isInteger(number) || number <= 0 || number > 235959) return undefined;
  const time = String(number).padStart(6, '0');
  if (!/^\d{2}[0-5]\d[0-5]\d$/.test(time)) return undefined;
  return time.slice(0, 2) + ':' + time.slice(2, 4) + ':' + time.slice(4);
}

export function parseLimitUpPool(raw: any, tradeDate: string): LimitUpPool {
  const data = raw?.data;
  const date = tradeDate.replace(/-/g, '');
  // qdate is the latest session published by the feed, including on historical requests.
  const publishedDate = String(data?.qdate ?? '');
  const total = marketNumber(data?.tc);
  if (raw?.rc !== 0 || !/^20\d{6}$/.test(publishedDate) || publishedDate < date ||
      total === undefined || !Number.isInteger(total) || total < 0 ||
      (!Array.isArray(data.pool) && !(data.pool == null && total === 0))) {
    throw new Error('东方财富未返回该交易日的有效涨停池');
  }
  const rows = data.pool ?? [];
  const items: LimitUpStock[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const code = stockCode(row?.c, row?.m);
    const name = typeof row?.n === 'string' ? row.n.trim() : '';
    const streak = marketNumber(row?.lbc);
    if (!code || !name || streak === undefined || !Number.isInteger(streak) || streak < 1 || seen.has(code)) continue;
    seen.add(code);
    const openCount = marketNumber(row.zbc);
    const turnover = marketNumber(row.amount);
    items.push({
      code, name, streak,
      isST: /^(?:S?\*?ST)/i.test(name),
      industry: typeof row.hybk === 'string' ? row.hybk.trim() || undefined : undefined,
      percent: marketNumber(row.zdp),
      turnover: turnover !== undefined && turnover >= 0 ? turnover : undefined,
      openCount: openCount !== undefined && Number.isInteger(openCount) && openCount >= 0 ? openCount : undefined,
      firstSeal: sealTime(row.fbt),
      lastSeal: sealTime(row.lbt),
    });
  }
  if ((total || rows.length) && !items.length) throw new Error('涨停池记录无法识别');
  return { tradeDate, items, partial: items.length !== total || items.length !== rows.length };
}
