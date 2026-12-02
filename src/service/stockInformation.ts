import axios, { AxiosRequestConfig } from 'axios';
import { createHash } from 'crypto';
import { assertMainlandStock, isMainlandStock, LockupDateRange, LockupScope, upcomingLockupRange, StockInformationItem, StockInformationKind, StockInformationPage, stockInformationUrl } from '../shared/stockInformation';
import { loadCompanyInformation } from './companyInformation';

const PAGE_SIZE = 20;
const TTL = 5 * 60_000;
const headers = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.cninfo.com.cn/' };
const text = (value: unknown, limit = 500) => typeof value === 'string' ? value.replace(/<[^>]*>/g, '').trim().slice(0, limit) : '';
const cancelled = () => new Error('请求已取消');
function check(signal: AbortSignal) { if (signal.aborted) throw cancelled(); }

export function parseStockNews(raw: unknown): StockInformationItem[] {
  let data: any = raw;
  if (typeof raw === 'string') {
    const match = raw.trim().match(/^jQuery_news\s*\(([\s\S]*)\)\s*;?$/);
    if (!match) throw new Error('新闻接口返回格式异常');
    data = JSON.parse(match[1]);
  }
  const rows = data?.result?.cmsArticleWebOld;
  if (!Array.isArray(rows)) throw new Error('新闻接口未返回文章列表，可能受到上游风控');
  return unique(rows.map((row: any) => ({ id: text(row.url, 2000), title: text(row.title), summary: text(row.content, 800),
    publishedAt: text(row.date, 40), source: text(row.mediaName, 100) || '东方财富', url: stockInformationUrl(row.url) })));
}
function unique(rows: StockInformationItem[]): StockInformationItem[] {
  const seen = new Set<string>();
  return rows.filter(row => {
    row.id = row.id || `${row.publishedAt}:${row.title}`;
    if (!row.title || seen.has(row.id)) return false;
    seen.add(row.id); return true;
  });
}
export function parseAnnouncements(data: any, code: string): { items: StockInformationItem[]; total: number } {
  if (!data || !Number.isInteger(data.totalAnnouncement) || data.totalAnnouncement < 0 ||
    !(Array.isArray(data.announcements) || (data.totalAnnouncement === 0 && data.announcements === null))) {
    throw new Error('公告接口返回格式异常');
  }
  const items = unique((data.announcements || []).map((row: any) => {
    if (row.secCode !== code) throw new Error('公告证券代码与查询标的不符');
    const id = String(row.announcementId || '');
    const timestamp = Number(row.announcementTime);
    return { id, title: text(row.announcementTitle), source: '巨潮资讯', category: text(row.announcementTypeName, 100),
      publishedAt: Number.isFinite(timestamp) && timestamp > 0 && timestamp < 8640000000000000 ? new Date(timestamp).toISOString() : '',
      url: /^\d+$/.test(id) ? `https://www.cninfo.com.cn/new/disclosure/detail?annoId=${id}&stockCode=${code}` : undefined };
  }));
  return { items, total: data.totalAnnouncement };
}

type Flight = { controller: AbortController; users: number; promise: Promise<StockInformationPage> };
/** Shared by detail pages and research. No poller; bounded cache and cancellable coalesced requests. */
export class StockInformationService {
  private cache = new Map<string, StockInformationPage>();
  private flights = new Map<string, Flight>();
  private orgs = new Map<string, string>();
  private orgsAt = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private exports = new Map<string, { json: string; createdAt: number }>();

  constructor(private transport = (config: AxiosRequestConfig) => axios.request(config), private interval = 350) {}

  private snapshot(value: StockInformationPage): StockInformationPage {
    const copy = { ...value }; delete copy.exportId;
    const json = JSON.stringify(copy), now = Date.now();
    const exportId = createHash('sha256').update(json).digest('hex');
    for (const [id, entry] of Array.from(this.exports)) if (now - entry.createdAt >= 10 * 60_000) this.exports.delete(id);
    this.exports.delete(exportId); this.exports.set(exportId, { json, createdAt: now });
    if (this.exports.size > 32) this.exports.delete(this.exports.keys().next().value!);
    return { ...JSON.parse(json), exportId };
  }

  getExportSnapshot(id: unknown): StockInformationPage {
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new Error('导出快照无效，请刷新资料后重试');
    const entry = this.exports.get(id);
    if (!entry || Date.now() - entry.createdAt >= 10 * 60_000) {
      this.exports.delete(id); throw new Error('资料快照已过期或已释放，请刷新后再导出');
    }
    return JSON.parse(entry.json);
  }

  async watchEvents(codes: string[], page: number, signal: AbortSignal, refresh = false): Promise<StockInformationPage> {
    return this.watchPages(codes, 'events', page, signal, refresh);
  }

  async watchLockups(codes: string[], page: number, signal: AbortSignal, refresh = false): Promise<StockInformationPage> {
    return this.watchPages(codes, 'lockups', page, signal, refresh);
  }

