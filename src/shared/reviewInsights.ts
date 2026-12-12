import { numericAmount } from './watchlist';
import { shanghaiDate } from './limitUp';
import type { ResearchJob } from './research';
import type { PositionRow } from './portfolio';

export interface Movement { code: string; name: string; time: string; signals: string[]; price: number }
interface Sample { at: number; price: number; volume?: number }
export class MovementTracker {
  constructor(private onSample?: (code: string, price: number, rise?: number, volume?: number) => void) {}
  private samples = new Map<string, Sample[]>();
  private latest = new Map<string, Movement>();
  update(quotes: Array<{ code: string; name: string; time?: string; price?: string; volume?: string }>, watched: Set<string>, now: number) {
    for (const key of Array.from(this.samples.keys())) if (!watched.has(key)) this.samples.delete(key);
    for (const [code, row] of Array.from(this.latest)) if (!watched.has(code) || row.time.slice(0, 10) !== shanghaiDate(now)) this.latest.delete(code);
    for (const q of quotes) {
      if (!watched.has(q.code) || !q.time || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(q.time)) continue;
      const at = Date.parse(q.time.replace(' ', 'T') + '+08:00');
      const price = Number(q.price), volume = numericAmount(q.volume);
      if (!Number.isFinite(at) || at > now + 30000 || now - at > 120000 || !Number.isFinite(price) || price <= 0) continue;
      const history = this.samples.get(q.code) || [];
      const last = history[history.length - 1];
      if (last && at - last.at < 15000) continue;
      const rows = history.filter(row => at - row.at <= 900000);
      const anchor = (minutes: number) => rows.find(row => at - row.at <= minutes * 60000 && at - row.at >= minutes * 60000 - 20000);
      const signals: string[] = [];
      const base = anchor(3);
      if (base) {
        const pct = (price / base.price - 1) * 100;
        if (Math.abs(pct) >= 1.5) signals.push((pct > 0 ? '快速拉升 +' : '快速跳水 ') + pct.toFixed(2) + '%');
      }
      const one = anchor(1)?.volume, two = anchor(2)?.volume;
      const five = anchor(5);
      this.onSample?.(q.code, price, five ? (price / five.price - 1) * 100 : undefined,
        volume !== undefined && one !== undefined && two !== undefined && one > two ? (volume - one) / (one - two) : undefined);
      if (volume !== undefined && one !== undefined && two !== undefined && one > two && volume - one >= 2 * (one - two)) {
        signals.push('放量 ' + ((volume - one) / (one - two)).toFixed(1) + ' 倍');
      }
      if (anchor(15) && rows.length >= 15) {
        const prices = rows.map(row => row.price);
        if (price > Math.max(...prices)) signals.push('突破近期高点');
        if (price < Math.min(...prices)) signals.push('跌破近期低点');
      }
      if (signals.length) this.latest.set(q.code, { code: q.code, name: q.name, time: q.time, signals, price });
      this.samples.set(q.code, [...rows, { at, price, volume }]);
    }
  }
  list(day: string) { return Array.from(this.latest.values()).filter(item => item.time.startsWith(day)).sort((a, b) => b.time.localeCompare(a.time)); }
}

export interface HistoryPoint {
  closed?: boolean; day: string; currency: string; basket: string; profit: number; cost: number; value: number; at: number;
}

export function historySeries(points: HistoryPoint[]) {
  let peak = 0, drawdown = 0, start = 0;
  let basket = '';
  return points.map(point => {
    if (point.basket !== basket) { peak = 0; start = point.value; basket = point.basket; }
    peak = Math.max(peak, point.value);
    if (peak > 0) drawdown = Math.max(drawdown, (peak - point.value) / peak * 100);
    return { ...point, drawdown, cumulative: start > 0 ? (point.value / start - 1) * 100 : 0, percent: point.profit / point.cost * 100 };
  });
}

const nyClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
export function marketClock(currency: string, now: number) {
  if (currency !== 'USD') {
    const time = new Date(now + 28800000).toISOString();
    return { day: time.slice(0, 10), time: time.slice(11, 16), close: currency === 'HKD' ? '16:00' : '15:00' };
  }
  const parts = nyClock.formatToParts(now);
  const get = (key: string) => parts.find(p => p.type === key)?.value;
  return { day: get('year') + '-' + get('month') + '-' + get('day'), time: get('hour') + ':' + get('minute'), close: '16:00' };
}

