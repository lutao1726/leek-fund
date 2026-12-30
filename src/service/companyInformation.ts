import type { AxiosRequestConfig } from 'axios';
import { assertMainlandStock, LockupDateRange, StockInformationItem, StockInformationKind, StockInformationPage } from '../shared/stockInformation';

type Request = (config: AxiosRequestConfig) => Promise<any>;
const PAGE_SIZE = 20;
const clean = (value: unknown, limit = 600) => typeof value === 'string' ? value.replace(/<[^>]*>/g, '').trim().slice(0, limit) : '';
const number = (value: unknown): number | undefined => {
  if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '') return undefined;
  const parsed = Number(value); return Number.isFinite(parsed) ? parsed : undefined;
};
const shown = (value: unknown, unit = '') => { const n = number(value); return n === undefined ? '未提供' : `${n.toLocaleString('zh-CN', { maximumFractionDigits: 6 })}${unit}`; };
const field = (label: string, value: string) => ({ label, value });
function day(value: unknown): string {
  const raw = typeof value === 'string' ? value : '';
  const text = /^\d{8}$/.test(raw) ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6)}` : raw.slice(0, 10);
  const stamp = Date.parse(text);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === text ? text : '';
}
const headers = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://data.eastmoney.com/' };
const paramsSerializer = (params: any) => new URLSearchParams(params).toString();
const unique = (items: StockInformationItem[]) => {
  const ids = new Set<string>();
  return items.filter(item => { if (ids.has(item.id)) throw new Error('上游返回重复记录，结果完整性无法确认'); ids.add(item.id); return true; });
};
const EVENT_SOURCES = [
  { name: '业绩预告', report: 'RPT_PUBLIC_OP_NEWPREDICT', identity: 'SECURITY_CODE', date: 'NOTICE_DATE', sort: 'NOTICE_DATE,SECURITY_CODE,REPORT_DATE,PREDICT_FINANCE_CODE', order: '-1,1,-1,1', filter: '' },
  { name: '股东增减持', report: 'RPT_SHARE_HOLDER_INCREASE', identity: 'SECURITY_CODE', date: 'NOTICE_DATE', sort: 'NOTICE_DATE,SECURITY_CODE,HOLDER_NAME,START_DATE,END_DATE', order: '-1,1,1,1,1', filter: '' },
  { name: '股票回购', report: 'RPTA_WEB_GETHGLIST_NEW', identity: 'DIM_SCODE', date: 'UPDATEDATE', sort: 'UPD,DIM_SCODE,REPURCODE', order: '-1,1,1', filter: '' },
  { name: '机构调研', report: 'RPT_ORG_SURVEYNEW', identity: 'SECURITY_CODE', date: 'NOTICE_DATE', sort: 'NOTICE_DATE,SECURITY_CODE,RECEIVE_START_DATE', order: '-1,1,-1', filter: '(IS_SOURCE="1")(NUMBERNEW="1")' },
  { name: '股权质押', report: 'RPT_CSDC_LIST', identity: 'SECURITY_CODE', date: 'TRADE_DATE', sort: 'TRADE_DATE,SECURITY_CODE', order: '-1,1', filter: '' },
];
type EventSource = typeof EVENT_SOURCES[number];
export function parseCompanyEvents(raw: any, source: EventSource, code: string): { items: StockInformationItem[]; hasMore: boolean } {
  // Positive recognition of this endpoint's explicit no-record response for a narrowed stock query.
  if (raw?.success === false && raw.code === 9201 && raw.message === '返回数据为空' && raw.result === null) return { items: [], hasMore: false };
  if (raw?.success !== true || raw.code !== 0 || !raw.result || !Array.isArray(raw.result.data) || !Number.isInteger(raw.result.pages)) throw new Error(`${source.name}接口返回异常`);
  const items = raw.result.data.map((row: any): StockInformationItem => {
    if (row[source.identity] !== code.slice(2)) throw new Error('事件证券身份不符');
    if (row.SECUCODE && row.SECUCODE.toLowerCase() !== `${code.slice(2)}.${code.slice(0, 2)}`) throw new Error('事件交易所身份不符');
    const publishedAt = day(row[source.date]);
    if (!publishedAt) throw new Error('事件披露日期缺失或异常');
    const base = { publishedAt, source: '东方财富数据中心', category: source.name, stockCode: code, stockName: clean(row.SECURITY_NAME_ABBR || row.SECURITYSHORTNAME, 80),
      url: `https://data.eastmoney.com/stockdata/${code.slice(2)}.html` };
    if (source.name === '股权质押') {
      if (!/^(sh|sz)/.test(code)) throw new Error('股权质押周度统计不覆盖北交所');
      const total = number(row.REPURCHASE_BALANCE), free = number(row.REPURCHASE_UNLIMITED_BALANCE), locked = number(row.REPURCHASE_LIMITED_BALANCE);
      const ratio = number(row.PLEDGE_RATIO), count = number(row.PLEDGE_DEAL_NUM), cap = number(row.PLEDGE_MARKET_CAP);
      if ([total, free, locked, ratio, count, cap].some(value => value !== undefined && value < 0) || (ratio !== undefined && ratio > 100) || (count !== undefined && !Number.isInteger(count))) throw new Error('股权质押统计数值异常');
      if (total === undefined && ratio === undefined) throw new Error('股权质押关键指标缺失');
      if (total !== undefined && free !== undefined && locked !== undefined && Math.abs(free + locked - total) > Math.max(1, total * 0.001)) throw new Error('股权质押分类股数与合计不符');
      return { ...base, source: '东方财富数据中心（中国结算周度统计）', dateLabel: '统计日期（非披露日）', id: `pledge:${publishedAt}`, title: '股权质押 · 周度统计',
        summary: '质押存量统计，并非当日新增质押或违约记录；不据质押比例推断平仓线或确定风险。', fields: [
          field('质押占总股本', shown(row.PLEDGE_RATIO, '%')), field('质押股数', shown(row.REPURCHASE_BALANCE, '万股')),
          field('无限售质押股数', shown(row.REPURCHASE_UNLIMITED_BALANCE, '万股')), field('限售质押股数', shown(row.REPURCHASE_LIMITED_BALANCE, '万股')),
          field('质押市值', shown(row.PLEDGE_MARKET_CAP, '万元')), field('质押笔数', shown(row.PLEDGE_DEAL_NUM, '笔'))] };
    }
    if (source.name === '业绩预告') return { ...base, id: `forecast:${publishedAt}:${row.REPORT_DATE}:${row.PREDICT_FINANCE_CODE}`, reportPeriod: day(row.REPORT_DATE),
      title: `业绩预告 · ${clean(row.PREDICT_FINANCE, 100)} · ${clean(row.PREDICT_TYPE, 60)}`, summary: clean(row.PREDICT_CONTENT, 800), fields: [
        field('预告金额下限', shown(row.PREDICT_AMT_LOWER, '元')), field('预告金额上限', shown(row.PREDICT_AMT_UPPER, '元')),
        field('同比变动下限', shown(row.ADD_AMP_LOWER, '%')), field('同比变动上限', shown(row.ADD_AMP_UPPER, '%'))] };
    if (source.name === '股东增减持') {
      const amount = number(row.CHANGE_NUM_SYMBOL), direction = clean(row.DIRECTION, 30);
      if (amount !== undefined && ['增持', '减持'].includes(direction) && (amount < 0) !== (direction === '减持')) throw new Error('增减持方向与股数不符');
      return { ...base, id: `holder:${publishedAt}:${row.HOLDER_NAME}:${row.START_DATE}:${row.END_DATE}`, title: `${clean(row.HOLDER_NAME, 100)} · ${direction || '变动方向未提供'}`,
        fields: [field('变动股数（带符号）', shown(row.CHANGE_NUM_SYMBOL, '万股')), field('变动占总股本', shown(row.AFTER_CHANGE_RATE, '%')),
          field('变动开始', day(row.START_DATE) || '未提供'), field('变动结束', day(row.END_DATE) || '未提供')] };
    }
    if (source.name === '股票回购') {
      const progress: Record<string, string> = { '001': '董事会预案', '002': '股东大会通过', '003': '股东大会否决', '004': '实施中', '005': '停止实施', '006': '完成实施' };
      return { ...base, id: `buyback:${row.REPURCODE || row.REPURSTARTDATE}:${publishedAt}`, title: `股票回购 · ${progress[row.REPURPROGRESS] || '进度未知（' + clean(String(row.REPURPROGRESS), 20) + '）'}`,
        summary: clean(row.REPUROBJECTIVE), fields: [field('计划金额下限', shown(row.REPURAMOUNTLOWER, '元')), field('计划金额上限', shown(row.REPURAMOUNTLIMIT, '元')),
          field('已实施金额', shown(row.REPURAMOUNT, '元')), field('已实施股数', shown(row.REPURNUM, '股'))] };
    }
    if (String(row.IS_SOURCE) !== '1' || String(row.NUMBERNEW) !== '1') throw new Error('机构调研汇总条件不符');
    return { ...base, id: `survey:${publishedAt}:${row.RECEIVE_START_DATE}`, title: `机构调研 · ${clean(row.RECEIVE_WAY_EXPLAIN, 100) || '接待方式未提供'}`,
      fields: [field('调研日期', day(row.RECEIVE_START_DATE) || '未提供'), field('参与机构家数', shown(row.SUM, '家')), field('地点', clean(row.RECEIVE_PLACE, 150) || '未提供')] };
  });
  return { items: unique(items), hasMore: raw.result.pages > Number(raw.result.pageNum || 1) };
}

