const assert = require('assert').strict, fs = require('fs'), ts = require('typescript');
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: file }).outputText, file);
const { fitAgentEvidence } = require('../src/shared/agentEvidence.ts');
const { agentHistoryEvidenceContext } = require('../src/shared/agentHistoryEvidence.ts');
const cases = [], test = (name, run) => cases.push([name, run]);
const fit = (tool, input, limit) => {
  const original = JSON.stringify(input), output = fitAgentEvidence(tool, input, limit);
  assert(output.length <= limit); assert.equal(JSON.stringify(input), original); return JSON.parse(output);
};
const item = i => ({ code: `sh${600000 + i}`, name: '完整记录🌱"\\'.repeat(8), publishedAt: '2026-12-01T06:00:00Z', summary: '原始新闻'.repeat(40) });

test('event budget retains distinct categories and their newest complete records', () => {
  const items = Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, category: '股权质押', publishedAt: '2026-11-27', summary: '完整统计'.repeat(50) }));
  items.push({ id: 'buyback', category: '股票回购', publishedAt: '2026-01-01', summary: '完整回购条目' });
  const result = fit('events', { items, fetchedAt: '2026-12-02T01:00:00Z', partial: true, notes: ['调研缺失'] }, 1400);
  assert(result.items.length < items.length); assert(result.items.some(item => item.id === 'buyback')); assert(result.items.some(item => item.id === 'p0'));
  assert.equal(result.partial, true); assert.deepEqual(result.notes, ['调研缺失']);
  assert.equal(result.evidenceBudget.counts[0].available, 21); assert.equal(result.evidenceBudget.counts[0].returned, result.items.length);
});

