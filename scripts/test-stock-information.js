const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const Module = require('module');
const ts = require('typescript');
require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
}).outputText, filename);
function load(file, mocks) {
  const filename = path.resolve(__dirname, '..', file), mod = new Module(filename, module);
  mod.filename = filename; mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const original = mod.require.bind(mod);
  mod.require = name => Object.hasOwn(mocks, name) ? mocks[name] : original(name);
  mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, filename);
  return mod.exports;
}
const { StockInformationService, parseStockNews, parseAnnouncements } = require('../src/service/stockInformation.ts');
const { stockInformationUrl } = require('../src/shared/stockInformation.ts');
const { isMainlandStock } = require('../src/shared/stockInformation.ts');
const { loadCompanyInformation, parseCompanyEvents, parseCompanyReports, parseFinancialSummary } = require('../src/service/companyInformation.ts');
const article = (extra = {}) => ({ title: '<em>新闻标题</em>', content: '<p>新闻摘要</p>', date: '2026-12-01 09:00:00', mediaName: '来源', url: 'https://finance.eastmoney.com/a/123.html', ...extra });
const news = rows => ({ result: { cmsArticleWebOld: rows } });
const announcement = (extra = {}) => ({ secCode: '600519', announcementId: '12345', announcementTime: 1796083200000, announcementTitle: '<em>公告标题</em>', ...extra });
const signal = () => new AbortController().signal;
const tick = () => new Promise(resolve => setImmediate(resolve));
const cases = [];
const test = (name, run) => cases.push([name, run]);