export function parseCompanyReports(raw: any, code: string, page: number): { items: StockInformationItem[]; hasMore: boolean } {
  if (!Array.isArray(raw?.data) || !Number.isInteger(raw.TotalPage) || !Number.isFinite(raw.hits)) throw new Error('研报接口返回异常');
  const items = raw.data.map((row: any): StockInformationItem => {
    if (row.stockCode !== code.slice(2)) throw new Error('研报证券身份不符');
    const markets: Record<string, string> = { SHANGHAI: 'sh', SHENZHEN: 'sz', BEIJING: 'bj' };
    if (row.market && markets[row.market] !== code.slice(0, 2)) throw new Error('研报交易所身份不符');
    const id = clean(row.infoCode, 80), publishedAt = day(row.publishDate), title = clean(row.title);
    if (!/^AP\d+$/.test(id) || !publishedAt || !title) throw new Error('研报记录缺少必要字段');
    return { id, title, publishedAt, source: clean(row.orgSName, 100) || '机构未提供', category: clean(row.emRatingName, 80),
      url: `https://pdf.dfcfw.com/pdf/H3_${id}_1.pdf`, fields: [field('研究员', clean(row.researcher, 150) || '未提供'),
        ...['predictThisYearEps', 'predictNextYearEps', 'predictNextTwoYearEps'].map((key, index) => field(`报告所指${['本年', '次年', '后年'][index]}预测EPS（年份以原文为准）`, shown(row[key], '元/股')))] };
  });
  return { items: unique(items), hasMore: page < raw.TotalPage };
}

