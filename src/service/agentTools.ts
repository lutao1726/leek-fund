import StockService from '../explorer/stockService';
import { AgentToolName } from '../shared/agent';
import { equityCode } from '../shared/portfolio';
import { calculateExposure } from '../shared/research';
import { LeekFundConfig } from '../shared/leekConfig';
import { portfolio } from './portfolio';
import { marketData } from './marketData';
import { ResearchData, throwIfCancelled } from './researchData';
import { AgentToolDefinition } from './agentModels';
import { AgentLearning } from './agentLearning';
import { assertBoard } from '../shared/market';
import { stockInformation } from './stockInformation';
import { assertMainlandStock, LockupScope, sampleCompanyEvents, StockInformationKind } from '../shared/stockInformation';
import { agentHistoryEvidence } from '../shared/agentHistory';

const parameters = (properties: object = {}) => ({ type: 'object', properties, additionalProperties: false });
const codeProperty = { code: { type: 'string', description: '完整股票代码，如 sh600519、sz000001、bj920085、hk00700、usr_aapl；板块使用 BK0475' } };
export const agentToolDefinitions: AgentToolDefinition[] = [
  { name: 'learning', description: '按关键词检索学习专栏中的固定版本 Markdown，返回原文摘录、行号、链接及版本；不是当前市场证据。', parameters: parameters({ query: { type: 'string', description: '1至160字的方法关键词，如情绪周期、仓位管理' } }) },
  { name: 'watchlist', description: '读取本机自选与已缓存行情，含原始报价时间；不是实时重新报价。', parameters: parameters() },
  { name: 'portfolio', description: '读取未清仓持仓与分币种市值和集中度；缺报价不伪造。', parameters: parameters() },
  { name: 'quote', description: '按完整代码读取个股报价及 A 股公司资料。', parameters: parameters(codeProperty) },
  { name: 'history', description: '读取近三个月日线；本地统计全量有效记录的MA5/20/60、5/20间隔涨跌，展示最近至多22条完整记录，保留来源、覆盖及缺失说明。不是交易信号。', parameters: parameters(codeProperty) },
  { name: 'news', description: '近期选股宝快讯样本，最多30条，可能为缓存；不代表全部公告。', parameters: parameters() },
  ...(['stocknews', 'announcements', 'events', 'financials', 'reports', 'lockups'] as const).map(name => ({ name,
    description: ({ stocknews: '按完整沪深北股票代码读取个股新闻摘要，关键词关联需核实。', announcements: '按完整股票代码读取公告索引，未读取正文。',
      events: '读取业绩预告、股东增减持、回购、机构调研及沪深质押周度统计；按类别轮选最新记录，可能部分失败。统计日非披露日，预告和计划不等于实际完成。',
      financials: '读取三张财报的摘要指标；区分报告期和披露日、累计数和期末余额。', lockups: '读取限售解禁安排，日期是计划解禁日而非披露日；本批数量与实际可流通数量分列，解禁不等于减持，不保证未来安排完整覆盖。', reports: '读取机构研报列表、评级和预测EPS；未读取PDF，预测不是实际业绩。' })[name],
    parameters: { ...parameters(name === 'lockups' ? { ...codeProperty, scope: { type: 'string', enum: ['all', 'upcoming'], description: 'all为全部安排倒序（默认）；upcoming为北京时间当日起90天窗口，含起止日，按日期升序。' } } : codeProperty), required: ['code'] } })),
  { name: 'sectors', description: '行业与概念涨跌、资金排名及上涨宽度、已记录收盘持续性；各排名最多前五，历史缺失不补零。', parameters: parameters() },
  { name: 'board', description: '独立读取 BK 板块报价与按涨幅排序的首100成分样本；按预算保留完整记录，明确覆盖、缺失与缓存状态。', parameters: parameters(codeProperty) },
  { name: 'changes', description: '读取最近100条个股异动；源可能没有交易日期。', parameters: parameters() },
];
export class AgentTools {
  private data = new ResearchData();
  constructor(private stocks: StockService, private learning = new AgentLearning()) {}
  private quotes() { return this.stocks.stockList.map(item => ({ code: item.info.code, name: item.info.name, price: item.info.price, yestclose: item.info.yestclose, percent: item.info.percent, time: item.info.time, industry: item.info.industry })); }
  codeFrom(prompt: string, tool?: AgentToolName): string | undefined {
    const boards = Array.from(new Set((prompt.match(/\bBK\d{4}\b/gi) || []).map(code => code.toUpperCase())));
    if (tool === 'board' || (!tool && boards.length)) return boards.length === 1 ? boards[0] : undefined;
    const full = Array.from(new Set((prompt.match(/\b(?:sh\d{6}|sz\d{6}|bj\d{6}|hk\d{5}|usr_[a-z][a-z0-9._-]{0,15})\b/gi) || []).map(code => code.toLowerCase())));
    const numbers = Array.from(new Set(prompt.match(/\b\d{6}\b/g) || []));
    const codes = Array.from(new Set([...full, ...numbers.map(digits => (/^6/.test(digits) ? 'sh' : /^(0|3)/.test(digits) ? 'sz' : /^(4|8|92)/.test(digits) ? 'bj' : '') + digits)]));
    if (codes.length) return codes.length === 1 ? codes[0] : undefined;
    const names = this.quotes().filter(quote => quote.name && prompt.includes(quote.name));
    return names.length === 1 ? names[0].code : undefined;
  }
  async execute(name: AgentToolName, input: unknown, signal: AbortSignal): Promise<unknown> {
    throwIfCancelled(signal);
    const allowedKeys = name === 'learning' ? ['query'] : name === 'lockups' ? ['code', 'scope'] : ['code'];
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowedKeys.includes(key))) throw new Error('工具参数格式不正确');
    const scope = (input as { scope?: LockupScope }).scope;
    if (name === 'lockups' && scope !== undefined && !['all', 'upcoming'].includes(scope)) throw new Error('解禁范围仅支持all或upcoming');
    const rawCode = (input as { code?: string }).code;
    const code = typeof rawCode === 'string' ? (/^bk\d{4}$/i.test(rawCode) ? rawCode.toUpperCase() : rawCode.toLowerCase()) : rawCode;
    if (['quote', 'history', 'board', 'stocknews', 'announcements', 'events', 'financials', 'reports', 'lockups'].includes(name) && (typeof code !== 'string' || code.length > 30)) throw new Error('请提供完整股票或板块代码');
    const capturedAt = new Date().toISOString(); const quotes = this.quotes();
    switch (name) {
      case 'stocknews':
      case 'announcements':
      case 'events':
      case 'financials':
      case 'reports':
      case 'lockups': {
        assertMainlandStock(code);
        const kind: StockInformationKind = name === 'stocknews' ? 'news' : name;
        const result = await stockInformation.query(code!, kind, 1, signal, false, name === 'lockups' ? scope : undefined);
        const evidence = { ...result }; delete evidence.exportId;
        // Keep complete records inside the Agent's per-tool budget.
        const compact = { ...evidence, ...(kind === 'events' ? { sampling: '仅第1页，按有记录的类别轮选最新完整记录；并非纯时间前十或完整事件覆盖。预算不足时可能缺少某些类别，不代表不存在。' } : {}),
          availableItems: result.items.length, items: kind === 'events' ? sampleCompanyEvents(result.items, 10) : result.items.slice(0, 10), budgetLimited: result.items.length > 10 };
        while (JSON.stringify(compact).length > 7400 && compact.items.length > 1) { compact.items.pop(); compact.budgetLimited = true; }
        if (JSON.stringify(compact).length > 7400) throw new Error('个股资料超出输入预算，请通过详情页查看');
        return compact;
      }
      case 'learning': return this.learning.search((input as { query: string }).query, signal);
      case 'watchlist': {
        const codes: string[] = LeekFundConfig.getConfig('leek-fund.stocks', []);
        return { capturedAt, source: '本机自选与行情缓存', total: codes.length, items: codes.slice(0, 100).map(code => quotes.find(quote => quote.code === code) || { code, missingQuote: true }), truncated: codes.length > 100 };
      }
      case 'portfolio': {
        const positions = portfolio.read().filter(item => !item.isSellOut);
        if (positions.length > 100) throw new Error('持仓超过100只，请使用资产页查看完整数据');
        return { capturedAt, source: '本机成本账本与缓存行情', positions, quotes: quotes.filter(quote => positions.some(item => item.code === quote.code)), exposure: calculateExposure(positions, quotes, new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' })) };
      }
      case 'quote': {
        if (!equityCode.test(code!)) throw new Error('股票代码不正确');
        if (/^(sh|sz|bj)\d{6}$/.test(code!)) return marketData.profile(assertMainlandStock(code), signal);
        const quote = quotes.find(item => item.code === code);
        if (!quote) throw new Error('本机尚无该港美股报价，请先加入自选并刷新');
        return { capturedAt, source: '插件行情缓存', quote };
      }
      case 'history': {
        if (!equityCode.test(code!)) throw new Error('股票代码不正确');
        const source = await this.data.history(code!, '3m', signal); throwIfCancelled(signal);
        return agentHistoryEvidence(code!, source);
      }
      case 'news': {
        const news = await this.data.news(signal);
        return { source: '选股宝最近100条中的前30条；缓存可能过期', fetchedAt: news.fetchedAt, stale: !news.available,
          items: news.items.slice(0, 30).map(item => ({ title: String(item.title || '').slice(0, 500), summary: String(item.summary || '').replace(/<[^>]*>/g, '').slice(0, 600), publishedAt: item.created_at, url: item.id ? `https://xuangubao.cn/article/${encodeURIComponent(item.id)}` : undefined })) };
      }
      case 'sectors': {
        const overview = await marketData.sectorRadar(signal);
        throwIfCancelled(signal);
        const radar = overview.data.radar;
        const metrics = new Map((radar?.rows || []).map(row => [row.kind + ':' + row.code, row]));
        const rank = (items: typeof overview.data.industry, limit: number) => {
          const compact = (row: typeof items[number]) => {
            const metric = metrics.get(row.kind + ':' + row.code);
            return { code: row.code, name: row.name.slice(0, 40), percent: row.percent, netInflow: row.netInflow, quoteTime: row.quoteTime,
              breadthPercent: metric?.breadthPercent, positiveDays: metric?.positiveDays, incompleteStreak: metric?.incompleteStreak };
          };
          return { rising: items.filter(item => item.percent !== undefined).sort((a, b) => b.percent! - a.percent!).slice(0, limit).map(compact),
            falling: items.filter(item => item.percent !== undefined).sort((a, b) => a.percent! - b.percent!).slice(0, limit).map(compact),
            inflow: items.filter(item => item.netInflow !== undefined).sort((a, b) => b.netInflow! - a.netInflow!).slice(0, limit).map(compact) };
        };
        for (let limit = 5; limit >= 1; limit--) {
          const result = { fetchedAt: overview.fetchedAt, asOf: overview.asOf, stale: overview.stale,
            error: overview.error?.slice(0, 300), source: `东方财富板块行情；各排名前${limit}，成分可重叠`,
            data: { industry: rank(overview.data.industry, limit), concept: rank(overview.data.concept, limit), partial: overview.data.partial,
              closedDate: radar?.closedDate, storedDates: radar?.savedDates.length || 0 },
            limitations: ['breadthPercent为上涨/(上涨+下跌)，不含平盘。positiveDays仅指截至closedDate的本机收盘记录；缺失不是零。incompleteStreak=true表示天数只是下界。盘中涨幅不能证明收盘持续性。', ...(radar?.notes || []).slice(0, 5).map(note => note.slice(0, 250))] };
          if (JSON.stringify(result).length <= 7400 || limit === 1) return result;
        }
        throw new Error('板块资料超出容量');
      }
      case 'board': return this.board(code!, signal);
      case 'changes': return marketData.changes('all', undefined, 1, signal);
      default: throw new Error('不支持的只读工具');
    }
  }
  private async board(code: string, signal: AbortSignal) {
    assertBoard(code);
    const responses = await Promise.allSettled([marketData.boardQuote(code, signal), marketData.members(code, 1, signal)]);
    throwIfCancelled(signal);
    const errors: string[] = [];
    const quote = responses[0].status === 'fulfilled' && responses[0].value.data.code === code ? responses[0].value : undefined;
    const members = responses[1].status === 'fulfilled' ? responses[1].value : undefined;
    if (!quote) errors.push('板块报价不可用或身份无法核对');
    if (!members) errors.push('成分股第一页不可用');
    const items = (members?.data.items || []).map(row => ({ code: row.code, name: row.name.slice(0, 80), price: row.price,
      percent: row.percent, netInflow: row.netInflow, marketCap: row.marketCap, quoteTime: row.quoteTime }));
    const quoteData = quote && { code: quote.data.code, name: quote.data.name.slice(0, 80), price: quote.data.price, percent: quote.data.percent,
      netInflow: quote.data.netInflow, rising: quote.data.rising, falling: quote.data.falling, quoteTime: quote.data.quoteTime };
    const meta = (value: { fetchedAt: string; asOf?: string; stale: boolean; error?: string }) => ({ fetchedAt: value.fetchedAt, asOf: value.asOf, stale: value.stale, error: value.error?.slice(0, 200) });
    const base = { code, source: '东方财富板块报价与按涨幅排序的成分股第一页', errors,
      quote: quote && { ...meta(quote), data: quoteData },
      limitations: ['成分页按涨幅排序，不是随机样本，不能据此推断全板块上涨宽度、集中度或全部成分表现。',
        '报价中的rising/falling为源提供口径，不含平盘；概念成分可重叠，不累加为全市场总量。',
        '未获取板块指数历史、完整公告及财报，不据此补造技术价位、业务催化或未来收益。'] };
    for (let count = Math.min(items.length, 30); count >= 0; count--) {
      const result = { ...base, constituents: members && { ...meta(members), total: members.data.total, page: members.data.page,
        pageSize: members.data.pageSize, partial: !!members.data.partial, sampled: items.length, returned: count,
        availableTotal: members.data.availableTotal, budgetLimited: count < items.length, items: items.slice(0, count) } };
      if (JSON.stringify(result).length <= 7400) return result;
    }
    throw new Error('板块必要资料超出输入预算');
  }
}