export function quoteClock(currency: string, stamp?: string) {
  if (!stamp || !/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d$/.test(stamp)) return;
  // The Sina US quote update field is a Beijing wall-clock timestamp.
  const epoch = Date.parse(stamp.replace(' ', 'T') + '+08:00');
  if (Number.isFinite(epoch)) return marketClock(currency, epoch);
}

export function recordHistory(history: HistoryPoint[], rows: PositionRow[], now: number, hash: (value: string) => string) {
  const open = rows.filter(row => !row.isSellOut && /^(sh|sz|bj|hk|usr_)/i.test(row.code));
  let next = history;
  for (const currency of Array.from(new Set(open.map(row => row.currency)))) {
    const { day, close } = marketClock(currency, now);
    const group = open.filter(row => row.currency === currency);
    if (group.some(row => !row.marketValue || quoteClock(currency, row.quoteTime)?.day !== day)) continue;
    const cost = group.reduce((sum, row) => sum + row.cost, 0);
    const value = group.reduce((sum, row) => sum + row.marketValue!, 0);
    if (!(cost > 0) || !Number.isFinite(value) || !Number.isFinite(cost)) continue;
    const basket = hash(JSON.stringify(group.map(row => [row.code, row.amount, row.unitPrice]).sort()));
    const before = history.find(point => point.day === day && point.currency === currency);
    const closed = group.every(row => quoteClock(currency, row.quoteTime)!.time >= close);
    const crossedClose = before && !before.closed && closed;
    if (before?.basket === basket && !crossedClose && (before.value === value || now - before.at < 300000)) continue;
    next = [...next.filter(point => point !== before), { currency, closed, cost, day, value, profit: value - cost, at: now, basket }];
  }
  return next === history ? history : next.slice(-1200);
}

export function reportChanges(jobs: readonly ResearchJob[], watched: Set<string>) {
  const seen = new Map<string, Array<{ job: ResearchJob; stock: ResearchJob['stocks'][number] }>>();
  for (const job of jobs.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    if (job.kind !== 'stock') continue;
    for (const stock of job.stocks) {
      if (!watched.has(stock.code) || !stock.report) continue;
      const rows = seen.get(stock.code) || [];
      if (rows.length < 2) rows.push({ job, stock });
      seen.set(stock.code, rows);
    }
  }
  return Array.from(seen.values()).filter(rows => rows.length === 2).map(([current, old]) => {
    const a = current.stock.report!, b = old.stock.report!;
    const evidence = (item: typeof current) => new Map(item.stock.evidence?.sources.map(s => [s.kind || s.title, s]));
    const latest = evidence(current), previous = evidence(old);
    const changes = Array.from(new Set(Array.from(latest.keys()).concat(Array.from(previous.keys())))).filter(k => {
      const left = latest.get(k), right = previous.get(k);
      return !left || !right || left.status !== right.status || left.stale !== right.stale ||
        left.partial !== right.partial || left.asOf !== right.asOf || left.content !== right.content;
    });
    const labels = new Map([...(old.stock.evidence?.sources || []), ...(current.stock.evidence?.sources || [])]
      .map(source => [source.kind || source.title, source.title] as const));
    return { evidence: changes.map(key => labels.get(key) || key), code: current.stock.code, name: current.stock.name, current: current.job.id, old: old.job.id,
      summary: a.summary, previous: b.summary, changed: changes.length,
      added: a.invalidation.filter(text => !b.invalidation.includes(text)), removed: b.invalidation.filter(text => !a.invalidation.includes(text)) };
  });
}

export interface CalendarItem { code: string; date: string; category: string; title: string; source: string; stale: boolean }
export function disclosureCategory(title: string) {
  if (/股东(?:大)?会/.test(title)) return '股东会披露';
  if (/派息|分红|利润分配|权益分派|派发现金/.test(title)) return '分红披露';
  if (/季度报告|年度报告|半年报|季报|年报|业绩快报/.test(title)) return '财报披露';
  return '其他公告';
}

export function followupReturns(prices: Record<string, number>, created: number) {
  const days = Object.keys(prices).sort().filter(day => Date.parse(day + 'T15:00:00+08:00') > created && prices[day] > 0);
  if (!days.length) return;
  const start = days[0];
  const moves = days.slice(0, 21).map(day => (prices[day] / prices[start] - 1) * 100);
  return { start, high: Math.max(...moves), low: Math.min(...moves), samples: moves.length - 1, price: prices[start], intervals: [1, 5, 20].map(n => ({ n, date: days[n],
    percent: days[n] ? (prices[days[n]] / prices[start] - 1) * 100 : undefined })) };
}