test('JSONP is parsed without execution, markup removed, unsafe URLs dropped, duplicates removed', () => {
  const rows = parseStockNews(`jQuery_news(${JSON.stringify(news([article(), article(), article({ url: 'javascript:alert(1)', title: '风险链接' })]))});`);
  assert.equal(rows.length, 2); assert.equal(rows[0].title, '新闻标题'); assert.equal(rows[0].summary, '新闻摘要'); assert.equal(rows[1].url, undefined);
  assert.throws(() => parseStockNews('alert(1)'), /格式/);
  assert.throws(() => parseStockNews({ result: { passportWeb: [] } }), /风控/);
  assert.deepEqual(parseStockNews(news([])), []);
  for (const url of ['javascript:alert(1)', 'https://eastmoney.com.evil.test/a', 'https://x:pw@www.cninfo.com.cn/a']) assert.equal(stockInformationUrl(url), undefined);
});
test('announcements verify stock identity, milliseconds, link and true empty response', () => {
  const result = parseAnnouncements({ totalAnnouncement: 1, announcements: [announcement()] }, '600519');
  assert.equal(result.items[0].publishedAt, new Date(1796083200000).toISOString());
  assert.match(result.items[0].url, /annoId=12345/); assert.equal(result.items[0].title, '公告标题');
  assert.throws(() => parseAnnouncements({ totalAnnouncement: 1, announcements: [announcement({ secCode: '000001' })] }, '600519'), /不符/);
  assert.throws(() => parseAnnouncements({}, '600519'), /格式/);
  assert.deepEqual(parseAnnouncements({ totalAnnouncement: 0, announcements: null }, '600519').items, []);
});
test('cache and coalescing are shared; cancelling one consumer preserves the other', async () => {
  let resolve, calls = 0;
  const service = new StockInformationService(() => { calls++; return new Promise(done => { resolve = done; }); }, 0);
  const controller = new AbortController();
  const first = service.query('sh600519', 'news', 1, controller.signal);
  const rejection = assert.rejects(first, /取消/);
  const second = service.query('sh600519', 'news', 1, signal());
  await tick(); controller.abort(); resolve({ data: news([article()]) }); await rejection;
  const result = await second; assert.equal(calls, 1); assert.equal(result.items.length, 1);
  result.items[0].title = 'mutated';
  assert.equal((await service.query('sh600519', 'news')).items[0].title, '新闻标题');
  assert.equal(calls, 1);
});
test('last consumer cancellation reaches Axios; late replies never populate cache', async () => {
  let resolve, requestSignal;
  const service = new StockInformationService(config => { requestSignal = config.signal; return new Promise(done => { resolve = done; }); }, 0);
  const controller = new AbortController();
  const result = service.query('sh600519', 'news', 1, controller.signal);
  const rejection = assert.rejects(result, /取消/); await tick(); controller.abort(); await rejection;
  assert(requestSignal.aborted); resolve({ data: news([article()]) }); await tick();
  assert.equal(service.cache.size, 0);
});
test('refresh bypasses cache; upstream failure returns explicitly stale data and preserves original time', async () => {
  let broken = false;
  const service = new StockInformationService(async () => { if (broken) throw new Error('offline'); return { data: news([article()]) }; }, 0);
  const first = await service.query('sh600519', 'news'); broken = true;
  const stale = await service.query('sh600519', 'news', 1, signal(), true);
  assert.equal(stale.stale, true); assert.match(stale.warning, /缓存/); assert.equal(stale.fetchedAt, first.fetchedAt);
  await assert.rejects(service.query('sz000001', 'news'), /offline/);
});
test('pagination survives deduplication and passes page parameters to the upstream', async () => {
  let page;
  const service = new StockInformationService(async config => {
    assert(!/[\[\]]/.test(config.paramsSerializer(config.params)), 'JSON query brackets must be encoded for Tomcat');
    page = JSON.parse(config.params.param).param.cmsArticleWebOld.pageIndex;
    return { data: news(Array.from({ length: 20 }, () => article())) };
  }, 0);
  const result = await service.query('sh600519', 'news', 2); assert.equal(page, 2); assert.equal(result.items.length, 1); assert.equal(result.hasMore, true);
  for (const input of [['hk00700', 'news', 1], ['sh600519', 'other', 1], ['sh600519', 'news', 101]]) await assert.rejects(service.query(...input), /仅支持/);
});
test('announcements use real orgId, reuse mapping and report missing mapping as failure', async () => {
  const requests = [];
  const service = new StockInformationService(async config => {
    requests.push(config);
    return { data: config.method === 'POST' ? { totalAnnouncement: 21, announcements: [announcement()] } : { stockList: [{ code: '600519', orgId: '990123' }] } };
  }, 0);
  const result = await service.query('sh600519', 'announcements');
  assert.equal(new URLSearchParams(requests[1].data).get('stock'), '600519,990123'); assert.equal(result.hasMore, true);
  const next = await service.query('sh600519', 'announcements', 2); assert.equal(next.hasMore, false); assert.equal(requests.length, 3);
  await assert.rejects(service.query('sz000001', 'announcements'), /机构编号/);
});
test('research freezes shared news and announcement index with stale status and title-only limitation', async () => {
  const { ResearchData } = load('src/service/researchData.ts', { '../globalState': { default: {} }, './marketData': { marketData: {} },
    './stockInformation': { stockInformation: { query: async (code, kind) => ({ code, kind, fetchedAt: '2026-12-01T01:00:00Z', stale: true, items: [{ id: '12345', title: '公告标题', publishedAt: '2026-11-30', source: '巨潮资讯' }] }) } } });
  const service = new ResearchData();
  const source = await service.information('sh600519', 'announcements', signal());
  assert.equal(source.kind, 'announcement_index'); assert.equal(source.status, 'available'); assert.equal(source.fetchedAt, '2026-12-01T01:00:00Z');
  const rows = JSON.parse(source.content); assert.equal(rows[0].stale, true); assert.match(rows[0].limitation, /未读取正文/);
  const controller = new AbortController(); controller.abort(); await assert.rejects(service.information('sh600519', 'news', controller.signal), /取消/);
});
test('webview cancels pending work on disposal and rejects external link protocol abuse', async () => {
  let receive, dispose, aborted = false; const replies = [], opened = [];
  const { registerStockInformationService } = load('src/webview/leek-center/stock-information-service.ts', {
    vscode: { env: { openExternal: async url => opened.push(url) }, Uri: { parse: url => url } },
    '../../shared/leekConfig': { LeekFundConfig: { getConfig: () => [] } },
    '../../service/stockInformation': { stockInformation: { query: (_, __, ___, taskSignal) => new Promise((_, reject) => taskSignal.addEventListener('abort', () => { aborted = true; reject(new Error('cancelled')); })) } },
  });
  registerStockInformationService({ webview: { onDidReceiveMessage: callback => { receive = callback; return { dispose() {} }; }, postMessage: message => replies.push(message) }, onDidDispose: callback => { dispose = callback; } });
  await receive({ command: 'openStockInformation', data: { url: 'javascript:alert(1)' } }); assert.equal(opened.length, 0);
  await receive({ command: 'openStockInformation', data: { url: 'https://www.cninfo.com.cn/new/disclosure/detail?annoId=123' } }); assert.equal(opened.length, 1);
  const pending = receive({ command: 'getStockInformation', data: { sessionId: 'test1', code: 'sh600519', kind: 'news', page: 1 } });
  dispose(); await pending; assert.equal(aborted, true); assert.equal(replies.length, 0);
});
test('market identity rejects indices, funds and cross-market aliases before any request', async () => {
  let calls = 0;
  const service = new StockInformationService(async () => { calls++; throw new Error('must not fetch'); }, 0);
  for (const code of ['sh000001', 'sz399001', 'sh510300', 'sz159915', 'sh000300', 'sz600519', 'bj600519', 'sh920002']) {
    assert.equal(isMainlandStock(code), false); await assert.rejects(service.query(code, 'news'), /指数、基金/);
    await assert.rejects(service.query(code, 'announcements'), /指数、基金/);
  }
  assert.equal(calls, 0);
  for (const code of ['sh600519', 'sz000001', 'sh688017', 'sz300750', 'bj920002', 'sh900901', 'sz200002']) assert(isMainlandStock(code));
});
test('events preserve signed shares and planned versus completed amounts, rejecting wrong identities', () => {
  const source = { name: '股东增减持', identity: 'SECURITY_CODE', date: 'NOTICE_DATE' };
  const raw = { success: true, code: 0, result: { pages: 1, data: [{ SECURITY_CODE: '600519', SECUCODE: '600519.SH', NOTICE_DATE: '2026-11-30', HOLDER_NAME: '股东', DIRECTION: '减持', CHANGE_NUM_SYMBOL: -2, AFTER_CHANGE_RATE: 0.2 }] } };
  assert.equal(parseCompanyEvents(raw, source, 'sh600519').items[0].fields[0].value, '-2万股');
  raw.result.data[0].CHANGE_NUM_SYMBOL = 2; assert.throws(() => parseCompanyEvents(raw, source, 'sh600519'), /方向/);
  raw.result.data[0].SECURITY_CODE = '000001'; assert.throws(() => parseCompanyEvents(raw, source, 'sh600519'), /身份/);
  const buyback = parseCompanyEvents({ success: true, code: 0, result: { pages: 1, data: [{ DIM_SCODE: '600519', UPDATEDATE: '2026-11-30', REPURCODE: 1, REPURPROGRESS: '004', REPURAMOUNTLOWER: 1000, REPURAMOUNTLIMIT: 2000, REPURAMOUNT: null }] } }, { name: '股票回购', identity: 'DIM_SCODE', date: 'UPDATEDATE' }, 'sh600519').items[0];
  assert.match(buyback.title, /实施中/); assert.equal(buyback.fields.find(field => field.label === '已实施金额').value, '未提供');
});
test('explicit no-record responses differ from upstream failure; partial event sources keep missing-source names', async () => {
  const empty = { success: false, code: 9201, message: '返回数据为空', result: null };
  assert.deepEqual(parseCompanyEvents(empty, { name: '机构调研' }, 'sh600519').items, []);
  assert.throws(() => parseCompanyEvents({ ...empty, code: 500 }, { name: '机构调研' }, 'sh600519'), /异常/);
  const result = await loadCompanyInformation('sh600519', 'events', 1, signal(), async config => {
    if (config.params.reportName === 'RPT_ORG_SURVEYNEW') throw new Error('offline'); return empty;
  });
  assert(result.partial); assert.match(result.warning, /机构调研/); assert.equal(result.items.length, 0);
  assert.equal(result.eventCoverage.find(row => row.category === '机构调研').status, 'unavailable');
  assert.equal(result.eventCoverage.find(row => row.category === '机构调研').loaded, undefined);
  assert.equal(result.eventCoverage.find(row => row.category === '股票回购').status, 'empty');
  assert.equal(result.eventCoverage.find(row => row.category === '股票回购').loaded, 0);
  await assert.rejects(loadCompanyInformation('sh600519', 'events', 1, signal(), async () => { throw new Error('offline'); }), /均不可用/);
});
test('financial summaries retain period, disclosure date, units, cumulative basis and missing values', () => {
  const statement = { type: 'lrb', name: '利润表', fields: ['营业收入', '净利润'] };
  const raw = { result: { status: { code: 0 }, data: { report_count: '8', report_list: { '20260930': { publish_date: '20261031', rCurrency: 'CNY', rType: '合并期末', data: [{ item_title: '营业收入', item_value: '123.45' }, { item_title: '净利润', item_value: null }] } } } } };
  const result = parseFinancialSummary(raw, statement, 1), row = result.items[0];
  assert.equal(row.reportPeriod, '2026-09-30'); assert.equal(row.publishedAt, '2026-10-31'); assert.match(row.summary, /年初.*累计/);
  assert.match(row.dateLabel, /原始披露日未核验/); assert.match(row.summary, /后续更新/);
  assert.equal(row.fields[0].value, '123.45 CNY元'); assert.equal(row.fields[1].value, '未提供'); assert(result.hasMore);
  assert.equal(row.financialStatement, 'lrb'); assert.equal(row.currency, 'CNY'); assert.equal(row.statementBasis, '合并期末');
  raw.result.data.report_list['20260930'].publish_date = ''; assert.equal(parseFinancialSummary(raw, statement, 1).items[0].publishedAt, '');
  raw.result.data.report_list['20260930'].rCurrency = ''; assert.throws(() => parseFinancialSummary(raw, statement, 1), /币种/);
});
test('reports preserve predictions, reject other stock/exchange responses and never assign currentYear to historical EPS', () => {
  const raw = { hits: 1, TotalPage: 1, currentYear: 2026, data: [{ stockCode: '600519', market: 'SHANGHAI', infoCode: 'AP202511301234', publishDate: '2025-11-30', title: '研报', orgSName: '机构', emRatingName: '买入', predictThisYearEps: 1.2 }] };
  const row = parseCompanyReports(raw, 'sh600519', 1).items[0]; assert.match(row.url, /pdf.dfcfw.com/); assert(row.fields.some(field => field.value === '1.2元/股'));
  assert(!row.fields.some(field => field.label.includes('2026'))); assert.match(row.fields[1].label, /年份以原文/);
  raw.data[0].market = 'SHENZHEN'; assert.throws(() => parseCompanyReports(raw, 'sh600519', 1), /交易所/);
  raw.data[0].stockCode = '000001'; assert.throws(() => parseCompanyReports(raw, 'sh600519', 1), /证券/);
});
test('watch event batches only query eligible self-selected stocks, retain per-stock failure and cancel on departure', async () => {
  const service = new StockInformationService(); const calls = [];
  service.query = async code => {
    calls.push(code); if (code === 'sz000001') throw new Error('offline');
    return { code, kind: 'events', page: 1, fetchedAt: '2026-12-01T01:00:00Z', stale: false, items: [{ id: 'same', stockCode: code, title: '事件', publishedAt: '2026-11-30', source: '东财' }] };
  };
  const result = await service.watchEvents(['sh000001', 'sh600519', 'sz000001', 'sh600519', 'sh510300'], 1, signal());
  assert.deepEqual(calls, ['sh600519', 'sz000001']); assert(result.partial); assert.match(result.warning, /sz000001/);
  assert.equal(result.items[0].stockCode, 'sh600519'); assert.equal(result.items[0].id, 'sh600519:same');
  const controller = new AbortController(); controller.abort(); await assert.rejects(service.watchEvents(['sh600519'], 1, controller.signal), /取消/);
});
test('Agent tools reuse shared company data, keep complete records within budget and reject index/fund aliases', async () => {
  const calls = [];
  const { AgentTools, agentToolDefinitions } = load('src/service/agentTools.ts', { './portfolio': { portfolio: {} }, './marketData': { marketData: {} },
    './researchData': { ResearchData: class {}, throwIfCancelled: taskSignal => { if (taskSignal.aborted) throw new Error('cancelled'); } },
    '../shared/leekConfig': { LeekFundConfig: {} }, './agentLearning': { AgentLearning: class {} },
    './stockInformation': { stockInformation: { query: async (code, kind, page, taskSignal) => { calls.push({ code, kind, page, taskSignal });
      return { code, kind, exportId: 'not-for-model-input', fetchedAt: '2026-12-01', stale: true, items: Array.from({ length: 20 }, (_, id) => ({ id, title: '完整标题'.repeat(100), source: '来源' })) }; } } } });
  const tools = new AgentTools({ stockList: [] });
  for (const name of ['stocknews', 'announcements', 'events', 'financials', 'reports', 'lockups']) {
    assert(agentToolDefinitions.some(tool => tool.name === name)); const value = await tools.execute(name, { code: 'sh600519' }, signal());
    assert(value.stale); assert(value.budgetLimited); assert(JSON.stringify(value).length <= 7400); assert.equal(value.items[0].title, '完整标题'.repeat(100));
    assert.equal(value.exportId, undefined);
    await assert.rejects(tools.execute(name, { code: 'sh000001' }, signal()), /指数、基金/);
  }
  assert.deepEqual(calls.map(call => call.kind), ['news', 'announcements', 'events', 'financials', 'reports', 'lockups']);
});
test('research collects news in quick mode and all company sources in standard mode, never in quantitative mode', async () => {
  const calls = [];
  const { ResearchData } = load('src/service/researchData.ts', { '../globalState': { default: {} }, './marketData': { marketData: {} },
    './stockInformation': { stockInformation: { query: async (code, kind) => {
      calls.push(kind); return { fetchedAt: '2026-12-01T01:00:00Z', stale: false, items: [{ id: kind, title: '样本', publishedAt: '2026-11-30', source: '来源' }] };
    } } } });
  const service = new ResearchData();
  service.history = async () => ({ id: 'S2', status: 'available', content: '历史', fetchedAt: '2026-12-01T01:00:00Z' });
  service.company = async () => ({ id: 'S4', status: 'available', content: '企业', fetchedAt: '2026-12-01T01:00:00Z' });
  const stock = { code: 'sh600519', name: '样本' }, quote = { ...stock, price: 100, time: '2026-12-01T01:00:00Z' };
  const sharedNews = { items: [], available: true, fetchedAt: '2026-12-01T01:00:00Z' };
  const quick = await service.collect(stock, quote, '1m', signal(), sharedNews, 'quick');
  assert.deepEqual(calls, ['news']); assert(quick.sources.some(source => source.id === 'S5')); assert(!quick.sources.some(source => source.id === 'S6'));
  const standard = await service.collect(stock, quote, '1m', signal(), sharedNews, 'standard');
  assert.deepEqual(calls, ['news', 'news', 'announcements', 'events', 'financials', 'reports', 'lockups']);
  assert(standard.sources.some(source => source.id === 'S6' && source.kind === 'announcement_index'));
  assert(standard.sources.some(source => source.id === 'S8' && source.kind === 'financial_summary'));
  assert(standard.sources.some(source => source.id === 'S10' && source.kind === 'lockup_schedule' && source.asOf === undefined));
  assert.equal(new Set(standard.sources.map(source => source.id)).size, standard.sources.length);
  await service.collect(stock, quote, '1m', signal(), sharedNews, 'quantitative'); assert.equal(calls.length, 7);
  await service.collect({ code: 'hk00700', name: '港股' }, undefined, '1m', signal(), sharedNews, 'standard'); assert.equal(calls.length, 7);
  await service.collect({ code: 'sh000001', name: '上证指数' }, undefined, '1m', signal(), sharedNews, 'standard'); assert.equal(calls.length, 7);
});
test('announcement evidence packing keeps whole records and never rewrites the frozen snapshot', () => {
  const { packResearchSources } = require('../src/service/researchEvidence.ts');
  const sources = [{ id: 'S6', kind: 'announcement_index', status: 'available', title: '公告索引', fetchedAt: '2026-12-01T01:00:00Z',
    content: JSON.stringify(Array.from({ length: 10 }, (_, id) => ({ id, title: '完整标题'.repeat(40), limitation: '未读取正文' }))) }];
  const original = JSON.stringify(sources), packed = packResearchSources(sources, 1500);
  assert.equal(JSON.stringify(sources), original); assert(packed.text.length <= 1500);
  const records = JSON.parse(packed.sources[0].content); assert(records.length > 0 && records.length < 10); assert.equal(records[0].title, '完整标题'.repeat(40));
});
test('watchlist aggregation retains each stock snapshot time rather than the batch minimum', async () => {
  const service = new StockInformationService();
  service.query = async code => ({ code, kind: 'events', page: 1, stale: false, hasMore: false,
    fetchedAt: code === 'sh600519' ? '2026-12-02T01:00:00Z' : '2026-12-02T01:00:02Z', items: [{ id: 'same', stockCode: code, title: '事件', publishedAt: '2026-12-01', source: '东财' }] });
  const result = await service.watchEvents(['sh600519', 'sz000001'], 1, signal());
  assert.equal(result.fetchedAt, '2026-12-02T01:00:00Z');
  assert.equal(result.items.find(item => item.stockCode === 'sz000001').snapshotFetchedAt, '2026-12-02T01:00:02Z');
});

