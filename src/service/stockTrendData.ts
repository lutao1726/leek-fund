import { get } from 'https';
import { fetchMarketJSON } from './marketData';

interface TrendPoint { minute: number; price: number }
export interface TrendSnapshot {
  date: string;
  previousClose?: number;
  points: TrendPoint[];
  source: string;
}

function minuteOfDay(time: string) {
  if (!/^\d{4}$/.test(time)) return NaN;
  const hour = Number(time.slice(0, 2));
  const minute = Number(time.slice(2));
  return hour < 24 && minute < 60 ? hour * 60 + minute : NaN;
}

function priceOf(value: unknown) {
  if (typeof value !== 'number' && typeof value !== 'string') return;
  const price = Number(value);
  return Number.isFinite(price) && price > 0 ? price : undefined;
}

function sortedPoints(points: TrendPoint[]) {
  return [...new Map(points.map(point => [point.minute, point])).values()].sort((a, b) => a.minute - b.minute);
}

function eastmoneySnapshot(raw: any, symbol: string, stream = false): TrendSnapshot | undefined {
  const data = raw?.data;
  const market = symbol.startsWith('sh') ? 1 : 0;
  if (raw?.rc !== 0 || !Array.isArray(data?.trends)) return;
  if ((!stream || data.code != null) && data.code !== symbol.slice(2)) return;
  if ((!stream || data.market != null) && Number(data.market) !== market) return;
  let date = '';
  const points: TrendPoint[] = [];
  for (const row of data.trends) {
    if (typeof row !== 'string') continue;
    const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}),[^,]*,([^,]+)/.exec(row);
    if (!match || match[1] < date) continue;
    const minute = minuteOfDay(match[2] + match[3]);
    const price = priceOf(match[4]);
    if (!Number.isFinite(minute) || price === undefined) continue;
    if (match[1] > date) points.length = 0;
    date = match[1];
    points.push({ minute, price });
  }
  if (points.length) return { date, previousClose: priceOf(data.preClose), points: sortedPoints(points), source: '东方财富' };
}

function tencentSnapshot(raw: any, symbol: string): TrendSnapshot | undefined {
  const quote = raw?.data?.[symbol];
  const data = quote?.data;
  if (raw?.code !== 0 || typeof data?.date !== 'string' || !/^\d{8}$/.test(data.date) ||
      !Array.isArray(data.data)) return;
  const points: TrendPoint[] = [];
  for (const row of data.data) {
    if (typeof row !== 'string') continue;
    const [time, value] = row.trim().split(/\s+/);
    const minute = minuteOfDay(time);
    const price = priceOf(value);
    if (Number.isFinite(minute) && price !== undefined) points.push({ minute, price });
  }
  if (!points.length) return;
  const date = data.date.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
  return { date, previousClose: priceOf(quote.qt?.[symbol]?.[4]), points: sortedPoints(points), source: '腾讯行情' };
}

function eastmoneyUrl(symbol: string, stream: boolean) {
  const mode = stream ? 'sse' : 'get';
  const host = stream ? 'push2' : 'push2his';
  const market = symbol.startsWith('sh') ? 1 : 0;
  const params = new URLSearchParams({
    secid: market + '.' + symbol.slice(2),
    fields1: 'f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13',
    fields2: 'f51,f52,f53,f54,f55,f56,f57,f58',
    ndays: '1',
    iscr: '0',
  });
  return 'https://' + host + '.eastmoney.com/api/qt/stock/trends2/' + mode + '?' + params;
}

async function loadSnapshot(symbol: string, signal: AbortSignal) {
  try {
    const raw = await fetchMarketJSON(eastmoneyUrl(symbol, false), AbortSignal.any([signal, AbortSignal.timeout(4500)]));
    const snapshot = eastmoneySnapshot(raw, symbol);
    if (snapshot) return snapshot;
  } catch {
    // Fall back when the first provider is unreachable.
  }
  if (signal.aborted) return;
  try {
    const url = 'https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=' + symbol;
    const raw = await fetchMarketJSON(url, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
    return tencentSnapshot(raw, symbol);
  } catch {
    return undefined;
  }
}

function watchStream(symbol: string, signal: AbortSignal, receive: (snapshot: TrendSnapshot) => void) {
  return new Promise<void>(resolve => {
    if (signal.aborted) { resolve(); return; }
    let buffer = '';
    let timeout: NodeJS.Timeout;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      signal.removeEventListener('abort', finish);
      request.destroy();
      resolve();
    };
    const request = get(eastmoneyUrl(symbol, true), {
      headers: { Accept: 'text/event-stream', Referer: 'https://quote.eastmoney.com/', 'User-Agent': 'Mozilla/5.0' },
    }, response => {
      if (response.statusCode !== 200 || !response.headers['content-type']?.includes('text/event-stream')) {
        finish();
        return;
      }
      response.setEncoding('utf8');
      response.on('data', chunk => {
        buffer += chunk;
        if (buffer.length > 256 * 1024) { finish(); return; }
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? '';
        for (const frame of frames) {
          if (finished) return;
          const payload = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n');
          if (!payload) continue;
          let snapshot: TrendSnapshot | undefined;
          try { snapshot = eastmoneySnapshot(JSON.parse(payload), symbol, true); } catch { continue; }
          if (!snapshot) continue;
          clearTimeout(timeout);
          timeout = setTimeout(finish, 45000);
          receive(snapshot);
        }
      });
      response.once('close', finish);
      response.once('error', finish);
    });
    timeout = setTimeout(finish, 8000);
    request.once('error', finish);
    signal.addEventListener('abort', finish, { once: true });
  });
}

function duringTradingHours() {
  const shanghai = new Date(Date.now() + 8 * 3600000);
  const minute = shanghai.getUTCHours() * 60 + shanghai.getUTCMinutes();
  return shanghai.getUTCDay() >= 1 && shanghai.getUTCDay() <= 5 &&
    ((minute >= 565 && minute <= 690) || (minute >= 780 && minute <= 930));
}

function waitForRefresh(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    if (signal.aborted) { resolve(); return; }
    const finish = () => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timeout = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
}

export async function watchStockTrend(
  symbol: string,
  signal: AbortSignal,
  publish: (snapshot: TrendSnapshot | undefined, status: 'live' | 'polling' | 'error') => void,
  latest?: TrendSnapshot,
) {
  if (!/^(sh|sz|bj)\d{6}$/.test(symbol)) return;
  let nextStreamAt = 0;
  const update = (snapshot: TrendSnapshot, status: 'live' | 'polling') => {
    if (signal.aborted) return;
    if (latest?.date === snapshot.date) {
      latest = { ...snapshot, previousClose: snapshot.previousClose ?? latest.previousClose,
        points: sortedPoints([...latest.points, ...snapshot.points]) };
    } else if (!latest || latest.date < snapshot.date) {
      latest = snapshot;
    }
    publish(latest, status);
  };

  while (!signal.aborted) {
    const snapshot = await loadSnapshot(symbol, signal);
    if (signal.aborted) return;
    if (snapshot) update(snapshot, 'polling');
    else publish(latest, 'error');

    if (duringTradingHours() && Date.now() >= nextStreamAt) {
      await watchStream(symbol, signal, value => update(value, 'live'));
      if (signal.aborted) return;
      // Recover with a fresh snapshot immediately, then poll before reconnecting.
      nextStreamAt = Date.now() + 90000;
      if (latest) publish(latest, 'polling');
      continue;
    }
    await waitForRefresh(duringTradingHours() ? 20000 : 120000, signal);
  }
}
