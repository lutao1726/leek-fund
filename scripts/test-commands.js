// Split command modules: registration names and behavior with an explicit fake VS Code host.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');

function loadTs(file, mocks) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, {
    exports, setTimeout, clearTimeout, console, Buffer, URL, AbortController,
    require: id => { if (id in mocks) return mocks[id]; throw new Error('Unexpected dependency ' + id); },
  }, { filename: file });
  return exports;
}

function host() {
  const handlers = {}; const calls = []; const warnings = []; const infos = []; let quickPickResult; let inputBoxResult;
  const vscode = {
    commands: { registerCommand: (name, fn) => { handlers[name] = fn; calls.push(['register', name]); return { dispose() {} }; } },
    window: {
      showQuickPick: async (items, options) => { calls.push(['quickPick', items, options]); return typeof quickPickResult === 'function' ? quickPickResult(items) : quickPickResult; },
      showWarningMessage: async message => { warnings.push(message); },
      showInformationMessage: async message => { infos.push(message); },
      showInputBox: async () => inputBoxResult,
      setStatusBarMessage: () => ({ dispose() {} }),
    },
  };
  const context = { subscriptions: [] };
  return { vscode, context, handlers, calls, warnings, infos, setQuickPick: value => { quickPickResult = value; }, setInput: value => { inputBoxResult = value; } };
}

const cases = [];
const test = (name, run) => cases.push([name, run]);

test('displayCommands registers its five commands and toggles state + settings consistently', () => {
  const h = host();
  const state = { remindSwitch: 1, kLineChartSwitch: 0, stockHeldTipShow: true, immersiveBackground: true };
  const writes = [];
  const LeekFundConfig = {
    setConfig: async (key, value) => { writes.push([key, value]); },
    getConfig: () => undefined,
    updateStatusBarStockCfg: async (list, cb) => { writes.push(['statusBarStock', list]); cb && cb(); },
  };
  const { registerDisplayCommands } = loadTs('src/commands/displayCommands.ts', {
    vscode: h.vscode, '../globalState': { default: state }, '../shared/leekConfig': { LeekFundConfig },
  });
  registerDisplayCommands(h.context, { stockService: { stockList: [] }, binanceQuotes: { items: [] } });
  for (const name of ['toggleRemindSwitch', 'toggleKLineChartSwitch', 'toggleStockHeldTipShow', 'changeStatusBarItem', 'immersiveBackground']) {
    assert.equal(typeof h.handlers['leek-fund.' + name], 'function', name + ' must be registered');
  }
  h.handlers['leek-fund.toggleRemindSwitch']();
  assert.equal(state.remindSwitch, 0);
  assert.deepEqual(writes.at(-1), ['leek-fund.stockRemindSwitch', 0]);
  h.handlers['leek-fund.toggleRemindSwitch'](1);
  assert.equal(state.remindSwitch, 1);
  h.handlers['leek-fund.toggleKLineChartSwitch']();
  assert.equal(state.kLineChartSwitch, 1);
  assert.deepEqual(writes.at(-1), ['leek-fund.stockKLineChartSwitch', 1]);
  h.handlers['leek-fund.toggleStockHeldTipShow']();
  assert.equal(state.stockHeldTipShow, false);
  assert.deepEqual(writes.at(-1), ['leek-fund.stockHeldTipShow', false]);
  h.handlers['leek-fund.immersiveBackground'](false);
  assert.equal(state.immersiveBackground, false);
  assert.deepEqual(writes.at(-1), ['leek-fund.immersiveBackground', false]);
});