test('event prompt preserves provenance and gaps within the agent input budget', () => {
  const { stockEventPrompt } = require('../src/shared/stockEventResearch.ts');
  const page = { code: 'sh600519', kind: 'events', fetchedAt: '2026-12-02T01:00:00Z', stale: true, partial: true, warning: '机构调研暂不可用',
    items: [{ id: 'one', title: '回购方案', category: '股票回购', publishedAt: '2026-12-01', source: '东财', url: 'https://data.eastmoney.com/stockdata/600519.html', fields: [{ label: '已实施金额', value: '未提供' }] }] };
  const prompt = stockEventPrompt(page, 'one');
  assert(prompt.startsWith('/explain sh600519 ')); assert.match(prompt, /披露日期：2026-12-01/); assert.match(prompt, /缓存已过期；部分来源缺失/);
  assert.match(prompt, /已实施金额：未提供/); assert.match(prompt, /机构调研暂不可用/); assert.match(prompt, /没有取得正文/);
  assert.throws(() => stockEventPrompt(page, 'missing'), /已更新/);
  assert.throws(() => stockEventPrompt({ ...page, code: 'sh000001' }, 'one'), /有效股票/);
  const long = '长'.repeat(10000), item = page.items[0];
  assert(stockEventPrompt({ ...page, warning: long, items: [{ ...item, title: long, summary: long, url: long, source: long, stockName: long, category: long,
    fields: Array.from({ length: 30 }, () => ({ label: long, value: long })) }] }, 'one').length <= 8000);
});

