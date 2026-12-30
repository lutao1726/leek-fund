// Recursive poller: serial runs, generation-based stale-callback rejection, dynamic delay and reschedule.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');

function loadScheduler() {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/shared/scheduler.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports, console, setTimeout, clearTimeout, require: () => { throw new Error('no deps'); } }, { filename: 'scheduler.ts' });
  return exports;
}
const { createPoller } = loadScheduler();

function fakeTimers() {
  let id = 0; const pending = new Map();
  return {
    timers: { setTimeout: (fn, ms) => { const handle = ++id; pending.set(handle, { fn, ms }); return handle; }, clearTimeout: handle => { pending.delete(handle); } },
    pending,
    async fire() {
      const [key, entry] = pending.entries().next().value || [];
      if (!entry) throw new Error('no pending timer');
      pending.delete(key);
      entry.fn();
    await Promise.resolve();
      return entry.ms;
    },
    delay: () => pending.size ? pending.values().next().value.ms : undefined,
  };
}
const tick = () => Promise.resolve();

const cases = [];
const test = (name, run) => cases.push([name, run]);

test('runs serially, waits for async completion before scheduling the next round', async () => {
  const f = fakeTimers(); const log = []; let release;
  const poller = createPoller({ intervalMs: 1000, timers: f.timers, run: async () => { log.push('start'); await new Promise(resolve => { release = resolve; }); log.push('end'); } });
  poller.start();
  assert.equal(f.delay(), 1000);
  assert.equal(log.length, 0, 'first run waits for the first interval');
  { const [key, entry] = f.pending.entries().next().value; f.pending.delete(key); entry.fn(); }
  await tick();
  assert.deepEqual(log, ['start']);
  await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.pending.size, 0, 'no next timer is scheduled while the current run is still in flight');
  release(); await tick(); await tick(); await tick(); await tick();
  assert.deepEqual(log, ['start', 'end']);
  assert.equal(f.delay(), 1000);
});

test('errors are reported and do not stop later rounds', async () => {
  const f = fakeTimers(); let runs = 0; const errors = [];
  const poller = createPoller({ intervalMs: 500, timers: f.timers, run: async () => { runs++; throw new Error('boom ' + runs); }, onError: error => errors.push(error.message) });
  poller.start();
  await f.fire(); await tick(); await tick();
  assert.equal(errors[0], 'boom 1');
  assert.equal(f.delay(), 500, 'next round is still scheduled after a failure');
  await f.fire(); await tick(); await tick();
  assert.equal(errors[1], 'boom 2');
  assert.equal(runs, 2);
  poller.stop();
});

test('stop cancels the pending timer and late callbacks from an older generation are ignored', async () => {
  const f = fakeTimers(); let runs = 0;
  const poller = createPoller({ intervalMs: 100, timers: f.timers, run: () => { runs++; } });
  poller.start();
  const stale = f.pending.entries().next().value;
  poller.stop();
  assert.equal(f.pending.size, 0);
  assert.equal(poller.running, false);
  stale[1].fn(); await tick();
  assert.equal(runs, 0, 'a stopped poller ignores callbacks that were already queued');
  poller.start();
  assert.equal(poller.running, true);
  assert.equal(f.delay(), 100);
  await f.fire(); await tick(); await tick();
  assert.equal(runs, 1);
  poller.stop();
});

test('nextDelay can back off outside trading hours; reschedule updates interval and re-arms the timer', async () => {
  const f = fakeTimers(); let trading = true; let runs = 0;
  const poller = createPoller({ intervalMs: 5000, timers: f.timers, run: () => { runs++; }, nextDelay: base => trading ? base : Math.min(60000, base * 100) });
  poller.start();
  await f.fire(); await tick(); await tick();
  assert.equal(f.delay(), 5000, 'trading hours use the base interval');
  trading = false;
  await f.fire(); await tick(); await tick();
  assert.equal(f.delay(), 60000, 'outside trading hours back off to the capped delay');
  poller.reschedule(8000);
  assert.equal(f.delay(), 8000, 'reschedule while idle re-arms using the new interval via nextDelay');
  trading = true;
  poller.reschedule(8000);
  assert.equal(f.delay(), 8000, 'reschedule re-arms immediately with the new base interval');
  poller.stop();

  const f2 = fakeTimers(); let finish;
  const p2 = createPoller({ intervalMs: 1000, timers: f2.timers, run: () => new Promise(resolve => { finish = resolve; }) });
  p2.start();
  { const [key, entry] = f2.pending.entries().next().value; f2.pending.delete(key); entry.fn(); } await tick(); await tick();
  p2.reschedule(3000);
  finish(); await tick(); await tick(); await tick();
  assert.equal(f2.delay(), 3000, 'reschedule during an in-flight run takes effect for the next delay');
  p2.stop();
});

test('start is idempotent and stop/start can be repeated safely', async () => {
  const f = fakeTimers(); let runs = 0;
  const poller = createPoller({ intervalMs: 10, timers: f.timers, run: () => { runs++; } });
  poller.start(); poller.start();
  assert.equal(f.pending.size, 1, 'double start does not create duplicate timers');
  await f.fire();
  assert.equal(runs, 1);
  poller.stop(); poller.stop();
  assert.equal(f.pending.size, 0);
});

(async () => {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.error('FAIL', name, error); }
  }
  console.log(`${cases.length - failed}/${cases.length} scheduler tests passed`);
  process.exitCode = failed ? 1 : 0;
})();