test('changeStatusBarItem replaces, removes and rejects duplicates using cached quotes', async () => {
  const h = host();
  const writes = [];
  const LeekFundConfig = {
    setConfig: async () => {},
    getConfig: () => ['sh600000'],
    updateStatusBarStockCfg: async (list, cb) => { writes.push(list); cb && cb(); },
  };
  const { registerDisplayCommands } = loadTs('src/commands/displayCommands.ts', {
    vscode: h.vscode, '../globalState': { default: {} }, '../shared/leekConfig': { LeekFundConfig },
  });
  const stockList = [
    { id: 'sh600000', info: { code: 'sh600000', name: '浦发银行' } },
    { id: 'sh600519', info: { code: 'sh600519', name: '贵州茅台' } },
  ];
  registerDisplayCommands(h.context, { stockService: { stockList }, binanceQuotes: { items: [] } });
  const run = async value => { h.setQuickPick(value); h.handlers['leek-fund.changeStatusBarItem']('sh600000'); await new Promise(r => setImmediate(r)); };

  await run(items => { assert.deepEqual(Array.from(items.map(i => i.label)), ['删除', '贵州茅台'], 'current stock is excluded and 删除 is prepended'); return { label: '贵州茅台', description: 'sh600519' }; });
  assert.deepEqual(Array.from(writes.at(-1)), ['sh600519']);

  await run({ label: '删除', description: '-1' });
  assert.equal(writes.at(-1).length, 0, '删除 removes the slot');

  // selecting an already-present stock must warn and not write
  const before = writes.length;
  const h2 = host();
  const { registerDisplayCommands: reg2 } = loadTs('src/commands/displayCommands.ts', {
    vscode: h2.vscode, '../globalState': { default: {} },
    '../shared/leekConfig': { LeekFundConfig: { setConfig: async () => {}, getConfig: () => ['sh600000', 'sh600519'], updateStatusBarStockCfg: async list => { writes.push(list); } } },
  });
  reg2(h2.context, { stockService: { stockList }, binanceQuotes: { items: [] } });
  h2.setQuickPick({ label: '贵州茅台', description: 'sh600519' });
  h2.handlers['leek-fund.changeStatusBarItem']('sh600000');
  await new Promise(r => setImmediate(r));
  assert.equal(writes.length, before, 'duplicate selection must not persist');
  assert.match(h2.warnings.at(-1), /已在状态栏/);
});

test('marketCommands delegates to providers and registers all seven commands', async () => {
  const h = host();
  const log = [];
  const binanceProvider = { refresh: () => log.push('binance.refresh'), changeOrder: () => log.push('binance.changeOrder') };
  const binanceService = { getParis: async () => ['BTC_USDT', 'ETH_USDT'] };
  const forexProvider = { refresh: () => log.push('forex.refresh') };
  const cfg = [];
  const LeekFundConfig = {
    updateBinanceCfg: (pair, cb) => { cfg.push(['add', pair]); cb && cb(); },
    removeBinanceCfg: (id, cb) => { cfg.push(['remove', id]); cb && cb(); },
    setBinanceTopCfg: (id, cb) => { cfg.push(['top', id]); cb && cb(); },
  };
  const trend = [];
  const { registerMarketCommands } = loadTs('src/commands/marketCommands.ts', {
    vscode: h.vscode, '../shared/leekConfig': { LeekFundConfig }, '../webview/binanceTrend': { default: name => trend.push(name) },
  });
  registerMarketCommands(h.context, { binanceProvider, binanceService, forexProvider });
  for (const name of ['refreshBinance', 'addBinancePair', 'deletePair', 'setPairTop', 'binanceSort', 'binanceItemClick', 'refreshForex']) {
    assert.equal(typeof h.handlers['leek-fund.' + name], 'function', name + ' must be registered');
  }
  h.handlers['leek-fund.refreshBinance']();
  h.handlers['leek-fund.binanceSort']();
  h.handlers['leek-fund.refreshForex']();
  assert.deepEqual(log, ['binance.refresh', 'binance.changeOrder', 'forex.refresh']);

  h.setQuickPick('ETH_USDT');
  await h.handlers['leek-fund.addBinancePair']();
  await new Promise(r => setImmediate(r));
  assert.deepEqual(Array.from(cfg.at(-1)), ['add', 'ETH_USDT']);

  h.handlers['leek-fund.deletePair']({ id: 'BTC_USDT' });
  assert.deepEqual(Array.from(cfg.at(-1)), ['remove', 'BTC_USDT']);
  h.handlers['leek-fund.setPairTop']({ id: 'ETH_USDT' });
  assert.deepEqual(Array.from(cfg.at(-1)), ['top', 'ETH_USDT']);
  h.handlers['leek-fund.binanceItemClick']('BTC_USDT', '比特币');
  assert.deepEqual(trend, ['比特币']);
});

