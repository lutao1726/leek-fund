// US market session windows extracted from StockService (pure function over moment-timezone instances).
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');
const moment = require('moment-timezone');

const mod = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/explorer/marketSession.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: mod, require: () => { throw new Error('no deps'); } }, { filename: 'marketSession.ts' });
const { usMarketSessions } = mod;

const at = (h, m) => moment.tz({ hour: h, minute: m, second: 0, millisecond: 0 }, 'America/New_York');
const cases = [];
const test = (name, run) => cases.push([name, run]);

test('pre-market window is 04:00–09:30 New York time', () => {
  assert.equal(usMarketSessions(at(3, 59)).pre, false);
  assert.equal(usMarketSessions(at(4, 0)).pre, false, 'moment isBetween is exclusive at the lower bound');
  assert.equal(usMarketSessions(at(4, 1)).pre, true);
  assert.equal(usMarketSessions(at(9, 29)).pre, true);
  assert.equal(usMarketSessions(at(9, 30)).pre, false);
});

test('regular session window is 09:30–16:00 New York time', () => {
  assert.equal(usMarketSessions(at(9, 29)).main, false);
  assert.equal(usMarketSessions(at(9, 31)).main, true);
  assert.equal(usMarketSessions(at(12, 0)).main, true);
  assert.equal(usMarketSessions(at(16, 0)).main, false);
});

test('after-hours window is 16:00–20:00 New York time', () => {
  assert.equal(usMarketSessions(at(15, 59)).after, false);
  assert.equal(usMarketSessions(at(16, 1)).after, true);
  assert.equal(usMarketSessions(at(19, 59)).after, true);
  assert.equal(usMarketSessions(at(20, 0)).after, false);
});

test('windows are mutually exclusive across the day and follow DST in New York', () => {
  for (const [h, m] of [[2, 0], [4, 30], [9, 30], [12, 0], [16, 0], [19, 0], [22, 0]]) {
    const s = usMarketSessions(at(h, m));
    assert.equal([s.pre, s.main, s.after].filter(Boolean).length <= 1, true, `at ${h}:${m}`);
  }
  // 2026-07-01 is EDT (UTC-4): 09:30 New York == 13:30 UTC
  const summer = moment.utc('2026-07-01T13:31:00Z').tz('America/New_York');
  assert.equal(usMarketSessions(summer).main, true);
  // 2026-01-15 is EST (UTC-5): 09:30 New York == 14:30 UTC
  const winter = moment.utc('2026-01-15T14:29:00Z').tz('America/New_York');
  assert.equal(usMarketSessions(winter).main, false);
  assert.equal(usMarketSessions(moment.utc('2026-01-15T14:31:00Z').tz('America/New_York')).main, true);
});

(async () => {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.error('FAIL', name, error); }
  }
  console.log(`${cases.length - failed}/${cases.length} market session tests passed`);
  process.exitCode = failed ? 1 : 0;
})();