const STATEMENTS: { type: NonNullable<StockInformationItem['financialStatement']>; name: string; fields: string[] }[] = [
  { type: 'lrb', name: '利润表', fields: ['营业总收入', '营业收入', '净利润', '归属于母公司所有者的净利润'] },
  { type: 'llb', name: '现金流量表', fields: ['经营活动产生的现金流量净额', '投资活动产生的现金流量净额', '筹资活动产生的现金流量净额'] },
  { type: 'fzb', name: '资产负债表', fields: ['资产总计', '负债合计', '所有者权益(或股东权益)合计', '归属于母公司所有者权益合计'] },
];
export function parseFinancialSummary(raw: any, statement: typeof STATEMENTS[number], page: number): { items: StockInformationItem[]; hasMore: boolean } {
  const data = raw?.result?.data;
  if (raw?.result?.status?.code !== 0 || !data || !data.report_list || typeof data.report_list !== 'object' || Array.isArray(data.report_list)) throw new Error(`${statement.name}接口返回异常`);
  const periods = Object.keys(data.report_list).sort().reverse();
  if (periods.length > 4) throw new Error('财报接口返回的报告期数量异常');
  const items = periods.map((period): StockInformationItem => {
    const row = data.report_list[period], reportPeriod = day(period), publishedAt = day(row.publish_date);
    const currency = clean(row.rCurrency, 20), statementBasis = clean(row.rType, 80);
    if (!reportPeriod || !Array.isArray(row.data) || !currency || !statementBasis) throw new Error('财报报告期、币种或合并口径缺失');
    const fields = statement.fields.flatMap(label => {
      const matches = row.data.filter((item: any) => item.item_title === label);
      if (matches.length > 1) throw new Error('财报字段重复');
      const item = matches[0];
      return [field(label, shown(item?.item_value, ` ${clean(row.rCurrency, 20)}元`))];
    });
    if (!row.data.some((item: any) => statement.fields.includes(item.item_title) && number(item.item_value) !== undefined)) throw new Error('财报未返回可识别的摘要指标');
    return { id: `${statement.type}:${reportPeriod}`, title: `${reportPeriod} · ${statement.name}`, reportPeriod, publishedAt, financialStatement: statement.type, currency, statementBasis, dateLabel: '来源披露/更新日（原始披露日未核验）', source: '新浪财经', category: statementBasis, fields,
      summary: `${statement.type === 'fzb' ? '报告期末余额' : '年初至报告期末累计数，非单季度'}；币种 ${clean(row.rCurrency, 20)}；${publishedAt ? '来源日期可能反映后续更新，不能据此确认历史最初披露日' : '披露日期未提供'}。`,
      // Provider responses contain no echoed symbol. Keep this limitation with the evidence.
      url: 'https://money.finance.sina.com.cn/' };
  });
  const count = number(data.report_count);
  return { items, hasMore: count !== undefined ? page * 4 < count : periods.length === 4 };
}