test('newsCommands registers five commands and drives add/delete/cookie flows', async () => {
  const h = host();
  const flush = () => new Promise(r => setImmediate(r));
  let userIds = ['111']; const writes = []; const refreshed = []; const opened = []; const saved = [];
  const LeekFundConfig = {
    getConfig: () => userIds,
    setConfig: async (key, value) => { writes.push([key, Array.from(value)]); userIds = value; },
  };
  const { registerNewsCommands } = loadTs('src/commands/newsCommands.ts', {
    vscode: h.vscode, '../shared/leekConfig': { LeekFundConfig },
    '../explorer/newsService': { normalizeXueQiuUserId: value => /^\d+$/.test(String(value).trim()) ? String(value).trim() : undefined },
    '../service/aiSecretStore': { saveXueqiuCookie: async cookie => { saved.push(cookie); } },
    '../webview/news': { default: (...args) => opened.push(args) },
  });
  const newsService = { id: 'newsService' }; const newsProvider = { refresh: () => refreshed.push(1) };
  registerNewsCommands(h.context, { newsService, newsProvider });
  for (const name of ['newItemClick', 'viewUserTimeline', 'addNews', 'deleteUser', 'setXueqiuCookie']) {
    assert.equal(typeof h.handlers['leek-fund.' + name], 'function', name + ' must be registered');
  }
  h.handlers['leek-fund.newItemClick']('张三', '222');
  assert.deepEqual(opened[0], [newsService, '222', '张三']);
  h.handlers['leek-fund.viewUserTimeline']({ label: '李四', id: '333' });
  assert.deepEqual(opened[1], [newsService, '333', '李四', true]);

  h.setInput('not-a-user');
  h.handlers['leek-fund.addNews'](); await flush(); await flush();
  assert.equal(writes.length, 0, 'invalid input must not write settings');

  h.setInput('111');
  h.handlers['leek-fund.addNews'](); await flush(); await flush();
  assert.equal(writes.length, 0, 'existing user is rejected before writing');
  assert.match(h.infos.at(-1), /已存在/);

  h.setInput('444');
  h.handlers['leek-fund.addNews'](); await flush(); await flush(); await flush();
  assert.deepEqual(Array.from(writes.at(-1)), ['leek-fund.newsUserIds', ['111', '444']]);
  assert.equal(refreshed.length, 1, 'successful add refreshes the news provider');

  h.handlers['leek-fund.deleteUser']({ id: '111' }); await flush(); await flush();
  assert.deepEqual(Array.from(writes.at(-1)), ['leek-fund.newsUserIds', ['444']]);
  assert.equal(refreshed.length, 2);

  h.setInput('   ');
  h.handlers['leek-fund.setXueqiuCookie'](); await flush(); await flush();
  assert.equal(saved.length, 0, 'blank cookie is ignored');
  h.setInput('  xq_a_token=abc;  ');
  h.handlers['leek-fund.setXueqiuCookie'](); await flush(); await flush(); await flush();
  assert.deepEqual(saved, ['xq_a_token=abc;']);
  assert.equal(refreshed.length, 3, 'saved cookie refreshes the news provider');
});