test('event agent bridge reads the owning snapshot and never sends a model request', async () => {
  let receive, dispose, calls = 0;
  const replies = [], owner = { visible: true, onDidDispose: fn => { dispose = fn; } };
  const snapshot = { code: 'sh600519', kind: 'events', page: 1, fetchedAt: '2026-12-02T01:00:00Z', stale: false,
    items: [{ id: 'one', title: '来自服务的事件', publishedAt: '2026-12-01', source: '东财' }] };
  let query = async () => snapshot;
  const { registerAgentBridge } = load('src/webview/leek-center/agent-service.ts', { vscode: {},
    '../../service/agent': { agent: { state: () => ({ sessions: [] }), subscribe: () => () => {}, send: () => { throw new Error('must not send'); } } },
    '../../service/agentSkillInstall': {}, '../../service/agentSkillArchive': {},
    '../../service/stockInformation': { stockInformation: { query: (...args) => { calls++; return query(...args); } } } });
  registerAgentBridge({ postMessage: m => replies.push(m), onDidReceiveMessage: fn => { receive = fn; return { dispose() {} }; } }, owner);
  const request = { command: 'prepareStockEventAgent', data: { requestId: 'event-one', code: 'sh600519', id: 'one', page: 1, fetchedAt: snapshot.fetchedAt, title: '伪造标题' } };
  await receive(request); assert.deepEqual(replies.map(m => m.command), ['stockEventAgentPrepared', 'navigate']);
  await receive({ command: 'getAgent' }); await receive({ command: 'getAgent' });
  const prompts = replies.filter(m => m.command === 'agentPrompt'); assert.equal(prompts.length, 1);
  assert.match(prompts[0].data, /来自服务的事件/); assert(!prompts[0].data.includes('伪造标题'));
  await receive({ ...request, data: { ...request.data, code: 'sh000001' } }); assert.equal(calls, 1); assert.equal(replies.at(-1).data.success, false);
  await receive({ ...request, data: { ...request.data, fetchedAt: 'old' } }); assert.match(replies.at(-1).data.error, /已更新/);
  query = (_, __, ___, taskSignal) => new Promise((_, reject) => taskSignal.addEventListener('abort', () => reject(new Error('取消'))));
  const pending = receive(request); const before = replies.length; dispose(); await pending; assert.equal(replies.length, before);
});

test('pledge statistics preserve date semantics, percentage points, units, zero and missing values', () => {
  const source = { name: '股权质押', identity: 'SECURITY_CODE', date: 'TRADE_DATE' };
  const row = { SECURITY_CODE: '000001', SECUCODE: '000001.SZ', TRADE_DATE: '2026-11-27 00:00:00', PLEDGE_RATIO: 0.23,
    REPURCHASE_BALANCE: 4493.93, REPURCHASE_UNLIMITED_BALANCE: 4493.93, REPURCHASE_LIMITED_BALANCE: 0, PLEDGE_DEAL_NUM: 12, PLEDGE_MARKET_CAP: null };
  const raw = value => ({ success: true, code: 0, result: { pages: 2, data: [value] } });
  const item = parseCompanyEvents(raw(row), source, 'sz000001').items[0];
  assert.equal(item.publishedAt, '2026-11-27'); assert.equal(item.dateLabel, '统计日期（非披露日）');
  assert.equal(item.fields[0].value, '0.23%'); assert.equal(item.fields[1].value, '4,493.93万股'); assert.equal(item.fields[3].value, '0万股'); assert.equal(item.fields[4].value, '未提供');
  const { stockEventPrompt } = require('../src/shared/stockEventResearch.ts');
  const prompt = stockEventPrompt({ code: 'sz000001', kind: 'events', fetchedAt: '2026-12-02T01:00:00Z', items: [item] }, item.id);
  assert.match(prompt, /统计日期（非披露日）：2026-11-27/); assert.match(prompt, /并非当日新增质押或违约/);
  for (const patch of [{ PLEDGE_RATIO: 101 }, { REPURCHASE_BALANCE: -1 }, { PLEDGE_DEAL_NUM: 1.2 }, { REPURCHASE_UNLIMITED_BALANCE: 100 }, { PLEDGE_RATIO: null, REPURCHASE_BALANCE: null }, { SECUCODE: '000001.SH' }]) {
    assert.throws(() => parseCompanyEvents(raw({ ...row, ...patch }), source, 'sz000001'));
  }
  assert.throws(() => parseCompanyEvents(raw({ ...row, SECURITY_CODE: '920002', SECUCODE: '920002.BJ' }), source, 'bj920002'), /不覆盖/);
});

test('pledge source shares paginated event transport, failures stay visible and Beijing coverage is explicit', async () => {
  const calls = [], empty = { success: false, code: 9201, message: '返回数据为空', result: null };
  const request = async config => {
    calls.push(config.params);
    if (config.params.reportName !== 'RPT_CSDC_LIST') return empty;
    return { success: true, code: 0, result: { pages: 3, data: [{ SECURITY_CODE: '000001', SECUCODE: '000001.SZ', TRADE_DATE: '2026-11-27', PLEDGE_RATIO: 0.23 }] } };
  };
  const result = await loadCompanyInformation('sz000001', 'events', 2, signal(), request);
  assert.equal(calls.length, 5); assert.equal(result.hasMore, true); assert.equal(result.items[0].category, '股权质押');
  const query = calls.find(p => p.reportName === 'RPT_CSDC_LIST'); assert.equal(query.pageNumber, 2); assert.equal(query.filter, '(SECURITY_CODE="000001")');
  const failed = await loadCompanyInformation('sz000001', 'events', 1, signal(), async config => {
    if (config.params.reportName === 'RPT_CSDC_LIST') throw new Error('offline'); return empty;
  });
  assert(failed.partial); assert.match(failed.warning, /股权质押/);
  calls.length = 0;
  const bj = await loadCompanyInformation('bj920002', 'events', 1, signal(), request);
  assert.equal(calls.length, 4); assert(!bj.partial); assert(bj.notes.some(note => /不覆盖北交所/.test(note)));
  assert.equal(bj.eventCoverage.find(row => row.category === '股权质押').status, 'unsupported');
  assert.equal(bj.eventCoverage.find(row => row.category === '股权质押').loaded, undefined);
  const pledge = result.eventCoverage.find(row => row.category === '股权质押');
  assert.deepEqual(pledge, { stockCode: 'sz000001', category: '股权质押', page: 2, status: 'available', loaded: 1, hasMore: true });
  const service = new StockInformationService(); service.query = async () => bj;
  const watch = await service.watchEvents(['bj920002'], 1, signal()); assert(watch.notes.some(note => /不覆盖北交所/.test(note)));
});

