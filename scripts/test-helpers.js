// Shared test infrastructure: fake VS Code host surface, in-memory configuration and module loader.
const assert = require('assert').strict;
const { loadTs, fakeConfiguration, fakeVscode, deferred, ROOT } = require('./lib/test-helpers');
const path = require('path');

const cases = [];
const test = (name, run) => cases.push([name, run]);

test('loadTs compiles a source module with strict mocks and reports unknown dependencies', () => {
  const events = loadTs('src/shared/events.ts', {});
  assert.equal(typeof events.events.emitConfig, 'function');
  assert.throws(() => loadTs('src/shared/aiSecrets.ts', {}), /Unexpected dependency/);
  const secrets = loadTs('src/shared/aiSecrets.ts', { './aiKeys': loadTs('src/shared/aiKeys.ts', {}) });
  secrets.setCachedAiKeys('a,b');
  assert.deepEqual(Array.from(secrets.getAiApiKeys()), ['a', 'b']);
});

test('fakeConfiguration reads namespaced and short keys, falls back and records updates', async () => {
  const cfg = fakeConfiguration({ 'leek-fund.interval': 5000, 'leek-fund.stocks': ['sh600519'] });
  const c = cfg.getConfiguration();
  assert.equal(c.get('leek-fund.interval', 999), 5000);
  assert.equal(c.get('interval', 999), 5000);
  assert.equal(c.get('leek-fund.missing', 'fallback'), 'fallback');
  await c.update('leek-fund.interval', 8000);
  assert.equal(c.get('interval', 0), 8000);
  assert.deepEqual(cfg.updates, [['leek-fund.interval', 8000]]);
});

test('fakeVscode exposes window messages, configuration and disposable events', async () => {
  const host = fakeVscode({ settings: { 'leek-fund.aiStockHistoryRange': '6m' } });
  await host.vscode.window.showWarningMessage('w1');
  await host.vscode.window.showErrorMessage('e1');
  await host.vscode.window.showInformationMessage('i1');
  assert.deepEqual(host.warnings, ['w1']);
  assert.deepEqual(host.errors, ['e1']);
  assert.deepEqual(host.messages, ['i1']);
  assert.equal(host.vscode.workspace.getConfiguration().get('leek-fund.aiStockHistoryRange'), '6m');
  const emitter = new host.vscode.EventEmitter();
  const seen = [];
  const sub = emitter.event(value => seen.push(value));
  emitter.fire(1); sub.dispose(); emitter.fire(2);
  assert.deepEqual(seen, [1]);
  let fired = 0;
  const d = host.vscode.workspace.onDidChangeConfiguration(() => fired++);
  host.events.emit('config'); d.dispose(); host.events.emit('config');
  assert.equal(fired, 1);
});

test('deferred resolves and rejects independently', async () => {
  const d = deferred();
  let got;
  d.promise.then(value => { got = value; });
  d.resolve('ok');
  await d.promise;
  assert.equal(got, 'ok');
  const r = deferred(); const pending = assert.rejects(r.promise, /boom/);
  r.reject(new Error('boom')); await pending;
});

(async () => {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.error('FAIL', name, error); }
  }
  console.log(`${cases.length - failed}/${cases.length} test helper tests passed`);
  process.exitCode = failed ? 1 : 0;
})();
