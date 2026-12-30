// No model API or market requests: delayed responses expose lifecycle races deterministically.
const fs = require('fs');
const vm = require('vm');
const ts = require('typescript');
const assert = require('assert').strict;
const http = require('http');
const axios = require('axios');
function load(file, mocks, extra = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports, require: id => {
    if (!(id in mocks)) throw Error('Unexpected dependency ' + id);
    return mocks[id];
  }, console: { log() {}, error() {} }, Date, URL, AbortController, ...extra }, { filename: file });
  return exports;
}
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const flush = () => new Promise(resolve => setImmediate(resolve));
const aiKeys = load('src/shared/aiKeys.ts', {});
const aiEndpoint = load('src/shared/aiEndpoint.ts', {});
const aiSecrets = load('src/shared/aiSecrets.ts', { './aiKeys': aiKeys });
const aiSecretStore = { saveAiApiKeys: async () => false };
const aiLog = { default: { info() {}, warn() {}, error() {}, debug() {} } };
const dailyHistory = load('src/shared/dailyHistory.ts', {});
class CaptureDate extends Date {
  constructor(...args) { super(...(args.length ? args : ['2026-12-02T08:00:00Z'])); }
  static now() { return Date.parse('2026-12-02T08:00:00Z'); }
}
const completion = text => ({ choices: [{ message: { content: text } }] });
function fixture() {
  const calls = [], quotes = [], sent = [], notices = [], timers = new Map();
  let sequence = 0;
  class Model {
    static APIError = class extends Error {};
    constructor(config) {
      this.chat = { completions: { create: (body, options) => {
        const gate = deferred(); calls.push({ ...gate, config, body, options }); return gate.promise;
      } } };
    }
  }
  const aiClient = load('src/service/aiClient.ts', { openai: { default: Model }, '../shared/aiKeys': aiKeys, '../shared/aiEndpoint': aiEndpoint, '../shared/aiSecrets': aiSecrets });
  const axiosMock = { get: (_url, options) => {
    const gate = deferred(); quotes.push({ ...gate, options }); return gate.promise;
  } };
  const researchData = load('src/service/researchData.ts', {
    axios: { default: axiosMock }, '../shared/httpClient': { httpGet: (url, options) => axiosMock.get(url, options) }, '../globalState': { default: {} },
    './marketData': { fetchMarketJSON: async () => undefined }, './stockInformation': {},
    '../shared/stockInformation': {}, '../shared/dailyHistory': dailyHistory,
  }, { Date: CaptureDate });
  const { AiService } = load('src/webview/leek-center/ai-service.ts', {
    vscode: { workspace: { getConfiguration: () => ({
      get: (key, fallback) => key === 'leek-fund.aiConfig'
        ? { apiKey: 'key-a,key-b', baseUrl: 'https://model.invalid', model: 'test' } : fallback,
    }) }, window: {
      showWarningMessage: message => notices.push(message), showErrorMessage: message => notices.push(message),
    } },
    openai: { default: Model },
    '../../service/aiClient': aiClient,
    '../../service/researchData': researchData,
    '../../shared/aiKeys': aiKeys,
    '../../shared/aiEndpoint': aiEndpoint,
    '../../shared/aiSecrets': aiSecrets,
    '../../service/aiSecretStore': aiSecretStore,
    '../../shared/log': aiLog,
    '../jiuyangongshe-news': { fetchJYGNewsByCode: async () => [] },
  }, {
    setTimeout: (run, delay) => { timers.set(++sequence, { run, delay }); return sequence; },
    clearTimeout: id => timers.delete(id),
  });
  return { service: new AiService({ postMessage: message => sent.push(message) }, {
    fetchNewsData: async () => ({ allDayMessages: [] }),
  }), calls, quotes, sent, notices, timers };
}
const cases = [];
const test = (name, run) => cases.push([name, run]);