test('event sampling preserves populated categories and newest records without changing source order', () => {
  const { sampleCompanyEvents } = require('../src/shared/stockInformation.ts');
  const records = Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, category: '股权质押', publishedAt: `2026-11-${String(30 - i).padStart(2, '0')}` }));
  records.push({ id: 'b', category: '股票回购', publishedAt: '2026-09-01' }, { id: 'f', category: '业绩预告', publishedAt: '2026-08-01' }, { id: 's', category: '机构调研', publishedAt: '2026-07-01' });
  const before = JSON.stringify(records), selected = sampleCompanyEvents(records, 10);
  assert.deepEqual(selected.slice(0, 4).map(item => item.id), ['p0', 'b', 'f', 's']);
  assert.equal(selected.length, 10); assert.equal(new Set(selected.map(item => item.id)).size, 10); assert.equal(JSON.stringify(records), before);
  assert.deepEqual(sampleCompanyEvents(records, 0), []); assert.equal(sampleCompanyEvents(records, 100).length, records.length);
  assert.throws(() => sampleCompanyEvents(records, -1));
});

test('research freezes diverse event evidence and packing retains categories when budget allows', async () => {
  const records = Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, title: '质押原文'.repeat(70), category: '股权质押', publishedAt: '2026-11-27', source: '东财' }));
  records.push({ id: 'b', title: '完整回购方案', category: '股票回购', publishedAt: '2026-01-01', source: '东财' });
  const { ResearchData } = load('src/service/researchData.ts', { '../globalState': { default: {} }, './marketData': { marketData: {} },
    './stockInformation': { stockInformation: { query: async () => ({ items: records, fetchedAt: '2026-12-02T01:00:00Z', stale: true, partial: true, warning: '调研不可用' }) } } });
  const source = await new ResearchData().information('sz000001', 'events', signal());
  assert.equal(JSON.parse(source.content).length, 10); assert(JSON.parse(source.content).some(item => item.id === 'b'));
  assert(source.notes.some(note => /按有记录的类别/.test(note))); assert(source.stale && source.partial);
  const before = JSON.stringify(source), { packResearchSources } = require('../src/service/researchEvidence.ts');
  const pack = packResearchSources([source], 2700); const visible = JSON.parse(pack.sources[0].content);
  assert(visible.length < 10); assert(visible.some(item => item.id === 'b')); assert(visible.some(item => item.id === 'p0')); assert.equal(JSON.stringify(source), before);
});

test('watch coverage preserves independent timestamps and stale state, failed stock counts stay unknown', async () => {
  const service = new StockInformationService();
  service.query = async code => {
    if (code === 'sh600519') throw new Error('offline');
    return { code, kind: 'events', page: 1, items: [], hasMore: false, fetchedAt: code === 'sz000001' ? '2026-12-01T01:00:00Z' : '2026-12-02T01:00:00Z', stale: code === 'sz000001',
      eventCoverage: [{ stockCode: code, category: '股票回购', page: 1, status: 'empty', loaded: 0, hasMore: false }] };
  };
  const result = await service.watchEvents(['sh600519', 'sz000001', 'sz300750'], 1, signal());
  const stale = result.eventCoverage.find(row => row.stockCode === 'sz000001'), fresh = result.eventCoverage.find(row => row.stockCode === 'sz300750');
  assert(stale.stale); assert(!fresh.stale); assert.equal(stale.fetchedAt, '2026-12-01T01:00:00Z'); assert.equal(fresh.fetchedAt, '2026-12-02T01:00:00Z');
  const failed = result.eventCoverage.find(row => row.stockCode === 'sh600519'); assert.equal(failed.status, 'unavailable'); assert.equal(failed.loaded, undefined);
  assert(result.partial && result.stale);
});

test('research freezes per-source coverage even when the sampled list is empty', async () => {
  const { ResearchData } = load('src/service/researchData.ts', { '../globalState': { default: {} }, './marketData': { marketData: {} },
    './stockInformation': { stockInformation: { query: async () => ({ items: [], fetchedAt: '2026-12-02T01:00:00Z', stale: false, partial: true,
      eventCoverage: [{ stockCode: 'sz000001', category: '机构调研', page: 1, status: 'unavailable' }, { stockCode: 'sz000001', category: '股票回购', page: 1, status: 'empty', loaded: 0, hasMore: false }] }) } } });
  const result = await new ResearchData().information('sz000001', 'events', signal());
  assert.equal(result.status, 'missing'); assert(result.partial);
  assert(result.notes.some(note => /机构调研.*获取失败，条数未知/.test(note)));
  assert(result.notes.some(note => /股票回购.*0条（本页无记录）/.test(note)));
});

test('lockups use batch shares rather than circulating shares and retain planned versus actual scope', () => {
  const { parseLockups } = require('../src/service/companyInformation.ts');
  const row = { SECURITY_CODE: '300750', SECUCODE: '300750.SZ', FREE_DATE: '2024-09-24 00:00:00', FREE_SHARES_TYPE: '股权激励限售股份',
    CURRENT_FREE_SHARES: 320.8269, FREE_SHARES: 390146.5544, ABLE_FREE_SHARES: 300, TOTALSHARES_RATIO: 0.000728758571, FREE_RATIO: 0.000822324064, EUTIME: '2024-09-19 19:52:51' };
  const raw = value => ({ success: true, code: 0, result: { pages: 2, data: [value] } });
  const parsed = parseLockups(raw(row), 'sz300750', 1), item = parsed.items[0];
  assert(parsed.hasMore); assert.equal(item.publishedAt, '2024-09-24'); assert.match(item.dateLabel, /非披露日/);
  assert.equal(item.fields[0].value, '320.8269万股'); assert.equal(item.fields[1].value, '300万股'); assert.equal(item.fields[2].value, '0.072876%');
  assert.equal(item.fields[3].value, '2024-09-19'); assert(!JSON.stringify(item).includes('390,146'));
  assert.match(item.summary, /不等于股东已卖出/);
  const missing = parseLockups(raw({ ...row, CURRENT_FREE_SHARES: null, ABLE_FREE_SHARES: 0, TOTALSHARES_RATIO: null }), 'sz300750', 2);
  assert(!missing.hasMore); assert.equal(missing.items[0].fields[0].value, '未提供'); assert.equal(missing.items[0].fields[1].value, '0万股'); assert.equal(missing.items[0].fields[2].value, '未提供');
  for (const patch of [{ SECUCODE: '300750.SH' }, { SECURITY_CODE: '600519' }, { CURRENT_FREE_SHARES: -1 }, { TOTALSHARES_RATIO: 2 }, { CURRENT_FREE_SHARES: null, ABLE_FREE_SHARES: null }, { FREE_DATE: '2026-02-30' }]) assert.throws(() => parseLockups(raw({ ...row, ...patch }), 'sz300750', 1));
  assert.deepEqual(parseLockups({ success: false, code: 9201, message: '返回数据为空', result: null }, 'sz300750', 1).items, []);
  assert.throws(() => parseLockups({ success: false, code: 500, message: 'offline', result: null }, 'sz300750', 1));
  assert.throws(() => parseLockups({ success: true, code: 0, result: { pages: 1, data: [row, row] } }, 'sz300750', 1), /重复/);
});