test('stockCommands registers 15 commands and delegates moves, removals and AI analysis', async () => {
  const h = host();
  const flush = () => new Promise(r => setImmediate(r));
  const log = []; const writes = []; const viewCalls = []; const trend = []; const researchCalls = [];
  const LeekFundConfig = {
    cleanStocksCfg: cb => { log.push('clean'); cb && cb(); },
    removeStockCfg: (code, cb) => { writes.push(['removeStock', code]); cb && cb(); },
    addStockToBarCfg: (code, cb) => { writes.push(['addToBar', code]); cb && cb(); },
    updateStockCfg: (code, cb) => { writes.push(['updateStock', code]); cb && cb(); },
    setStockTopCfg: (code, cb) => { writes.push(['top', code]); cb && cb(); },
    setStockListTopCfg: (codes, cb) => { writes.push(['listTop', Array.from(codes)]); cb && cb(); },
    setStockUpCfg: (code, cb) => { writes.push(['up', code]); cb && cb(); },
    setStockDownCfg: (code, cb) => { writes.push(['down', code]); cb && cb(); },
  };
  const { registerStockCommands } = loadTs('src/commands/stockCommands.ts', {
    vscode: h.vscode, '../shared/leekConfig': { LeekFundConfig },
    '../service/stockGroups': { stockGroups: { move: async (codes, group) => log.push(['groupMove', Array.from(codes), group]) } },
    '../service/research': { research: { startStock: (code, name) => { researchCalls.push([code, name]); return { id: 'job-1' }; } } },
    '../webview/leekCenterView': { default: (...args) => viewCalls.push(args) },
    '../webview/fundFlow': { default: () => log.push('fundFlow'), mainFundFlow: () => log.push('mainFundFlow') },
    '../webview/setStockPrice': { default: s => log.push(['setStockPrice', s]) },
    '../webview/stockTrend': { default: (...args) => trend.push(['trend', ...args]) },
    '../webview/stockTrendPic': { default: (...args) => trend.push(['pic', ...args]) },
  });
  const refreshed = []; let manualMoveResult = true; const moved = [];
  const stockProvider = {
    refresh: () => refreshed.push(1), changeOrder: () => log.push('changeOrder'),
    groupId: () => 'g1', moveManual: async (code, offset) => { moved.push([code, offset]); return manualMoveResult; },
  };
  const stockList = [
    { id: 'sh600000', info: { code: 'sh600000', name: '浦发银行', industry: '银行' } },
    { id: 'sh600519', info: { code: 'sh600519', name: '贵州茅台', industry: '白酒' } },
  ];
  const stockService = { stockList, getStockSuggestList: async () => [] };
  const binanceRefreshed = [];
  const binanceProvider = { refresh: () => binanceRefreshed.push(1) };
  registerStockCommands(h.context, { stockService, stockProvider, binanceProvider });
  for (const name of ['refreshStock', 'deleteStock', 'addStockToBar', 'addStock', 'sortStock', 'leekCenterView', 'stockItemClick', 'viewFundFlow', 'viewMainFundFlow', 'setStockTop', 'setStockIndustryTop', 'setStockUp', 'setStockDown', 'aiStockAnalysis', 'setStockPrice', 'stockTrendPic']) {
    assert.equal(typeof h.handlers['leek-fund.' + name], 'function', name + ' must be registered');
  }
  h.handlers['leek-fund.refreshStock']();
  assert.equal(binanceRefreshed.length, 1);
  assert.equal(log.at(-1), 'clean');
  h.handlers['leek-fund.deleteStock']({ info: { code: 'sh600000' } });
  assert.deepEqual(Array.from(writes.at(-1)), ['removeStock', 'sh600000']);
  h.handlers['leek-fund.addStockToBar']({ info: { code: 'sh600000' } });
  assert.deepEqual(Array.from(writes.at(-1)), ['addToBar', 'sh600000']);
  h.handlers['leek-fund.sortStock']();
  assert.equal(log.at(-1), 'changeOrder');
  h.handlers['leek-fund.stockItemClick']('sh600000', '浦发银行', 'text', 'sh600000');
  assert.deepEqual(trend.at(-1), ['trend', 'sh600000', '浦发银行', 'sh600000']);
  h.handlers['leek-fund.viewFundFlow']();
  assert.equal(log.at(-1), 'fundFlow');
  h.handlers['leek-fund.viewMainFundFlow']();
  assert.equal(log.at(-1), 'mainFundFlow');

  // moveManual returning true means the manual order already handled it; config fallback is skipped
  await h.handlers['leek-fund.setStockTop']({ info: { code: 'sh600000' } });
  assert.deepEqual(Array.from(moved.at(-1)), ['sh600000', 0]);
  const writesBefore = writes.length;
  manualMoveResult = false;
  await h.handlers['leek-fund.setStockUp']({ info: { code: 'sh600000' } });
  assert.deepEqual(Array.from(writes.at(-1)), ['up', 'sh600000']);
  await h.handlers['leek-fund.setStockDown']({ info: { code: 'sh600000' } });
  assert.deepEqual(Array.from(writes.at(-1)), ['down', 'sh600000']);
  assert(writes.length > writesBefore);

  h.handlers['leek-fund.setStockIndustryTop']({ id: '白酒' });
  assert.deepEqual(Array.from(writes.at(-1)), ['listTop', ['sh600519']]);

  h.handlers['leek-fund.aiStockAnalysis']({ info: { code: 'sh600000', name: '浦发银行' } });
  assert.deepEqual(researchCalls, [['sh600000', '浦发银行']]);
  assert.deepEqual(viewCalls.at(-1), [stockService, '/research?job=job-1']);

  h.handlers['leek-fund.setStockPrice']();
  assert.deepEqual(log.at(-1), ['setStockPrice', stockService]);
  h.handlers['leek-fund.stockTrendPic']({ info: { code: 'sh600000', name: '浦发银行', type: 'sh', symbol: '600000' } });
  assert.deepEqual(trend.at(-1), ['pic', 'sh600000', '浦发银行', 'sh600000']);
});

