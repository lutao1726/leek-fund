const assert = require('assert').strict, fs = require('fs'), ts = require('typescript');
require.extensions['.ts'] = (m, p) => m._compile(ts.transpileModule(fs.readFileSync(p, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, p);
const { buildDailySummary, summaryDate, summaryQuoteDate } = require('../src/shared/dailySummary.ts');
const now = Date.parse('2026-11-07T00:10:00+08:00');
const quote = { code: 'sh600519', name: '贵州茅台', price: '120', percent: '3.5', amount: '1.5亿', yestclose: '100', time: '2026-11-06 15:00:00', industry: '白酒' };
const position = { code: quote.code, name: quote.name, amount: 10, unitPrice: 100 };
const body = { summary: '旧报告', support: ['依据'], counter: ['反证'], conditions: ['观察'], invalidation: ['失效'], limitations: ['不足'] };
const job = { id: 'old', kind: 'stock', status: 'completed', stage: '完成', createdAt: '2026-10-30T07:00:00Z', request: { stocks: [{ code: quote.code }], quotes: [] }, stocks: [{ code: quote.code, report: body }] };
const news = (text, time = now - 60000) => ({ content: text, receivedAt: now, source: { type: 'xgb', data: { id: text }, time } });
const build = (extra = {}) => buildDailySummary({ watched: [quote.code], positions: [], quotes: [quote], jobs: [], news: [], now, ...extra });
let count = 0;
function test(name, fn) { fn(); count++; console.log('PASS', name); }
test('Shanghai date preserves the previous quote day', () => { assert.equal(summaryDate(now), '2026-11-07'); assert.deepEqual(build().quoteDates, ['2026-11-06']); });
test('compact quote timestamps work; invalid dates remain unknown', () => { assert.equal(summaryQuoteDate('20261106150000'), '2026-11-06'); assert.equal(summaryQuoteDate('2026-02-30 15:00:00'), undefined); assert.equal(summaryQuoteDate('15:00:00'), undefined); });
test('watchlist is deduplicated and injected indices are excluded', () => { const r = build({ watched: ['SH600519', 'sh600519'], quotes: [quote, { ...quote, code: 'sh000001' }] }); assert.equal(r.rows.length, 1); assert.equal(r.counts.watched, 1); });
test('holdings outside watchlist are included, sold holdings excluded', () => { const r = build({ positions: [{ ...position, code: 'hk00700' }, { ...position, code: 'usr_aapl', isSellOut: true }] }); assert.equal(r.rows.length, 2); assert.equal(r.counts.held, 1); assert.equal(r.counts.missing, 1); });
test('missing quotes are not converted into zero percent', () => { const r = build({ quotes: [{ ...quote, price: '', percent: '', amount: '接口无数据' }] }); assert.equal(r.rows[0].price, undefined); assert.equal(r.rows[0].percent, undefined); assert.equal(r.rows[0].turnover, undefined); assert.equal(r.counts.moving, 0); });
test('zero percent and unit-bearing turnover are retained', () => { const r = build({ quotes: [{ ...quote, percent: '0' }] }); assert.equal(r.rows[0].percent, 0); assert.equal(r.rows[0].turnover, 150000000); });
test('currencies are separate and historical daily P&L is labelled', () => { const r = build({ positions: [position, { ...position, code: 'hk00700' }], quotes: [quote, { ...quote, code: 'hk00700', price: 300 }] }); assert.equal(r.currencies[0].marketValue, 1200); assert.equal(r.currencies[1].marketValue, 3000); assert.equal(r.currencies[0].dailyLabel, '行情日估算盈亏'); });
test('incomplete quotes suppress concentration', () => { const r = build({ positions: [position, { ...position, code: 'sz000001' }] }); assert.equal(r.currencies[0].exposure.largestPercent, undefined); });
test('failed latest task does not hide a usable older report', () => { const r = build({ jobs: [{ ...job, id: 'failed', status: 'failed', createdAt: '2026-11-06T07:00:00Z', stocks: [] }, job] }); assert.equal(r.rows[0].latestReport.jobId, 'old'); assert.equal(r.rows[0].latestAttempt.jobId, 'failed'); assert.equal(r.rows[0].latestReport.old, true); });
test('partial portfolio reports remain accessible', () => { const r = build({ jobs: [{ ...job, kind: 'portfolio', status: 'partial', report: body }] }); assert.equal(r.latestInspection.jobId, 'old'); assert.equal(r.rows[0].latestReport.partial, true); });
test('news deduplicates and records name/code/industry matching', () => { const a = news('贵州茅台公告'); const r = build({ news: [a, a, news('代码600519披露'), news('白酒行业数据')] }); assert.equal(r.news.matched, 3); assert.deepEqual(new Set(r.news.items.map(n => n.matches[0].reason)), new Set(['名称匹配', '代码匹配', '行业关键词'])); });
test('embedded and ambiguous numeric codes do not match', () => { assert.equal(build({ news: [news('号码16005190')] }).news.matched, 0); const r = build({ watched: ['sh000001', 'sz000001'], quotes: [], news: [news('000001数据')] }); assert.equal(r.news.matched, 0); });
test('cache arrival never changes publication date', () => { const r = build({ news: [news('贵州茅台历史', now - 86400000)] }); assert.equal(r.news.today, 0); assert.equal(r.news.items[0].date, '2026-11-06'); });
test('future news is rejected', () => assert.equal(build({ news: [news('贵州茅台未来', now + 3600000)] }).news.matched, 0));
test('input snapshots remain unchanged', () => { const input = { watched: ['SH600519'], positions: [position], quotes: [quote], jobs: [job], news: [] }; const before = JSON.stringify(input); build(input); assert.equal(JSON.stringify(input), before); });
test('watch summary uses Shanghai dates and preserves separate price and manual outcomes', () => {
  const watched = { id: 'w', jobId: 'old', code: quote.code, name: quote.name, condition: '条件', createdAt: now - 600000,
    mode: 'cross', direction: 'up', threshold: 100, expiresAt: now - 1,
    match: { price: 101, time: now - 60000, tradeDate: '2026-11-07' },
    reviews: [{ at: now - 30000, outcome: 'uncertain', note: '价格命中不等于逻辑确认' }] };
  const before = JSON.stringify(watched);
  const r = build({ jobs: [job], watches: [watched, { ...watched, id: 'expired', match: undefined, reviews: [] },
    { ...watched, id: 'legacy', expiresAt: undefined, match: undefined, reviews: [] }] });
  assert.equal(r.watches.matchedToday, 1); assert.equal(r.watches.reviewedToday, 1);
  assert.equal(r.watches.expired, 1); assert.equal(r.watches.pending, 1);
  assert.equal(r.watches.items.find(rule => rule.id === 'w').state, 'matched');
  assert.equal(r.watches.items.find(rule => rule.id === 'w').latestReview.outcome, 'uncertain');
  assert.equal(r.watches.items.find(rule => rule.id === 'w').reportAvailable, true);
  assert.equal(JSON.stringify(watched), before);
  assert.equal(build({ watches: [watched] }).watches.items[0].reportAvailable, false);
});
test('watch history keeps rules outside current holdings and distinguishes yesterday from today', () => {
  const old = { id: 'w', jobId: 'gone', code: 'sz000001', name: '旧标的', condition: '条件', createdAt: now - 2 * 86400000,
    mode: 'close', direction: 'up', threshold: 10, match: { price: 11, time: now - 3600000, tradeDate: '2026-11-06' },
    reviews: [{ at: now - 3600000, outcome: 'supported', note: '昨日人工复盘' }] };
  const r = build({ watches: [old] });
  assert.equal(r.watches.items.length, 1); assert.equal(r.watches.matchedToday, 0); assert.equal(r.watches.reviewedToday, 0);
  assert.equal(r.watches.items[0].reportAvailable, false);
});
test('simulated plan inspections never replace the real-ledger inspection summary', () => {
  const actual = { ...job, id: 'ledger', kind: 'portfolio', report: body };
  const simulated = { ...actual, id: 'simulation', createdAt: '2026-11-06T07:00:00Z', request: { ...actual.request, plan: { id: 'p', name: '模拟组合', revision: 1 } } };
  assert.equal(build({ jobs: [simulated, actual] }).latestInspection.jobId, 'ledger');
  assert.equal(build({ jobs: [simulated] }).latestInspection, undefined);
});
const { MovementTracker, historySeries, recordHistory, disclosureCategory, followupReturns, reportChanges } = require('../src/shared/reviewInsights.ts');
const { muted, defaultQuiet, validQuiet } = require('../src/shared/quietHours.ts');
test('quiet windows filter types and codes across midnight, excluding the end', () => {
  const settings = { ...defaultQuiet, enabled: true, codes: [quote.code], types: ['research'] };
  assert(muted(settings, 'research', quote.code, now));
  assert(!muted(settings, 'price', quote.code, now));
  assert(!muted(settings, 'research', 'sz000001', now));
  assert(!muted(settings, 'research', quote.code, Date.parse('2026-11-07T08:00:00+08:00')));
  assert(!validQuiet({ ...settings, start: '25:00' }));
  assert(muted({ ...settings, end: settings.start, codes: [] }, 'research', 'sz000001', now));
});
test('movement sampling detects price and volume changes, rejects stale feeds and clears removed codes', () => {
  const tracker = new MovementTracker(), watched = new Set([quote.code]);
  const time = Date.parse('2026-11-06T10:00:00+08:00');
  for (let m = 0; m <= 15; m++) {
    tracker.update([{ ...quote, price: m === 15 ? '103' : '100', volume: String(m * 10 + (m === 15 ? 40 : 0)),
      time: '2026-11-06 10:' + String(m).padStart(2, '0') + ':00' }], watched, time + m * 60000);
  }
  assert.deepEqual(tracker.list('2026-11-06')[0].signals, ['快速拉升 +3.00%', '放量 5.0 倍', '突破近期高点']);
  tracker.update([{ ...quote, price: '55' }], watched, time);
  assert.equal(tracker.list('2026-11-06')[0].price, 103);
  tracker.update([], new Set(), time);
  assert.equal(tracker.list('2026-11-06').length, 0);
});
test('daily history excludes incomplete or old quotes and separates currencies and position changes', () => {
  const record = { ...position, cost: 1000, currency: 'CNY', marketValue: 1200, quoteTime: '2026-11-07 00:09:00' };
  const hash = s => s;
  const start = recordHistory([], [record, { ...record, code: 'hk00700', currency: 'HKD', marketValue: undefined }], now, hash);
  assert.equal(start.length, 1);
  assert.equal(recordHistory(start, [record], now + 86400000, hash), start);
  const next = recordHistory(start, [{ ...record, marketValue: 900, quoteTime: '2026-11-08 00:09:00' }], now + 86400000, hash);
  const points = historySeries([...next, { ...next[1], basket: 'other', value: 100 }]);
  assert.equal(points[0].percent, 20);
  assert.equal(points[1].drawdown, 25);
  assert.equal(points[1].cumulative, -25);
  assert.equal(points[2].cumulative, 0);
  assert.equal(points[2].drawdown, 25);
  assert.equal(recordHistory(start, [{ ...record, marketValue: 999 }], now + 600000, hash).length, 1);
});
test('research compares invalidation text and evidence without mutating the baseline', () => {
  const second = { ...job, id: 'new', createdAt: '2026-11-01T00:00:00Z', stocks: [{ code: quote.code, report: { ...body, invalidation: ['新条件'] },
    evidence: { sources: [{ title: '公告', content: '变化' }] } }] };
  const [comparison] = reportChanges([job, second], new Set([quote.code]));
  assert.deepEqual(comparison.evidence, ['公告']);
  assert.equal(comparison.current, 'new'); assert.equal(comparison.changed, 1);
  assert.deepEqual(comparison.removed, ['失效']); assert.deepEqual(comparison.added, ['新条件']);
});
test('calendar distinguishes disclosures and author performance uses only subsequent closes', () => {
  assert.equal(disclosureCategory('召开股东大会'), '股东会披露');
  assert.equal(disclosureCategory('权益分派方案'), '分红披露');
  assert.equal(disclosureCategory('第三季度报告'), '财报披露');
  const perf = followupReturns({ '2026-11-06': 2, '2026-11-09': 10, '2026-11-10': 12 }, Date.parse('2026-11-06T15:00:00+08:00'));
  assert.equal(perf.start, '2026-11-09');
  assert.equal(Math.round(perf.intervals[0].percent), 20);
  assert.equal(perf.intervals[1].percent, undefined);
});
const { ledger, matchesCombo, validCombo, closeReport } = require('../src/shared/reviewBook.ts');
const { marketClock, quoteClock } = require('../src/shared/reviewInsights.ts');
test('ledger replays partial sales and dividends with fees at the selected date', () => {
  const csv = '2026-01-01,sh600519,买入,100,10,5\n2026-01-02,sh600519,卖出,40,12,2\n2026-01-03,sh600519,分红,60,0.2,1';
  assert.equal(ledger(csv, '2026-01-01')[0].amount, 100);
  assert.deepEqual(ledger(csv, '2026-01-03')[0], { code: 'sh600519', currency: 'CNY', amount: 60, cost: 603, realized: 76, dividend: 11 });
  assert.throws(() => ledger(csv.replace('卖出,40', '卖出,101'), '2026-02-01'));
  assert.throws(() => ledger(csv.replace('01-02', '02-31'), '2026-02-01'));
});
test('combined triggers require all active conditions and fresh samples', () => {
  const rule = { code: 'sh600519', above: 10, rise: 2, volume: 2, near: 1, cooldown: 15, channel: '记录' };
  assert.ok(matchesCombo(rule, 10, 2, 2, 10));
  assert.ok(!matchesCombo(rule, 10, 2, undefined, 10));
  assert.ok(!matchesCombo(rule, 10, 2, 2, 12));
  assert.ok(!validCombo({ ...rule, cooldown: 0 }));
});
test('market days follow New York daylight saving and Hong Kong close', () => {
  assert.equal(marketClock('HKD', now).close, '16:00');
  assert.equal(quoteClock('USD', '2026-07-02 04:00:00').day, '2026-07-01');
  assert.equal(quoteClock('USD', '2026-07-02 04:00:00').time, '16:00');
  assert.equal(quoteClock('USD', '2026-12-02 05:00:00').time, '16:00');
});
test('archives only current mainland close quotes', () => {
  const day = '2026-11-06';
  const row = { watched: true, code: 'sh600519', quoteDate: day, percent: 1, quoteTime: day + ' 15:00:00' };
  const base = { date: day, news: { today: 0, items: [] } };
  assert.equal(closeReport({ ...base, rows: [{ ...row, quoteTime: day + ' 14:59:59' }] }), undefined);
  assert.equal(closeReport({ ...base, rows: [row, { ...row, quoteDate: '2026-11-05' }] }).count, 1);
});
console.log(`${count}/${count} daily summary tests passed`);