test('lockup pages share cache, cancellation and explicit stale fallback without becoming announcement queries', async () => {
  let broken = false; const requests = [];
  const service = new StockInformationService(async config => {
    requests.push(config); if (broken) throw new Error('offline');
    return { data: { success: true, code: 0, result: { pages: 2, data: [{ SECURITY_CODE: '300750', SECUCODE: '300750.SZ', FREE_DATE: '2027-01-01', FREE_SHARES_TYPE: '首发限售', CURRENT_FREE_SHARES: 20 }] } } };
  }, 0);
  const first = await service.query('sz300750', 'lockups', 2);
  assert.equal(requests[0].params.reportName, 'RPT_LIFT_STAGE'); assert.equal(requests[0].params.pageNumber, 2); assert.equal(requests[0].params.filter, '(SECURITY_CODE="300750")');
  assert(!first.hasMore); assert(first.notes.some(note => /未来安排/.test(note)));
  await service.query('sz300750', 'lockups', 2); assert.equal(requests.length, 1);
  broken = true; const stale = await service.query('sz300750', 'lockups', 2, signal(), true);
  assert(stale.stale); assert.equal(stale.fetchedAt, first.fetchedAt);
});

test('future lockup range uses Beijing midnight, calendar days and leap dates', () => {
  const { upcomingLockupRange } = require('../src/shared/stockInformation.ts');
  assert.equal(upcomingLockupRange(Date.parse('2026-12-02T15:59:59Z')).from, '2026-12-02');
  assert.equal(upcomingLockupRange(Date.parse('2026-12-02T16:00:00Z')).from, '2026-12-03');
  assert.deepEqual(upcomingLockupRange(Date.parse('2028-02-28T16:00:00Z')), { from: '2028-02-29', to: '2028-05-29' });
});

test('future lockups validate inclusive boundaries and do not silently accept unfiltered upstream rows', () => {
  const { parseLockups } = require('../src/service/companyInformation.ts');
  const range = { from: '2026-12-02', to: '2027-03-02' };
  const row = date => ({ SECURITY_CODE: '300750', SECUCODE: '300750.SZ', FREE_DATE: date, FREE_SHARES_TYPE: '首发限售', CURRENT_FREE_SHARES: 10 });
  const raw = rows => ({ success: true, code: 0, result: { pages: 2, data: rows } });
  const result = parseLockups(raw([row(range.to), row(range.from)]), 'sz300750', 1, range);
  assert.deepEqual(result.items.map(item => item.publishedAt), [range.from, range.to]); assert(result.hasMore);
  for (const date of ['2026-12-01', '2027-03-03']) assert.throws(() => parseLockups(raw([row(date)]), 'sz300750', 1, range), /窗口之外/);
});

test('future scope, pages and Beijing day own independent cache and coalesced requests', async () => {
  const originalNow = Date.now; let now = Date.parse('2026-12-02T15:59:00Z'), broken = false; const requests = [];
  Date.now = () => now;
  try {
    const service = new StockInformationService(async config => {
      requests.push(config.params); if (broken) throw new Error('offline');
      const date = /FREE_DATE>='([^']+)'/.exec(config.params.filter)?.[1] || '2001-01-01';
      return { data: { success: true, code: 0, result: { pages: 3, data: [{ SECURITY_CODE: '300750', SECUCODE: '300750.SZ', FREE_DATE: date, FREE_SHARES_TYPE: '首发限售', CURRENT_FREE_SHARES: 10 }] } } };
    }, 0);
    const [first, shared] = await Promise.all([service.query('sz300750', 'lockups', 1, signal(), false, 'upcoming'), service.query('sz300750', 'lockups', 1, signal(), false, 'upcoming')]);
    assert.deepEqual(first, shared); assert.equal(requests.length, 1); assert.equal(first.lockupScope, 'upcoming');
    assert.deepEqual(first.dateRange, { from: '2026-12-02', to: '2027-03-02' }); assert.equal(requests[0].sortTypes, '1,1');
    assert.match(requests[0].filter, /FREE_DATE>='2026-12-02'/); assert.match(requests[0].filter, /FREE_DATE<='2027-03-02'/);
    const all = await service.query('sz300750', 'lockups'); assert.equal(all.lockupScope, 'all'); assert.equal(all.dateRange, undefined); assert.equal(all.items[0].publishedAt, '2001-01-01');
    await service.query('sz300750', 'lockups', 1, signal(), false, 'upcoming'); assert.equal(requests.length, 2);
    broken = true;
    const stale = await service.query('sz300750', 'lockups', 1, signal(), true, 'upcoming'); assert(stale.stale); assert.equal(stale.fetchedAt, first.fetchedAt); assert.deepEqual(stale.dateRange, first.dateRange);
    now += 120000;
    await assert.rejects(service.query('sz300750', 'lockups', 1, signal(), false, 'upcoming'), /offline/);
    broken = false;
    const next = await service.query('sz300750', 'lockups', 1, signal(), false, 'upcoming'); assert.equal(next.dateRange.from, '2026-12-03'); assert(!next.stale);
    await service.query('sz300750', 'lockups', 2, signal(), false, 'upcoming'); assert.equal(requests.at(-1).pageNumber, 2);
    await assert.rejects(service.query('sz300750', 'news', 1, signal(), false, 'upcoming'), /仅支持限售解禁/);
    await assert.rejects(service.query('sz300750', 'lockups', 1, signal(), false, 'injected'), /日期范围/);
  } finally { Date.now = originalNow; }
});

test('Agent lockup tool passes optional scope, rejects arbitrary parameters and keeps the range in evidence', async () => {
  const calls = [];
  const { AgentTools, agentToolDefinitions } = load('src/service/agentTools.ts', { './portfolio': { portfolio: {} }, './marketData': { marketData: {} },
    './researchData': { ResearchData: class {}, throwIfCancelled: () => {} }, '../shared/leekConfig': { LeekFundConfig: {} }, './agentLearning': { AgentLearning: class {} },
    './stockInformation': { stockInformation: { query: async (...args) => { calls.push(args); return { code: args[0], kind: args[1], lockupScope: args[5] || 'all', dateRange: { from: '2026-12-02', to: '2027-03-02' }, items: [] }; } } } });
  const tools = new AgentTools({ stockList: [] });
  const result = await tools.execute('lockups', { code: 'sz300750', scope: 'upcoming' }, signal());
  assert.equal(calls[0][5], 'upcoming'); assert.equal(result.dateRange.to, '2027-03-02'); assert.equal(result.lockupScope, 'upcoming');
  assert.deepEqual(agentToolDefinitions.find(tool => tool.name === 'lockups').parameters.properties.scope.enum, ['all', 'upcoming']);
  await assert.rejects(tools.execute('lockups', { code: 'sz300750', scope: 'unsafe' }, signal()), /范围/);
  await assert.rejects(tools.execute('lockups', { code: 'sz300750', from: '2000-01-01' }, signal()), /格式/);
  await assert.rejects(tools.execute('reports', { code: 'sz300750', scope: 'upcoming' }, signal()), /格式/);
  assert.equal(calls.length, 1);
});

