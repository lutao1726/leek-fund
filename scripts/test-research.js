// Exercise research calculations, durable jobs and model failures without network/API credentials.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const Module = require('module');
const ts = require('typescript');
require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
}).outputText, filename);
function load(file, mocks = {}) {
  const filename = path.resolve(__dirname, '..', file);
  const mod = new Module(filename, module);
  mod.filename = filename; mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const original = mod.require.bind(mod);
  mod.require = name => Object.hasOwn(mocks, name) ? mocks[name] : original(name);
  mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename,
  }).outputText, filename);
  return mod.exports;
}
const { parseResearchBody, calculateExposure, researchMarkdown, validateResearchReferences, canResumeResearch, researchReferenceGuide, researchSourceGap } = require('../src/shared/research.ts');
const { parseDailyHistory } = load('src/service/researchData.ts', { '../globalState': { default: {} }, '../shared/httpClient': { httpGet: async () => ({ data: '' }) } });
const { watchDeadline, watchState, researchWatchMarkdown, watchSource, summarizeWatches } = require('../src/shared/researchWatch.ts');
const { packResearchSources } = require('../src/service/researchEvidence.ts');
const body = { summary: '冻结证据支持观察，后续仍需核实', support: ['[S1] 行情快照'], counter: ['公告尚未获取'], conditions: ['下一交易日核对量价'], invalidation: ['原有趋势无法延续'], limitations: ['缺少财报'] };
const position = (extra = {}) => ({ code: 'sh600519', name: '测试股票', amount: 10, unitPrice: 100, ...extra });
const cases = [];
const test = (name, run) => cases.push([name, run]);
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const tick = () => new Promise(done => setImmediate(done));
async function until(fn) { for (let i = 0; i < 200; i++) { if (fn()) return; await tick(); } throw new Error('test did not settle'); }

function harness(saved) {
  const files = new Map(saved ? [['/storage/research-v1.json', Buffer.from(JSON.stringify(saved))]] : []);
  const config = { aiConfig: { apiKey: 'test-secret', baseUrl: 'https://model.invalid/v1', model: 'test-model' }, aiStockHistoryRange: '3m' };
  let holdings = [position()];
  const stockService = { stockList: [{ info: { code: 'sh600519', name: '测试股票', price: '120', time: '2026-11-06 15:00:00', industry: '消费' } }] };
  let calls = 0;
  const connections = [];
  let generate = async request => ({ choices: [{ message: { content: JSON.stringify(request.messages[1].content.includes('组合指标由程序计算') ? { ...body, support: ['[P1] 组合指标'] } : body) }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 50 }, model: 'test-model' });
  let news = async () => ({ items: [], available: true, fetchedAt: '2026-11-06T07:00:00Z' });
  let collect = async (stock, quote) => ({ ...stock, quote, capturedAt: '2026-11-06T07:00:00Z', limitations: [], sources: [
    { id: 'S1', title: '行情', status: 'available', content: '120', fetchedAt: '2026-11-06T07:00:00Z' },
  ] });
  const vscode = { workspace: { getConfiguration: () => ({ get: (key, fallback) => config[key] ?? fallback }), fs: {
    readFile: async file => { if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'FileNotFound' }); return files.get(file); },
    writeFile: async (file, bytes) => { files.set(file, Buffer.from(bytes)); }, createDirectory: async () => {},
    rename: async (from, to) => { files.set(to, files.get(from)); files.delete(from); },
  } }, Uri: { joinPath: (...parts) => parts.join('/') } };
  class FakeOpenAI { constructor(options) { connections.push(options); this.chat = { completions: { create: (...args) => { calls++; return generate(...args); } } }; } }
  const aiClient = load('src/service/aiClient.ts', { openai: { default: FakeOpenAI } });
  class FakeData { news(...args) { return news(...args); } collect(...args) { return collect(...args); } }
  const { ResearchService } = load('src/service/research.ts', { vscode, openai: { default: FakeOpenAI },
    './aiClient': aiClient,
    './portfolio': { portfolio: { read: () => holdings } }, './researchData': { ResearchData: FakeData, throwIfCancelled: signal => { if (signal.aborted) throw new Error('cancelled'); } } });
  const context = { globalStorageUri: '/storage', subscriptions: [] };
  const service = new ResearchService();
  return { service, files, config, stockService, context, init: () => service.initialize(context, stockService),
    connections, setHoldings: value => { holdings = value; }, setGenerate: value => { generate = value; }, setNews: value => { news = value; }, setCollect: value => { collect = value; }, get calls() { return calls; } };
}

test('structured output accepts JSON fences and rejects incomplete reports', () => {
  assert.deepEqual(parseResearchBody('```json\n' + JSON.stringify(body) + '\n```'), body);
  for (const value of ['模型不可用', '{}', JSON.stringify({ ...body, counter: [] }), JSON.stringify({ ...body, support: [''] }), JSON.stringify({ ...body, invalidation: [123] })]) assert.throws(() => parseResearchBody(value));
});

test('research watch ignores stale quotes, persists matches once, and opens the source report', async () => {
  const realNow = Date.now;
  const base = Date.parse('2026-11-11T02:00:00Z');
  let now = base;
  let quote = { price: 9, time: now };
  const rule = { id: 'watch1', jobId: 'job1', code: 'sh600519', name: '样本', condition: '观察价格',
    mode: 'cross', direction: 'up', threshold: 10, createdAt: base - 60000 };
  let saved = [rule];
  let enabled = true;
  const notifications = [];
  const commands = [];
  const { researchWatch } = load('src/service/researchWatch.ts', {
    vscode: {
      window: { showWarningMessage: async () => '查看原报告' },
      commands: { executeCommand: async (...args) => commands.push(args) },
    },
    '../shared/leekConfig': { LeekFundConfig: { getConfig: () => enabled } },
    './marketData': { marketData: { conditionQuotes: async () => new Map([[rule.code, quote]]) } },
    './research': { research: {} },
    './webhook': { webhook: { notify: async (...args) => notifications.push(args) } },
  });
  try {
    Date.now = () => now;
    researchWatch.initialize({ globalState: { get: () => saved, update: async (_, rows) => { saved = rows; } } });
    await until(() => !researchWatch.request);
    now += 60000;
    quote = { price: 11, time: now - 5 * 60000 };
    await researchWatch.evaluate();
    assert.equal(saved[0].match, undefined);
    quote = { price: 11, time: now };
    enabled = false;
    await researchWatch.evaluate();
    assert.equal(saved[0].match, undefined);
    enabled = true;
    await researchWatch.evaluate();
    assert.equal(saved[0].match, undefined);
    now += 60000;
    quote = { price: 9, time: now };
    await researchWatch.evaluate();
    now += 60000;
    quote = { price: 10, time: now };
    await researchWatch.evaluate();
    await researchWatch.evaluate();
    assert.deepEqual(saved[0].match, { price: 10, time: now, tradeDate: '2026-11-11' });
    assert.equal(notifications.length, 1);
    assert.deepEqual(commands, [['leek-fund.openResearch', 'job1']]);
  } finally {
    Date.now = realNow;
    researchWatch.dispose();
  }
});
test('closing watches replay missed sessions in order, including expiry, and notify once', async () => {
  const day = '2026-11-10';
  const rule = { id: 'closed', jobId: 'job', code: 'sh600519', name: '样本', mode: 'close', direction: 'up', threshold: 10,
    createdAt: Date.parse('2026-11-09T15:01:00+08:00'), expiresAt: Date.parse('2026-11-11T23:59:59+08:00') };
  let saved = [rule, { ...rule, id: 'other', threshold: 15 }];
  const messages = [];
  let calls = 0;
  const { researchWatch } = load('src/service/researchWatch.ts', {
    vscode: { window: { showWarningMessage: async () => {} } },
    '../shared/leekConfig': { LeekFundConfig: { getConfig: () => true } },
    './marketData': { marketData: {
      limitUpDates: async () => ({ data: ['2026-11-12', '2026-11-11', day, '2026-11-09'] }),
      conditionCloses: async () => { calls++; return { data: { '2026-11-09': 18, [day]: 11, '2026-11-11': 8, '2026-11-12': 17 } }; },
    } },
    './research': { research: {} },
    './webhook': { webhook: { notify: async (_, message) => messages.push(message) } },
  });
  const real = Date.now;
  try {
    Date.now = () => Date.parse('2026-11-12T16:00:00+08:00');
    researchWatch.initialize({ globalState: { get: () => saved, update: async (_, rows) => { saved = rows; } } });
    await until(() => !researchWatch.request);
    await researchWatch.evaluate();
    assert.equal(saved[0].match.tradeDate, day);
    assert.equal(saved[1].expiredAt, rule.expiresAt);
    assert.equal(calls, 1);
    assert.equal(messages.length, 1);
    assert.match(messages[0], /历史补查/);
  } finally { Date.now = real; researchWatch.dispose(); }
});