test('registerViewEvent wires all command groups and palette toggles delegate to StatusBar', () => {
  const h = host();
  const groupCalls = [];
  const group = name => (...args) => { groupCalls.push([name, args.length]); };
  const classStub = class {};
  const { registerViewEvent, registerCommandPaletteEvent } = loadTs('src/registerCommand.ts', {
    vscode: h.vscode,
    './explorer/binanceQuotes': { binanceQuotes: { items: [] } },
    './commands/settingsTransfer': { registerSettingsTransferCommands: group('settingsTransfer') },
    './commands/displayCommands': { registerDisplayCommands: group('display') },
    './commands/marketCommands': { registerMarketCommands: group('market') },
    './commands/newsCommands': { registerNewsCommands: group('news') },
    './commands/stockCommands': { registerStockCommands: group('stock') },
    './commands/settingEntryCommands': { registerSettingEntryCommands: group('settingEntry') },
    './explorer/binanceProvider': { BinanceProvider: classStub },
    './explorer/binanceService': { default: classStub },
    './explorer/forexProvider': { ForexProvider: classStub },
    './explorer/newsProvider': { NewsProvider: classStub },
    './explorer/newsService': { NewsService: classStub },
    './explorer/stockProvider': { StockProvider: classStub },
    './explorer/stockService': { default: classStub },
    './output/flash-news/FlashNewsOutputServer': { default: classStub },
    './shared/leekConfig': { LeekFundConfig: { getConfig: () => true, setConfig: async () => {} } },
    './webview/leekCenterView': { default: () => {} },
    './statusbar/statusBar': { StatusBar: classStub },
  });
  const stockService = { stockList: [] };
  registerViewEvent(h.context, stockService, { refresh() {} }, { refresh() {} }, { markRead() {} }, { refresh() {} }, { refresh() {} });
  assert.deepEqual(groupCalls.map(item => item[0]), ['stock', 'news', 'market', 'settingEntry', 'display', 'settingsTransfer'], 'all command groups are registered in order');
  for (const name of ['toggleFlashNews', 'refreshFollow', 'flash-news-show', 'xuangubaoNews', 'setAiStockHistoryRange', 'openAiConfig']) {
    assert.equal(typeof h.handlers['leek-fund.' + name], 'function', name + ' must be registered by registerViewEvent');
  }
  h.handlers['leek-fund.refreshFollow']();
  assert.equal(h.infos.at(-1), '刷新成功');

  const toggled = [];
  const statusbar = { toggleStatusBarIconVisibility: () => toggled.push('icon'), toggleVisibility: () => toggled.push('bar'), toggleStockBarVisibility: () => toggled.push('stock') };
  const before = Object.keys(h.handlers).length;
  registerCommandPaletteEvent(h.context, statusbar);
  assert.equal(Object.keys(h.handlers).length, before + 3);
  h.handlers['leek-fund.toggleStatusBarIconVisibility']();
  h.handlers['leek-fund.toggleStatusBarVisibility']();
  h.handlers['leek-fund.toggleStockBarVisibility']();
  assert.deepEqual(toggled, ['icon', 'bar', 'stock']);
});

test('settingsTransfer registers export/import commands without touching disk until invoked', () => {
  const h = host();
  const { registerSettingsTransferCommands } = loadTs('src/commands/settingsTransfer.ts', {
    vscode: { ...h.vscode, Uri: { file: p => ({ fsPath: p }) }, workspace: { workspaceFolders: undefined, getConfiguration: () => ({}), fs: {} } },
    os: { homedir: () => '/home/tester' },
    '../globalState': { default: { context: {} } },
    '../shared/settingsPath': { resolveSettingsPath: (file, folders, home) => path.join(folders ? folders[0].uri.fsPath : path.join(home, 'Downloads'), file) },
    '../shared/log': { default: { error() {}, info() {}, warn() {}, debug() {} } },
  });
  registerSettingsTransferCommands(h.context);
  assert.equal(typeof h.handlers['leek-fund.exportSettings'], 'function');
  assert.equal(typeof h.handlers['leek-fund.importSettings'], 'function');
  assert.equal(h.context.subscriptions.length, 2);
});

