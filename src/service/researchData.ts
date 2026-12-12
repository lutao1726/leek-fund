import axios, { AxiosRequestConfig } from 'axios';
import globalState from '../globalState';
import { ResearchLevel, ResearchQuote, ResearchSource, StockEvidence } from '../shared/research';
import { fetchMarketJSON, marketData } from './marketData';
import { stockInformation } from './stockInformation';
import { eventCoverageText, isMainlandStock, sampleCompanyEvents, StockInformationKind } from '../shared/stockInformation';
import { decodeDailyHistory } from '../shared/dailyHistory';
export { parseDailyHistory } from '../shared/dailyHistory';

const timeout = 15000;
export function throwIfCancelled(signal: AbortSignal) {
  if (signal.aborted) throw new Error('任务已取消');
}

// Axios 0.19 supports CancelToken; bridge the task's AbortSignal and release its listener.
async function cancellableGet(url: string, signal: AbortSignal, config: AxiosRequestConfig) {
  throwIfCancelled(signal);
  const source = axios.CancelToken.source();
  const abort = () => source.cancel('任务已取消');
  signal.addEventListener('abort', abort, { once: true });
  try { return await axios.get(url, { ...config, cancelToken: source.token }); }
  finally { signal.removeEventListener('abort', abort); }
}