export function parseLockups(raw: any, code: string, page: number, range?: LockupDateRange): { items: StockInformationItem[]; hasMore: boolean } {
  if (raw?.success === false && raw.code === 9201 && raw.message === '返回数据为空' && raw.result === null) return { items: [], hasMore: false };
  if (raw?.success !== true || raw.code !== 0 || !Array.isArray(raw.result?.data) || !Number.isInteger(raw.result.pages) || raw.result.pages < 0) throw new Error('限售解禁接口返回异常');
  const items = raw.result.data.map((row: any): StockInformationItem => {
    if (row.SECURITY_CODE !== code.slice(2) || row.SECUCODE?.toLowerCase() !== `${code.slice(2)}.${code.slice(0, 2)}`) throw new Error('解禁证券或交易所身份不符');
    const date = day(row.FREE_DATE), category = clean(row.FREE_SHARES_TYPE, 150);
    if (!date || !category) throw new Error('解禁日期或类别缺失');
    if (range && (date < range.from || date > range.to)) throw new Error('解禁来源返回了查询窗口之外的记录');
    // FREE_SHARES is total circulating shares, NOT this batch's release amount.
    const planned = number(row.CURRENT_FREE_SHARES), able = number(row.ABLE_FREE_SHARES), ratio = number(row.TOTALSHARES_RATIO);
    if ((planned === undefined && able === undefined) || [planned, able, ratio].some(value => value !== undefined && value < 0) || (ratio !== undefined && ratio > 1)) throw new Error('解禁数量或比例异常');
    return { id: `lockup:${date}:${category}`, title: `限售解禁 · ${category}`, publishedAt: date, dateLabel: '计划解禁日期（非披露日）', category,
      source: '东方财富数据中心', stockCode: code, stockName: clean(row.SECURITY_NAME_ABBR, 80), url: `https://data.eastmoney.com/dxf/q/${code.slice(2)}.html`,
      summary: '解禁安排不等于股东已卖出；日期已过也不能据此确认实际流通或减持。来源未核验公告正文，不能证明历史当时已知。', fields: [
        field('本批计划解禁股数', shown(planned, '万股')), field('来源实际可流通股数', shown(able, '万股')),
        field('占总股本', ratio === undefined ? '未提供' : shown(ratio * 100, '%')), field('来源更新日期（非原始披露日）', day(row.EUTIME) || '未提供')] };
  });
  return { items: unique(items).sort((a, b) => range ? a.publishedAt.localeCompare(b.publishedAt) : b.publishedAt.localeCompare(a.publishedAt)), hasMore: page < raw.result.pages };
}

