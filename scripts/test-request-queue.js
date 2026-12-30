// LatestRequestQueue: serial execution, coalescing of the latest identical key, version supersede.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');

const mod = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/explorer/requestQueue.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: mod, require: () => { throw new Error('no deps'); } }, { filename: 'requestQueue.ts' });
const { LatestRequestQueue } = mod;

const deferred = () => { let resolve, reject; const promise = new Promise((ok, no) => { resolve = ok; reject = no; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
const cases = [];
const test = (name, run) => cases.push([name, run]);

test('coalesces repeated submissions of the latest identical key while it is pending', async () => {
  const q = new LatestRequestQueue();
  const started = [];
  const gate = deferred();
  const task = version => { started.push(version); return gate.promise; };
  const first = q.submit('A', task);
  const second = q.submit('A', task);
  assert.equal(first, second, 'same latest key returns the exact pending promise');
  await tick();
  assert.deepEqual(started, [1], 'task only starts once');
  gate.resolve('result');
  assert.equal(await first, 'result');
  assert.equal(q.currentVersion, 1);
});

test('serial execution: a later task starts only after the previous one settles; superseded versions are visible', async () => {
  const q = new LatestRequestQueue();
  const order = []; const gates = [deferred(), deferred(), deferred()]; const seen = [];
  const task = version => { order.push('start' + version); return gates[version - 1].promise.then(v => { order.push('end' + version); return { v, current: q.isCurrent(version) }; }); };
  const p1 = q.submit('A', task);
  const p2 = q.submit('B', task);
  const p3 = q.submit('C', task);
  assert.equal(q.currentVersion, 3);
  await tick();
  assert.deepEqual(order, ['start1'], 'only the first task runs until it settles');
  gates[0].resolve('x'); await tick(); await tick();
  assert.deepEqual(order, ['start1', 'end1', 'start2']);
  gates[1].resolve('y'); await tick(); await tick();
  gates[2].resolve('z');
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(r1.current, false, 'version 1 was superseded');
  assert.equal(r2.current, false, 'version 2 was superseded');
  assert.equal(r3.current, true, 'the latest version stays current');
  assert.deepEqual(order, ['start1', 'end1', 'start2', 'end2', 'start3', 'end3']);
});

test('a failed task does not block later tasks and clears the pending entry', async () => {
  const q = new LatestRequestQueue();
  let calls = 0;
  const first = q.submit('A', async () => { calls++; throw new Error('boom'); });
  const second = q.submit('B', async () => { calls++; return 'ok'; });
  await assert.rejects(first, /boom/);
  assert.equal(await second, 'ok');
  assert.equal(calls, 2);
  // after settling, submitting A again (it is the latest key now) must start a new task
  const third = await q.submit('A', async () => { calls++; return 'again'; });
  assert.equal(third, 'again');
  assert.equal(calls, 3);
});

test('same key is not coalesced once another key has been submitted in between', async () => {
  const q = new LatestRequestQueue();
  const gates = [deferred(), deferred(), deferred()]; let calls = 0;
  const task = version => { calls++; return gates[version - 1].promise; };
  const pA = q.submit('A', task);
  const pB = q.submit('B', task);
  const pA2 = q.submit('A', task);
  assert.notEqual(pA, pA2, 'A is no longer the latest key, so a new queued task is created');
  assert.equal(q.currentVersion, 3);
  gates[0].resolve('a'); await tick(); await tick();
  gates[1].resolve('b'); await tick(); await tick();
  gates[2].resolve('a2'); await tick(); await tick();
  await Promise.all([pA, pB, pA2]);
  assert.equal(calls, 3);
});

(async () => {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.error('FAIL', name, error); }
  }
  console.log(`${cases.length - failed}/${cases.length} request queue tests passed`);
  process.exitCode = failed ? 1 : 0;
})();