test('settingsTransfer exports supported leek-fund keys and imports only supported keys', async () => {
  const h = host();
  const properties = { 'leek-fund.interval': {}, 'leek-fund.stocks': {}, 'leek-fund.unknown': {} };
  const settings = { 'leek-fund.interval': 5000, 'leek-fund.stocks': ['sh600519'], 'other.setting': 1 };
  const updates = []; const written = new Map(); const messages = [];
  const workspaceConfig = {
    get: key => settings[key],
    inspect: () => ({ globalValue: undefined }),
    update: async (key, value) => { updates.push([key, value]); settings[key] = value; },
  };
  const vscode = {
    ...h.vscode,
    window: {
      ...h.vscode.window,
      showSaveDialog: async () => ({ fsPath: '/tmp/out.json' }),
      showOpenDialog: async () => [{ fsPath: '/tmp/in.json' }],
      showInformationMessage: async (msg, ...items) => { messages.push(msg); return items.includes('确认导入') ? '确认导入' : undefined; },
      showErrorMessage: async msg => { messages.push('ERROR:' + msg); },
    },
    Uri: { file: p => ({ fsPath: p }) },
    workspace: {
      workspaceFolders: undefined,
      getConfiguration: () => workspaceConfig,
      fs: {
        writeFile: async (uri, buf) => { written.set(uri.fsPath, buf.toString('utf8')); },
        readFile: async uri => Buffer.from(written.get(uri.fsPath) || '{}'),
      },
    },
  };
  const { registerSettingsTransferCommands } = loadTs('src/commands/settingsTransfer.ts', {
    vscode, os: { homedir: () => '/home/tester' },
    '../globalState': { default: { context: { extension: { packageJSON: { contributes: { configuration: { properties } } } } } } },
    '../shared/settingsPath': { resolveSettingsPath: (file, folders, home) => path.join(home, 'Downloads', file) },
    '../shared/log': { default: { error() {}, info() {}, warn() {}, debug() {} } },
  });
  registerSettingsTransferCommands(h.context);
  await h.handlers['leek-fund.exportSettings']();
  assert(written.has('/tmp/out.json'), 'export did not write the file; messages=' + JSON.stringify(messages));
  const exported = JSON.parse(written.get('/tmp/out.json'));
  assert.deepEqual(Object.keys(exported).sort(), ['leek-fund.interval', 'leek-fund.stocks'], 'only configured leek-fund keys with values are exported');
  assert.equal(exported['leek-fund.interval'], 5000);

  written.set('/tmp/in.json', JSON.stringify({ 'leek-fund.interval': 8000, 'leek-fund.notSupported': true, 'other.setting': 2 }));
  await h.handlers['leek-fund.importSettings']();
  assert.deepEqual(updates, [['leek-fund.interval', 8000]], 'unsupported leek-fund keys and foreign keys are skipped');
  assert(messages.some(m => /导入完成：成功 1 项/.test(m)));
});

test('every command declared in package.json is registered somewhere in src', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));
  const declared = pkg.contributes.commands.map(item => item.command);
  assert(declared.length > 40, 'manifest should declare the extension commands');
  const sources = [];
  (function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else if (full.endsWith('.ts')) sources.push(fs.readFileSync(full, 'utf8'));
    }
  })(path.resolve(__dirname, '../src'));
  const text = sources.join('\n');
  // registerStockTools.ts registers ids through a `leek-fund.${id}` template, so short ids also count.
  const missing = declared.filter(id => {
    if (text.includes("'" + id + "'")) return false;
    const short = id.replace(/^leek-fund\./, '');
    return !new RegExp("register\\(['\"]" + short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "['\"]").test(text);
  });
  assert.deepEqual(missing, [], 'commands declared in package.json but not registered in src: ' + missing.join(', '));
});

(async () => {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.error('FAIL', name, error); }
  }
  console.log(`${cases.length - failed}/${cases.length} command module tests passed`);
  process.exitCode = failed ? 1 : 0;
})();