test('complete news records retain provenance, dates and explicit sample counts after JSON escaping', () => {
  const input = { source: '近期快讯样本', fetchedAt: '2026-12-01T06:01:00Z', stale: true, items: Array.from({ length: 30 }, (_, i) => item(i)) };
  const result = fit('news', input, 2000);
  assert(result.items.length > 0 && result.items.length < 30); assert.equal(result.source, input.source); assert.equal(result.stale, true);
  assert.equal(result.fetchedAt, input.fetchedAt); assert.deepEqual(result.items, input.items.slice(0, result.items.length));
  assert.deepEqual(result.evidenceBudget.counts, [{ path: 'items', available: 30, returned: result.items.length }]);
  assert(!Object.hasOwn(result, 'excerpt'));
});
test('history preserves all-record statistics and keeps the newest whole records with accurate dates', () => {
  const input = { source: { status: 'available', fetchedAt: '2026-12-01T06:00:00Z' }, summary: { samples: 80, average60: 50.5 },
    coverage: { validRecords: 80, firstDate: '2026-09-01', lastDate: '2026-11-22', returnedRecords: 22, budgetLimited: true },
    rows: Array.from({ length: 22 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, '0')}`, close: 1.1234567890123456 + i, open: 2, high: 3, low: 1, volume: 1e12 + i })) };
  const result = fit('history', input, 1500);
  assert(result.rows.length > 0 && result.rows.length < 22); assert.deepEqual(result.summary, input.summary);
  assert.equal(result.coverage.validRecords, 80); assert.equal(result.coverage.firstDate, input.coverage.firstDate);
  assert.deepEqual(result.rows, input.rows.slice(-result.rows.length)); assert.equal(result.coverage.returnedRecords, result.rows.length);
  assert.equal(result.coverage.returnedFirstDate, result.rows[0].date); assert.equal(result.coverage.returnedLastDate, '2026-11-22');
});
test('board constituent counts reflect visible records while original sampled and total counts survive', () => {
  const input = { code: 'BK0475', quote: { stale: true, data: { code: 'BK0475', rising: 20, falling: 10 } },
    constituents: { total: 200, sampled: 100, returned: 30, page: 1, items: Array.from({ length: 30 }, (_, i) => item(i)) }, limitations: ['排序样本不能外推整体'] };
  const result = fit('board', input, 2000);
  assert(result.constituents.returned > 0 && result.constituents.returned < 30);
  assert.equal(result.constituents.returned, result.constituents.items.length); assert.equal(result.constituents.sampled, 100);
  assert.equal(result.constituents.total, 200); assert.equal(result.constituents.budgetLimited, true); assert.deepEqual(result.quote, input.quote);
});
test('separate sector rankings retain representation and source closing dates instead of becoming raw excerpts', () => {
  const ranks = () => Object.fromEntries(['rising', 'falling', 'inflow'].map(rank => [rank, Array.from({ length: 5 }, (_, i) => ({ code: `BK100${i}`, name: '板块'.repeat(40), percent: i }))]));
  const input = { fetchedAt: '2026-12-01T06:00:00Z', stale: true, source: '排名样本', data: { industry: ranks(), concept: ranks(), closedDate: '2026-11-30', storedDates: 2, partial: true }, limitations: ['概念可能重叠'] };
  const result = fit('sectors', input, 2300);
  assert.equal(result.data.closedDate, input.data.closedDate); assert.equal(result.data.partial, true);
  assert(result.evidenceBudget.counts.every(c => c.returned > 0 && c.returned < c.available));
});
test('portfolio samples keep matching quotes and preserve full-portfolio currency exposure', () => {
  const positions = Array.from({ length: 30 }, (_, i) => ({ code: item(i).code, name: item(i).name, quantity: i + 1 }));
  const input = { positions, quotes: positions.map(p => ({ code: p.code, price: 100 })), exposure: { currencies: [{ currency: 'CNY', count: 30, marketValue: 46500 }], missingQuotes: [] } };
  const result = fit('portfolio', input, 1800);
  assert(result.positions.length > 0 && result.positions.length < 30); assert.deepEqual(result.exposure, input.exposure);
  assert.deepEqual(result.quotes.map(q => q.code), result.positions.map(p => p.code));
});
test('quote prose is omitted as complete fields with explicit names while identity and price remain intact', () => {
  const input = { fetchedAt: '2026-12-01T06:00:00Z', stale: false, data: { code: 'sh600519', name: '个股', quote: { price: 100, quoteTime: '2026-12-01T05:59:00Z' }, description: '原始公司资料'.repeat(3000), company: '公司', mainBusiness: '业务', concepts: ['概念'] } };
  const result = fit('quote', input, 1500);
  assert.equal(result.data.description, undefined); assert(result.evidenceBudget.omittedFields.includes('data.description'));
  assert.deepEqual(result.data.quote, input.data.quote); assert.equal(result.data.code, 'sh600519');
});
test('unsupported oversized shapes or essential metadata return explicit unavailability without a partial record', () => {
  const result = fit('news', { source: '来源'.repeat(5000), items: [item(0)] }, 256);
  assert.equal(result.unavailable, true); assert.equal(result.budgetLimited, true); assert.equal(result.items, undefined);
  assert.equal(fit('unknown', { text: '🌱"\\'.repeat(10000) }, 256).unavailable, true);
  assert.throws(() => fitAgentEvidence('news', {}, 0));
});
test('small evidence remains byte-for-byte unchanged and missing arrays never become invented records', () => {
  const value = { unavailable: true, reason: '源不可用' };
  assert.equal(fitAgentEvidence('history', value, 8000), JSON.stringify(value));
  assert.deepEqual(fit('news', value, 256), value);
});
const savedTrace = (id, content, extra = {}) => ({ id, tool: 'news', input: { code: 'sh600519' }, at: '2026-11-30T06:00:00Z', content: JSON.stringify(content), ...extra });
test('history serializes complete structured evidence and retains later identifiers, original times and inputs', () => {
  const traces = Array.from({ length: 12 }, (_, i) => savedTrace('E' + i, { fetchedAt: '2026-11-30T05:00:00Z', source: '历史快讯', items: Array.from({ length: 30 }, (_, n) => ({ title: String(n), text: '历史资料🌱"\\'.repeat(20) })) }));
  const before = JSON.stringify(traces), encoded = agentHistoryEvidenceContext(traces, '继续核对');
  assert(encoded.length <= 8000); const result = JSON.parse(encoded); assert.equal(result.historical, true);
  assert.equal(result.availableTraces, 12); assert.equal(result.returnedTraces, 12); assert.equal(result.omittedTraces, 0);
  assert.deepEqual(new Set(result.traces.map(t => t.evidenceId)), new Set(traces.map(t => t.id)));
  result.traces.forEach(t => { assert.equal(t.recordedAt, traces[0].at); assert.deepEqual(t.input, traces[0].input); assert(!Object.hasOwn(t.data, 'excerpt')); });
  assert.equal(JSON.stringify(traces), before);
});
test('cited historical evidence gets priority without dropping the identities of other ordinary snapshots', () => {
  const data = { fetchedAt: '2026-11-30T05:00:00Z', items: Array.from({ length: 50 }, (_, i) => ({ title: String(i), text: '原文'.repeat(50) })) };
  const result = JSON.parse(agentHistoryEvidenceContext([savedTrace('E1', data), savedTrace('E2', data), savedTrace('E3', data)], '请复核 [E3]', 4000));
  assert.equal(result.traces[0].evidenceId, 'E3'); assert.equal(result.returnedTraces, 3);
  assert(result.traces[0].data.items.length > result.traces[1].data.items.length);
});
test('history preserves failure state and whole legacy text without treating malformed prefixes as JSON facts', () => {
  const traces = [savedTrace('Efailed', { unavailable: true, reason: '源失败' }, { error: true }), savedTrace('Eleg', {}, { content: '历史普通文本🌱' })];
  const result = JSON.parse(agentHistoryEvidenceContext(traces, ''));
  assert.equal(result.traces[0].callFailed, true); assert.equal(result.traces[0].data.unavailable, true);
  assert.deepEqual(result.traces[1].data, { legacyText: true, text: '历史普通文本🌱' });
  const longLegacy = JSON.parse(agentHistoryEvidenceContext([savedTrace('E1', {}, { content: '{"broken":' + '资料🌱'.repeat(10000) })], '', 1000));
  assert.equal(longLegacy.traces[0].data.unavailable, true); assert(!Object.hasOwn(longLegacy.traces[0].data, 'excerpt'));
});
test('oversized historical inputs are explicitly omitted while usable citation identity survives', () => {
  const result = JSON.parse(agentHistoryEvidenceContext([savedTrace('E1', { price: 100 }, { input: { query: '超长参数'.repeat(2000) } })], '', 1500));
  assert.equal(result.returnedTraces, 1); assert.equal(result.traces[0].evidenceId, 'E1'); assert.equal(result.traces[0].input, undefined);
  assert.equal(result.traces[0].inputOmitted, true); assert.equal(result.traces[0].data.price, 100);
});
test('historical metadata that cannot fit is counted as omitted rather than cut midway', () => {
  const output = agentHistoryEvidenceContext([savedTrace('E' + 'x'.repeat(2000), { price: 100 })], '', 512);
  assert(output.length <= 512); const result = JSON.parse(output); assert.equal(result.availableTraces, 1); assert.equal(result.returnedTraces, 0); assert.equal(result.omittedTraces, 1);
  assert.throws(() => agentHistoryEvidenceContext([], '', 100));
});
let failed = 0;
for (const [name, run] of cases) { try { run(); console.log('PASS', name); } catch (error) { failed++; console.error('FAIL', name, error); } }
console.log(`${cases.length - failed}/${cases.length} evidence budget tests passed`); process.exitCode = failed ? 1 : 0;
