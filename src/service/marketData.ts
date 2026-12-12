import { get } from 'https';
import { closeCutoff, isTradeDate, limitBreadth, LimitSnapshot, LimitUpPool, parseLimitMembers, parseLimitUpPool, shanghaiDate } from '../shared/limitUp';
import { assertBoard, assertStock, BoardKind, BoardOverview, CHANGE_TYPES, MarketPage, MarketResult, MarketStock, marketNumber, marketTime, parseBoard, parseChanges, parseStock, SectorBoard, stockCode, StockChange, StockProfile, StockScope, vendorRows } from '../shared/market';
import { buildSectorRadar, closedSectorSnapshot, RadarOverview, SectorSnapshot } from '../shared/sectorRadar';
import type { MarketIndices } from '../shared/market';
import { assertMainlandStock } from '../shared/stockInformation';

export type MarketTransport = (url: string, signal: AbortSignal) => Promise<any>;
const PAGE_SIZE = 100;
const beijingMarket = 'm:0+t:81+s:2048';
const allStockMarkets = 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,' + beijingMarket;
const fields = 'f2,f3,f6,f8,f12,f13,f14,f20,f22,f62,f104,f105,f124,f128';
const aborted = () => new Error('市场数据请求已取消');

function quoteConnectionFailed(error: unknown) {
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code;
  return ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code || '') ||
    /socket hang up|行情请求超时|行情响应中断|行情源未返回有效 JSON|行情源返回 HTTP (?:403|408|429|5\d{2})/.test(error.message);
}

function normalizeDataCenterRow(row: any) {
  const precision = marketNumber(row?.f1);
  const price = marketNumber(row?.f2);
  const scaled = (value: unknown) => {
    const number = marketNumber(value);
    return number === undefined ? undefined : number / 100;
  };
  return {
    ...row,
    f2: precision !== undefined && Number.isInteger(precision) && precision >= 0 && precision <= 6 &&
      price !== undefined ? price / 10 ** precision : undefined,
    f3: scaled(row?.f3), f8: scaled(row?.f8), f22: scaled(row?.f22),
  };
}

export const fetchMarketJSON: MarketTransport = (url, signal) => new Promise((resolve, reject) => {
  if (signal.aborted) { reject(aborted()); return; }
  let settled = false; let timer: NodeJS.Timeout;
  const finish = (error?: Error, data?: any) => {
    if (settled) return; settled = true; clearTimeout(timer); signal.removeEventListener('abort', cancel);
    if (error) reject(error); else resolve(data);
  };
  const request = get(url, { headers: { Referer: 'https://quote.eastmoney.com/', 'User-Agent': 'Mozilla/5.0' }, timeout: 12000 }, response => {
    if (response.statusCode !== 200) { response.resume(); finish(new Error(`行情源返回 HTTP ${response.statusCode}`)); return; }
    let body = ''; response.setEncoding('utf8');
    response.on('data', chunk => { body += chunk; if (body.length > 2 * 1024 * 1024) request.destroy(new Error('行情响应超过大小限制')); });
    response.on('aborted', () => finish(new Error('行情响应中断')));
    response.on('error', error => finish(error));
    response.on('end', () => { try { finish(undefined, JSON.parse(body)); } catch { finish(new Error('行情源未返回有效 JSON')); } });
  });
  const cancel = () => request.destroy(aborted());
  signal.addEventListener('abort', cancel, { once: true });
  timer = setTimeout(() => request.destroy(new Error('行情请求超时')), 12000);
  request.on('timeout', () => request.destroy(new Error('行情请求超时')));
  request.on('error', error => finish(error));
});

interface LoadValue<T> { data: T; asOf?: string; stale?: boolean; error?: string }
interface Pending { controller: AbortController; clients: Set<symbol>; promise: Promise<MarketResult<any>> }
interface SnapshotStorage {
  get<T>(key: string, fallback: T): T;
  update(key: string, value: unknown): Thenable<void>;
}

const limitHistoryKey = 'limitUpHistory.v1';
const sectorHistoryKey = 'sectorHistory.v1';

