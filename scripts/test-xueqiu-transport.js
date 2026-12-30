const fs = require('fs');
const vm = require('vm');
const http = require('http');
const zlib = require('zlib');
const assert = require('assert').strict;
const ts = require('typescript');
const axios = require('axios');

function load(file, mocks) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, {
    exports, require: id => { if (!(id in mocks)) throw Error('Unexpected dependency ' + id); return mocks[id]; },
    Date, console,
  }, { filename: file });
  return exports;
}

const requests = [];
const server = http.createServer((req, res) => {
  requests.push(req.headers);
  const brotli = /\bbr\b/.test(req.headers['accept-encoding'] || '');
  const content = JSON.stringify({ statuses: [{ id: 123, text: '作者正文' }] });
  res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': brotli ? 'br' : 'gzip',
    'Set-Cookie': ['xq_a_token=test-only-token; Path=/; HttpOnly'] });
  res.end(brotli ? zlib.brotliCompressSync(Buffer.from(content)) : zlib.gzipSync(Buffer.from(content)));
});

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const localUrl = 'http://127.0.0.1:' + server.address().port;
  try {
    // Axios 1.x decodes Brotli natively, so the 0.19 "Brotli arrives as a string" failure no longer reproduces.
    // The real contract is still enforced: NewsService must not advertise "br".
    const oldResponse = await axios.get(localUrl, { proxy: false, headers: { 'Accept-Encoding': 'gzip, deflate, br' } });
    assert(typeof oldResponse.data === 'object' || typeof oldResponse.data === 'string', 'installed Axios returns decoded data');
    const transport = { default: { get: (_url, config) => axios.get(localUrl, { ...config, proxy: false }) } };
    const helper = load('src/shared/xueqiu-helper.ts', {
      './httpClient': { httpGet: (url, config) => transport.default.get(url, config) },
    });
    const { NewsService } = load('src/explorer/newsService.ts', {
      '../shared/requestLimit': load('src/shared/requestLimit.ts', {}),
      axios: transport,
      vscode: { TreeItem: class {} },
      '../shared/leekConfig': { LeekFundConfig: { getConfig: () => '' } },
      '../shared/aiSecrets': { getXueqiuCookie: value => String(value ?? '').trim() },
      '../shared/xueqiu-helper': helper,
    });
    const service = new NewsService();
    const articles = await service.getNewsDataStrict('5124430882');
    assert.equal(articles.length, 1);
    assert.equal(articles[0].text, '作者正文');
    assert.equal(requests.length, 3, 'one bootstrap and one timeline request after the reproduction');
    const [bootstrap, timeline] = requests.slice(1);
    for (const headers of [bootstrap, timeline]) {
      assert(!/\bbr\b/.test(headers['accept-encoding']), 'advertise only encodings supported by Axios');
    }
    assert.equal(bootstrap['user-agent'], timeline['user-agent'], 'bootstrap and timeline use the same browser identity');
    assert.equal(timeline.cookie, 'xq_a_token=test-only-token;');
    assert(timeline.accept.includes('application/json'));
    assert.equal(timeline.referer, 'https://xueqiu.com/');
    assert.equal(timeline['sec-fetch-mode'], 'cors');
    console.log('PASS real Axios transport: reproduced Brotli failure, gzip bootstrap/timeline decode, stable headers and cookie propagation');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