export async function loadCompanyInformation(code: string, kind: StockInformationKind, page: number, signal: AbortSignal, request: Request, range?: LockupDateRange): Promise<StockInformationPage> {
  assertMainlandStock(code);
  const base: StockInformationPage = { code, kind, page, items: [], hasMore: false, fetchedAt: '', stale: false };
  if (kind === 'lockups') {
    const raw = await request({ url: 'https://datacenter-web.eastmoney.com/api/data/v1/get', headers, paramsSerializer, params: {
      reportName: 'RPT_LIFT_STAGE', columns: 'ALL', filter: `(SECURITY_CODE="${code.slice(2)}")${range ? `(FREE_DATE>='${range.from}')(FREE_DATE<='${range.to}')` : ''}`, sortColumns: 'FREE_DATE,FREE_SHARES_TYPE', sortTypes: range ? '1,1' : '-1,1',
      pageSize: PAGE_SIZE, pageNumber: page, source: 'WEB', client: 'WEB' } });
    Object.assign(base, parseLockups(raw, code, page, range));
    base.lockupScope = range ? 'upcoming' : 'all';
    base.dateRange = range;
    base.notes = [range ? `未来90天窗口：${range.from}至${range.to}（按查询发起时北京时间计算，含当日和截止日）；按计划日期升序，每页最多20条，需结合后续页。来源可能缺少安排，空列表不能证明窗口内没有解禁。` : '按计划解禁日期倒序，每页最多20条；可能混有未来安排，首屏不等于未来90天完整日历。来源可能缺少近期或未来安排，空列表不能证明未来无解禁。',
      '数量单位万股，占总股本为来源小数乘100；本批数量使用CURRENT_FREE_SHARES，不将FREE_SHARES流通股本当成本批解禁量。实际可流通字段可能缺失，缺失不是零。',
      '计划解禁日、来源更新日与原始披露日不同；未核验公告正文，不用于证明历史时点已知。解禁不等于减持或卖出，不推断确定抛压。'];
  } else if (kind === 'reports') {
    if (/^bj(?:4|8)/.test(code)) throw new Error('东财研报按北交所现行920代码索引，请核对现行代码');
    const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    const raw = await request({ url: 'https://reportapi.eastmoney.com/report/list', headers, paramsSerializer, params: {
      industryCode: '*', industry: '*', rating: '*', ratingChange: '*', beginTime: `${Number(today.slice(0, 4)) - 2}${today.slice(4)}`, endTime: today,
      pageNo: page, pageSize: PAGE_SIZE, qType: 0, orgCode: '', code: code.slice(2), fields: '', rcode: '' } });
    Object.assign(base, parseCompanyReports(raw, code, page));
    base.notes = ['最近两年研报列表；评级与EPS为机构观点和预测，不能作为已实现业绩。预测年份以报告正文为准，不用接口当前年份替代历史报告的预测年份，未读取PDF正文。'];
  } else {
    const eventSources = EVENT_SOURCES.filter(source => source.name !== '股权质押' || !code.startsWith('bj'));
    const jobs = kind === 'events' ? eventSources.map(async source => {
      const raw = await request({ url: 'https://datacenter-web.eastmoney.com/api/data/v1/get', headers, paramsSerializer, params: {
        reportName: source.report, columns: 'ALL', filter: `(${source.identity}="${code.slice(2)}")${source.filter}`,
        sortColumns: source.sort, sortTypes: source.order, pageSize: PAGE_SIZE, pageNumber: page, source: 'WEB', client: 'WEB' } });
      const parsed = parseCompanyEvents(raw, source, code);
      return { ...parsed, hasMore: page < (raw.result?.pages || 0) };
    }) : STATEMENTS.map(async statement => {
      const parsed = parseFinancialSummary(await request({ url: 'https://quotes.sina.cn/cn/api/openapi.php/CompanyFinanceService.getFinanceReport2022', headers, paramsSerializer,
        params: { paperCode: code, source: statement.type, type: '0', page, num: 4 } }), statement, page);
      parsed.items.forEach(item => { item.stockCode = code; item.url = `https://money.finance.sina.com.cn/corp/go.php/vFD_FinanceSummary/stockid/${code.slice(2)}.phtml`; });
      return parsed;
    });
    const results = await Promise.allSettled(jobs);
    if (signal.aborted) throw new Error('请求已取消');
    const failed = results.flatMap((result, index) => result.status === 'rejected' ? [kind === 'events' ? eventSources[index].name : STATEMENTS[index].name] : []);
    const successful = results.filter((result): result is PromiseFulfilledResult<{ items: StockInformationItem[]; hasMore: boolean }> => result.status === 'fulfilled');
    if (!successful.length) throw new Error(`${kind === 'events' ? '公司事件' : '财报摘要'}各来源均不可用，请稍后重试`);
    base.items = successful.flatMap(result => result.value.items).sort((a, b) => (kind === 'financials' ? b.reportPeriod || '' : b.publishedAt).localeCompare(kind === 'financials' ? a.reportPeriod || '' : a.publishedAt));
    base.hasMore = successful.some(result => result.value.hasMore);
    base.partial = failed.length > 0;
    if (kind === 'events') {
      base.eventCoverage = results.map((result, index) => ({ stockCode: code, category: eventSources[index].name, page,
        ...(result.status === 'fulfilled' ? { status: result.value.items.length ? 'available' as const : 'empty' as const, loaded: result.value.items.length, hasMore: result.value.hasMore } : { status: 'unavailable' as const }) }));
      if (code.startsWith('bj')) base.eventCoverage.push({ stockCode: code, category: '股权质押', page, status: 'unsupported' });
    }
    if (failed.length) base.warning = `${failed.join('、')}暂不可用；当前仅展示其余来源，不能据此判断没有相关记录。`;
    base.notes = kind === 'events' ? [`每页各取${eventSources.length}类资料最多20条后合并；按来源披露/统计日期排序，并非全市场事件。业绩预告不等于实际业绩，回购计划不等于已实施。`,
      '股权质押为周度存量统计，统计日不是披露日或新增质押日，不用于证明历史当时已知；质押不等于违约。', ...(code.startsWith('bj') ? ['股权质押来源不覆盖北交所，本页仅查询其余四类；不代表该股没有质押。'] : [])] :
      ['每页各取三张表最多4期；金额为供应商原始币种元，未自行重算同比。利润及现金流为年初累计值，资产负债为期末值。', '新浪响应未回显证券代码，按请求标的归档，尚未独立核对公司公告正文；来源日期可能为后续更新日期，未核验历史最初披露日，不用于证明历史时点已知。'];
  }
  if (signal.aborted) throw new Error('请求已取消');
  base.fetchedAt = new Date(Date.now()).toISOString();
  return base;
}