test('duplicate request IDs share one model call; replacing a request suppresses late replies', async () => {
  const { service, calls, sent, timers } = fixture();
  const first = service.handleMessage({ command: 'sendAIMessage', data: { requestId: 'first', content: 'first prompt' } });
  const duplicate = service.handleMessage({ command: 'sendAIMessage', data: { requestId: 'first', content: 'first prompt' } });
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.messages[1].content, 'first prompt');
  const current = service.handleMessage({ command: 'sendAIMessage', data: { requestId: 'current', content: 'current prompt' } });
  await flush();
  assert(calls[0].options.signal.aborted);
  calls[0].resolve(completion('obsolete')); await first; await duplicate;
  assert.equal(sent.length, 0);
  calls[1].resolve(completion('current answer')); await current;
  assert.equal(sent.length, 1);
  assert.equal(sent[0].requestId, 'current');
  assert.equal(sent[0].data, 'current answer');
  assert.equal(timers.size, 0);
  service.dispose();
});

test('cancel and window disposal abort model work without retries or late messages', async () => {
  const { service, calls, sent, timers } = fixture();
  const cancelled = service.handleMessage({ command: 'sendAIMessage', data: { requestId: 'cancelled', content: 'prompt' } });
  await flush();
  await service.handleMessage({ command: 'cancelAIMessage', data: 'unrelated' });
  assert.equal(calls[0].options.signal.aborted, false);
  await service.handleMessage({ command: 'cancelAIMessage', data: 'cancelled' });
  assert(calls[0].options.signal.aborted);
  calls[0].reject(Error('cancelled request contains a key')); await cancelled;
  assert.equal(calls.length, 1, 'cancellation cannot rotate to a second API key');
  const closing = service.handleMessage({ command: 'sendAIMessage', data: 'legacy prompt' });
  await flush();
  service.dispose(); service.dispose();
  assert(calls[1].options.signal.aborted);
  calls[1].resolve(completion('late answer')); await closing;
  await service.handleMessage({ command: 'sendAIMessage', data: 'after close' });
  assert.equal(calls.length, 2);
  assert.equal(sent.length, 0);
  assert.equal(timers.size, 0);
});

test('the total deadline stops API-key retries and returns a safe visible failure', async () => {
  const { service, calls, sent, timers } = fixture();
  const task = service.handleMessage({ command: 'sendAIMessage', data: { requestId: 'deadline', content: 'prompt' } });
  await flush();
  assert(calls[0].config.timeout <= 120000);
  assert.equal(calls[0].config.maxRetries, 0);
  const deadline = [...timers.values()].find(timer => timer.delay === 120000);
  assert(deadline, 'all key attempts share one total deadline');
  deadline.run();
  assert(calls[0].options.signal.aborted);
  calls[0].reject(Error('key-a secret upstream response')); await task;
  assert.equal(calls.length, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].requestId, 'deadline');
  assert(!JSON.stringify(sent).includes('key-a'));
  assert.equal(timers.size, 0);
  service.dispose();
});

test('stock analysis locks before context loading, releases on completion, and accepts ordinary failure-related wording', async () => {
  const { service, calls, quotes } = fixture();
  const stock = { info: { code: 'sh600000', name: '测试股票' } };
  const first = service.send_ai_stock_analysis(stock);
  const duplicate = service.send_ai_stock_analysis(stock);
  await flush();
  assert.equal(quotes.length, 1, 'a duplicate analysis cannot start another price request');
  assert.equal(await duplicate, '');
  quotes[0].resolve({ data: 'prices' }); await flush();
  calls[0].resolve(completion('需要核对预测错误和模型失败的风险。'));
  assert.equal(await first, '需要核对预测错误和模型失败的风险。');
  const again = service.send_ai_stock_analysis(stock);
  await flush(); assert.equal(quotes.length, 2);
  service.dispose();
  assert(quotes[1].options.signal.aborted, 'closing during context collection cancels its HTTP request');
  quotes[1].resolve({ data: 'late prices' });
  assert.equal(await again, '');
  assert.equal(calls.length, 1, 'disposed context loading cannot start a model call');
});