test('export snapshots are detached, bounded, expire without a timer and never fetch again for export', async () => {
  let calls = 0;
  const service = new StockInformationService(async () => { calls++; return { data: news([article()]) }; }, 0);
  const first = await service.query('sh600519', 'news'); assert.match(first.exportId, /^[a-f0-9]{64}$/);
  first.items[0].title = 'changed by client';
  const frozen = service.getExportSnapshot(first.exportId); assert.equal(frozen.items[0].title, '新闻标题');
  const markdown = require('../src/shared/stockInformationExport.ts').renderStockInformation(frozen, [frozen.items[0].id]);
  assert.match(markdown.text, /\[打开原来源\]\(<https:\/\/finance.eastmoney.com\/a\/123.html>\)/);
  frozen.items.length = 0; assert.equal(service.getExportSnapshot(first.exportId).items.length, 1); assert.equal(calls, 1);
  const cached = await service.query('sh600519', 'news'); assert.equal(cached.exportId, first.exportId); assert.equal(calls, 1);
  let last;
  for (let page = 2; page <= 34; page++) last = await service.query('sh600519', 'news', page);
  assert(service.exports.size <= 32); assert.throws(() => service.getExportSnapshot(first.exportId), /已过期或已释放/);
  assert.equal(service.getExportSnapshot(last.exportId).page, 34);
  const originalNow = Date.now, future = Date.now() + 10 * 60_000 + 1000;
  try { Date.now = () => future; assert.throws(() => service.getExportSnapshot(last.exportId), /已过期/); }
  finally { Date.now = originalNow; }
  assert.throws(() => service.getExportSnapshot('../unsafe'), /无效/);
});

test('Markdown export retains selected records, per-stock times, stale/partial coverage and source limitations', () => {
  const { renderStockInformation } = require('../src/shared/stockInformationExport.ts');
  const snapshot = { code: 'watchlist', kind: 'events', page: 2, fetchedAt: '2026-12-02T01:00:00Z', stale: true, partial: true, hasMore: true, exportId: 'private-export-id',
    warning: '调研不可用', notes: ['计划不是已完成'], eventCoverage: [{ stockCode: 'sz000001', category: '机构调研', page: 1, status: 'unavailable', fetchedAt: '2026-12-02T01:00:02Z', stale: false }],
    items: [{ id: 'a', title: '未选择记录', publishedAt: '2026-12-01', source: '东财' }, { id: 'b', title: '回购计划', stockCode: 'sz000001', stockName: '平安银行', snapshotFetchedAt: '2026-12-02T01:00:02Z', publishedAt: '2026-11-30', source: '东财', fields: [{ label: '已完成金额', value: '未提供' }, { label: '零值', value: '0元' }] }] };
  const before = JSON.stringify(snapshot), result = renderStockInformation(snapshot, ['b'], '2026-12-02T02:00:00Z');
  assert.equal(result.count, 1); assert.match(result.text, /第2批自选股/); assert.match(result.text, /导出 1 \/ 本次已加载 2 条/);
  assert.match(result.text, /过期缓存；部分来源缺失/); assert.match(result.text, /获取失败，条数未知/); assert.match(result.text, /该股采集时间：2026-12-02T01:00:02Z/);
  assert.match(result.text, /已完成金额：未提供/); assert.match(result.text, /零值：0元/); assert(!result.text.includes('未选择记录')); assert(!result.text.includes('private-export-id'));
  assert.equal(JSON.stringify(snapshot), before);
  assert.match(renderStockInformation(snapshot, []).text, /本次所选记录为空/);
  for (const ids of [['missing'], ['a', 'a'], 'a', [42]]) assert.throws(() => renderStockInformation(snapshot, ids));
});

test('Markdown export preserves planned date windows and fences external text without activating arbitrary links', () => {
  const { renderStockInformation } = require('../src/shared/stockInformationExport.ts');
  const result = renderStockInformation({ code: 'sz300750', kind: 'lockups', page: 1, fetchedAt: '2026-12-02T01:00:00Z', stale: false, hasMore: false,
    dateRange: { from: '2026-12-02', to: '2027-03-02' }, items: [{ id: 'a', title: '标题\n# 伪标题', dateLabel: '计划解禁日（非披露日）', publishedAt: '2027-01-01', source: '<script>来源</script>',
      summary: '````\n# 摘要中的标题\n<script>test</script>', url: 'javascript:alert(1)', fields: [{ label: '[伪链接]', value: '[正文](https://evil.example)' }] }] }, ['a']);
  assert.match(result.text, /2026-12-02 至 2027-03-02/); assert.match(result.text, /计划解禁日（非披露日）/);
  assert(result.text.includes('`````text')); assert(!result.text.includes('\n# 伪标题')); assert(!result.text.includes('javascript:'));
  assert(result.text.includes('&lt;script&gt;来源&lt;/script&gt;')); assert(result.text.includes('\\[正文\\]\\(https://evil.example\\)'));
});

function exportBridge(snapshot, dialog, write = async () => {}) {
  let receive, dispose, dialogs = 0; const replies = [];
  const { registerStockInformationService } = load('src/webview/leek-center/stock-information-service.ts', {
    vscode: { env: {}, Uri: {}, window: { showSaveDialog: async () => { dialogs++; return dialog(); } }, workspace: { fs: { writeFile: write } } },
    '../../shared/leekConfig': { LeekFundConfig: {} }, '../../service/stockInformation': { stockInformation: { getExportSnapshot: id => { assert.equal(id, 'snapshot'); if (snapshot instanceof Error) throw snapshot; return snapshot; } } },
  });
  registerStockInformationService({ webview: { postMessage: value => replies.push(value), onDidReceiveMessage: fn => { receive = fn; return { dispose() {} }; } }, onDidDispose: fn => { dispose = fn; } });
  return { receive: (...args) => receive(...args), dispose: () => dispose(), replies, dialogs: () => dialogs };
}
const exportPage = () => ({ code: 'sh600519', kind: 'news', page: 1, fetchedAt: '2026-12-02T01:00:00Z', stale: false, hasMore: false,
  items: [{ id: 'a', title: '冻结的标题', publishedAt: '2026-12-01', source: '东财' }] });
const exportMessage = (recordIds = ['a']) => ({ command: 'exportStockInformation', data: { requestId: 'export-one', exportId: 'snapshot', recordIds, title: '伪造客户端标题' } });

test('export bridge freezes before save dialog and ignores client-supplied content', async () => {
  const page = exportPage(), writes = []; let resolve;
  const h = exportBridge(page, () => new Promise(done => { resolve = done; }), async (uri, bytes) => writes.push({ uri, text: bytes.toString() }));
  const pending = h.receive(exportMessage()); page.items[0].title = '对话框期间更新'; resolve('chosen.md'); await pending;
  assert.equal(writes.length, 1); assert.match(writes[0].text, /冻结的标题/); assert(!writes[0].text.includes('对话框期间更新')); assert(!writes[0].text.includes('伪造客户端标题'));
  assert.equal(h.replies.at(-1).data.count, 1); assert(h.replies.at(-1).data.success);
});

test('cancelled or disposed export dialogs write nothing; expired or mismatched records never open a dialog', async () => {
  const writes = [];
  const cancelled = exportBridge(exportPage(), () => undefined, async (...args) => writes.push(args));
  await cancelled.receive(exportMessage()); assert.equal(writes.length, 0); assert(cancelled.replies[0].data.cancelled);
  const expired = exportBridge(new Error('快照已过期'), () => 'unexpected.md'); await expired.receive(exportMessage());
  assert.equal(expired.dialogs(), 0); assert.equal(expired.replies[0].data.success, false);
  const mismatch = exportBridge(exportPage(), () => 'unexpected.md'); await mismatch.receive(exportMessage(['other'])); assert.equal(mismatch.dialogs(), 0);
  let resolve;
  const closed = exportBridge(exportPage(), () => new Promise(done => { resolve = done; }), async (...args) => writes.push(args));
  const pending = closed.receive(exportMessage()); closed.dispose(); resolve('chosen.md'); await pending; assert.equal(writes.length, 0); assert.equal(closed.replies.length, 0);
});