  private async watchPages(codes: string[], kind: 'events' | 'lockups', page: number, signal: AbortSignal, refresh: boolean): Promise<StockInformationPage> {
    if (!Number.isInteger(page) || page < 1 || page > 100) throw new Error('自选批次须在1至100之间');
    const upcoming = kind === 'lockups', range = upcoming ? upcomingLockupRange() : undefined;
    check(signal);
    const eligible = Array.from(new Set(codes.filter(isMainlandStock)));
    const selected = eligible.slice((page - 1) * 5, page * 5);
    const results = await Promise.allSettled(selected.map(code => this.query(code, kind, 1, signal, refresh, upcoming ? 'upcoming' : 'all')));
    check(signal);
    const values = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    const failed = results.flatMap((result, i) => result.status === 'rejected' ? [selected[i]] : []);
    if (selected.length && !values.length) throw new Error(`本批自选股${upcoming ? '解禁资料' : '事件'}均获取失败，请稍后重试`);
    if (range && values.some(value => value.lockupScope !== 'upcoming' || value.dateRange?.from !== range.from || value.dateRange?.to !== range.to)) throw new Error('解禁查询窗口已跨日或范围不一致，请刷新本批次');
    const warnings = [...failed.map(code => `${code}获取失败`), ...values.flatMap(value => value.warning ? [`${value.code}：${value.warning}`] : [])];
    return this.snapshot({ code: 'watchlist', kind, page, ...(range ? { dateRange: range, lockupScope: 'upcoming' as const } : {}), items: values.flatMap(value => value.items.map(item => ({ ...item, snapshotFetchedAt: value.fetchedAt, id: `${value.code}:${item.id}` }))).sort((a, b) => upcoming ? a.publishedAt.localeCompare(b.publishedAt) : b.publishedAt.localeCompare(a.publishedAt)),
      hasMore: eligible.length > page * 5, fetchedAt: values.map(value => value.fetchedAt).sort()[0] || new Date().toISOString(), stale: values.some(value => value.stale),
      partial: failed.length > 0 || values.some(value => value.partial), warning: warnings.length ? warnings.join('；') : undefined,
      eventCoverage: [...values.flatMap(value => (upcoming ? [{ stockCode: value.code, category: '限售解禁', page: 1, status: value.items.length ? 'available' as const : 'empty' as const, loaded: value.items.length, hasMore: value.hasMore }] : value.eventCoverage?.length ? value.eventCoverage : [{ stockCode: value.code, category: '全部事件', page: 1, status: 'unknown' as const }]).map(entry => ({ ...entry, fetchedAt: value.fetchedAt, stale: value.stale }))),
        ...failed.map(stockCode => ({ stockCode, category: upcoming ? '限售解禁' : '全部事件', page: 1, status: 'unavailable' as const }))],
      notes: [...(upcoming ? [`共${eligible.length}只沪深北自选股票，本批${selected.length}只；每股仅取未来90天窗口的第1页、最多20条，按计划解禁日期升序合并。`,
        '下一批切换股票范围，不是解禁时间翻页。各股票还有后续页时，请进入个股资料的未来90天范围继续翻页；本页不是完整解禁日历。'] : [`共${eligible.length}只沪深北自选股票，本批${selected.length}只；每股仅取各类资料各自最近一页，按披露/统计日合并。其他证券类型不参与。`,
        '下一批切换股票范围，并非事件时间翻页。需查看更早事件时，请在个股资料中翻页。']), ...Array.from(new Set(values.flatMap(value => value.notes || []))), ...values.filter(value => value.stale).map(value => `${value.code}使用缓存，采集时间${value.fetchedAt}`)] });
  }

  private request(config: AxiosRequestConfig, signal: AbortSignal): Promise<any> {
    const task = this.queue.then(async () => {
      check(signal);
      const source = axios.CancelToken.source();
      const abort = () => source.cancel('请求已取消');
      signal.addEventListener('abort', abort, { once: true });
      try { return (await this.transport({ ...config, timeout: 12000, maxContentLength: 8 * 1024 * 1024, cancelToken: source.token })).data; }
      finally { signal.removeEventListener('abort', abort); }
    });
    this.queue = task.catch(() => {}).then(() => new Promise(resolve => setTimeout(resolve, this.interval)));
    return task;
  }