test('stock prompts reject vendor HTML and retain verified history columns, dates and basis labels', async () => {
  for (const [code, data, expected] of [
    ['sh600519', '<html>login challenge and raw error</html>', /历史日线未取得有效内容/],
    ['sh600519', 'historySearchHandler(' + JSON.stringify([{ code: 'cn_600519', status: 0, hq: [
      ['2026-11-30', '10', '12', '2', '20%', '9', '13', '100'],
    ] }]) + ');', /2026-11-30,10,12,13,9,100/],
    ['hk00700', { code: 0, data: { hk00700: { day: [['2026-11-30', '10', '12', '13', '9', '100']] } } }, /腾讯财经普通历史日线/],
  ]) {
    const { service, quotes, calls } = fixture();
    const task = service.send_ai_stock_analysis({ info: { code, name: '样本公司' } });
    await flush(); quotes[0].resolve({ data }); await flush();
    const prompt = calls[0].body.messages[1].content;
    assert.match(prompt, expected);
    assert(!prompt.includes('<html>'));
    assert(!prompt.includes('historySearchHandler'));
    if (code === 'sh600519') assert(!prompt.includes('的前复权日线'));
    if (code.startsWith('hk')) assert(prompt.includes('未标为前复权'));
    calls[0].resolve(completion('报告')); await task; service.dispose();
  }
});

test('stock context freezes its requested identity and invalid stock codes cannot start collection', async () => {
  const { service, quotes, calls } = fixture();
  for (const code of ['__proto__', 'sh600519&code=other', 'not-a-stock', 123]) {
    assert.equal(await service.send_ai_stock_analysis({ info: { code, name: '无效标的' } }), '');
  }
  assert.equal(quotes.length, 0); assert.equal(calls.length, 0);
  const target = { info: { code: 'sh600519', name: '原始标的' } };
  const task = service.send_ai_stock_analysis(target);
  target.info.code = 'hk00700'; target.info.name = '变更后的标的';
  await flush();
  quotes[0].resolve({ data: [{ code: 'cn_600519', status: 0, hq: [['2026-11-30', '10', '12', '2', '20%', '9', '13', '100']] }] });
  await flush();
  assert(calls[0].body.messages[1].content.includes('原始标的'));
  assert(!calls[0].body.messages[1].content.includes('变更后的标的'));
  calls[0].resolve(completion('报告')); await task; service.dispose();
});

test('the installed OpenAI SDK aborts a real local HTTP request when its window closes', async () => {
  const started = deferred(), disconnected = deferred(), sent = [];
  let count = 0;
  const server = http.createServer((request, response) => {
    count++;
    request.resume();
    request.on('end', () => { response.on('close', () => disconnected.resolve()); started.resolve(); });
  });
  let service, deadline;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const realAiClient = load('src/service/aiClient.ts', { openai: { default: require('openai').default }, '../shared/aiKeys': aiKeys, '../shared/aiEndpoint': aiEndpoint, '../shared/aiSecrets': aiSecrets });
    const { AiService } = load('src/webview/leek-center/ai-service.ts', {
      vscode: { workspace: { getConfiguration: () => ({ get: () => ({
        apiKey: 'local-test-key', model: 'local-test', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
      }) }) } },
      openai: { default: require('openai').default }, axios: {},
      '../../service/aiClient': realAiClient,
      '../../service/researchData': { ResearchData: class {} },
      '../../shared/aiKeys': aiKeys, '../jiuyangongshe-news': {},
      '../../shared/aiEndpoint': aiEndpoint, '../../shared/aiSecrets': aiSecrets, '../../service/aiSecretStore': aiSecretStore,
      '../../shared/log': aiLog,
    }, { setTimeout, clearTimeout });
    service = new AiService({ postMessage: message => sent.push(message) }, {});
    const watchdog = new Promise((_, reject) => { deadline = setTimeout(() => reject(Error('Local SDK cancellation timed out')), 5000); });
    const task = service.handleMessage({ command: 'sendAIMessage', data: { requestId: 'local', content: 'local test only' } });
    await Promise.race([started.promise, watchdog]);
    service.dispose();
    await Promise.race([Promise.all([task, disconnected.promise]), watchdog]);
    assert.equal(count, 1);
    assert.equal(sent.length, 0);
  } finally {
    clearTimeout(deadline);
    service?.dispose();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

const suiteDeadline = setTimeout(() => { console.error('AI lifecycle checks timed out'); process.exitCode = 1; }, 15000);
(async () => {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); console.log('PASS ' + name); }
    catch (error) { failed++; console.error('FAIL ' + name, error); }
  }
  if (failed) process.exitCode = 1;
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => clearTimeout(suiteDeadline));