test('export bridge reports write errors and prevents overlapping save dialogs', async () => {
  const failure = exportBridge(exportPage(), () => 'chosen.md', async () => { throw new Error('write denied'); });
  await failure.receive(exportMessage()); assert.equal(failure.replies[0].data.success, false); assert.match(failure.replies[0].data.error, /write denied/);
  let resolve; const h = exportBridge(exportPage(), () => new Promise(done => { resolve = done; }));
  const pending = h.receive(exportMessage());
  await h.receive({ ...exportMessage(), data: { ...exportMessage().data, requestId: 'second' } });
  assert.equal(h.dialogs(), 1); assert.match(h.replies[0].data.error, /已有资料导出窗口/); resolve(undefined); await pending;
});

test('watch lockups batch eligible stocks, sort upcoming dates, retain failures and independent coverage', async () => {
  const { upcomingLockupRange } = require('../src/shared/stockInformation.ts');
  const range = upcomingLockupRange(), calls = [], service = new StockInformationService();
  service.query = async (code, kind, page, taskSignal, refresh, scope) => {
    calls.push({ code, kind, page, refresh, scope });
    if (code === 'sh600519') throw new Error('offline');
    return { code, kind, page: 1, lockupScope: 'upcoming', dateRange: range, stale: code === 'bj920002', hasMore: code === 'sz300750',
      fetchedAt: code === 'bj920002' ? '2026-12-01T01:00:00Z' : '2026-12-02T01:00:00Z',
      items: code === 'sz000001' ? [] : [{ id: 'same', title: '计划解禁', stockCode: code, publishedAt: code === 'sz300750' ? range.to : range.from, dateLabel: '计划解禁日期（非披露日）', source: '东财' }] };
  };
  const codes = ['sh000001', 'sh600519', 'sz000001', 'sz300750', 'sh688172', 'bj920002', 'sh688017', 'sz000001'];
  const result = await service.watchLockups(codes, 1, signal(), true);
  assert.deepEqual(calls.map(call => call.code), ['sh600519', 'sz000001', 'sz300750', 'sh688172', 'bj920002']);
  assert(calls.every(call => call.kind === 'lockups' && call.page === 1 && call.scope === 'upcoming' && call.refresh));
  assert(result.hasMore && result.partial && result.stale); assert.equal(result.items.at(-1).stockCode, 'sz300750');
  assert.equal(result.items.find(item => item.stockCode === 'bj920002').snapshotFetchedAt, '2026-12-01T01:00:00Z');
  assert.equal(result.eventCoverage.find(item => item.stockCode === 'sz000001').status, 'empty');
  assert.equal(result.eventCoverage.find(item => item.stockCode === 'sh600519').loaded, undefined);
  assert(result.eventCoverage.find(item => item.stockCode === 'sz300750').hasMore);
  assert.equal(new Set(result.items.map(item => item.id)).size, 3);
  const saved = service.getExportSnapshot(result.exportId);
  const markdown = require('../src/shared/stockInformationExport.ts').renderStockInformation(saved, saved.items.map(item => item.id));
  assert.match(markdown.text, /^# 自选股未来解禁资料快照/); assert(markdown.text.includes(range.to)); assert.match(markdown.text, /sh600519.*获取失败/);
  const lastBatch = require('../src/shared/stockInformationExport.ts').renderStockInformation({ ...saved, hasMore: false }, saved.items.map(item => item.id));
  assert.match(lastBatch.text, /当前股票范围无下一批；各股资料后续页请看来源覆盖/); assert.match(lastBatch.text, /sz300750.*还有后续页/);
  calls.length = 0;
  const next = await service.watchLockups(codes, 2, signal()); assert.deepEqual(calls.map(call => call.code), ['sh688017']); assert(!next.hasMore);
});

test('watch calendar rejects mixed windows, preserves all-failure errors and propagates cancellation', async () => {
  const service = new StockInformationService(), { upcomingLockupRange } = require('../src/shared/stockInformation.ts');
  service.query = async code => ({ code, kind: 'lockups', lockupScope: 'upcoming', dateRange: { ...upcomingLockupRange(), from: '2000-01-01' }, items: [], fetchedAt: '2026-12-02T01:00:00Z', stale: false });
  await assert.rejects(service.watchLockups(['sh600519'], 1, signal()), /范围不一致/);
  service.query = async () => { throw new Error('offline'); };
  await assert.rejects(service.watchLockups(['sh600519'], 1, signal()), /均获取失败/);
  let calls = 0;
  service.query = (_, __, ___, taskSignal) => new Promise((_, reject) => { calls++; taskSignal.addEventListener('abort', () => reject(new Error('取消'))); });
  const controller = new AbortController();
  const pending = service.watchLockups(['sh600519', 'sz000001'], 1, controller.signal); controller.abort();
  await assert.rejects(pending, /取消/); assert.equal(calls, 2);
  await assert.rejects(service.watchLockups(['sh600519'], 1, controller.signal), /取消/); assert.equal(calls, 2);
});

test('watch calendar and individual future queries reuse the same service cache', async () => {
  const { upcomingLockupRange } = require('../src/shared/stockInformation.ts'); const range = upcomingLockupRange(); let calls = 0;
  const service = new StockInformationService(async config => {
    calls++; const code = /SECURITY_CODE="(\d+)"/.exec(config.params.filter)[1];
    return { data: { success: true, code: 0, result: { pages: 1, data: [{ SECURITY_CODE: code, SECUCODE: `${code}.SH`, FREE_DATE: range.from, FREE_SHARES_TYPE: '首发限售', CURRENT_FREE_SHARES: 1 }] } } };
  }, 0);
  const first = await service.watchLockups(['sh600519', 'sh688172'], 1, signal()); assert.equal(calls, 2);
  await service.query('sh688172', 'lockups', 1, signal(), false, 'upcoming'); assert.equal(calls, 2);
  const repeat = await service.watchLockups(['sh600519', 'sh688172'], 1, signal()); assert.equal(calls, 2); assert.equal(repeat.exportId, first.exportId);
});

test('calendar bridge uses configured watchlist and batch, rejecting unsupported aggregate kinds', async () => {
  let receive; const calls = [], replies = [];
  const { registerStockInformationService } = load('src/webview/leek-center/stock-information-service.ts', {
    vscode: {}, '../../shared/leekConfig': { LeekFundConfig: { getConfig: () => ['sh688172', 'sh000001'] } },
    '../../service/stockInformation': { stockInformation: { watchLockups: async (...args) => { calls.push(args); return { kind: 'lockups', page: args[1] }; }, watchEvents: () => { throw new Error('wrong source'); } } },
  });
  registerStockInformationService({ webview: { onDidReceiveMessage: fn => { receive = fn; return { dispose() {} }; }, postMessage: value => replies.push(value) }, onDidDispose() {} });
  await receive({ command: 'getStockInformation', data: { sessionId: 'calendar', watchlist: true, kind: 'lockups', page: 2, refresh: true, code: 'client-code-ignored' } });
  assert.deepEqual(calls[0][0], ['sh688172', 'sh000001']); assert.equal(calls[0][1], 2); assert.equal(calls[0][3], true); assert(replies[0].data.success);
  await receive({ command: 'getStockInformation', data: { sessionId: 'invalid', watchlist: true, kind: 'financials', page: 1 } });
  assert.equal(calls.length, 1); assert.equal(replies[1].data.success, false);
});

(async () => {
  for (const [name, run] of cases) { await run(); console.log('PASS', name); }
  console.log(`${cases.length} stock information tests passed`);
})().catch(error => { console.error(error); process.exitCode = 1; });