export class ResearchData {
  private readonly histories = new Map<string, { until: number; source: ResearchSource }>();
  async information(code: string, kind: StockInformationKind, signal: AbortSignal): Promise<ResearchSource> {
    const identities: Record<StockInformationKind, { id: string; title: string; kind: ResearchSource['kind']; url: string }> = {
      news: { id: 'S5', title: '东方财富个股新闻关键词检索（摘要）', kind: 'news_summary', url: 'https://so.eastmoney.com/' },
      announcements: { id: 'S6', title: '巨潮公告索引（仅标题，未读取正文）', kind: 'announcement_index', url: 'https://www.cninfo.com.cn/' },
      events: { id: 'S7', title: '公司事件与质押统计（预告、增减持、回购、机构调研、质押）', kind: 'company_events', url: 'https://data.eastmoney.com/' },
      financials: { id: 'S8', title: '新浪财报三表摘要（报告期与来源日期分列）', kind: 'financial_summary', url: 'https://money.finance.sina.com.cn/' },
      reports: { id: 'S9', title: '机构研报索引及预测（未读PDF）', kind: 'research_reports', url: 'https://data.eastmoney.com/report/' },
      lockups: { id: 'S10', title: '限售解禁安排（计划日期，未核验公告正文）', kind: 'lockup_schedule', url: 'https://data.eastmoney.com/dxf/' },
    };
    const source: ResearchSource = { ...identities[kind],
      fetchedAt: new Date().toISOString(), status: 'missing', content: '' };
    try {
      const result = await stockInformation.query(code, kind, 1, signal);
      throwIfCancelled(signal);
      source.fetchedAt = result.fetchedAt;
      source.stale = result.stale; source.partial = result.partial;
      source.notes = [...(result.notes || []), ...(result.warning ? [result.warning] : []), kind === 'events' ?
        `快照从本次第1页已加载的${result.items.length}条中，按有记录的类别轮流保存各类最新记录，合计最多10条；不是全量或纯时间前十，不代表完整覆盖。` : `仅保存本次第1页中的前${kind === 'financials' ? 12 : 10}条；不代表完整覆盖。`];
      if (kind === 'events') source.notes.push(...(result.eventCoverage || []).map(value => `采集覆盖（裁剪前）：${eventCoverageText(value)}`));
      const limitations: Record<StockInformationKind, string> = { news: '关键词检索摘要，需核实与标的关系，不代表完整新闻覆盖。',
        announcements: '仅公告索引，未读取正文或PDF，不得据标题确认经营事实或财务数值。', events: '预告、计划和机构活动不等于已实现业绩或实际完成。质押为周度存量，统计日非披露日，不能证明历史当时已知，也不等于新增质押或违约。',
        financials: '金额按来源币种元，利润及现金流为年初累计数；来源日期可能反映更新，原始披露日未核验，不能视为历史当时已知。', reports: '机构评级和EPS是观点与预测，未读取PDF，不代表实际业绩。',
        lockups: '计划解禁日不是披露日，不能证明历史当时已知；日期已过不代表已实际流通或减持。未来安排可能缺失，不推断确定抛压。' };
      const sampled = kind === 'events' ? sampleCompanyEvents(result.items, 10) : result.items.slice(0, kind === 'financials' ? 12 : 10);
      const items = sampled.map(item => ({ ...item, stale: result.stale, limitation: limitations[kind] }));
      source.content = JSON.stringify(items);
      source.status = items.length ? 'available' : 'missing';
      source.asOf = kind === 'lockups' ? undefined : items.map(item => item.publishedAt).filter(Boolean).sort().pop();
    } catch { throwIfCancelled(signal); }
    return source;
  }
  async quoteSource(stock: { code: string; name: string }, quote: ResearchQuote | undefined, signal: AbortSignal): Promise<{ source: ResearchSource; quote?: ResearchQuote }> {
    throwIfCancelled(signal);
    const valid = quote?.code === stock.code && quote.price !== undefined && Number.isFinite(Number(quote.price)) && Number(quote.price) > 0;
    const source: ResearchSource = { id: 'S1', title: '插件行情快照', kind: 'quote', fetchedAt: new Date().toISOString(),
      asOf: valid ? quote?.time : undefined, status: valid ? 'available' : 'missing', content: valid ? JSON.stringify(quote) : '' };
    if (valid) return { source, quote };
    if (/^(sh|sz|bj)\d{6}$/.test(stock.code)) {
      source.title = '东方财富补充报价'; source.url = 'https://quote.eastmoney.com/';
      try {
        const quotes = await marketData.conditionQuotes([stock.code], signal);
        throwIfCancelled(signal);
        const value = quotes.get(stock.code);
        source.fetchedAt = new Date().toISOString();
        if (value && Number.isFinite(value.price) && value.price > 0 && Number.isFinite(value.time) &&
          value.time >= Date.UTC(2000, 0, 1) && value.time <= Date.now() + 30000) {
          const fetched: ResearchQuote = { ...stock, price: value.price, time: new Date(value.time).toISOString() };
          source.status = 'available'; source.asOf = fetched.time; source.content = JSON.stringify(fetched);
          return { source, quote: fetched };
        }
      } catch { /* Preserve missing evidence when the provider cannot supply a verified quote. */ }
    }
    throwIfCancelled(signal);
    return { source };
  }
  async company(code: string, signal: AbortSignal): Promise<ResearchSource> {
    const source: ResearchSource = { id: 'S4', title: '东方财富企业基本资料（公开网站转录）', kind: 'company_profile',
      url: 'https://data.eastmoney.com/stockdata/' + code.slice(2) + '.html', fetchedAt: new Date().toISOString(), status: 'missing', content: '' };
    try {
      const result = await marketData.profile(code, signal);
      throwIfCancelled(signal);
      const data = result.data;
      if (data.code === code && [data.company, data.description, data.mainBusiness].some(text => typeof text === 'string' && !!text.trim())) {
        source.status = 'available'; source.fetchedAt = result.fetchedAt;
        source.content = JSON.stringify({ company: data.company?.slice(0, 500), description: data.description?.slice(0, 3500),
          mainBusiness: data.mainBusiness?.slice(0, 3500), industry: data.industry?.slice(0, 100), concepts: data.concepts.slice(0, 20).map(text => text.slice(0, 80)),
          partial: result.stale, gaps: data.errors.slice(0, 5).map(text => text.slice(0, 200)), limitation: '网站基本资料未提供披露日期；概念标签不能证明业务收入或近期催化，不能替代公司公告。' });
      }
    } catch { /* Preserve a missing source; a quote alone is not company evidence. */ }
    throwIfCancelled(signal);
    return source;
  }
  async history(code: string, range: string, signal: AbortSignal): Promise<ResearchSource> {
    const fetchedAt = new Date().toISOString();
    throwIfCancelled(signal);
    const key = [code, range, new Date(Date.parse(fetchedAt) + 8 * 3600000).toISOString().slice(0, 10)].join(':');
    const cached = this.histories.get(key);
    if (cached && cached.until > Date.now()) return { ...cached.source, notes: cached.source.notes?.slice() };
    const hkOrUs = /^(hk|usr_)/i.test(code);
    const title = hkOrUs ? '腾讯财经历史日线' : '搜狐财经历史日线';
    const source: ResearchSource = { id: 'S2', title, kind: 'price_history', fetchedAt, status: 'missing', content: '' };
    try {
      const limits: Record<string, number> = { '1y': 250, '6m': 125, '3m': 66, '1m': 22, '1w': 5 };
      const limit = limits[range] || 66;
      let vendorCode = code.toLowerCase();
      const today = new Date(Date.parse(fetchedAt) + 8 * 3600000).toISOString().slice(0, 10);
      const accepted = (raw: unknown) => {
        const snapshot = decodeDailyHistory(raw, vendorCode, { through: today });
        if (snapshot.rows.length) {
          source.notes = [...snapshot.notes, `最多使用 ${limit} 条已获取日线，不补齐停牌或缺失日期。`,
            '日期上限采用采集时刻的北京时间日期，不代表对应市场已经收盘；同日日线可能尚未完成。'];
          source.partial = snapshot.partial;
          if (hkOrUs) source.title = snapshot.adjustment === 'forward' ? '腾讯财经前复权历史日线' : '腾讯财经普通历史日线（day）';
        }
        return snapshot.rows;
      };
      if (hkOrUs) {
        vendorCode = /^usr_/i.test(code) ? 'us' + code.slice(4).toUpperCase() : vendorCode;
        source.url = `https://web.ifzq.gtimg.cn/appstock/app/${/^hk/i.test(code) ? 'hkfqkline' : 'usfqkline'}/get?param=${encodeURIComponent(vendorCode)},day,,,${limit},qfq`;
        if (/^usr_/i.test(code) && !/\.(?:OQ|N|AM|OB)$/i.test(vendorCode)) {
          const identity = await fetchMarketJSON(source.url, signal);
          throwIfCancelled(signal);
          const candidate = identity?.data?.[vendorCode]?.qt?.[vendorCode]?.[2];
          const symbol = code.slice(4).toUpperCase();
          if (typeof candidate === 'string' && /^[A-Z0-9][A-Z0-9._-]{0,30}$/.test(candidate) && candidate.startsWith(symbol + '.')) {
            vendorCode = 'us' + candidate;
            source.url = `https://web.ifzq.gtimg.cn/appstock/app/usfqkline/get?param=${encodeURIComponent(vendorCode)},day,,,${limit},qfq`;
          } else if (!Array.isArray(identity?.data?.[vendorCode]?.qfqday) && !['DJI', 'IXIC', 'INX'].includes(symbol)) {
            // Bare US aliases may contain a stray historical row plus only today's quote.
            throw new Error('无法核对美股交易所标识，不能将别名快照作为完整历史');
          }
        }
      } else {
        const start = new Date(today + 'T00:00:00Z');
        start.setUTCDate(start.getUTCDate() - Math.ceil(limit * 1.8));
        source.url = `https://q.stock.sohu.com/hisHq?code=cn_${code.slice(2)}&start=${start.toISOString().slice(0, 10).replace(/-/g, '')}&end=${today.replace(/-/g, '')}&stat=1&order=D&period=d&rt=json`;
      }
      let rows: string[][] = [];
      try {
        const response = await cancellableGet(source.url, signal, { timeout, responseType: 'text' });
        rows = accepted(response.data);
      } catch { /* A proxy-sensitive Axios path may fail while the shared HTTPS transport works. */ }
      throwIfCancelled(signal);
      if (!rows.length) {
        try { rows = accepted(await fetchMarketJSON(source.url, signal)); }
        catch { /* Try the separate provider below; never mix rows from different adjustment bases. */ }
      }
      throwIfCancelled(signal);
      if (!rows.length && !hkOrUs) {
        const backup = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${encodeURIComponent(vendorCode)},day,,,${limit},qfq`;
        try {
          const raw = await fetchMarketJSON(backup, signal);
          // The backup is explicitly front-adjusted. Do not silently accept an unadjusted day array.
          if (Array.isArray(raw?.data?.[vendorCode]?.qfqday)) rows = accepted(raw);
          if (rows.length) { source.url = backup; source.title = '腾讯财经前复权历史日线（备用来源）'; }
        } catch { /* Leave history explicitly missing if both providers fail. */ }
      }
      throwIfCancelled(signal);
      rows = rows.slice(-limit);
      if (rows.length) {
        source.status = 'available';
        source.asOf = rows[rows.length - 1][0];
        source.content = `日期,开盘,收盘,最高,最低,成交量\n${rows.map(row => row.join(',')).join('\n')}`;
      }
    } catch { /* Record missing evidence without manufacturing price history. */ }
    throwIfCancelled(signal);
    if (source.status === 'available') {
      this.histories.delete(key);
      if (this.histories.size >= 64) this.histories.delete(this.histories.keys().next().value!);
      this.histories.set(key, { until: Date.now() + 60000, source: { ...source, notes: source.notes?.slice() } });
    }
    return source;
  }

  async news(signal: AbortSignal): Promise<{ items: any[]; fetchedAt: string; available: boolean }> {
    try {
      throwIfCancelled(signal);
      const response = await cancellableGet('https://baoer-api.xuangubao.com.cn/api/v6/message/newsflash', signal, {
        params: { limit: 100, platform: 'pcweb' }, timeout,
        headers: { Referer: 'https://xuangubao.com.cn/' },
      });
      if (response.data?.code === 20000 && Array.isArray(response.data.data?.messages)) {
        return { items: response.data.data.messages, fetchedAt: new Date().toISOString(), available: true };
      }
    } catch { /* The snapshot below explicitly labels unavailable news. */ }
    throwIfCancelled(signal);
    const cached = globalState.xuanGuBaoNews;
    return { items: cached?.allDayMessages || [], fetchedAt: cached?.lastUpdate ? new Date(cached.lastUpdate).toISOString() : new Date().toISOString(), available: false };
  }

  async collect(stock: { code: string; name: string }, quote: ResearchQuote | undefined, range: string,
    signal: AbortSignal, news: Awaited<ReturnType<ResearchData['news']>>, level: ResearchLevel = 'standard'): Promise<StockEvidence> {
    throwIfCancelled(signal);
    const capturedAt = new Date().toISOString();
    const limitations: string[] = [];
    const sources: ResearchSource[] = [];
    const mainland = isMainlandStock(stock.code);
    const [history, company, quotation, stockNews, announcements, events, financials, reports, lockups] = await Promise.all([this.history(stock.code, range, signal),
      level === 'standard' && mainland ? this.company(stock.code, signal) : Promise.resolve(undefined),
      this.quoteSource(stock, quote, signal),
      mainland && level !== 'quantitative' ? this.information(stock.code, 'news', signal) : Promise.resolve(undefined),
      mainland && level === 'standard' ? this.information(stock.code, 'announcements', signal) : Promise.resolve(undefined),
      mainland && level === 'standard' ? this.information(stock.code, 'events', signal) : Promise.resolve(undefined),
      mainland && level === 'standard' ? this.information(stock.code, 'financials', signal) : Promise.resolve(undefined),
      mainland && level === 'standard' ? this.information(stock.code, 'reports', signal) : Promise.resolve(undefined),
      mainland && level === 'standard' ? this.information(stock.code, 'lockups', signal) : Promise.resolve(undefined)]);
    throwIfCancelled(signal);
    quote = quotation.quote;
    sources.push(quotation.source);
    if (!quote) limitations.push('当前没有有效行情报价，不可计算实时价格或仓位风险。');
    if (!quote?.time) limitations.push('行情未提供可核对的交易时间，不将采集时间当作行情时间。');
    if (quotation.source.title === '东方财富补充报价' && quote) limitations.push('补充报价保留供应商行情时间，可能为历史或延迟报价；采集时间不代表行情实时性。');
    sources.push(history);
    if (company) {
      sources.push(company);
      limitations.push(company.status === 'available' ? '企业基本资料来自第三方网站，缺少披露日期；不得据此确认近期经营进展或概念业务收入。' : '企业基本资料暂不可用，不能补造主营业务和概念归属。');
    }
    if (history.status === 'missing') limitations.push('历史日线不可用，不能推算技术形态、支撑价或历史收益。');
    else limitations.push('历史日线使用供应商返回口径，复权处理未独立核验；最近日线日期为 ' + history.asOf + '。');
    if (level !== 'standard') limitations.push('本次为轻量资料范围，未采集企业基本资料、公告或财报，不判断公司经营和估值。');
    if (level === 'quantitative') return { ...stock, capturedAt, quote, sources, limitations };
    const code = stock.code.replace(/^(sh|sz|bj|hk|usr_)/i, '');
    const terms = [stock.name, code, quote?.industry].filter((term): term is string => !!term && term.length >= 2);
    const relevant = news.items.filter(item => {
      const text = `${item.title || ''} ${item.summary || ''} ${JSON.stringify(item.bkj_infos || [])}`;
      return terms.some(term => text.toLowerCase().includes(term.toLowerCase()));
    }).slice(0, level === 'quick' ? 5 : 15);
    const contents = relevant.map(item => {
      const published = Number(item.created_at);
      return { title: String(item.title || '').slice(0, 500), summary: String(item.summary || '').replace(/<[^>]*>/g, '').slice(0, 800),
        publishedAt: Number.isFinite(published) && published > 0 && published < 8640000000000 ? new Date(published * 1000).toISOString() : undefined,
        url: item.id ? `https://xuangubao.cn/article/${encodeURIComponent(String(item.id))}` : undefined };
    });
    sources.push({ id: 'S3', title: '选股宝关键词关联快讯（最近100条内筛选）', kind: 'news_summary', url: 'https://xuangubao.com.cn/',
      fetchedAt: news.fetchedAt, asOf: contents.map(item => item.publishedAt || '').sort().pop() || undefined,
      status: contents.length ? 'available' : 'missing', content: contents.length ? JSON.stringify(contents) : '' });
    if (!news.available) limitations.push('快讯接口不可用，已有内容来自本机缓存，可能过期。');
    if (!contents.length) limitations.push('最近快讯样本中未发现关键词关联内容，不代表没有重要公告或新闻。');
    if (stockNews) {
      sources.push(stockNews);
      limitations.push('个股新闻为关键词检索摘要，可能关联其他公司，不代表完整新闻覆盖。');
      if (stockNews.status === 'missing') limitations.push('个股新闻未取得有效内容，不能据此认定没有相关新闻。');
    }
    if (announcements) {
      sources.push(announcements);
      limitations.push('巨潮仅采集最近一页公告索引，未读取正文或PDF；不得据标题确认经营事实、财务数值或公告影响。');
      if (announcements.status === 'missing') limitations.push('公告索引未取得有效内容，不能据此认定没有公告。');
    }
    for (const source of [events, financials, reports, lockups]) if (source) {
      sources.push(source);
      if (source.status === 'missing') limitations.push(`${source.title}未取得有效内容，不能据此认定不存在相关资料。`);
      if (source.partial || source.stale) limitations.push(`${source.title}存在来源缺失或缓存，具体范围见证据notes。`);
    }
    limitations.push('资讯可能来自过期缓存，须检查stale标记和采集时间。事件预告及计划不等于已完成，研报预测不等于实际业绩。财报摘要不是完整财报，利润与现金流为年初累计数，不能当作单季度；报告期不代表披露日。未读取完整公告、研报PDF及题材关系，关键词关联不等于业务影响已确认。');
    return { ...stock, capturedAt, quote, sources, limitations };
  }
}