export class MarketDataService {
  private metrics = { hits: 0, joined: 0, requests: 0, failed: 0, elapsed: 0, lastSuccess: '' };
  diagnostics() {
    const m = this.metrics;
    return { ...m, average: m.requests ? Math.round(m.elapsed / m.requests) : 0, active: this.pending.size, cached: this.cache.size };
  }
  private cache = new Map<string, { snapshot: MarketResult<any>; expires: number }>();
  private pending = new Map<string, Pending>();
  private disposed = false;
  private quoteRetryAt = 0;
  private storage?: SnapshotStorage;
  private snapshotWrites: Promise<void> = Promise.resolve();
  constructor(private transport: MarketTransport = fetchMarketJSON, private clock = () => Date.now()) {}
  initialize(storage?: SnapshotStorage) { this.disposed = false; this.quoteRetryAt = 0; this.storage = storage; }
  get activeRequests() { return this.pending.size; }
  private url(path: string, params: Record<string, string | number>, host = 'push2.eastmoney.com') {
    const url = new URL(`https://${host}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    return url.toString();
  }
  private async list(fs: string, page: number, fid: string, signal: AbortSignal) {
    return this.primaryQuote(async () => vendorRows(await this.transport(
      this.url('/api/qt/clist/get', { pn: page, pz: PAGE_SIZE, po: 1, np: 1, fltt: 2, invt: 2, fid, fs, fields }), signal,
    )), signal);
  }
  private async primaryQuote<T>(load: () => Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) throw aborted();
    if (this.clock() < this.quoteRetryAt) throw new Error('东方财富行情请求暂时断开');
    try { return await load(); }
    catch (error) {
      if (!signal.aborted && quoteConnectionFailed(error)) {
        this.quoteRetryAt = this.clock() + 60000;
        throw new Error('东方财富行情请求暂时断开');
      }
      throw error;
    }
  }
  private canUseDataCenter(error: unknown, signal: AbortSignal) {
    return !signal.aborted && error instanceof Error && error.message === '东方财富行情请求暂时断开';
  }
  private dataCenterList(fs: string, fid: string, signal: AbortSignal, force: boolean) {
    // This endpoint returns at most 600 sorted rows and ignores page parameters.
    return this.read<ReturnType<typeof vendorRows>>('dataCenterList:' + fs + ':' + fid, 15000, async token => {
      const key = Array.from(new Set([fid, 'f1', ...fields.split(',')])).join(',');
      const raw = await this.transport(this.url('/dataapi/bkzj/getbkzj', { code: fs, key }, 'data.eastmoney.com'), token);
      const data = vendorRows(raw);
      return { data: { ...data, rows: data.rows.map(normalizeDataCenterRow) } };
    }, signal, force);
  }
  private page(value: number) { if (!Number.isInteger(value) || value < 1 || value > 200) throw new Error('页码须为 1～200'); return value; }
  private latest(items: { quoteTime?: string }[]) { return items.map(item => item.quoteTime).filter((time): time is string => !!time).sort().pop(); }

  private cacheSnapshot<T>(key: string, snapshot: MarketResult<T>, ttl: number) {
    this.cache.delete(key);
    this.cache.set(key, { snapshot, expires: this.clock() + (snapshot.stale ? Math.min(ttl, 5000) : ttl) });
    while (this.cache.size > 128) this.cache.delete(this.cache.keys().next().value!);
    return snapshot;
  }

  private read<T>(key: string, ttl: number, load: (signal: AbortSignal) => Promise<LoadValue<T>>, signal: AbortSignal, force = false): Promise<MarketResult<T>> {
    if (this.disposed || signal.aborted) return Promise.reject(aborted());
    const cached = this.cache.get(key);
    if (!force && cached && cached.expires > this.clock()) {
      this.metrics.hits++;
      this.cache.delete(key); this.cache.set(key, cached);
      return Promise.resolve(cached.snapshot);
    }
    let pending = this.pending.get(key);
    if (pending) this.metrics.joined++;
    if (!pending) {
      const controller = new AbortController();
      const entry: Pending = { controller, clients: new Set(), promise: undefined as any };
      const started = this.clock();
      entry.promise = Promise.resolve().then(() => load(controller.signal)).then(value => {
        if (controller.signal.aborted || this.disposed) throw aborted();
        const snapshot: MarketResult<T> = { ...value, fetchedAt: new Date(this.clock()).toISOString(), stale: !!value.stale };
        if (!snapshot.stale) this.metrics.lastSuccess = snapshot.fetchedAt;
        return this.cacheSnapshot(key, snapshot, ttl);
      }).catch(error => {
        if (controller.signal.aborted || this.disposed) throw aborted();
        this.metrics.failed++;
        if (cached) return this.cacheSnapshot(key, { ...cached.snapshot, stale: true, error: (error as Error).message }, ttl);
        throw error;
      }).finally(() => {
        if (!controller.signal.aborted) {
          this.metrics.requests++;
          this.metrics.elapsed += Math.max(0, this.clock() - started);
        }
        if (this.pending.get(key) === entry) this.pending.delete(key);
      });
      // Clients below own rejection handlers, including cancellations during startup.
      entry.promise.catch(() => {});
      this.pending.set(key, entry); pending = entry;
    }
    const current = pending;
    return new Promise((resolve, reject) => {
      const owner = Symbol(); let done = false;
      current.clients.add(owner);
      const detach = () => { current.clients.delete(owner); signal.removeEventListener('abort', cancel); };
      const cancel = () => {
        if (done) return; done = true; detach(); reject(aborted());
        if (!current.clients.size) { if (this.pending.get(key) === current) this.pending.delete(key); current.controller.abort(); }
      };
      signal.addEventListener('abort', cancel, { once: true });
      current.promise.then(value => { if (!done) { done = true; detach(); resolve(value); } }, error => { if (!done) { done = true; detach(); reject(error); } });
      if (signal.aborted) cancel();
    });
  }

  boards(kind: BoardKind, signal: AbortSignal, force = false) {
    if (!['industry', 'concept'].includes(kind)) throw new Error('不支持的板块类型');
    return this.read<MarketPage<SectorBoard>>('boards:' + kind, 60000, async token => {
      const items: SectorBoard[] = []; const seen = new Set<string>(); let total = 0; let dropped = false;
      const fs = `m:90+t:${kind === 'industry' ? 2 : 3}+f:!50`;
      const append = (rows: unknown[]) => {
        for (const raw of rows) {
          const board = parseBoard(raw, kind);
          if (!board) { dropped = true; continue; }
          if (seen.has(board.code)) { dropped = true; continue; }
          seen.add(board.code); items.push(board);
        }
      };
      let backup: MarketResult<ReturnType<typeof vendorRows>> | undefined;
      try {
        for (let page = 1; page <= 20; page++) {
          const result = await this.list(fs, page, 'f3', token);
          total = result.total;
          append(result.rows);
          if (page * PAGE_SIZE >= total) break;
        }
      } catch (error) {
        if (!this.canUseDataCenter(error, token)) throw error;
        backup = await this.dataCenterList(fs, 'f3', token, force);
        items.length = 0;
        seen.clear();
        dropped = false;
        total = backup.data.total;
        append(backup.data.rows);
      }
      if (total && !items.length) throw new Error('板块记录无法识别');
      return { data: { items, total, page: 1, pageSize: items.length, partial: dropped || items.length < total },
        asOf: this.latest(items), stale: backup?.stale, error: backup?.error };
    }, signal, force);
  }
  overview(signal: AbortSignal, force = false) {
    return this.read<BoardOverview>('overview', 60000, async token => {
      const results = await Promise.allSettled([this.boards('industry', token, force), this.boards('concept', token, force)]);
      const errors: string[] = []; const groups: SectorBoard[][] = []; let partial = false;
      for (let i = 0; i < results.length; i++) {
        const result = results[i]; const label = i === 0 ? '行业' : '概念';
        if (result.status === 'fulfilled') {
          groups.push(result.value.data.items); partial = partial || !!result.value.data.partial;
          if (result.value.stale) errors.push(label + '：' + (result.value.error || '使用缓存数据'));
        } else { groups.push([]); errors.push(label + '：' + (result.reason as Error).message); }
      }
      if (!groups.some(items => items.length) && errors.length) throw new Error(errors.join('；'));
      return { data: { industry: groups[0], concept: groups[1], errors, partial: partial || errors.length > 0 }, asOf: this.latest(groups.flat()), stale: errors.length > 0, error: errors.join('；') || undefined };
    }, signal, force);
  }
  sectorRadar(signal: AbortSignal, force = false) {
    return this.read<RadarOverview>('sectorRadar', 60000, async token => {
      const [overviewResult, calendar] = await Promise.allSettled([this.overview(token, force), this.limitUpDates(token, force)]);
      if (overviewResult.status === 'rejected') throw overviewResult.reason;
      const overview = overviewResult.value;
      const dates = calendar.status === 'fulfilled' && !calendar.value.stale ? calendar.value.data : [];
      const issues: string[] = [];
      if (!dates.length) issues.push('交易日数据不可用，暂不计算连续上涨天数或保存收盘快照。');
      if (!overview.stale && dates.length) {
        const snapshot = closedSectorSnapshot(overview.data, dates, this.clock());
        if (snapshot) {
          try { await this.saveSectorSnapshot(snapshot, token); }
          catch { if (token.aborted) throw aborted(); issues.push('板块收盘快照保存失败，历史比较暂不包含本次数据。'); }
        } else issues.push('本次未保存收盘快照：可能尚未收盘、记录不完整或行情时间不符合要求。');
      }
      const radar = buildSectorRadar(overview.data, this.sectorHistory(), dates, this.clock());
      radar.notes.push(...issues);
      return { data: { ...overview.data, radar }, asOf: overview.asOf, stale: overview.stale || !dates.length,
        error: [overview.error, !dates.length ? issues[0] : undefined].filter(Boolean).join('；') || undefined };
    }, signal, force);
  }
  private sectorHistory(): SectorSnapshot[] {
    const rows = this.storage?.get<SectorSnapshot[]>(sectorHistoryKey, []);
    return Array.isArray(rows) ? rows.filter(row => row && isTradeDate(row.tradeDate) && Array.isArray(row.boards)).slice(0, 20) : [];
  }
  private saveSectorSnapshot(snapshot: SectorSnapshot, signal: AbortSignal) {
    const storage = this.storage;
    if (!storage) return Promise.resolve();
    const save = this.snapshotWrites.then(async () => {
      if (signal.aborted || this.disposed) throw aborted();
      const rows = this.sectorHistory();
      const existing = rows.find(row => row.tradeDate === snapshot.tradeDate);
      if (existing && (existing.capturedAt >= snapshot.capturedAt || JSON.stringify(existing.boards) === JSON.stringify(snapshot.boards))) return;
      await storage.update(sectorHistoryKey, [snapshot, ...rows.filter(row => row.tradeDate !== snapshot.tradeDate)]
        .sort((a, b) => b.tradeDate.localeCompare(a.tradeDate)).slice(0, 20));
    });
    this.snapshotWrites = save.catch(() => {});
    return save;
  }
  members(board: string, page: number, signal: AbortSignal, force = false) {
    assertBoard(board); this.page(page);
    return this.stocksPage(`members:${board}:${page}`, `b:${board}+f:!50`, page, 'f3', signal, force);
  }
  indices(signal: AbortSignal, force = false) {
    const codes = ['sh000001', 'sz399001', 'sz399006', 'sh000688'];
    return this.read<MarketIndices>('indices', 15000, async token => {
      try {
      const raw = await this.transport(this.url('/api/qt/ulist.np/get', {
        secids: '1.000001,0.399001,0.399006,1.000688', fltt: 2, fields: 'f2,f3,f6,f12,f13,f14,f124',
      }), token);
      const entries = new Map<string, MarketStock>(); const duplicates = new Set<string>();
      for (const row of vendorRows(raw).rows) {
        const item = parseStock(row);
        if (!item || !codes.includes(item.code) || item.price === undefined || item.price <= 0) continue;
        if (entries.has(item.code)) duplicates.add(item.code);
        entries.set(item.code, item);
      }
      duplicates.forEach(code => entries.delete(code));
      const items = codes.filter(code => entries.has(code)).map(code => entries.get(code)!);
      if (!items.length) throw new Error('指数行情未返回可核对的报价');
      const times = items.map(item => item.quoteTime).filter((time): time is string => !!time).sort();
      return { data: { items, missingCodes: codes.filter(code => !entries.has(code)), source: '东方财富' },
        asOf: times.length === items.length ? times[0] : undefined };
      } catch (error) {
        if (token.aborted) throw aborted();
        const responses = await Promise.allSettled(codes.map(async code => {
          const raw = await this.transport('https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=' + code, token);
          const quote = raw?.data?.[code]?.qt?.[code];
          if (raw?.code !== 0 || !Array.isArray(quote) || quote[2] !== code.slice(2) || typeof quote[1] !== 'string' || !quote[1].trim()) return;
          const price = marketNumber(quote[3]);
          if (price === undefined || price <= 0) return;
          const time = typeof quote[30] === 'string' ? quote[30] : '';
          const date = time.slice(0, 8).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
          const iso = `${date}T${time.slice(8, 10)}:${time.slice(10, 12)}:${time.slice(12, 14)}+08:00`;
          const validTime = /^\d{8}(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(time) && isTradeDate(date) && Date.parse(iso) <= this.clock() + 30000;
          return { code, name: quote[1].trim(), price, percent: marketNumber(quote[32]), quoteTime: validTime ? new Date(iso).toISOString() : undefined } as MarketStock;
        }));
        if (token.aborted) throw aborted();
        const items = responses.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
        if (!items.length) throw error;
        const times = items.map(item => item.quoteTime).filter((time): time is string => !!time).sort();
        return { data: { items, missingCodes: codes.filter(code => !items.some(item => item.code === code)), source: '腾讯财经（备用）',
          notes: ['东方财富指数接口暂不可用，已切换腾讯来源；未合并两家报价。'] }, asOf: times.length === items.length ? times[0] : undefined };
      }
    }, signal, force);
  }
  leaders(page: number, signal: AbortSignal, force = false) {
    this.page(page);
    return this.stocksPage('leaders:' + page, allStockMarkets, page, 'f3', signal, force);
  }
  universe(scope: StockScope, page: number, signal: AbortSignal, force = false) {
    this.page(page);
    const markets: Record<StockScope, string> = { all: allStockMarkets, star: 'm:1+t:23', chinext: 'm:0+t:80', beijing: beijingMarket };
    if (!Object.prototype.hasOwnProperty.call(markets, scope)) throw new Error('不支持的市场范围');
    return this.stocksPage(`universe:${scope}:${page}`, markets[scope], page, 'f20', signal, force);
  }
  private stocksPage(key: string, fs: string, page: number, fid: string, signal: AbortSignal, force: boolean) {
    return this.read<MarketPage<MarketStock>>(key, 15000, async token => {
      let result;
      let backup: MarketResult<ReturnType<typeof vendorRows>> | undefined;
      let availableTotal: number | undefined;
      let visiblePage = page;
      try { result = await this.list(fs, page, fid, token); }
      catch (error) {
        if (!this.canUseDataCenter(error, token)) throw error;
        backup = await this.dataCenterList(fs, fid, token, force);
        const { rows, total } = backup.data;
        availableTotal = Math.min(rows.length, total);
        visiblePage = Math.min(page, Math.max(1, Math.ceil(availableTotal / PAGE_SIZE)));
        result = { total, rows: rows.slice((visiblePage - 1) * PAGE_SIZE, visiblePage * PAGE_SIZE) };
      }
      const items = result.rows.map(parseStock).filter((row): row is MarketStock => !!row);
      if (result.rows.length && !items.length) throw new Error('个股记录无法识别');
      return { data: { items, total: result.total, page: visiblePage, pageSize: PAGE_SIZE, availableTotal,
        partial: items.length < result.rows.length || (availableTotal !== undefined && availableTotal < result.total) },
        asOf: this.latest(items), stale: backup?.stale, error: backup?.error };
    }, signal, force);
  }
  boardQuote(board: string, signal: AbortSignal, force = false) {
    assertBoard(board);
    return this.read<Omit<SectorBoard, 'kind'>>('quote:' + board, 15000, async token => {
      // List/ulist fields share the same units; stock/get uses a different field dictionary.
      let response;
      try {
        response = await this.primaryQuote(() => this.transport(
          this.url('/api/qt/ulist.np/get', { secids: '90.' + board, fltt: 2, fields }), token,
        ), token);
      } catch (error) {
        if (!this.canUseDataCenter(error, token)) throw error;
        const overview = await this.overview(token, force);
        const data = overview.data.industry.find(row => row.code === board) ?? overview.data.concept.find(row => row.code === board);
        if (!data) throw new Error('数据中心暂未返回该板块报价');
        return { data, asOf: data.quoteTime, stale: overview.stale, error: overview.error };
      }
      const raw = vendorRows(response).rows.find(row => row.f12 === board);
      if (!raw) throw new Error('板块代码与报价不匹配');
      const data = { code: board, name: String(raw.f14 || board), price: marketNumber(raw.f2), percent: marketNumber(raw.f3), marketCap: marketNumber(raw.f20), turnoverRate: marketNumber(raw.f8), netInflow: marketNumber(raw.f62), quoteTime: marketTime(raw.f124) };
      return { data, asOf: data.quoteTime };
    }, signal, force);
  }
  private async quote(secid: string, signal: AbortSignal) {
    const raw = await this.transport(this.url('/api/qt/stock/get', { secid, fltt: 2, fields: 'f43,f57,f58,f62,f86,f100,f116,f127,f129,f168,f170' }), signal);
    if (raw?.rc !== 0 || !raw.data || typeof raw.data.f57 !== 'string') throw new Error('报价数据不可用');
    return raw.data;
  }
  changes(direction: 'all' | 'up' | 'down', type: number | undefined, page: number, signal: AbortSignal, force = false) {
    this.page(page);
    if (!['all', 'up', 'down'].includes(direction) || (type !== undefined && !CHANGE_TYPES[type])) throw new Error('异动筛选条件不正确');
    const types = Object.keys(CHANGE_TYPES).map(Number).filter(id => (type === undefined || id === type) && (direction === 'all' || CHANGE_TYPES[id].direction === direction));
    return this.read<MarketPage<StockChange>>(`changes:${direction}:${type || 'all'}:${page}`, 15000, async token => {
      if (!types.length) return { data: { items: [], total: 0, page, pageSize: PAGE_SIZE } };
      // This endpoint splits the raw query before decoding; escaped commas select only its first type.
      const url = this.url('/getAllStockChanges', { type: types.join(','), pageindex: page - 1, pagesize: PAGE_SIZE, ut: '7eea3edcaed734bea9cbfc24409ed989', dpt: 'wzchanges' }, 'push2ex.eastmoney.com').replace(/%2C/gi, ',');
      const raw = await this.transport(url, token);
      return { data: parseChanges(raw, page) };
    }, signal, force);
  }
  limitUpDates(signal: AbortSignal, force = false, count: 12 | 400 = 12) {
    return this.read<string[]>('limitUpDates:' + count, 60000, async token => {
      // Use index sessions so holidays and zero-limit-up days do not skew the denominator.
      const raw = await this.transport(this.url('/appstock/app/fqkline/get', {
        param: 'sh000001,day,,,' + count + ',qfq',
      }, 'web.ifzq.gtimg.cn'), token);
      const rows = raw?.data?.sh000001?.day ?? raw?.data?.sh000001?.qfqday;
      const today = this.shanghaiDate();
      if (raw?.code !== 0 || !Array.isArray(rows)) throw new Error('腾讯行情未返回有效交易日');
      const dates = new Set<string>();
      for (const row of rows) {
        if (!Array.isArray(row) || !isTradeDate(row[0])) throw new Error('交易日日线记录无法识别');
        if (row[0] <= today) dates.add(row[0]);
      }
      if (!dates.size) throw new Error('暂无可用交易日');
      return { data: Array.from(dates).sort().reverse().slice(0, count) };
    }, signal, force);
  }
  limitUpPool(tradeDate: string, signal: AbortSignal, force = false) {
    if (!isTradeDate(tradeDate) || tradeDate > this.shanghaiDate()) throw new Error('请选择有效交易日');
    return this.read<LimitUpPool>('limitUpPool:' + tradeDate, 30000, async token => {
      const raw = await this.transport(this.url('/getTopicZTPool', {
        ut: '7eea3edcaed734bea9cbfc24409ed989', dpt: 'wz.ztzt', Pageindex: 0, pagesize: 500,
        sort: 'fbt:asc', date: tradeDate.replace(/-/g, ''),
      }, 'push2ex.eastmoney.com'), token);
      const data = parseLimitUpPool(raw, tradeDate);
      return { data };
    }, signal, force);
  }
  private limitMembers(kind: 'broken' | 'down' | 'feedback', date: string, signal: AbortSignal, force: boolean) {
    const sources = {
      broken: ['getTopicZBPool', 'fbt:asc', '炸板池'],
      down: ['getTopicDTPool', 'fund:asc', '跌停池'],
      feedback: ['getYesterdayZTPool', 'zs:desc', '昨日涨停反馈'],
    };
    const [endpoint, sort, label] = sources[kind];
    return this.read('limitMembers:' + kind + ':' + date, 30000, async token => {
      const raw = await this.transport(this.url('/' + endpoint, {
        ut: '7eea3edcaed734bea9cbfc24409ed989', dpt: 'wz.ztzt', Pageindex: 0, pagesize: 500,
        sort, date: date.replace(/-/g, ''),
      }, 'push2ex.eastmoney.com'), token);
      return { data: parseLimitMembers(raw, date, label) };
    }, signal, force);
  }
  limitMetrics(date: string, previous: string | undefined, signal: AbortSignal, force = false) {
    if (!isTradeDate(date) || date > this.shanghaiDate() ||
      (previous !== undefined && (!isTradeDate(previous) || previous >= date))) throw new Error('请选择有效交易日');
    return this.read<LimitSnapshot>('limitMetrics:' + date + ':' + (previous ?? ''), 30000, async token => {
      const sessions = await this.limitUpDates(token);
      const index = sessions.data.indexOf(date);
      if (sessions.stale || index < 0 || sessions.data[index + 1] !== previous) {
        throw new Error('暂无法确认相邻交易日，请刷新交易日');
      }
      const startedAt = this.clock();
      const close = closeCutoff(date);
      const closed = startedAt >= close;
      const refresh = force || closed;
      const [current, broken, down, prior, feedback] = await Promise.allSettled([
        this.limitUpPool(date, token, refresh),
        this.limitMembers('broken', date, token, refresh),
        this.limitMembers('down', date, token, refresh),
        previous ? this.limitUpPool(previous, token, force) : Promise.resolve(undefined),
        previous ? this.limitMembers('feedback', date, token, refresh) : Promise.resolve(undefined),
      ]);
      if (token.aborted) throw aborted();
      if (current.status === 'rejected') throw current.reason;
      if (current.value.data.partial) throw new Error('涨停池不完整，暂不能计算盘面指标');
      const issues: string[] = [];
      const fresh = <T>(result: PromiseSettledResult<MarketResult<T> | undefined>, label: string, cutoff: number) => {
        if (result.status === 'fulfilled' && result.value && !result.value.stale &&
          Date.parse(result.value.fetchedAt) >= cutoff) return result.value.data;
        issues.push(label + '暂不可用');
        return undefined;
      };
      const earliest = closed ? close : Date.parse(date + 'T00:00:00+08:00');
      const currentPool = fresh(current, '涨停池', earliest);
      if (!currentPool) throw new Error('涨停池缺少本次所需时点的快照，请刷新');
      const brokenPool = fresh(broken, '炸板池', earliest);
      const downPool = fresh(down, '跌停池', earliest);
      let priorPool = previous ? fresh(prior, '上一交易日涨停池', closeCutoff(previous)) : undefined;
      if (priorPool?.partial) { issues.push('上一交易日涨停池不完整'); priorPool = undefined; }
      const feedbackRows = previous ? fresh(feedback, '昨日涨停反馈', earliest) : undefined;
      const snapshot: LimitSnapshot = {
        tradeDate: date, previousDate: previous, capturedAt: new Date(startedAt).toISOString(), closed,
        excludingST: limitBreadth(currentPool, priorPool, brokenPool, downPool, feedbackRows, false),
        includingST: limitBreadth(currentPool, priorPool, brokenPool, downPool, feedbackRows, true),
        issues,
      };
      if (closed && !issues.length) {
        try { await this.saveLimitSnapshot(snapshot); }
        catch { issues.push('历史快照保存失败'); }
      }
      return { data: snapshot, stale: issues.length > 0 };
    }, signal, force);
  }
  limitConcepts(date: string, signal: AbortSignal, force = false) {
    if (!isTradeDate(date) || date > this.shanghaiDate()) throw new Error('请选择有效交易日');
    return this.read<Record<string, string[]>>('limitConcepts:' + date, 5 * 60000, async token => {
      const pool = await this.limitUpPool(date, token);
      const entries: Record<string, string[]> = {};
      const codes = pool.data.items.map(stock => stock.code);
      const batches: string[][] = [];
      for (let offset = 0; offset < codes.length; offset += 100) batches.push(codes.slice(offset, offset + 100));
      const results = await Promise.allSettled(batches.map(async batch => {
        const byVendor = new Map(batch.map(code => [code.slice(2) + '.' + code.slice(0, 2).toUpperCase(), code]));
        const url = this.url('/securities/api/data/v1/get', {
          reportName: 'RPT_F10_ORG_BASICINFO', columns: 'SECUCODE,BLGAINIAN',
          filter: '(SECUCODE in (' + Array.from(byVendor.keys(), key => '"' + key + '"').join(',') + '))',
          pageSize: 100, pageNumber: 1,
        }, 'datacenter.eastmoney.com');
        const raw = await this.transport(url, token);
        if (raw?.success !== true || !Array.isArray(raw.result?.data)) throw new Error('概念标签暂不可用');
        for (const row of raw.result.data) {
          const code = byVendor.get(row?.SECUCODE);
          if (code && typeof row.BLGAINIAN === 'string') {
            entries[code] = Array.from(new Set<string>(row.BLGAINIAN.split(',').map((tag: string) => tag.trim()).filter(Boolean))).slice(0, 60);
          }
        }
      }));
      const partial = pool.stale || pool.data.partial || results.some(result => result.status === 'rejected');
      if (codes.length && !Object.keys(entries).length) throw new Error('涨停股概念标签暂不可用');
      return { data: entries, stale: partial, error: partial ? '部分概念标签暂不可用' : undefined };
    }, signal, force);
  }
  limitHistory(): LimitSnapshot[] {
    return this.storage?.get<LimitSnapshot[]>(limitHistoryKey, []) ?? [];
  }
  private saveLimitSnapshot(snapshot: LimitSnapshot) {
    const storage = this.storage;
    if (!storage) return Promise.resolve();
    const save = this.snapshotWrites.then(async () => {
      const rows = storage.get<LimitSnapshot[]>(limitHistoryKey, []);
      const existing = rows.find(row => row.tradeDate === snapshot.tradeDate);
      if (existing && existing.capturedAt >= snapshot.capturedAt) return;
      if (existing?.previousDate && !snapshot.previousDate) return;
      await storage.update(limitHistoryKey, [snapshot, ...rows.filter(row => row.tradeDate !== snapshot.tradeDate)]
        .sort((a, b) => b.tradeDate.localeCompare(a.tradeDate)).slice(0, 90));
    });
    this.snapshotWrites = save.catch(() => {});
    return save;
  }
  async backfillLimitHistory(signal: AbortSignal) {
    const { data: dates } = await this.limitUpDates(signal);
    const candidates = dates.slice(0, -1).filter(date => this.clock() >= closeCutoff(date) &&
      !this.limitHistory().some(row => row.tradeDate === date && row.previousDate)).slice(0, 4);
    const missed: string[] = [];
    for (let i = 0; i < candidates.length; i += 2) {
      if (signal.aborted) throw aborted();
      await Promise.all(candidates.slice(i, i + 2).map(async date => {
        try {
          const snapshot = await this.limitMetrics(date, dates[dates.indexOf(date) + 1], signal, true);
          if (snapshot.stale || snapshot.data.issues.length) missed.push(date);
        } catch { missed.push(date); }
      }));
    }
    if (signal.aborted) throw aborted();
    return { rows: this.limitHistory(), missed: missed.sort().reverse() };
  }
  async alternateStocks(codes: string[], signal: AbortSignal) {
    if (!codes.length || codes.length > 100) throw new Error('备用行情批次无效');
    const secids = codes.map(code => (assertStock(code).startsWith('sh') ? '1.' : '0.') + code.slice(2)).join(',');
    const response = await this.transport(this.url('/api/qt/ulist.np/get', {
      secids, fltt: 2, fields: 'f2,f3,f6,f12,f13,f14,f18,f124',
    }), signal);
    return vendorRows(response).rows.flatMap(raw => {
      const value = parseStock(raw);
      const previous = marketNumber(raw.f18);
      if (!value || !codes.includes(value.code) || !value.price || value.price <= 0 || !previous || previous <= 0 ||
          value.percent === undefined || !value.quoteTime || Date.parse(value.quoteTime) > this.clock() + 30000) return [];
      return [{ code: value.code, name: value.name, price: String(value.price), yestclose: previous, percent: String(value.percent),
        amount: value.turnover, time: new Date(Date.parse(value.quoteTime) + 28800000).toISOString().slice(0, 19).replace('T', ' '),
        contextValue: 'aStock', type: 'stock', isStock: true }];
    });
  }
  async conditionQuotes(codes: string[], signal: AbortSignal) {
    if (!codes.length || codes.length > 20) throw new Error('观察标的数量无效');
    const secids = codes.map(code => (assertStock(code).startsWith('sh') ? '1.' : '0.') + code.slice(2)).join(',');
    const response = await this.transport(this.url('/api/qt/ulist.np/get', {
      secids, fltt: 2, fields: 'f2,f12,f13,f124',
    }), signal);
    const values = new Map<string, { price: number; time: number }>();
    for (const raw of vendorRows(response).rows) {
      const code = stockCode(raw.f12, raw.f13);
      const price = marketNumber(raw.f2);
      const time = marketTime(raw.f124);
      if (code && codes.includes(code) && price !== undefined && price > 0 && time) {
        values.set(code, { price, time: Date.parse(time) });
      }
    }
    return values;
  }
  conditionCloses(code: string, signal: AbortSignal) {
    assertStock(code);
    // One unadjusted series per symbol covers the maximum one-year watch period.
    const today = this.shanghaiDate();
    const session = this.clock() >= closeCutoff(today) ? 'closed' : 'open';
    return this.read<Record<string, number>>('conditionCloses:' + code + today + session, 300000, async token => {
      const raw = await this.transport(this.url('/appstock/app/fqkline/get', {
        param: code + ',day,,,400,',
      }, 'web.ifzq.gtimg.cn'), token);
      const rows = raw?.data?.[code]?.day;
      if (raw?.code !== 0 || !Array.isArray(rows)) throw new Error('缺少未复权日线');
      const prices: Record<string, number> = {};
      const conflicts = new Set<string>();
      for (const row of rows) {
        if (!Array.isArray(row) || !isTradeDate(row[0]) || this.clock() < closeCutoff(row[0])) continue;
        const price = marketNumber(row[2]);
        if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) continue;
        if (prices[row[0]] !== undefined && prices[row[0]] !== price) conflicts.add(row[0]);
        prices[row[0]] = price;
      }
      for (const date of conflicts) delete prices[date];
      if (!Object.keys(prices).length) throw new Error('无有效未复权收盘价');
      return { data: prices };
    }, signal);
  }
  private shanghaiDate() {
    return shanghaiDate(this.clock());
  }
  profile(code: string, signal: AbortSignal, force = false) {
    assertMainlandStock(code);
    return this.read<StockProfile>('profile:' + code, 15000, async token => {
      const digits = code.slice(2); const market = code.slice(0, 2);
      const secucode = digits + '.' + market.toUpperCase();
      const url = this.url('/securities/api/data/v1/get', { reportName: 'RPT_F10_ORG_BASICINFO', columns: 'SECURITY_NAME_ABBR,ORG_NAME,ORG_PROFILE,ORG_PROFIE,MAIN_BUSINESS,EM2016,BLGAINIAN', filter: `(SECUCODE="${secucode}")`, pageSize: 1, pageNumber: 1 }, 'datacenter.eastmoney.com');
      const results = await Promise.allSettled([this.quote((market === 'sh' ? '1.' : '0.') + digits, token), this.transport(url, token)]);
      const errors: string[] = []; let quote: MarketStock | undefined; let company: any;
      const q = results[0]; const c = results[1];
      if (q.status === 'fulfilled' && q.value.f57 === digits) {
        const raw = q.value;
        quote = { code, name: String(raw.f58), price: marketNumber(raw.f43), percent: marketNumber(raw.f170), marketCap: marketNumber(raw.f116), turnoverRate: marketNumber(raw.f168), quoteTime: marketTime(raw.f86) };
      } else errors.push('个股报价暂不可用');
      if (c.status === 'fulfilled' && c.value?.success === true && Array.isArray(c.value.result?.data) && c.value.result.data.length) company = c.value.result.data[0];
      else errors.push('企业简介暂不可用');
      if (!quote && !company) throw new Error(errors.join('；'));
      const text = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 6000) : undefined;
      const concepts = Array.from(new Set(String(company?.BLGAINIAN || (q.status === 'fulfilled' ? q.value.f129 || '' : '')).split(',').map(name => name.trim()).filter(Boolean))).slice(0, 60);
      const data: StockProfile = { code, name: quote?.name || text(company?.SECURITY_NAME_ABBR) || code, company: text(company?.ORG_NAME), description: text(company?.ORG_PROFIE) || text(company?.ORG_PROFILE), mainBusiness: text(company?.MAIN_BUSINESS), industry: text(company?.EM2016) || (q.status === 'fulfilled' ? text(q.value.f127) : undefined), concepts, quote, errors };
      return { data, asOf: quote?.quoteTime, stale: errors.length > 0, error: errors.join('；') || undefined };
    }, signal, force);
  }
  dispose() { this.disposed = true; this.pending.forEach(entry => entry.controller.abort()); this.pending.clear(); this.cache.clear(); }
}
export const marketData = new MarketDataService();
