// AppState: explicit defaults, mutability through the default singleton, isolation and reset.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');

function loadState() {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/globalState.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, {
    exports,
    require: id => {
      if (id === './shared/constant') return { DEFAULT_LABEL_FORMAT: { statusBarLabelFormat: '${name}' } };
      if (id === 'vscode') return {};
      throw new Error('Unexpected dependency ' + id);
    },
  }, { filename: 'globalState.ts' });
  return exports;
}

const cases = [];
const test = (name, run) => cases.push([name, run]);
const { default: globalState, AppState } = loadState();

test('defaults are explicit and stable for a fresh state instance', () => {
  const state = new AppState();
  assert.equal(state.iconType, 'arrow');
  assert.equal(state.showEarnings, 1);
  assert.equal(state.remindSwitch, 1);
  assert.equal(state.kLineChartSwitch, 0);
  assert.equal(state.newsIntervalTime, 20000);
  assert.equal(state.stockHeldTipShow, true);
  assert.equal(state.isHolidayChina, false);
  assert.equal(state.showStockErrorInfo, true);
  assert.equal(state.immersiveBackground, true);
  assert.equal(state.isDevelopment, false);
  assert.equal(state.stockPriceCacheDate, '2020-10-30');
  assert.deepEqual(Array.from(state.forexList), []);
  assert.equal(state.xuanGuBaoNews.next_cursor, '');
  assert.equal(state.xuanGuBaoNews.allDayMessages.length, 0);
  assert(typeof state.deviceId === 'string' && state.deviceId.length > 8);
  assert.equal(state.labelFormat.statusBarLabelFormat, '${name}');
});

test('the default export is a mutable singleton shared by consumers', () => {
  globalState.showEarnings = 0;
  globalState.aStockCount = 3;
  globalState.stockPrice = { sh600519: { amount: 10 } };
  assert.equal(globalState.showEarnings, 0);
  assert.equal(globalState.aStockCount, 3);
  assert.equal(globalState.stockPrice.sh600519.amount, 10);
  assert.notEqual(globalState.deviceId, undefined);
});

test('instances are isolated from each other and from the singleton', () => {
  const a = new AppState(); const b = new AppState();
  a.showEarnings = 0; a.xuanGuBaoNews.messages.push({ id: 1 });
  assert.equal(b.showEarnings, 1);
  assert.equal(b.xuanGuBaoNews.messages.length, 0);
  assert.equal(globalState.xuanGuBaoNews.messages.length, 0);
});

test('reset restores defaults but keeps context', () => {
  const state = new AppState();
  const context = { subscriptions: [] };
  state.context = context;
  state.iconType = 'food'; state.showEarnings = 0; state.isHolidayChina = true;
  state.stockPrice = { x: 1 }; state.forexList = [{ info: {} }];
  state.xuanGuBaoNews.messages.push({ id: 9 });
  state.reset();
  assert.equal(state.iconType, 'arrow');
  assert.equal(state.showEarnings, 1);
  assert.equal(state.isHolidayChina, false);
  assert.equal(Object.keys(state.stockPrice).length, 0);
  assert.equal(state.forexList.length, 0);
  assert.equal(state.xuanGuBaoNews.messages.length, 0);
  assert.equal(state.context, context);
  // reset the shared singleton back to defaults for other modules loaded later in the same process
  globalState.reset();
});

(async () => {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.error('FAIL', name, error); }
  }
  console.log(`${cases.length - failed}/${cases.length} app state tests passed`);
  process.exitCode = failed ? 1 : 0;
})();
