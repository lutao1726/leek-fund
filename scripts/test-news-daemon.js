const fs = require('fs');
const vm = require('vm');
const ts = require('typescript');
const assert = require('assert').strict;
const { EventEmitter } = require('events');

const providers = [];
class Provider {
  constructor(daemon) { this.daemon = daemon; this.destroyed = 0; providers.push(this); }
  destroy() {
    this.destroyed++;
    this.daemon.print('late message during disposal');
    if (this.failDestroy) throw Error('disposal failed');
  }
}
const mocks = {
  './impl/Jin10FlushService': { default: Provider },
  './impl/XuanGuBaoFLushServices': { default: Provider },
  './impl/ClsFlushService': { default: Provider },
  events: { EventEmitter },
  '../../shared/log': { default: { info() {}, warn() {}, error() {}, debug() {} } },
};
const exportsObject = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/output/flash-news/FlashNewsDaemon.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, {
  exports: exportsObject,
  require: id => { if (!(id in mocks)) throw Error('Unexpected dependency ' + id); return mocks[id]; },
  console: { warn() {} },
}, { filename: 'FlashNewsDaemon.ts' });
const Daemon = exportsObject.default;
const received = [];
let observed = 0;
const badObserver = Daemon.onNews(() => { throw Error('bad observer'); });
const stopObserver = Daemon.onNews(() => observed++);
assert.equal(providers.length, 0, 'cache observation never starts network sources');
assert.equal(Daemon.cachedNews().length, 0);
const stopBad = Daemon.registerServer({ print() { throw Error('bad panel'); }, destroy() { throw Error('bad disposal'); } });
const daemon = providers[0].daemon;
assert.equal(providers.length, 3);
const stopGood = Daemon.registerServer({ print: news => received.push(news), destroy() {} });
assert.equal(providers.length, 3, 'subscribers share the same three providers');
daemon.initServices();
assert.equal(providers.length, 3, 'repeated initialization cannot duplicate pollers');
daemon.print('first'); daemon.print('second');
assert.deepEqual(received, ['first', 'second']);
assert.equal(observed, 2, 'a failed observer cannot prevent later observers or panels');
const replayed = [];
const stopReplay = Daemon.registerServer({ print: news => replayed.push(news), destroy() {} });
assert.deepEqual(replayed, ['first', 'second'], 'cached messages replay in chronological order');
const stopBrokenReplay = Daemon.registerServer({ print() { throw Error('broken replay'); }, destroy() {} });
assert.equal(daemon.depServers.size, 4, 'cache replay errors do not leave registration without a disposer');
stopBrokenReplay(); stopReplay(); stopBad();
assert.equal(daemon.isDestroy, false, 'remaining subscribers keep providers running');
for (let index = 0; index < 110; index++) daemon.print('item ' + index);
assert.equal(Daemon.cachedNews().length, 100);
providers[0].failDestroy = true;
stopGood();
assert.equal(daemon.isDestroy, true);
assert.equal(Daemon.cachedNews().length, 0);
assert(providers.every(provider => provider.destroyed === 1), 'one failed provider disposal cannot block others');
daemon.print('late message');
assert.equal(Daemon.cachedNews().length, 0, 'disposed services cannot refill caches');
const notifications = observed;
daemon.destroy(); stopGood();
assert.equal(observed, notifications, 'repeated disposal has no side effects');

const latest = [];
const stopRestarted = Daemon.registerServer({ print: news => latest.push(news), destroy() { throw Error('bad disposal'); } });
assert.equal(providers.length, 6, 'a new consumer restarts each provider exactly once');
daemon.print('restarted');
assert.deepEqual(latest, ['restarted']);
assert.equal(providers[3].daemon, daemon);
Daemon.KillAllServer();
assert.equal(daemon.depServers.size, 0);
assert.equal(daemon.flushServices.size, 0);
assert(providers.every(provider => provider.destroyed === 1));
stopRestarted();
badObserver(); stopObserver();
console.log('PASS shared news: callback isolation, chronological replay, bounded cache, disposal and restart');