  async query(code: string, kind: StockInformationKind, page = 1, signal: AbortSignal = new AbortController().signal, refresh = false, scope: LockupScope = 'all'): Promise<StockInformationPage> {
    assertMainlandStock(code);
    if (!['news', 'announcements', 'events', 'financials', 'reports', 'lockups'].includes(kind) || !Number.isInteger(page) || page < 1 || page > 100) throw new Error('仅支持沪深北股票，页码须在1至100之间');
    check(signal);
    if (!['all', 'upcoming'].includes(scope) || (scope !== 'all' && kind !== 'lockups')) throw new Error('日期范围仅支持限售解禁的全部或未来90天');
    const range = scope === 'upcoming' ? upcomingLockupRange() : undefined;
    const key = `${code}:${kind}:${page}:${scope}:${range ? `${range.from}:${range.to}` : ''}`;
    const cached = this.cache.get(key);
    if (!refresh && cached && Date.now() - Date.parse(cached.fetchedAt) < TTL) return this.snapshot(cached);
    let flight = this.flights.get(key);
    if (flight?.controller.signal.aborted) flight = undefined;
    if (!flight) {
      if (this.flights.size >= 32) throw new Error('资讯请求过多，请稍后重试');
      const controller = new AbortController();
      const created: Flight = { controller, users: 0, promise: Promise.resolve(undefined as any) };
      created.promise = this.load(code, kind, page, controller.signal, range).then(result => {
        check(controller.signal);
        this.cache.delete(key); this.cache.set(key, result);
        if (this.cache.size > 100) this.cache.delete(this.cache.keys().next().value!);
        return result;
      }).catch(error => {
        check(controller.signal);
        if (cached) return { ...cached, stale: true, warning: '上游暂不可用，显示上次缓存；可能已过期。' };
        throw error;
      }).finally(() => { if (this.flights.get(key) === created) this.flights.delete(key); });
      this.flights.set(key, created); flight = created;
    }
    const shared = flight;
    shared.users++;
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (error?: unknown, value?: StockInformationPage) => {
        if (done) return; done = true;
        signal.removeEventListener('abort', abort);
        if (--shared.users === 0) shared.controller.abort();
        if (error) reject(error); else resolve(this.snapshot(value!));
      };
      const abort = () => finish(cancelled());
      signal.addEventListener('abort', abort, { once: true });
      shared.promise.then(value => finish(undefined, value), error => finish(error));
      if (signal.aborted) abort();
    });
  }

  private async load(code: string, kind: StockInformationKind, page: number, signal: AbortSignal, range?: LockupDateRange): Promise<StockInformationPage> {
    if (kind === 'events' || kind === 'financials' || kind === 'reports' || kind === 'lockups') return loadCompanyInformation(code, kind, page, signal, (config) => this.request(config, signal), range);
    let items: StockInformationItem[], hasMore: boolean;
    if (kind === 'news') {
      const raw = await this.request({ url: 'https://search-api-web.eastmoney.com/search/jsonp',
        // Axios 0.19 leaves square brackets unescaped; this endpoint rejects them with HTTP 400.
        paramsSerializer: params => new URLSearchParams(params).toString(),
        headers: { ...headers, Referer: 'https://so.eastmoney.com/' }, params: { cb: 'jQuery_news', param: JSON.stringify({ uid: '', keyword: code.slice(2),
          type: ['cmsArticleWebOld'], client: 'web', clientType: 'web', clientVersion: 'curr',
          param: { cmsArticleWebOld: { searchScope: 'default', sort: 'time', pageIndex: page, pageSize: PAGE_SIZE, preTag: '', postTag: '' } } }) } }, signal);
      items = parseStockNews(raw);
      // Duplicated upstream rows still occupy a page; do not hide later pages after deduplication.
      const envelope = typeof raw === 'string' ? JSON.parse(raw.trim().replace(/^jQuery_news\s*\(/, '').replace(/\)\s*;?$/, '')) : raw;
      hasMore = envelope.result.cmsArticleWebOld.length >= PAGE_SIZE;
    } else {
      if (Date.now() - this.orgsAt > 24 * 60 * 60_000 || !this.orgs.size) {
        const data = await this.request({ url: 'https://www.cninfo.com.cn/new/data/szse_stock.json', headers }, signal);
        if (!Array.isArray(data?.stockList) || !data.stockList.length) throw new Error('巨潮证券映射暂不可用');
        this.orgs = new Map(data.stockList.filter((row: any) => /^\d{6}$/.test(row.code) && typeof row.orgId === 'string').map((row: any) => [row.code, row.orgId]));
        this.orgsAt = Date.now();
      }
      const org = this.orgs.get(code.slice(2));
      if (!org) throw new Error('巨潮未提供该证券的机构编号，暂无法查询公告');
      const form = new URLSearchParams({ stock: `${code.slice(2)},${org}`, tabName: 'fulltext', pageSize: String(PAGE_SIZE), pageNum: String(page),
        column: '', category: '', plate: '', seDate: '', searchkey: '', secid: '', sortName: '', sortType: '', isHLtitle: 'true' });
      const data = await this.request({ method: 'POST', url: 'https://www.cninfo.com.cn/new/hisAnnouncement/query', data: form.toString(),
        headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://www.cninfo.com.cn' } }, signal);
      const parsed = parseAnnouncements(data, code.slice(2));
      items = parsed.items; hasMore = page * PAGE_SIZE < parsed.total;
    }
    check(signal);
    return { code, kind, page, items, hasMore, fetchedAt: new Date().toISOString(), stale: false };
  }
}
export const stockInformation = new StockInformationService();