test('currency exposure excludes sold positions and never combines currencies', () => {
  const result = calculateExposure([position(), position({ code: 'sz000001' }), position({ code: 'hk00700' }), position({ code: 'usr_aapl', isSellOut: true })], [
    { code: 'sh600519', name: '一', price: 100, industry: '消费' }, { code: 'sz000001', name: '二', price: 300, industry: '金融' }, { code: 'hk00700', name: '三', price: 500 },
  ], '2026-11-06');
  assert.equal(result.currencies.length, 2);
  assert.equal(result.currencies[0].largestPercent, 75);
  assert.equal(result.currencies[0].topThreePercent, 100);
  assert.equal(result.currencies[1].largestPercent, 100);
  assert.deepEqual(result.unclassified, ['hk00700']);
});
test('one missing quote suppresses concentration for that currency only', () => {
  const result = calculateExposure([position(), position({ code: 'sz000001' }), position({ code: 'hk00700' })], [
    { code: 'sh600519', name: '一', price: '100' }, { code: 'hk00700', name: '二', price: 200 },
  ], '2026-11-06');
  assert.equal(result.currencies[0].complete, false);
  assert.equal(result.currencies[0].largestPercent, undefined);
  assert.deepEqual(result.currencies[0].industries, []);
  assert.equal(result.currencies[1].largestPercent, 100);
  assert.deepEqual(result.missingQuotes, ['sz000001']);
});
test('vendor history parses JSONP, sorts dates and rejects error envelopes', () => {
  const rows = [['2026-11-06', '1', '2', '3', '1', '100'], ['2026-11-05', '1', '1', '2', '1', '80'], ['2026-11-04', '0', '0', '0', '0', '0']];
  const sohu = [['2026-11-06', '10', '9', '-1', '-10%', '8', '11', '100', '1000', '1%']];
  assert.deepEqual(parseDailyHistory('historySearchHandler(' + JSON.stringify([{ status: 0, hq: sohu }]) + ');', ''), [['2026-11-06', '10', '9', '11', '8', '100']]);
  assert.equal(parseDailyHistory({ data: { hk00700: { qfqday: rows } } }, 'hk00700')[0][0], '2026-11-05');
  assert.deepEqual(parseDailyHistory([{ status: 1, hq: rows }], ''), []);
  assert.deepEqual(parseDailyHistory('<html>error</html>', ''), []);
});
test('vendor requests pass the task AbortSignal straight through to Axios', async () => {
  const started = deferred();
  const { ResearchData } = load('src/service/researchData.ts', { '../globalState': { default: {} }, '../shared/httpClient': {
    httpGet: (_, options) => new Promise((resolve, reject) => { started.resolve(options); options.signal.addEventListener('abort', () => reject(new Error('canceled')), { once: true }); }),
  } });
  const controller = new AbortController();
  const request = new ResearchData().history('sh600519', '3m', controller.signal);
  const options = await started.promise; assert.equal(options.timeout, 15000); assert.equal(options.signal, controller.signal); controller.abort();
  await assert.rejects(request, /取消/);
});
test('duplicate stock jobs share one request and history persists without credentials', async () => {
  const h = harness(); await h.init(); const gate = deferred(); h.setNews(() => gate.promise);
  const job = h.service.startStock('sh600519');
  assert.equal(h.service.startStock('sh600519').id, job.id);
  gate.resolve({ items: [], available: true });
  await until(() => job.status === 'completed'); await h.service.flush();
  assert.equal(h.calls, 1); assert.deepEqual(job.report, body);
  assert.equal(h.service.state().jobs[0].request, undefined);
  const stored = h.files.get('/storage/research-v1.json').toString();
  assert(!stored.includes('test-secret')); assert(!stored.includes('apiKey'));
  assert.equal(job.usage[0].input, 100);
  assert(researchMarkdown(job).includes('判断失效条件'));
  assert(researchMarkdown(job).includes('[S1]'));
});
test('leaving the page unsubscribes presentation without stopping the job', async () => {
  const h = harness(); await h.init(); const gate = deferred(); h.setNews(() => gate.promise);
  let updates = 0; const off = h.service.subscribe(() => updates++);
  const job = h.service.startStock('sh600519'); off(); const seen = updates;
  gate.resolve({ items: [], available: true });
  await until(() => job.status === 'completed'); assert.equal(updates, seen); assert.equal(h.calls, 1);
});
test('queued cancellation performs no model call and the next task still runs', async () => {
  const h = harness(); await h.init(); const gate = deferred(); h.setNews(() => gate.promise);
  const first = h.service.startStock('sh600519');
  const second = h.service.startStock('sz000001', '第二只'); h.service.cancel(second.id);
  gate.resolve({ items: [], available: true });
  await until(() => first.status === 'completed');
  assert.equal(second.status, 'cancelled'); assert.equal(h.calls, 1);
});
test('cancellation aborts in-flight models and late results cannot overwrite status', async () => {
  const h = harness(); await h.init(); const started = deferred();
  h.setGenerate((_, options) => new Promise((resolve, reject) => { started.resolve(); options.signal.addEventListener('abort', () => reject(new Error('aborted'))); }));
  const job = h.service.startStock('sh600519'); await started.promise; h.service.cancel(job.id);
  await tick(); assert.equal(job.status, 'cancelled'); assert.equal(job.report, undefined);
});
test('malformed model output fails visibly and retains actual usage', async () => {
  const h = harness(); await h.init(); h.setGenerate(async () => ({ choices: [{ message: { content: '我无法分析' } }], usage: { prompt_tokens: 20, completion_tokens: 3 } }));
  const job = h.service.startStock('sh600519'); await until(() => job.status === 'failed');
  assert.equal(job.usage[0].input, 20); assert(job.error.includes('JSON')); assert.equal(job.report, undefined);
});
test('missing vendor usage is estimated separately from actual usage', async () => {
  const h = harness(); await h.init(); h.setGenerate(async () => ({ choices: [{ message: { content: JSON.stringify(body) } }] }));
  const job = h.service.startStock('sh600519'); await until(() => job.status === 'completed');
  assert.equal(job.usage[0].input, undefined); assert(job.usage[0].estimatedInput > 0);
});
test('portfolio freezes holdings and quotes; one stock failure preserves other reports', async () => {
  const h = harness(); h.setHoldings([position(), position({ code: 'sz000001', name: '第二只' })]); await h.init();
  const gate = deferred(); h.setNews(() => gate.promise);
  h.setCollect(async (stock, quote) => { if (stock.code === 'sz000001') throw new Error('行情缺失'); return { ...stock, quote, limitations: [], sources: [{ id: 'S1', status: 'available', content: '120' }] }; });
  const job = h.service.startPortfolio(); h.stockService.stockList[0].info.price = '999'; h.setHoldings([]);
  gate.resolve({ items: [], available: true }); await until(() => job.status === 'partial');
  assert.equal(job.request.positions.length, 2); assert.equal(job.request.quotes[0].price, '120');
  assert.equal(job.exposure.currencies[0].marketValue, 1200);
  assert(job.stocks[0].report); assert.equal(job.stocks[1].error, '行情缺失'); assert(job.report);
});
test('extension restart marks active jobs interrupted and preserves completed evidence', async () => {
  const h = harness(); await h.init(); const gate = deferred(); h.setNews(() => gate.promise);
  const job = h.service.startStock('sh600519'); await h.service.flush();
  const saved = JSON.parse(h.files.get('/storage/research-v1.json'));
  const restored = harness(saved); await restored.init();
  assert.equal(restored.service.find(job.id).status, 'interrupted'); assert.equal(restored.calls, 0);
  h.service.cancel(job.id); gate.resolve({ items: [], available: true });
});
test('retry creates a new snapshot while keeping original reports immutable', async () => {
  const h = harness(); await h.init(); const first = h.service.startStock('sh600519'); await until(() => first.status === 'completed');
  h.stockService.stockList[0].info.price = '150'; const second = h.service.retry(first.id); await until(() => second.status === 'completed');
  assert.notEqual(first.id, second.id); assert.equal(first.request.quotes[0].price, '120'); assert.equal(second.request.quotes[0].price, '150');
});
test('invalid input, missing AI config, empty portfolios and deleting running jobs are rejected', async () => {
  const h = harness(); await h.init(); assert.throws(() => h.service.startStock('__proto__'));
  h.setHoldings([]); assert.throws(() => h.service.startPortfolio());
  h.config.aiConfig.apiKey = ''; assert.throws(() => h.service.startStock('sh600519'));
  h.config.aiConfig.apiKey = 'test'; const gate = deferred(); h.setNews(() => gate.promise);
  const job = h.service.startStock('sh600519'); assert.throws(() => h.service.remove(job.id));
  h.service.cancel(job.id); h.service.remove(job.id); assert.equal(h.service.find(job.id), undefined); gate.resolve({ items: [] });
});

test('reference checks reject invented, unavailable and empty sources and require support citations', () => {
  const sources = [{ id: 'S1', status: 'available', content: '行情120' }, { id: 'S2', status: 'missing', content: '错误内容' }, { id: 'S3', status: 'available', content: '' }];
  validateResearchReferences(body, sources);
  for (const support of [['无来源结论'], ['[S2] 缺失来源'], ['[S3] 空来源'], ['[S99] 虚构来源']]) {
    assert.throws(() => validateResearchReferences({ ...body, support }, sources));
  }
  assert.throws(() => validateResearchReferences({ ...body, summary: '[S99] 虚构结论' }, sources));
});

test('invalid model citations fail without marking the report checked', async () => {
  const h = harness(); await h.init();
  h.setGenerate(async () => ({ choices: [{ message: { content: JSON.stringify({ ...body, support: ['[S99] 幻觉'] }) } }], usage: { prompt_tokens: 4 } }));
  const job = h.service.startStock('sh600519'); await until(() => job.status === 'failed');
  assert.equal(job.report, undefined); assert.equal(job.validation, undefined); assert.match(job.error, /S99/); assert.equal(job.usage[0].input, 4);
  assert.equal(h.calls, 2); assert.equal(job.usage.length, 2); assert.equal(job.failures.length, 2);
  assert.match(job.error, /支持依据第1条.*自动修复一次后仍未通过/);
});

test('citation punctuation is normalized without inventing or dropping IDs', () => {
  const parsed = parseResearchBody(JSON.stringify({ ...body, support: ['【S1】 行情与［S2］日线 [S1, S2] [S1、S99]'] }));
  assert.deepEqual(parsed.support, ['[S1] 行情与[S2]日线 [S1][S2] [S1][S99]']);
  assert.throws(() => validateResearchReferences(parsed, [{ id: 'S1', status: 'available', content: 'quote' }, { id: 'S2', status: 'available', content: 'history' }]), /S99/);
});

test('only exact gap declarations may name unavailable sources in limitations', () => {
  const missing = { id: 'S3', title: '选股宝快讯', status: 'missing', content: '' };
  const empty = { id: 'S4', title: '企业资料', status: 'available', content: ' ' };
  const sources = [{ id: 'S1', title: '行情', status: 'available', content: '120' }, missing, empty];
  const gaps = [researchSourceGap(missing), researchSourceGap(empty)];
  validateResearchReferences({ ...body, limitations: gaps }, sources);
  for (const section of ['summary', 'support', 'counter', 'conditions', 'invalidation']) {
    assert.throws(() => validateResearchReferences({ ...body, [section]: section === 'summary' ? gaps[0] : [gaps[0]] }, sources), /S3/);
  }
  for (const limitation of ['[S3] 表明经营稳定', '[S3] 缺失，但利润增长已获确认', gaps[0] + '因此没有经营风险。', '[S99] 缺失']) {
    assert.throws(() => validateResearchReferences({ ...body, limitations: [limitation] }, sources));
  }
  const guide = researchReferenceGuide(sources);
  assert(guide.startsWith('本份报告可作为依据的编号：[S1]。')); assert(guide.includes(gaps[0])); assert(guide.includes(gaps[1]));
});

test('reference errors identify all affected sections and the available IDs', () => {
  assert.throws(() => validateResearchReferences({ ...body, support: ['[S1] 正常', '缺少引用'], counter: ['[S99] 错误来源'] }, [
    { id: 'S1', status: 'available', content: 'quote' },
  ]), error => /支持依据第2条未引用/.test(error.message) && /反对依据第1条.*S99/.test(error.message) && /可用编号：\[S1\]/.test(error.message));
});

test('one targeted repair preserves frozen evidence and counts both returned calls', async () => {
  const h = harness(); await h.init();
  const missing = { id: 'S3', title: '快讯', status: 'missing', content: '', fetchedAt: '2026-11-06T07:00:00Z' };
  h.setCollect(async (...args) => ({ ...freshEvidence(...args), sources: [...freshEvidence(...args).sources, missing] }));
  const invalid = { ...body, support: ['行情支持观察'], limitations: ['[S3] 快讯缺失'] };
  const repaired = { ...body, limitations: [researchSourceGap(missing)] };
  const requests = []; let snapshot;
  h.setGenerate(async request => {
    requests.push(request); snapshot ??= JSON.stringify(h.service.history()[0].stocks[0].evidence);
    return { choices: [{ message: { content: JSON.stringify(requests.length === 1 ? invalid : repaired) }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
  });
  const job = h.service.startStock('sh600519'); await until(() => job.status === 'partial' && !h.service.controllers.size); await h.service.flush();
  assert.deepEqual(job.report, repaired); assert.equal(job.validation, 'references_checked'); assert.equal(h.calls, 2);
  assert.equal(job.usage.reduce((sum, usage) => sum + usage.input + usage.output, 0), 30);
  assert.match(job.usage[1].scope, /修复格式与引用/); assert.equal(JSON.stringify(job.stocks[0].evidence), snapshot);
  assert(requests[1].messages[1].content.includes('支持依据第1条')); assert(requests[1].messages[1].content.includes('previousResponse'));
  assert(requests.every(request => request.messages[1].content.length <= 32000));
  assert.equal(job.failures[0].response, JSON.stringify(invalid)); assert.equal(job.failures[0].attempt, 'initial');
  assert.equal(h.service.state().jobs[0].failures, undefined);
  const stored = JSON.parse(h.files.get('/storage/research-v1.json')); assert.deepEqual(stored.jobs[0].failures, job.failures);
  const restored = harness(stored); await restored.init(); assert.deepEqual(restored.service.find(job.id).failures, job.failures);
  assert(!JSON.stringify(stored).includes('test-secret'));
});

test('malformed JSON can be repaired once and a source-gap declaration needs no repair', async () => {
  const h = harness(); await h.init();
  h.setGenerate(async () => ({ choices: [{ message: { content: h.calls === 1 ? '{"summary":' : JSON.stringify(body) } }] }));
  const job = h.service.startStock('sh600519'); await until(() => job.status === 'completed');
  assert.equal(h.calls, 2); assert.match(job.failures[0].error, /JSON/);
  const next = harness(); await next.init(); const missing = { id: 'S3', title: '快讯', status: 'missing', content: '' };
  next.setCollect(async (...args) => ({ ...freshEvidence(...args), sources: [...freshEvidence(...args).sources, missing] }));
  next.setGenerate(async () => ({ choices: [{ message: { content: JSON.stringify({ ...body, limitations: [researchSourceGap(missing)] }) } }] }));
  const gapJob = next.service.startStock('sh600519'); await until(() => gapJob.status === 'partial');
  assert.equal(next.calls, 1); assert.equal(gapJob.failures, undefined); assert(gapJob.report);
});

test('failed responses are bounded and a repair failure never causes a third call', async () => {
  const h = harness(); await h.init();
  h.setHoldings([position(), position({ code: 'sz000001' }), position({ code: 'bj920725' })]);
  h.setGenerate(async () => ({ choices: [{ message: { content: '无效'.repeat(11000) }, finish_reason: 'stop' }] }));
  const job = h.service.startPortfolio(); await until(() => job.status === 'failed' && !h.service.controllers.size);
  assert.equal(h.calls, 6); assert.equal(job.failures.length, 4); assert.equal(job.usage.length, 6);
  assert(job.failures.every(failure => failure.response.length === 16000 && failure.truncated));
  assert.equal(job.failures.at(-1).attempt, 'repair'); assert.equal(job.report, undefined);
});

test('HTTP failures and length truncation do not start format repair', async () => {
  const h = harness(); await h.init(); h.setGenerate(async () => { throw Object.assign(new Error('offline'), { status: 503 }); });
  const failed = h.service.startStock('sh600519'); await until(() => failed.status === 'failed' && !h.service.controllers.size);
  assert.equal(h.calls, 1); assert.equal(failed.failures, undefined);
  h.setGenerate(async () => ({ choices: [{ message: { content: '{"summary":"截断' }, finish_reason: 'length' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
  const truncated = h.service.retry(failed.id); await until(() => truncated.status === 'failed');
  assert.equal(h.calls, 2); assert.equal(truncated.usage.length, 1); assert.equal(truncated.failures.length, 1);
  assert.match(truncated.error, /长度限制/);
});

test('cancellation between validation and repair prevents the extra request', async () => {
  const h = harness(); await h.init();
  h.setGenerate(async () => ({ choices: [{ message: { content: JSON.stringify({ ...body, support: ['无引用'] }) } }] }));
  const off = h.service.subscribe(job => { if (job?.status === 'running' && job.failures?.length) h.service.cancel(job.id); });
  const job = h.service.startStock('sh600519'); await until(() => job.status === 'cancelled' && !h.service.controllers.size); off();
  assert.equal(h.calls, 1); assert.equal(job.report, undefined); assert.match(job.stage, /已取消/);
});

test('an indivisible evidence budget stops repair before another model call', async () => {
  const h = harness(); await h.init();
  h.setCollect(async (...args) => ({ ...freshEvidence(...args), sources: [{ id: 'S1', title: '完整资料', status: 'available', content: '证'.repeat(30000) }] }));
  h.setGenerate(async request => { assert(request.messages[1].content.length <= 32000); return { choices: [{ message: { content: 'invalid'.repeat(2000) } }] }; });
  const job = h.service.startStock('sh600519'); await until(() => job.status === 'failed');
  assert.equal(h.calls, 1); assert.equal(job.usage.length, 1); assert.equal(job.failures.length, 1);
  assert.match(job.error, /自动修复未执行.*必要内容/); assert.equal(job.stocks[0].evidence.sources[0].content.length, 30000);
});

test('queued tasks freeze their model connection and never persist credentials', async () => {
  const h = harness(); await h.init(); const gate = deferred(); h.setNews(() => gate.promise);
  const first = h.service.startStock('sh600519');
  const second = h.service.startStock('sz000001', '第二只');
  h.config.aiConfig.baseUrl = 'https://changed.invalid/v1'; h.config.aiConfig.apiKey = 'changed-secret'; h.config.aiConfig.model = 'changed-model';
  gate.resolve({ items: [], available: true }); await until(() => second.status === 'completed'); await h.service.flush();
  assert.equal(first.model, 'test-model'); assert.equal(second.model, 'test-model');
  assert(h.connections.every(connection => connection.baseURL === 'https://model.invalid/v1' && connection.apiKey === 'test-secret'));
  const stored = h.files.get('/storage/research-v1.json').toString(); assert(!stored.includes('secret')); assert(!stored.includes('apiKey')); assert(!stored.includes('model.invalid'));
  assert.equal(h.service.configs.size, 0);
});

const freshEvidence = (stock, quote) => ({ ...stock, quote, capturedAt: new Date().toISOString(), limitations: [], sources: [
  { id: 'S1', title: '行情', status: 'available', content: '120', fetchedAt: new Date().toISOString() },
] });

test('portfolio reuses fresh validated reports while explicit refresh collects again', async () => {
  const h = harness(); await h.init(); let collected = 0;
  h.setCollect(async (...args) => { collected++; return freshEvidence(...args); });
  const first = h.service.startStock('sh600519', undefined, 'standard', { purpose: 'holding', horizon: 'swing', cost: 100 }); await until(() => first.status === 'completed');
  const inspection = h.service.startPortfolio(); await until(() => inspection.status === 'completed');
  assert.equal(collected, 1); assert.equal(h.calls, 2); assert.equal(inspection.stocks[0].reusedFrom, first.id);
  assert.equal(inspection.stocks[0].generatedAt, first.stocks[0].generatedAt);
  assert(researchMarkdown(inspection).includes('[R1]')); assert(researchMarkdown(inspection).includes('复用报告'));
  h.stockService.stockList[0].info.price = '150';
  const refreshed = h.service.retry(inspection.id); await until(() => refreshed.status === 'completed');
  assert.equal(collected, 2); assert.equal(h.calls, 4); assert.equal(refreshed.stocks[0].reusedFrom, undefined);
  assert.equal(refreshed.request.quotes[0].price, '150'); assert.equal(first.request.quotes[0].price, '120');
});

test('stale evidence and changed connections prevent report reuse', async () => {
  const h = harness(); await h.init(); let collected = 0;
  h.setCollect(async (...args) => { collected++; const evidence = freshEvidence(...args); evidence.capturedAt = new Date(Date.now() - 25 * 3600000).toISOString(); return evidence; });
  const first = h.service.startStock('sh600519', undefined, 'standard', { purpose: 'holding', horizon: 'swing', cost: 100 }); await until(() => first.status === 'completed');
  const inspection = h.service.startPortfolio(); await until(() => inspection.status === 'completed');
  assert.equal(collected, 2); assert.equal(inspection.stocks[0].reusedFrom, undefined);
  h.setCollect(async (...args) => { collected++; return freshEvidence(...args); });
  const fresh = h.service.startStock('sh600519', undefined, 'standard', { purpose: 'holding', horizon: 'swing', cost: 100 }); await until(() => fresh.status === 'completed');
  h.config.aiConfig.model = 'different-model';
  const changed = h.service.startPortfolio(); await until(() => changed.status === 'completed');
  assert.equal(collected, 4); assert.equal(changed.stocks[0].reusedFrom, undefined);
});

test('resume after restart preserves old evidence and successful stocks and survives deleting the parent', async () => {
  const h = harness(); h.setHoldings([position(), position({ code: 'sz000001', name: '第二只' })]); await h.init();
  h.setCollect(async (...args) => freshEvidence(...args));
  let generated = 0;
  h.setGenerate(async request => { generated++; if (generated > 1) throw new Error('offline'); return { choices: [{ message: { content: JSON.stringify(body) } }] }; });
  const first = h.service.startPortfolio(); await until(() => first.status === 'partial' && !h.service.controllers.size); await h.service.flush();
  assert(canResumeResearch(first)); const original = JSON.stringify(first);
  const restored = harness(JSON.parse(h.files.get('/storage/research-v1.json'))); await restored.init();
  restored.setHoldings([]); restored.stockService.stockList[0].info.price = '999';
  restored.setCollect(async () => { throw new Error('resume must not fetch'); }); restored.setNews(async () => { throw new Error('resume must not fetch news'); });
  const resumed = restored.service.resume(first.id);
  assert.equal(restored.service.resume(first.id).id, resumed.id);
  restored.service.remove(first.id);
  await until(() => resumed.status === 'completed');
  assert.equal(restored.calls, 2); assert.equal(resumed.usage.length, 2); assert.equal(resumed.resumedFrom, first.id);
  assert.equal(resumed.request.quotes[0].price, '120'); assert.equal(resumed.request.positions.length, 2);
  assert.deepEqual(resumed.stocks[0], first.stocks[0]); assert.equal(JSON.stringify(first), original);
  assert.equal(canResumeResearch(resumed), false);
});

test('resume rejects changed config, changed evidence and incomplete collection', async () => {
  const h = harness(); await h.init(); h.setGenerate(async () => { throw new Error('offline'); });
  const first = h.service.startStock('sh600519'); await until(() => first.status === 'failed' && !h.service.controllers.size);
  assert(canResumeResearch(first));
  h.config.aiConfig.baseUrl = 'https://changed.invalid'; assert.throws(() => h.service.resume(first.id), /设置已变化/);
  h.config.aiConfig.baseUrl = 'https://model.invalid/v1';
  first.stocks[0].evidence.sources[0].content = 'tampered'; assert.throws(() => h.service.resume(first.id), /证据或结果已变化/);
  h.setCollect(async () => { throw new Error('collection failed'); });
  const second = h.service.retry(first.id); await until(() => second.status === 'failed' && !h.service.controllers.size);
  assert.equal(canResumeResearch(second), false); assert.throws(() => h.service.resume(second.id), /完整证据/);
});

test('v11 continuation upgrades citation rules without fetching or changing frozen settings', async () => {
  const h = harness(); await h.init(); h.setGenerate(async () => { throw new Error('offline'); });
  const first = h.service.startStock('sh600519'); await until(() => first.status === 'failed' && !h.service.controllers.size); await h.service.flush();
  const saved = JSON.parse(h.files.get('/storage/research-v1.json'));
  const legacy = saved.jobs[0];
  const oldConfigId = version => require('crypto').createHash('sha256').update(JSON.stringify(['https://model.invalid/v1', 'test-model', '3m', 'standard', version])).digest('hex');
  legacy.execution.promptVersion = 'research-input-v11'; legacy.execution.configId = oldConfigId(legacy.execution.promptVersion);
  const restored = harness(saved); await restored.init();
  restored.setCollect(async () => { throw new Error('must not refetch'); }); restored.setNews(async () => { throw new Error('must not refetch'); });
  const parent = restored.service.find(first.id); const before = JSON.stringify(parent);
  restored.config.aiConfig.model = 'changed'; assert.throws(() => restored.service.resume(first.id), /设置已变化/);
  restored.config.aiConfig.model = 'test-model';
  const resumed = restored.service.resume(first.id); await until(() => resumed.status === 'completed');
  assert.equal(restored.calls, 1); assert.equal(resumed.execution.promptVersion, 'research-input-v12');
  assert.deepEqual(resumed.request, parent.request); assert.deepEqual(resumed.stocks[0].evidence, parent.stocks[0].evidence);
  assert.equal(JSON.stringify(parent), before);
  parent.execution.promptVersion = 'research-input-v10'; parent.execution.configId = oldConfigId(parent.execution.promptVersion);
  assert.throws(() => restored.service.resume(first.id), /设置已变化/);
});

const watchNow = Date.parse('2026-11-11T10:00:00+08:00');
const watchRule = extra => ({ id: 'watch1', jobId: 'job1', code: 'sh600519', name: '样本', condition: '原始研究条件',
  mode: 'cross', direction: 'up', threshold: 10, createdAt: watchNow - 60000, expiresAt: watchDeadline('2026-11-18'), ...extra });
async function withWatch(initial, run) {
  const realNow = Date.now;
  let now = watchNow, saved = JSON.parse(JSON.stringify(initial)), enabled = true, writes = 0, failWrites = false;
  const notifications = [], prompts = [], inputs = [], picks = [];
  let quotes = async () => new Map([['sh600519', { price: 9, time: now }]]);
  let close = async () => ({ data: { '2026-11-11': 9 }, stale: false });
  let calendar = async () => ({ data: ['2026-11-11', '2026-11-10'], stale: false });
  const requests = { quotes: 0, close: 0, calendar: 0 };
  let sourceJob = { id: 'job1', title: '原个股报告', createdAt: '2026-11-11T01:00:00Z', model: 'test-model', request: {}, stocks: [{ code: 'sh600519', name: '样本', report: body }] };
  const context = { globalState: { get: () => saved, update: async (_, rows) => { writes++; if (failWrites) throw new Error('storage unavailable'); saved = rows; } } };
  const mocks = {
    vscode: { window: { showWarningMessage: async () => undefined,
      showQuickPick: async choices => { const pick = picks.shift(); return choices.find(choice => choice.value === pick); },
      showInputBox: async options => { prompts.push(options); return inputs.shift(); } }, commands: { executeCommand: async () => {} } },
    '../shared/leekConfig': { LeekFundConfig: { getConfig: () => enabled } },
    './research': { research: { find: () => sourceJob } },
    './marketData': { marketData: {
      conditionQuotes: (...args) => { requests.quotes++; return quotes(...args); },
      conditionCloses: (...args) => { requests.close++; return close(...args); },
      limitUpDates: (...args) => { requests.calendar++; return calendar(...args); },
    } },
    './webhook': { webhook: { notify: async (...args) => notifications.push(args) } },
  };
  let service;
  const restart = async () => {
    service?.dispose(); service = load('src/service/researchWatch.ts', mocks).researchWatch;
    service.initialize(context); await until(() => !service.request);
  };
  const h = { get service() { return service; }, get saved() { return saved; }, get writes() { return writes; }, notifications, requests, inputs, picks, prompts, restart,
    setSourceJob: value => { sourceJob = value; }, setNow: value => { now = value; }, setEnabled: value => { enabled = value; }, setQuotes: value => { quotes = value; }, setClose: value => { close = value; }, setCalendar: value => { calendar = value; }, setFailWrites: value => { failWrites = value; } };
  try { Date.now = () => now; await restart(); await run(h); }
  finally { service?.dispose(); Date.now = realNow; }
}

test('watch deadlines validate dates and use Shanghai day boundaries with legacy compatibility', () => {
  assert.equal(watchDeadline('2026-02-30'), undefined); assert.equal(watchDeadline('2026-2-3'), undefined);
  const end = watchDeadline('2026-11-11'); assert.equal(new Date(end).toISOString(), '2026-11-11T15:59:59.999Z');
  assert.equal(watchState(watchRule({ expiresAt: end }), end), 'pending');
  assert.equal(watchState(watchRule({ expiresAt: end }), end + 1), 'expired');
  assert.equal(watchState(watchRule({ expiresAt: undefined }), end + 864000000), 'pending');
  assert.equal(watchState(watchRule({ expiresAt: end, match: { time: end - 1 } }), end + 1), 'matched');
});

test('expiration stops polling even with alerts disabled and never fabricates a match or review', async () => {
  await withWatch([watchRule({ expiresAt: watchNow - 1 })], async h => {
    assert.equal(h.saved[0].expiredAt, watchNow - 1); assert.equal(h.saved[0].lastCheck.outcome, 'expired');
    assert.equal(h.saved[0].match, undefined); assert.equal(h.saved[0].reviews, undefined);
    assert.equal(h.requests.quotes, 0); assert.equal(h.notifications.length, 0);
    const writes = h.writes; h.setEnabled(false); await h.service.evaluate(); assert.equal(h.writes, writes);
    await h.restart(); assert.equal(h.saved[0].checks.length, 1); assert.equal(h.requests.quotes, 0);
  });
});

test('paused and missing data are recorded separately and resuming alerts establishes a new baseline', async () => {
  await withWatch([watchRule({})], async h => {
    assert.equal(h.saved[0].lastCheck.outcome, 'sampled');
    h.setNow(watchNow + 60000); h.setEnabled(false); await h.service.evaluate(); assert.equal(h.saved[0].lastCheck.outcome, 'paused');
    const writes = h.writes; await h.service.evaluate(); assert.equal(h.writes, writes);
    h.setEnabled(true); h.setQuotes(async () => new Map()); await h.service.evaluate(); assert.equal(h.saved[0].lastCheck.outcome, 'unavailable');
    h.setQuotes(async () => new Map([['sh600519', { price: 11, time: watchNow + 60000 }]])); await h.service.evaluate();
    assert.equal(h.saved[0].match, undefined); assert.match(h.saved[0].lastCheck.note, /基线/);
    h.setNow(watchNow + 120000); h.setQuotes(async () => new Map([['sh600519', { price: 9, time: watchNow + 120000 }]])); await h.service.evaluate();
    h.setNow(watchNow + 180000); h.setQuotes(async () => new Map([['sh600519', { price: 11, time: watchNow + 180000 }]])); await h.service.evaluate();
    assert.equal(h.saved[0].lastCheck.outcome, 'matched'); assert.equal(h.notifications.length, 1);
    assert.equal(h.saved[0].reviews, undefined); await h.service.evaluate(); assert.equal(h.notifications.length, 1);
  });
});

test('close checks retry missing prices, persist nonmatches and avoid duplicate requests after restart', async () => {
  await withWatch([watchRule({ mode: 'close' })], async h => {
    assert.equal(h.requests.close, 0); h.setNow(Date.parse('2026-11-11T15:06:00+08:00'));
    h.setClose(async () => ({ data: { '2026-11-11': 11 }, stale: true })); await h.service.evaluate();
    assert.equal(h.saved[0].lastCheck.outcome, 'unavailable'); assert.equal(h.saved[0].match, undefined);
    h.setClose(async () => ({ data: { '2026-11-11': 9 }, stale: false })); await h.service.evaluate();
    assert.equal(h.saved[0].lastCheck.price, 9); assert.equal(h.saved[0].lastCheck.outcome, 'sampled');
    const count = h.requests.close; await h.restart(); assert.equal(h.requests.close, count);
    assert.equal(h.saved[0].checks.filter(check => check.outcome === 'sampled').length, 1);
  });
});

test('manual reviews preserve price state, require reasons and retain bounded history', async () => {
  await withWatch([watchRule({ reviews: Array.from({ length: 20 }, () => ({ at: watchNow - 1, outcome: 'uncertain', note: '旧复盘' })) })], async h => {
    h.picks.push('supported'); h.inputs.push('核对公告原文，主营进展符合原预期');
    await h.service.review('watch1'); assert.equal(h.saved[0].reviews.length, 20); assert.equal(h.saved[0].reviews[0].outcome, 'supported');
    assert.equal(h.saved[0].match, undefined); assert.equal(watchState(h.saved[0], watchNow), 'pending');
    h.picks.push('invalidated'); h.inputs.push(' '); await assert.rejects(h.service.review('watch1'), /复盘依据/);
    assert.equal(h.saved[0].reviews[0].outcome, 'supported');
    await assert.rejects(h.service.review('gone'), /不存在/);
    await h.restart(); assert.equal(h.saved[0].reviews[0].note, '核对公告原文，主营进展符合原预期');
  });
});

test('failed persistence does not silently skip a later close verification', async () => {
  await withWatch([watchRule({ mode: 'close' })], async h => {
    h.setNow(Date.parse('2026-11-11T15:06:00+08:00')); h.setFailWrites(true);
    await assert.rejects(h.service.evaluate(), /storage unavailable/); assert.equal(h.saved[0].lastCheck, undefined);
    h.setFailWrites(false); await h.service.evaluate();
    assert.equal(h.requests.close, 2); assert.equal(h.saved[0].lastCheck.outcome, 'sampled');
  });
});

test('adding watches freezes the source condition and deadline without evicting active old rules', async () => {
  const active = watchRule({ id: 'old-active', condition: '保留原条件' });
  const completed = Array.from({ length: 99 }, (_, index) => watchRule({ id: 'old-' + index, expiresAt: watchNow - 1 }));
  await withWatch([...completed, active], async h => {
    h.picks.push('cross', 'up', 7); h.inputs.push('20');
    await h.service.add({ id: 'job1', code: 'sh600519', section: 'invalidation', index: 0 });
    await until(() => !h.service.request);
    assert.equal(h.saved.length, 100); assert(h.saved.some(rule => rule.id === 'old-active'));
    assert.equal(h.saved[0].condition, body.invalidation[0]); assert.equal(h.saved[0].section, 'invalidation');
    assert.equal(h.saved[0].expiresAt, watchDeadline('2026-11-18'));
    assert.equal(h.saved[0].reviews, undefined);
  });
});

test('watch judgment snapshots survive deleting reports and restarting without copying raw documents', async () => {
  await withWatch([], async h => {
    const original = { id: 'job1', title: '冻结原判断', createdAt: '2026-11-11T01:00:00Z', model: 'original-model',
      request: { plan: { name: '原方案', revision: 2 } }, stocks: [{ code: 'sh600519', name: '样本', generatedAt: '2026-11-11T01:01:00Z', report: JSON.parse(JSON.stringify(body)),
        evidence: { capturedAt: '2026-11-11T01:00:30Z', sources: [{ id: 'S1', title: '原行情', status: 'available', content: 'RAW_DOCUMENT_ONLY', fetchedAt: '2026-11-11T01:00:30Z', url: 'https://example.invalid/quote' }] } }] };
    h.setSourceJob(original); h.picks.push('close', 'up', 7); h.inputs.push('20');
    await h.service.add({ id: 'job1', code: 'sh600519', section: 'conditions', index: 0 });
    await until(() => !h.service.request);
    const id = h.saved[0].id;
    original.stocks[0].report.counter[0] = '后来的判断不能覆盖快照'; original.request.plan.revision = 3;
    h.setSourceJob(undefined); await h.restart();
    assert.deepEqual(h.saved[0].source.report, body); assert.equal(h.saved[0].source.plan.revision, 2);
    assert.equal(h.saved[0].source.sources[0].content, undefined);
    const before = JSON.stringify(h.saved), requests = JSON.stringify(h.requests), writes = h.writes;
    const markdown = h.service.exportMarkdown(id);
    for (const value of ['冻结原判断', 'original-model', '原方案', '第2版', ...body.counter, ...body.invalidation, 'https://example.invalid/quote', '原始资料正文']) assert(markdown.includes(value), value);
    assert(!markdown.includes('RAW_DOCUMENT_ONLY')); assert(!markdown.includes('后来的判断不能覆盖快照'));
    assert.equal(JSON.stringify(h.saved), before); assert.equal(JSON.stringify(h.requests), requests); assert.equal(h.writes, writes);
    assert.throws(() => h.service.exportMarkdown('gone'), /不存在/); assert.throws(() => h.service.exportMarkdown({}), /无效/);
  });
});

test('watch list summaries omit complete archives while preserving counts and the latest manual outcome', () => {
  const report = { summary: '判'.repeat(4000) };
  for (const field of ['support', 'counter', 'conditions', 'invalidation', 'limitations']) report[field] = Array.from({ length: 20 }, () => '证'.repeat(2000));
  const rules = Array.from({ length: 100 }, (_, index) => watchRule({ id: 'w' + index,
    source: { title: '原报告', createdAt: new Date(watchNow).toISOString(), model: 'model', report, sources: [] },
    checks: Array.from({ length: 50 }, (_, n) => ({ at: watchNow - n * 60000, outcome: 'sampled', note: '记录' })),
    reviews: Array.from({ length: 20 }, (_, n) => ({ at: watchNow - n * 60000, outcome: 'uncertain', note: '说明' })) }));
  const summary = summarizeWatches(rules, watchNow), bytes = Buffer.byteLength(JSON.stringify(summary));
  const originalBytes = Buffer.byteLength(JSON.stringify(rules));
  assert(bytes < 100000); assert(bytes < originalBytes / 100);
  assert.equal(summary.items.length, 100); assert.equal(summary.pending, 100); assert.equal(summary.reviewedToday, 100);
  for (const item of summary.items) {
    assert.equal(item.source, undefined); assert.equal(item.checks, undefined); assert.equal(item.reviews, undefined);
    assert.equal(item.hasSource, true); assert.equal(item.hasHistory, true); assert.equal(item.latestReview.outcome, 'uncertain');
  }
  assert.equal(rules[0].source.report.support.length, 20); assert.equal(rules[0].checks.length, 50); assert.equal(rules[0].reviews.length, 20);
  console.log(`MEASURE watch list: ${originalBytes} -> ${bytes} UTF-8 bytes for 100 maximum-length reports`);
});

test('reading a watch archive returns a detached snapshot without network, writes or AI', async () => {
  await withWatch([watchRule({ source: { title: '原报告', report: body, sources: [] }, reviews: [{ at: watchNow, outcome: 'uncertain', note: '原记录' }] })], async h => {
    const requests = JSON.stringify(h.requests), writes = h.writes, before = JSON.stringify(h.saved);
    const detail = h.service.detail('watch1'); detail.source.report.counter[0] = '不能写回'; detail.reviews[0].note = '不能覆盖';
    assert.equal(JSON.stringify(h.saved), before); assert.equal(JSON.stringify(h.requests), requests); assert.equal(h.writes, writes);
    assert.throws(() => h.service.detail('missing'), /不存在/); assert.throws(() => h.service.detail({}), /无效/);
  });
});

test('review archives separate price matches, manual uncertainty and missing historical snapshots', () => {
  const rule = watchRule({ match: { price: 11, time: watchNow, tradeDate: '2026-11-11' },
    lastCheck: { at: watchNow, outcome: 'matched', price: 11 },
    checks: [{ at: watchNow - 60000, outcome: 'unavailable', note: '停牌或数据缺失' }],
    reviews: [{ at: watchNow + 60000, outcome: 'uncertain', note: '缺少公告，尚不能确认逻辑' }] });
  const before = JSON.stringify(rule); const markdown = researchWatchMarkdown(rule, watchNow + 120000);
  for (const value of ['价格规则已命中', '证据不足（人工）', '停牌或数据缺失', '尚不能确认逻辑', '历史规则未保存原判断快照', '不包含原始资料正文', '北京时间']) assert(markdown.includes(value), value);
  assert.equal(JSON.stringify(rule), before); assert(!markdown.includes('逻辑得到支持（人工）'));
  assert.throws(() => watchSource({}, {}), /不存在/);
});

test('review export bridge saves a frozen archive only when a destination is selected and reports failures', async () => {
  let handler, destination = '/export/review.md', fail = false; const writes = [], posts = [];
  const research = { subscribe: () => () => {}, subscribePlans: () => () => {} };
  const { registerResearchService } = load('src/webview/leek-center/research-service.ts', {
    vscode: { window: { showSaveDialog: async () => destination }, workspace: { fs: { writeFile: async (...args) => { if (fail) throw new Error('写入失败'); writes.push(args); } } } },
    '../../service/research': { research }, '../../service/researchWatch': { researchWatch: { subscribe: () => () => {}, exportMarkdown: id => { assert.equal(id, 'watch1'); return '冻结复盘'; } } },
    '../../service/portfolio': { portfolio: {} },
  });
  registerResearchService({ webview: { onDidReceiveMessage: fn => { handler = fn; return { dispose() {} }; }, postMessage: async data => posts.push(data) }, onDidDispose() {} });
  await handler({ command: 'exportResearchWatch', data: { id: 'watch1' } });
  assert.equal(writes[0][0], destination); assert.equal(writes[0][1].toString('utf8'), '冻结复盘');
  destination = undefined; await handler({ command: 'exportResearchWatch', data: { id: 'watch1' } }); assert.equal(writes.length, 1);
  destination = '/export/review.md'; fail = true; await handler({ command: 'exportResearchWatch', data: { id: 'watch1' } });
  assert.equal(posts.at(-1).command, 'researchWatchError'); assert.equal(posts.at(-1).data.error, '写入失败');
});

test('watch detail bridge correlates responses and failures and does not send full archives in list updates', async () => {
  let handler, onWatch, disposed; const posts = []; const full = watchRule({ source: { report: body, sources: [] } });
  const { registerResearchService } = load('src/webview/leek-center/research-service.ts', {
    vscode: {}, '../../service/research': { research: { subscribe: () => () => {}, subscribePlans: () => () => {}, state: () => ({ jobs: [] }) } },
    '../../service/researchWatch': { researchWatch: {
      subscribe: fn => { onWatch = fn; return () => {}; }, snapshot: () => summarizeWatches([full], watchNow),
      detail: id => { if (id !== 'watch1') throw new Error('观察规则已不存在'); return full; },
    } }, '../../service/portfolio': { portfolio: {} },
  });
  registerResearchService({ webview: { onDidReceiveMessage: fn => { handler = fn; return { dispose() {} }; }, postMessage: async data => posts.push(data) }, onDidDispose: fn => { disposed = fn; } });
  onWatch(); assert.equal(posts[0].data[0].source, undefined);
  await handler({ command: 'getResearchWatch', data: { id: 'watch1', requestId: 'first' } });
  assert.deepEqual(posts.at(-1), { command: 'researchWatchDetail', data: { id: 'watch1', requestId: 'first', rule: full } });
  await handler({ command: 'getResearchWatch', data: { id: 'gone', requestId: 'second' } });
  assert.equal(posts.at(-1).data.requestId, 'second'); assert.match(posts.at(-1).data.error, /不存在/);
  await handler({ command: 'getResearchWatch', data: { id: 'watch1', requestId: {} } });
  assert.match(posts.at(-1).data.error, /编号无效/); disposed();
});

test('disposing during a quote request suppresses late watch writes and notifications', async () => {
  await withWatch([watchRule({})], async h => {
    const gate = deferred(); h.setNow(watchNow + 60000); h.setQuotes(() => gate.promise);
    const running = h.service.evaluate(); const writes = h.writes; h.service.dispose();
    gate.resolve(new Map([['sh600519', { price: 11, time: watchNow + 60000 }]])); await running;
    assert.equal(h.writes, writes); assert.equal(h.notifications.length, 0); assert.equal(h.saved[0].match, undefined);
  });
});

test('company evidence retains provenance and partial status without misusing quote time as disclosure time', async () => {
  const { ResearchData } = load('src/service/researchData.ts', { '../globalState': { default: {} }, './marketData': { marketData: {
    profile: async () => ({ data: { code: 'sh600519', company: '测试企业', mainBusiness: '公开主营资料', concepts: ['概念'], errors: ['报价缺失'] },
      fetchedAt: '2026-11-30T07:00:00Z', asOf: '2026-11-30T06:00:00Z', stale: true }),
  } } });
  const source = await new ResearchData().company('sh600519', new AbortController().signal);
  assert.equal(source.status, 'available'); assert.equal(source.kind, 'company_profile'); assert.equal(source.asOf, undefined);
  const data = JSON.parse(source.content); assert.equal(data.partial, true); assert.equal(data.mainBusiness, '公开主营资料');
  assert.match(data.limitation, /不能替代公司公告/); assert.equal(source.fetchedAt, '2026-11-30T07:00:00Z');
});

test('a quote or wrong-company response cannot masquerade as company evidence; cancellation propagates', async () => {
  let data = { code: 'sh600519', concepts: [], quote: { price: 120 } };
  const { ResearchData } = load('src/service/researchData.ts', { '../globalState': { default: {} }, './marketData': { marketData: { profile: async () => ({ data }) } } });
  const service = new ResearchData();
  assert.equal((await service.company('sh600519', new AbortController().signal)).status, 'missing');
  data = { code: 'sz000001', company: '其他企业', concepts: [] };
  assert.equal((await service.company('sh600519', new AbortController().signal)).status, 'missing');
  const controller = new AbortController(); controller.abort(); await assert.rejects(service.company('sh600519', controller.signal), /取消/);
});

test('research freezes company evidence with history and explicitly limits unsupported markets', async () => {
  const { ResearchData } = load('src/service/researchData.ts', { '../globalState': { default: {} }, './marketData': { marketData: {} } });
  const service = new ResearchData(); let companies = 0;
  service.information = async (_, kind) => ({ id: kind === 'news' ? 'S5' : 'S6', status: 'missing', content: '', fetchedAt: new Date().toISOString() });
  service.history = async () => ({ id: 'S2', status: 'available', content: '历史日线', fetchedAt: new Date().toISOString() });
  service.company = async () => { companies++; return { id: 'S4', status: 'available', kind: 'company_profile', content: '企业资料', fetchedAt: new Date().toISOString() }; };
  const news = { items: [], available: true, fetchedAt: new Date().toISOString() };
  const evidence = await service.collect({ code: 'sh600519', name: '样本' }, undefined, '3m', new AbortController().signal, news);
  assert.equal(evidence.sources.find(source => source.id === 'S4').content, '企业资料');
  assert(evidence.limitations.some(text => text.includes('缺少披露日期')));
  const overseas = await service.collect({ code: 'hk00700', name: '港股' }, undefined, '3m', new AbortController().signal, news);
  assert.equal(companies, 1); assert(!overseas.sources.some(source => source.id === 'S4'));
});

const dailyCSV = count => '日期,开盘,收盘,最高,最低,成交量\n' + Array.from({ length: count }, (_, index) =>
  `2026-11-${String(index + 1).padStart(2, '0')},10,${index + 10},40,9,100`).join('\n');
test('portfolio standard research never reuses lightweight quick reports', async () => {
  const h = harness(); await h.init(); h.setCollect(async (...args) => freshEvidence(...args));
  const quick = h.service.startStock('sh600519', undefined, 'quick'); await until(() => quick.status === 'completed');
  const standard = h.service.startPortfolio(); await until(() => standard.status === 'completed');
  assert.equal(standard.stocks[0].reusedFrom, undefined); assert.equal(h.calls, 3);
});
test('quantitative view requires no model config and never calls AI or news', async () => {
  const h = harness(); await h.init(); h.config.aiConfig = undefined;
  h.setNews(async () => { throw new Error('quantitative must not fetch news'); });
  h.setCollect(async stock => ({ ...stock, capturedAt: '2026-11-30T07:00:00Z', limitations: [], sources: [{ id: 'S2', status: 'available', content: dailyCSV(21) }] }));
  const job = h.service.startStock('sh600519', undefined, 'quantitative'); await until(() => job.status === 'completed');
  assert.equal(h.calls, 0); assert.equal(job.report, undefined); assert.equal(job.stocks[0].report, undefined);
  assert.equal(job.stocks[0].quantitative.samples, 21); assert.equal(job.stocks[0].quantitative.close, 30);
  assert.equal(job.stocks[0].quantitative.change20, 200); assert.equal(job.stocks[0].quantitative.average5, 28);
  assert.equal(canResumeResearch(job), false); assert.equal(job.usage.length, 0);
  assert.match(researchMarkdown(job), /量化速览（未调用 AI）/);
  const retry = h.service.retry(job.id); await until(() => retry.status === 'completed'); assert.equal(retry.level, 'quantitative');
});

test('quantitative calculations require N+1 records for interval returns and omit unknown values', () => {
  const { quantitativeSnapshot } = require('../src/shared/research.ts');
  const evidence = { capturedAt: '2026-11-30T07:00:00Z', limitations: [], sources: [{ id: 'S2', status: 'available', content: dailyCSV(5) }] };
  let value = quantitativeSnapshot(evidence); assert.equal(value.change5, undefined); assert.equal(value.average5, 12); assert.equal(value.change20, undefined);
  evidence.sources[0].content += '\n2026-02-30,10,100,100,10,1\n2027-01-01,10,100,100,10,1\n2026-11-06,1,0,2,1,1';
  value = quantitativeSnapshot(evidence); assert.equal(value.samples, 5);
});

test('quick and standard jobs are distinct, use separate input ranges and freeze output budgets', async () => {
  const h = harness(); await h.init(); const gate = deferred(); h.setNews(() => gate.promise); const seen = [];
  h.setGenerate(async request => { seen.push(request); return { choices: [{ message: { content: JSON.stringify(body) } }] }; });
  const quick = h.service.startStock('sh600519', undefined, 'quick');
  const standard = h.service.startStock('sh600519'); assert.notEqual(quick.id, standard.id);
  gate.resolve({ items: [], available: true }); await until(() => standard.status === 'completed');
  assert.equal(quick.range, '1m'); assert.equal(standard.range, '3m');
  assert.equal(seen[0].max_tokens, 1800); assert.match(seen[0].messages[0].content, /快速研判/); assert.equal(seen[1].max_tokens, 4000);
  assert.throws(() => h.service.startStock('sh600519', undefined, 'deep-unknown'), /研究级别/);
});

test('lightweight collection excludes company evidence and quantitative collection excludes news', async () => {
  const { ResearchData } = load('src/service/researchData.ts', { '../globalState': { default: {} }, './marketData': { marketData: {} } });
  const data = new ResearchData(); data.history = async () => ({ id: 'S2', status: 'available', content: dailyCSV(6) });
  data.information = async (_, kind) => { assert.equal(kind, 'news'); return { id: 'S5', status: 'missing', content: '' }; };
  data.company = async () => { throw new Error('lightweight must not collect company'); };
  const news = { items: Array.from({ length: 10 }, (_, id) => ({ id, title: '样本新闻', created_at: 1796020000 })), available: true, fetchedAt: new Date().toISOString() };
  const quick = await data.collect({ code: 'sh600519', name: '样本' }, undefined, '1m', new AbortController().signal, news, 'quick');
  assert.equal(JSON.parse(quick.sources.find(source => source.id === 'S3').content).length, 5); assert(!quick.sources.some(source => source.id === 'S4'));
  const quant = await data.collect({ code: 'sh600519', name: '样本' }, undefined, '3m', new AbortController().signal, news, 'quantitative');
  assert(!quant.sources.some(source => source.id === 'S3')); assert(!quant.sources.some(source => source.id === 'S4'));
});

test('evidence packing selects whole records and fields without mutating frozen originals', () => {
  const sources = [
    { id: 'S1', status: 'available', kind: 'quote', content: '{"price":123.4567}' },
    { id: 'S2', status: 'available', kind: 'price_history', content: '日期,开盘,收盘,最高,最低,成交量\n' + Array.from({ length: 250 }, (_, i) => `2026-11-01,${i},12,13,10,1000000000000000000000`).join('\n') },
    { id: 'S3', status: 'available', kind: 'news_summary', content: JSON.stringify(Array.from({ length: 15 }, (_, i) => ({ title: '新闻' + i, summary: '完整句子含有引号"和表情🌱。'.repeat(40), url: 'https://example.invalid/' + i }))) },
    { id: 'S4', status: 'available', kind: 'company_profile', content: JSON.stringify({ company: '公司', mainBusiness: '完整主营字段', description: '完整简介。'.repeat(3000), concepts: ['主题'] }) },
  ];
  const before = JSON.stringify(sources); const pack = packResearchSources(sources, 4500);
  assert(pack.text.length <= 4500); assert.equal(JSON.stringify(sources), before); assert.equal(JSON.parse(pack.text).version, 'evidence-pack-v1');
  assert.equal(pack.sources[0].content, sources[0].content); assert.equal(JSON.parse(pack.sources[3].content).mainBusiness, '完整主营字段');
  const selectedNews = JSON.parse(pack.sources[2].content); assert(selectedNews.length >= 1);
  assert.deepEqual(selectedNews[0], JSON.parse(sources[2].content)[0]);
  assert(pack.sources[1].content.split('\n').length >= 7); assert(pack.summary.reduced.length > 0);
});

test('essential portfolio evidence and description-only company facts are never silently cut', () => {
  const source = { id: 'R1', status: 'available', content: JSON.stringify({ counter: ['反证'.repeat(2000)], invalidation: ['完整失效条件'], conditions: ['完整观察条件'] }) };
  assert.throws(() => packResearchSources([source], 1000), /必要内容/);
  assert.throws(() => packResearchSources([{ id: 'S4', status: 'available', kind: 'company_profile', content: JSON.stringify({ description: '唯一经营资料'.repeat(2000) }) }], 1000), /必要内容/);
  assert.throws(() => packResearchSources([source, source], 1000), /编号重复/);
});

test('actual model prompts fit the quick budget and persist their selected source scope', async () => {
  const h = harness(); await h.init();
  const evidence = freshEvidence({ code: 'sh600519', name: '样本' });
  evidence.sources.push({ id: 'S2', status: 'available', kind: 'price_history', content: '日期,开盘,收盘,最高,最低,成交量\n' + Array.from({ length: 250 }, () => '2026-11-30,123456,123456,123456,123456,1234567890').join('\n') });
  const before = JSON.stringify(evidence);
  h.setCollect(async () => JSON.parse(before));
  let input;
  h.setGenerate(async request => { input = request.messages[1].content; return { choices: [{ message: { content: JSON.stringify(body) } }] }; });
  const job = h.service.startStock('sh600519', undefined, 'quick'); await until(() => job.status === 'completed');
  assert(input.length <= 12000); assert.equal(JSON.stringify(job.stocks[0].evidence), before);
  assert.equal(job.usage[0].evidence.packedCharacters, input.length); assert(job.usage[0].evidence.reduced.some(source => source.sourceId === 'S2'));
  assert.match(researchMarkdown(job), /模型输入范围/);
});

test('oversized portfolio essentials stop before another paid call and retain all per-stock results', async () => {
  const h = harness(); h.setHoldings([position(), position({ code: 'sz000001' }), position({ code: 'sz000002' })]); await h.init();
  const large = { ...body, counter: Array(10).fill('需完整核对的反证。'.repeat(150)), conditions: Array(10).fill('需完整核对的条件。'.repeat(150)), invalidation: Array(10).fill('需完整核对的失效。'.repeat(150)) };
  h.setGenerate(async () => ({ choices: [{ message: { content: JSON.stringify(large) } }] }));
  const job = h.service.startPortfolio(); await until(() => job.status === 'partial' && !h.service.controllers.size);
  assert.equal(h.calls, 3); assert(job.stocks.every(stock => stock.report)); assert.equal(job.report, undefined);
  assert.match(job.error, /必要内容/); assert.equal(job.stocks[0].report.invalidation.length, 10);
});

function historyHarness(native) {
  return load('src/service/researchData.ts', { '../globalState': { default: {} }, './marketData': { marketData: {}, fetchMarketJSON: native },
    '../shared/httpClient': { httpGet: async () => { throw new Error('proxy request failed'); } } }).ResearchData;
}
test('history retries a proxy-sensitive failure through the shared transport with original provenance', async () => {
  const calls = [];
  const ResearchData = historyHarness(async url => { calls.push(url); return [{ status: 0, hq: [['2026-11-30', '10', '12', '2', '20%', '9', '13', '100']] }]; });
  const service = new ResearchData();
  const source = await service.history('sh600519', '3m', new AbortController().signal);
  const copy = await service.history('sh600519', '3m', new AbortController().signal);
  assert.notEqual(source, copy);
  assert.equal(copy.fetchedAt, source.fetchedAt);
  assert.equal(source.status, 'available'); assert.match(source.title, /搜狐/); assert.match(source.url, /sohu/);
  assert.equal(calls.length, 1); assert.match(source.content, /2026-11-30,10,12,13,9,100/);
});
test('history switches provider without mixing adjustment bases and rejects error envelopes', async () => {
  const calls = [];
  const ResearchData = historyHarness(async url => {
    calls.push(url);
    return url.includes('sohu') ? [{ status: 1, hq: [] }] : { code: 0, data: { sh600519: { qfqday: [['2026-11-30', '10', '12', '13', '9', '100']] } } };
  });
  const source = await new ResearchData().history('sh600519', '3m', new AbortController().signal);
  assert.equal(source.status, 'available'); assert.match(source.title, /前复权.*备用/); assert.match(source.url, /gtimg/); assert.equal(calls.length, 2);
  assert.deepEqual(parseDailyHistory({ code: 1, data: { sh600519: { qfqday: [['2026-11-30', '10', '12', '13', '9', '100']] } } }, 'sh600519'), []);
  const Unadjusted = historyHarness(async url => url.includes('sohu') ? [] : { code: 0, data: { sh600519: { day: [['2026-11-30', '10', '12', '13', '9', '100']] } } });
  assert.equal((await new Unadjusted().history('sh600519', '3m', new AbortController().signal)).status, 'missing');
});
test('cancelled history never starts fallback requests and exhausted providers remain missing', async () => {
  let calls = 0;
  const ResearchData = historyHarness(async () => { calls++; throw new Error('offline'); });
  const service = new ResearchData(); const controller = new AbortController(); controller.abort();
  await assert.rejects(service.history('sh600519', '3m', controller.signal), /取消/); assert.equal(calls, 0);
  const source = await service.history('sh600519', '3m', new AbortController().signal);
  assert.equal(source.status, 'missing'); assert.equal(source.content, ''); assert.equal(calls, 2);
});

test('US history resolves verified exchange identities rather than treating alias quotes as full history', async () => {
  const calls = [];
  const ResearchData = historyHarness(async url => {
    calls.push(url);
    if (url.includes('usAAPL.OQ')) return { code: 0, data: { 'usAAPL.OQ': { qfqday: [['2026-11-27', '10', '12', '13', '9', '100']] } } };
    return { code: 0, data: { usAAPL: { day: [['2011-06-02', '1', '2', '3', '1', '100']], qt: { usAAPL: ['delay', '苹果', 'AAPL.OQ'] } } } };
  });
  const source = await new ResearchData().history('usr_aapl', '3m', new AbortController().signal);
  assert.equal(source.status, 'available'); assert.match(source.url, /usAAPL.OQ/); assert(!source.content.includes('2011'));
  assert.equal(calls.length, 2); assert.equal(source.asOf, '2026-11-27');
  const Wrong = historyHarness(async () => ({ code: 0, data: { usAAPL: { day: [['2011-06-02', '1', '2', '3', '1', '100']], qt: { usAAPL: ['delay', '其他', 'MSFT.OQ'] } } } }));
  assert.equal((await new Wrong().history('usr_aapl', '3m', new AbortController().signal)).status, 'missing');
});
test('invalid and future primary dates do not block a valid independent history fallback', async () => {
  const ResearchData = historyHarness(async url => url.includes('sohu') ? [{ status: 0, hq: [
    ['2099-01-01', '10', '12', '2', '20%', '9', '13', '100'], ['2026-02-30', '10', '12', '2', '20%', '9', '13', '100'],
  ] }] : { code: 0, data: { sh600519: { qfqday: [['2026-11-30', '10', '12', '13', '9', '100']] } } });
  const source = await new ResearchData().history('sh600519', '3m', new AbortController().signal);
  assert.equal(source.status, 'available'); assert.equal(source.asOf, '2026-11-30'); assert.match(source.title, /备用/);
});

const { PortfolioPlanStore } = require('../src/service/portfolioPlans.ts');
const { validatePlanInput } = require('../src/shared/portfolioPlans.ts');
test('research plans normalize stock codes and reject duplicate, sold and unsupported positions', () => {
  assert.equal(validatePlanInput({ name: ' 模拟组合 ', positions: [position({ code: 'SH600519' })] }).positions[0].code, 'sh600519');
  for (const positions of [[], [position(), position({ code: 'SH600519' })], [position({ isSellOut: true })], [position({ code: 'BTC_USDT' })], [position({ amount: -1 })]]) {
    assert.throws(() => validatePlanInput({ name: '测试', positions }));
  }
});
test('plan persistence supports independent versions, detects concurrent edits and survives restart', async () => {
  let saved; const make = () => new PortfolioPlanStore(async () => { if (!saved) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return saved; }, async data => { saved = JSON.parse(JSON.stringify(data)); });
  const store = make(); await store.initialize();
  const first = await store.save({ name: '方案一', positions: [position()] });
  const second = await store.save({ name: '方案二', positions: [position({ amount: 20 })] });
  assert.notEqual(first.id, second.id); assert.equal(store.state().plans.length, 2);
  const edits = await Promise.allSettled([store.save({ ...first, name: '改名一' }), store.save({ ...first, name: '过期编辑' })]);
  assert.equal(edits[0].status, 'fulfilled'); assert.equal(edits[1].status, 'rejected');
  const restored = make(); await restored.initialize(); assert.equal(restored.find(first.id).revision, 2); assert.equal(restored.find(second.id).positions[0].amount, 20);
  await assert.rejects(restored.remove(first.id, 1), /方案已变化/);
  await restored.remove(first.id, 2); assert.equal(restored.find(first.id), undefined);
});
test('failed plan writes preserve previous state and corrupt files cannot be overwritten', async () => {
  let fail = false;
  const store = new PortfolioPlanStore(async () => ({ version: 1, plans: [] }), async () => { if (fail) throw new Error('disk'); });
  await store.initialize(); const plan = await store.save({ name: '原方案', positions: [position()] }); fail = true;
  await assert.rejects(store.save({ ...plan, name: '不能保存' }), /保存失败/); assert.equal(store.find(plan.id).name, '原方案'); assert.equal(store.state().readOnly, false);
  fail = false; await store.save({ ...plan, name: '重试成功' }); assert.equal(store.find(plan.id).name, '重试成功');
  let writes = 0; const corrupt = new PortfolioPlanStore(async () => ({ bad: true }), async () => { writes++; }); await corrupt.initialize();
  assert.equal(corrupt.state().readOnly, true); await assert.rejects(corrupt.save({ name: '新方案', positions: [position()] })); assert.equal(writes, 0);
});
test('plan inspections freeze their own positions and do not deduplicate against real-ledger inspections', async () => {
  const h = harness(); await h.init(); const gate = deferred(); h.setNews(() => gate.promise);
  const plan = await h.service.savePlan({ name: '模拟组合', positions: [position({ amount: 100 })] });
  const simulated = h.service.startPortfolio(plan.id); const ledger = h.service.startPortfolio();
  assert.notEqual(simulated.id, ledger.id); assert.equal(h.service.startPortfolio(plan.id).id, simulated.id);
  await h.service.savePlan({ ...plan, positions: [position({ amount: 200 })] });
  assert.equal(simulated.request.positions[0].amount, 100); assert.equal(ledger.request.positions[0].amount, 10);
  gate.resolve({ items: [], available: true }); await until(() => ledger.status === 'completed');
  assert.equal(simulated.request.plan.revision, 1); assert.match(simulated.exposure.notes[0], /模拟持仓/);
  assert.equal(h.service.planState().plans[0].positions[0].amount, 200);
  const latest = h.service.retry(simulated.id); await until(() => latest.status === 'completed');
  assert.equal(latest.request.plan.revision, 2); assert.equal(latest.request.positions[0].amount, 200);
});
test('deleting a plan preserves old evidence and allows continuation but prevents latest-data reruns', async () => {
  const h = harness(); await h.init(); const plan = await h.service.savePlan({ name: '待删除', positions: [position()] });
  h.setGenerate(async () => { throw new Error('offline'); }); const first = h.service.startPortfolio(plan.id);
  await until(() => first.status === 'failed' && !h.service.controllers.size);
  await h.service.deletePlan(plan.id, plan.revision); assert.throws(() => h.service.retry(first.id), /不存在/);
  const original = JSON.stringify(first.request); const resumed = h.service.resume(first.id);
  await until(() => resumed.status === 'failed' && !h.service.controllers.size);
  assert.equal(JSON.stringify(resumed.request), original); assert.equal(resumed.request.plan.name, '待删除');
});

test('plan comparison uses common quotes, separates currencies and preserves frozen plan inputs', () => {
  const { comparePortfolioPlans } = require('../src/shared/portfolioPlans.ts');
  const base = { id: 'base', name: '原方案', revision: 1, updatedAt: '', positions: [position(), position({ code: 'sz000001', amount: 20, unitPrice: 20 })] };
  const target = { id: 'target', name: '对比方案', revision: 2, updatedAt: '', positions: [position({ amount: 5, unitPrice: 90 }), position({ code: 'hk00700', amount: 10 })] };
  const quotes = [{ code: 'sh600519', name: '一', price: 120, time: '2026-11-30 15:00:00' }, { code: 'sz000001', name: '二', price: 50 }, { code: 'hk00700', name: '三', price: 300 }];
  const original = JSON.stringify([base, target, quotes]);
  const result = comparePortfolioPlans(base, target, quotes, Date.parse('2026-11-30T08:00:00Z'));
  const cny = result.currencies.find(row => row.currency === 'CNY'), hkd = result.currencies.find(row => row.currency === 'HKD');
  assert.equal(cny.baselineValue, 2200); assert.equal(cny.targetValue, 600); assert.equal(cny.valueChange, -1600);
  assert.equal(hkd.baselineValue, 0); assert.equal(hkd.targetValue, 3000); assert.equal(hkd.valueChange, 3000);
  assert.equal(cny.targetLargest, 100); assert.equal(result.rows.find(row => row.code === 'sh600519').price, 120);
  assert.equal(result.rows.find(row => row.code === 'sz000001').targetAmount, 0); assert.equal(result.rows.find(row => row.code === 'hk00700').baselineAmount, 0);
  assert.equal(JSON.stringify([base, target, quotes]), original);
});
test('missing and overflowing quotes suppress comparison totals rather than inventing zero risk', () => {
  const { comparePortfolioPlans } = require('../src/shared/portfolioPlans.ts');
  const base = { id: 'base', name: '原方案', revision: 1, positions: [position()] }, target = { ...base, id: 'target', positions: [position({ code: 'sz000001' })] };
  const result = comparePortfolioPlans(base, target, [{ code: 'sh600519', name: '一', price: 120 }], Date.now());
  assert.equal(result.currencies[0].baselineValue, 1200); assert.equal(result.currencies[0].targetValue, undefined); assert.equal(result.currencies[0].valueChange, undefined);
  assert.deepEqual(result.currencies[0].targetMissing, ['sz000001']); assert.equal(result.rows.find(row => row.code === 'sz000001').valueChange, undefined);
  assert.throws(() => comparePortfolioPlans(base, base, [], Date.now()), /不同/);
  const huge = { ...target, positions: [position({ code: 'sz000001', amount: 1e308 })] };
  const overflow = comparePortfolioPlans(base, huge, [{ code: 'sz000001', name: '二', price: 1e10 }], Date.now());
  assert.equal(overflow.currencies[0].targetValue, undefined); assert.equal(overflow.rows.find(row => row.code === 'sz000001').valueChange, undefined);
});
test('comparing saved plans is available without AI credentials and never changes the ledger or plan files', async () => {
  const h = harness(); await h.init();
  const a = await h.service.savePlan({ name: '一', positions: [position()] }); const b = await h.service.savePlan({ name: '二', positions: [position({ amount: 20 })] });
  h.config.aiConfig = undefined; const saved = h.files.get('/storage/portfolio-plans-v1.json').toString();
  const result = h.service.comparePlans(a.id, b.id);
  assert.equal(result.rows[0].amountChange, 10); assert.equal(result.rows[0].valueChange, 1200); assert.equal(h.calls, 0);
  assert.equal(h.files.get('/storage/portfolio-plans-v1.json').toString(), saved); assert.equal(h.service.history().length, 0);
  await h.service.deletePlan(b.id, b.revision); assert.throws(() => h.service.comparePlans(a.id, b.id), /不存在/);
});

test('report comparison finds earlier results by stock identity and does not call a model or change history', async () => {
  const make = (id, createdAt, code = 'sh600519', extra = {}) => ({ version: 1, id, createdAt, kind: 'stock',
    title: '同名股票', status: 'completed', model: 'test', range: '3m', usage: [], total: 1, completed: 1,
    request: { stocks: [{ code, name: '测试' }], quotes: [] }, stocks: [{ code, name: '测试', report: body }], ...extra });
  const saved = { version: 1, jobs: [
    make('target', '2026-11-30T07:00:00Z'), make('older', '2026-11-28T07:00:00Z'),
    make('renamed', '2026-11-29T07:00:00Z', 'sh600519', { title: '已改名股票' }),
    make('wrong-stock', '2026-11-29T07:00:00Z', 'sz000001'),
    make('wrong-level', '2026-11-29T07:00:00Z', 'sh600519', { level: 'quick' }),
    make('no-result', '2026-11-29T07:00:00Z', 'sh600519', { stocks: [] }),
  ] };
  const h = harness(saved); await h.init(); h.config.aiConfig = undefined;
  const before = JSON.stringify(h.service.history()); const writes = h.files.get('/storage/research-v1.json').toString();
  assert.deepEqual(h.service.comparisonCandidates('target').map(item => item.id), ['renamed', 'older']);
  const comparison = h.service.compareReports('renamed', 'target');
  assert.equal(comparison.code, 'sh600519'); assert.equal(comparison.baseline.title, '已改名股票');
  assert.equal(h.calls, 0); assert.equal(JSON.stringify(h.service.history()), before);
  assert.equal(h.files.get('/storage/research-v1.json').toString(), writes);
  assert.throws(() => h.service.compareReports('wrong-stock', 'target'));
  assert.throws(() => h.service.compareReports('older', 'gone'), /不存在/);
  assert.throws(() => h.service.comparisonCandidates({}), /编号无效/);
  h.service.remove('older'); assert.throws(() => h.service.compareReports('older', 'target'), /不存在/);
  h.service.dispose(); assert.throws(() => h.service.comparisonCandidates('target'), /编号无效/);
});

test('comparison bridge correlates list and comparison errors without changing selected research', async () => {
  let handler; const posts = [];
  const comparison = { code: 'sh600519' };
  const research = { subscribe: () => () => {}, subscribePlans: () => () => {},
    find: id => ({ id }), comparisonCandidates: id => { assert.equal(id, 'target'); return [{ id: 'baseline' }]; },
    compareReports: (baseline, target) => { assert.equal(target, 'target'); if (baseline !== 'baseline') throw new Error('研究记录已不存在'); return comparison; } };
  const { registerResearchService } = load('src/webview/leek-center/research-service.ts', {
    vscode: {}, '../../service/research': { research },
    '../../service/researchWatch': { researchWatch: { subscribe: () => () => {} } }, '../../service/portfolio': { portfolio: {} },
  });
  registerResearchService({ webview: { onDidReceiveMessage: fn => { handler = fn; return { dispose() {} }; }, postMessage: async data => posts.push(data) }, onDidDispose() {} });
  await handler({ command: 'selectResearch', data: { id: 'selected' } });
  assert.equal(posts.pop().data.id, 'selected');
  await handler({ command: 'getResearchComparisons', data: { requestId: 'list', targetId: 'target' } });
  assert.deepEqual(posts.pop(), { command: 'researchComparisonCandidates', data: { requestId: 'list', targetId: 'target', baselineId: undefined, result: [{ id: 'baseline' }] } });
  await handler({ command: 'compareResearchReports', data: { requestId: 'compare', targetId: 'target', baselineId: 'baseline' } });
  assert.deepEqual(posts.pop(), { command: 'researchComparison', data: { requestId: 'compare', targetId: 'target', baselineId: 'baseline', result: comparison } });
  await handler({ command: 'compareResearchReports', data: { requestId: 'missing', targetId: 'target', baselineId: 'gone' } });
  assert.equal(posts.at(-1).data.requestId, 'missing'); assert.match(posts.pop().data.error, /不存在/);
  await handler({ command: 'getResearchComparisons', data: { requestId: {}, targetId: 'target' } });
  assert.match(posts.pop().data.error, /请求编号无效/); assert.equal(posts.length, 0);
});

test('quantitative metrics share the chart history, use Shanghai date boundaries and retain their immutable evidence', () => {
  const { quantitativeSnapshot } = require('../src/shared/research.ts');
  const { buildResearchHistory } = require('../src/shared/researchHistory.ts');
  const dates = Array.from({ length: 60 }, (_, i) => new Date(Date.UTC(2026, 9, 2 + i)).toISOString().slice(0, 10));
  const evidence = { code: 'sh600519', name: '样本', capturedAt: '2026-11-30T17:00:00Z', limitations: [], sources: [
    { id: 'S2', kind: 'price_history', status: 'available', title: '历史日线', fetchedAt: '2026-11-30T17:00:00Z',
      content: '日期,开盘,收盘,最高,最低,成交量\n' + dates.map((date, i) => `${date},10,${i + 1},100,1,`).join('\n') },
  ] };
  const before = JSON.stringify(evidence), series = buildResearchHistory(evidence), metrics = quantitativeSnapshot(evidence);
  assert.equal(series.rows.length, 60); assert.equal(metrics.samples, 60);
  assert.equal(metrics.average60, 30.5); assert.equal(metrics.average20, 50.5); assert.equal(metrics.average5, 58);
  assert.equal(metrics.close, series.rows.at(-1).close); assert.equal(series.rows.at(-1).average60, metrics.average60);
  assert.equal(metrics.change5, (60 / 55 - 1) * 100); assert.equal(JSON.stringify(evidence), before);
  const boundary = { ...evidence, sources: [{ ...evidence.sources[0], content: '日期,开盘,收盘,最高,最低,成交量\n2026-12-01,10,12,13,9,0' }] };
  assert.equal(quantitativeSnapshot(boundary).close, 12);
  assert.equal(quantitativeSnapshot(boundary).asOf, '2026-12-01');
});

test('new quantitative snapshots exclude conflicting dates and keep unavailable long averages absent in comparisons', () => {
  const { quantitativeSnapshot } = require('../src/shared/research.ts');
  const evidence = { code: 'sh600519', capturedAt: '2026-11-30T07:00:00Z', limitations: [], sources: [{ id: 'S2', status: 'available',
    content: dailyCSV(6) + '\n2026-11-06,10,99,100,9,100' }] };
  const snapshot = quantitativeSnapshot(evidence);
  assert.equal(snapshot.samples, 5); assert.equal(snapshot.close, 14); assert.equal(snapshot.average60, undefined);
  assert.equal(snapshot.change5, undefined); assert(snapshot.notes.some(note => note.includes('冲突')));
  const make = (id, createdAt, quantitative) => ({ version: 1, id, kind: 'stock', status: 'completed', createdAt, title: '测试', model: '无需模型', range: '3m', level: 'quantitative',
    request: { stocks: [{ code: 'sh600519' }], quotes: [] }, stocks: [{ code: 'sh600519', name: '样本', quantitative }] });
  const { compareStockResearch } = require('../src/shared/researchComparison.ts');
  const result = compareStockResearch(make('old', '2026-11-28T07:00:00Z', snapshot), make('new', '2026-11-30T07:00:00Z', { ...snapshot, average60: 25 }));
  const average60 = result.quantitative.find(row => row.key === 'average60');
  assert.equal(average60.baseline, undefined); assert.equal(average60.target, 25); assert.equal(average60.delta, undefined);
});

test('missing A-share research quotes gain an independently timed source without overwriting frozen inputs', async () => {
  const stock = { code: 'sh600519', name: '非自选股票' }; let calls = 0;
  const at = Date.parse('2026-11-30T07:00:00Z');
  const { ResearchData } = load('src/service/researchData.ts', { '../globalState': { default: {} }, './marketData': { marketData: {
    conditionQuotes: async (codes, signal) => { calls++; assert.deepEqual(codes, [stock.code]); assert.equal(signal.aborted, false); return new Map([[stock.code, { price: 123, time: at }]]); },
  } } });
  const service = new ResearchData(); service.history = async () => ({ id: 'S2', status: 'missing', content: '' });
  const cached = { ...stock, price: 0, time: 'old' }; const before = JSON.stringify(cached);
  const result = await service.collect(stock, cached, '1m', new AbortController().signal, { items: [], available: true }, 'quantitative');
  const source = result.sources.find(source => source.id === 'S1');
  assert.equal(calls, 1); assert.equal(source.status, 'available'); assert.equal(source.title, '东方财富补充报价');
  assert.equal(source.asOf, new Date(at).toISOString()); assert(source.fetchedAt); assert.equal(result.quote.price, 123);
  assert.equal(JSON.parse(source.content).code, stock.code); assert(result.limitations.some(note => note.includes('延迟报价')));
  assert.equal(JSON.stringify(cached), before); assert.equal(cached.price, 0);
});

test('valid frozen quotes and overseas gaps do not trigger supplemental A-share requests', async () => {
  let calls = 0;
  const { ResearchData } = load('src/service/researchData.ts', { '../globalState': { default: {} }, './marketData': { marketData: {
    conditionQuotes: async () => { calls++; throw new Error('must not fetch'); },
  } } });
  const service = new ResearchData(); const signal = new AbortController().signal;
  const stock = { code: 'sh600519', name: '自选股票' }, quote = { ...stock, price: 123, time: '2026-11-30 15:00:00' };
  const result = await service.quoteSource(stock, quote, signal);
  assert.equal(result.quote, quote); assert.equal(result.source.title, '插件行情快照');
  assert.equal(result.source.asOf, quote.time);
  assert.equal((await service.quoteSource({ code: 'hk00700', name: '港股' }, undefined, signal)).source.status, 'missing');
  assert.equal(calls, 0);
});

test('quote failures, wrong identities and invalid timestamps remain missing while cancellation propagates', async () => {
  const stock = { code: 'sh600519', name: '样本' }; let response;
  const { ResearchData } = load('src/service/researchData.ts', { '../globalState': { default: {} }, './marketData': { marketData: {
    conditionQuotes: async () => { if (response instanceof Error) throw response; return response; },
  } } });
  const service = new ResearchData(); const signal = new AbortController().signal;
  for (response of [new Error('offline'), new Map([['sz000001', { price: 123, time: Date.now() }]]),
    new Map([[stock.code, { price: 123, time: Infinity }]]), new Map([[stock.code, { price: 123, time: Date.now() + 60000 }]]),
    new Map([[stock.code, { price: -1, time: Date.now() }]])]) {
    const result = await service.quoteSource(stock, undefined, signal);
    assert.equal(result.source.status, 'missing'); assert.equal(result.quote, undefined); assert.equal(result.source.content, '');
  }
  const controller = new AbortController(); controller.abort();
  await assert.rejects(service.quoteSource(stock, undefined, controller.signal), /取消/);
  const gate = deferred(); response = gate.promise;
  const pendingController = new AbortController();
  const pending = service.quoteSource(stock, undefined, pendingController.signal);
  pendingController.abort(); gate.resolve(new Map([[stock.code, { price: 123, time: Date.now() }]]));
  await assert.rejects(pending, /取消/);
});

test('research context validates closed choices and finite optional cost without changing inputs', () => {
  const { normalizeResearchContext } = require('../src/shared/researchContext.ts');
  assert.deepEqual(normalizeResearchContext(), { purpose: 'observe', horizon: 'swing' });
  const value = { purpose: 'holding', horizon: 'medium', cost: 100 }; const before = JSON.stringify(value);
  assert.deepEqual(normalizeResearchContext(value), value); assert.equal(JSON.stringify(value), before);
  for (const input of [null, [], { purpose: '__proto__' }, { horizon: 'unknown' }, { cost: 100 },
    { purpose: 'holding', cost: 0 }, { purpose: 'holding', cost: -1 }, { purpose: 'holding', cost: Infinity },
    { purpose: 'holding', cost: '100' }, { purpose: 'holding', cost: null }, { extra: 'prompt injection' }]) assert.throws(() => normalizeResearchContext(input));
});

test('queued settings are frozen, distinguish active tasks and reach the model as intent rather than facts', async () => {
  const h = harness(); await h.init(); const gate = deferred(); h.setNews(() => gate.promise);
  const input = { purpose: 'holding', horizon: 'medium', cost: 100 };
  const first = h.service.startStock('sh600519', undefined, 'standard', input);
  assert.equal(h.service.startStock('sh600519', undefined, 'standard', { ...input }).id, first.id);
  const second = h.service.startStock('sh600519', undefined, 'standard', { purpose: 'entry', horizon: 'short' });
  assert.notEqual(first.id, second.id); input.cost = 999;
  assert.equal(first.request.context.cost, 100); const prompts = [];
  h.setGenerate(async request => { prompts.push(request.messages[1].content); return { choices: [{ message: { content: JSON.stringify(body) } }] }; });
  gate.resolve({ items: [], available: true }); await until(() => second.status === 'completed');
  assert(prompts[0].includes('已有持仓 · 中期')); assert(prompts[0].includes('用户参考成本 100'));
  assert(prompts[0].includes('非外部事实')); assert(prompts[0].includes('缺少财报'));
  assert(prompts[1].includes('准备新开仓 · 超短')); assert(!prompts[1].includes('用户参考成本'));
  assert.match(researchMarkdown(first), /已有持仓 · 中期/);
  assert.deepEqual(h.service.state().jobs.find(job => job.id === first.id).context, first.request.context);
  const snapshot = watchSource(first, first.stocks[0]); assert.equal(snapshot.context.cost, 100);
  first.request.context.cost = 200; assert.equal(snapshot.context.cost, 100);
});

test('retry and restart continuation retain purpose, horizon and original cost', async () => {
  const h = harness(); await h.init(); h.setGenerate(async () => { throw new Error('offline'); });
  const first = h.service.startStock('sh600519', undefined, 'standard', { purpose: 'holding', horizon: 'short', cost: 88 });
  await until(() => first.status === 'failed' && !h.service.controllers.size); await h.service.flush();
  const saved = JSON.parse(h.files.get('/storage/research-v1.json').toString());
  const restored = harness(saved); await restored.init();
  const resumed = restored.service.resume(first.id); await until(() => resumed.status === 'completed');
  assert.deepEqual(resumed.request.context, first.request.context); assert.deepEqual(resumed.stocks[0].evidence, first.stocks[0].evidence);
  restored.stockService.stockList[0].info.price = '140';
  const retried = restored.service.retry(resumed.id); await until(() => retried.status === 'completed');
  assert.deepEqual(retried.request.context, first.request.context); assert.equal(retried.request.quotes[0].price, '140');
  assert.equal(first.request.quotes[0].price, '120');
});

test('portfolio reuse rejects otherwise fresh reports with different purpose, cycle or cost', async () => {
  for (const context of [{ purpose: 'observe', horizon: 'swing' }, { purpose: 'entry', horizon: 'swing' },
    { purpose: 'holding', horizon: 'short', cost: 100 }, { purpose: 'holding', horizon: 'swing', cost: 99 }]) {
    const h = harness(); await h.init(); h.setCollect(async (...args) => freshEvidence(...args));
    const stock = h.service.startStock('sh600519', undefined, 'standard', context); await until(() => stock.status === 'completed');
    const inspection = h.service.startPortfolio(); await until(() => inspection.status === 'completed');
    assert.equal(inspection.stocks[0].reusedFrom, undefined); assert.equal(h.calls, 3); h.service.dispose();
  }
});

test('comparison preserves each purpose and warns about changed context without rewriting legacy records', () => {
  const { compareStockResearch } = require('../src/shared/researchComparison.ts');
  const job = (id, createdAt, context) => ({ id, kind: 'stock', status: 'completed', title: '样本', createdAt, model: 'test', range: '3m',
    request: { stocks: [{ code: 'sh600519' }], context }, stocks: [{ code: 'sh600519', name: '样本', report: body }] });
  const old = job('old', '2026-11-28T07:00:00Z'); const current = job('new', '2026-11-30T07:00:00Z', { purpose: 'holding', horizon: 'medium', cost: 100 });
  const result = compareStockResearch(old, current);
  assert.equal(result.baseline.context, undefined); assert.equal(result.target.context.cost, 100);
  assert(result.notes.some(note => note.includes('设置变化'))); assert.equal(old.request.context, undefined);
  result.target.context.cost = 200; assert.equal(current.request.context.cost, 100);
});

test('research drafts freeze entry settings without AI config, model calls, portfolio writes or history jobs', async () => {
  const h = harness(); await h.init(); h.config.aiConfig = undefined;
  const input = { code: 'SH600519', context: { purpose: 'holding', horizon: 'medium', cost: 100 }, level: 'quick' };
  const draft = h.service.prepareDraft(input); input.context.cost = 200;
  assert.equal(draft.stock.code, 'sh600519'); assert.equal(draft.stock.name, '测试股票'); assert.equal(draft.context.cost, 100);
  draft.context.cost = 300; assert.equal(h.service.getDraft(draft.id).context.cost, 100);
  const detached = h.service.getDraft(draft.id); detached.context.cost = 400;
  assert.equal(h.service.getDraft(draft.id).context.cost, 100); assert.equal(h.calls, 0); assert.equal(h.service.history().length, 0);
  assert.equal(h.files.has('/storage/research-v1.json'), false);
  for (const input of [null, { code: 'bad' }, { code: 'hk00700' }, { code: 'sh600519', level: 'bad' },
    { code: 'sh600519', context: { purpose: 'entry', cost: 100 } }, { code: 'sh600519', extra: 'injection' }]) assert.throws(() => h.service.prepareDraft(input));
  h.service.dispose(); assert.throws(() => h.service.getDraft(draft.id));
});

test('drafts expire, remain bounded and never survive an extension restart', async () => {
  const h = harness(); await h.init(); const realNow = Date.now; let now = realNow();
  try {
    Date.now = () => now; const first = h.service.prepareDraft({ code: 'sh600519' });
    for (let i = 0; i < 20; i++) h.service.prepareDraft({ code: 'sh600519' });
    assert.throws(() => h.service.getDraft(first.id), /过期/); assert.equal(h.service.drafts.size, 20);
    const latest = h.service.prepareDraft({ code: 'sh600519' }); now += 10 * 60000;
    assert.throws(() => h.service.getDraft(latest.id), /过期/); assert.equal(h.service.drafts.size, 0);
    const restored = harness(); await restored.init(); assert.throws(() => restored.service.getDraft(latest.id), /过期/);
  } finally { Date.now = realNow; h.service.dispose(); }
});

test('draft bridge sends only an opaque route and correlates reads and errors without starting research', async () => {
  let handler; const posts = []; let calls = 0;
  const draft = { id: 'a'.repeat(24), context: { purpose: 'holding', horizon: 'swing', cost: 100 } };
  const { registerResearchService } = load('src/webview/leek-center/research-service.ts', {
    vscode: {}, '../../service/research': { research: { subscribe: () => () => {}, subscribePlans: () => () => {},
      prepareDraft: input => { assert.equal(input.code, 'sh600519'); calls++; return draft; },
      getDraft: id => { if (id !== draft.id) throw new Error('草稿已过期'); return draft; } } },
    '../../service/researchWatch': { researchWatch: { subscribe: () => () => {} } }, '../../service/portfolio': { portfolio: {} },
  });
  registerResearchService({ webview: { onDidReceiveMessage: fn => { handler = fn; return { dispose() {} }; }, postMessage: async data => posts.push(data) }, onDidDispose() {} });
  await handler({ command: 'prepareStockResearch', data: { code: 'sh600519', requestId: 'entry' } });
  assert.equal(calls, 1); assert.deepEqual(posts.pop(), { command: 'navigate', data: { route: '/research?draft=' + draft.id, mode: 'push' } });
  assert.deepEqual(posts.pop(), { command: 'researchDraftResult', data: { requestId: 'entry', success: true, id: draft.id } });
  await handler({ command: 'getResearchDraft', data: { requestId: 'read', id: draft.id } });
  assert.equal(posts.pop().data.draft.context.cost, 100);
  await handler({ command: 'getResearchDraft', data: { requestId: 'gone', id: 'missing' } });
  assert.equal(posts.at(-1).data.requestId, 'gone'); assert.equal(posts.pop().data.error, '草稿已过期');
  await handler({ command: 'prepareStockResearch', data: { requestId: {} } }); assert.equal(calls, 1);
  assert.match(posts.pop().data.error, /请求编号无效/);
});

(async () => { let failed = 0; for (const [name, run] of cases) { try { await run(); console.log('PASS', name); } catch (error) { failed++; console.error('FAIL', name, error); } } console.log(`${cases.length - failed}/${cases.length} research tests passed`); process.exitCode = failed ? 1 : 0; })();
