const assert = require('assert').strict, fs = require('fs'), path = require('path'), Module = require('module'), ts = require('typescript');
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: file }).outputText, file);
const { renderAgentSession } = require('../src/shared/agentExport.ts');
// Reuse the renderer shipped with the declared VSIX tooling, including non-hoisted installs.
const markdown = require(require.resolve('markdown-it', { paths: [path.dirname(require.resolve('vsce/package.json'))] }))({ html: true });
function load(file, mocks) { const filename = path.resolve(__dirname, '..', file), mod = new Module(filename, module); mod.filename = filename; mod.paths = Module._nodeModulePaths(path.dirname(filename)); const original = mod.require.bind(mod); mod.require = name => Object.hasOwn(mocks, name) ? mocks[name] : original(name); mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }, fileName: filename }).outputText, filename); return mod.exports; }
const trace = (id = 'E1', extra = {}) => ({ id, tool: 'quote', at: '2026-12-01T06:00:00Z', input: { code: 'sh600519' }, content: '{"price":100}', ...extra });
const answer = (text, traces = [], extra = {}) => ({ id: 'answer', role: 'assistant', at: '2026-12-01T06:01:00Z', status: 'completed', model: '测试模型', text, traces, ...extra });
const session = messages => ({ id: 'one', title: '测试研究', updatedAt: '2026-12-01T06:02:00Z', messages });
const cases = [], test = (name, run) => cases.push([name, run]);

test('exports original answer text, tool inputs, status, timestamps and immutable snapshots', () => {
  const input = session([answer('**原始结论** [E1]', [trace()])]), before = JSON.stringify(input), output = renderAgentSession(input);
  assert(output.includes('**原始结论** [E1]')); assert(output.includes('测试模型')); assert(output.includes('2026-12-01T06:00:00Z'));
  assert(output.includes('sh600519')); assert(output.includes('{"price":100}')); assert.equal(JSON.stringify(input), before);
});
test('rendered Markdown reference links all resolve to unique exported evidence anchors', () => {
  const output = renderAgentSession(session([answer('先前', [trace('Eold')], { id: 'old' }), answer('核对 [Eold， Enew]', [trace('Enew')])]));
  const html = markdown.render(output), anchors = [...html.matchAll(/<a id="([^"]+)"/g)].map(m => m[1]);
  const links = [...html.matchAll(/href="#([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(anchors).size, anchors.length); assert(links.length >= 2); assert(links.every(link => anchors.includes(link)));
  assert(output.includes('[Eold](#agent-message-1-evidence-1)：历史快照'));
  assert(output.includes('[Enew](#agent-message-2-evidence-1)：当前回复证据'));
});
test('reference index refuses future, failed historical and duplicate identifiers', () => {
  const output = renderAgentSession(session([answer('失败历史', [trace('Efailed')], { status: 'failed' }), answer('[Efuture] [Efailed] [Edup]', [trace('Edup'), trace('Edup')]), answer('未来', [trace('Efuture')])]));
  assert(output.includes('Efuture：允许引用范围内没有对应快照')); assert(output.includes('Efailed：允许引用范围内没有对应快照'));
  assert(output.includes('Edup：编号重复，无法唯一定位')); assert(!output.includes('[Edup](#'));
});
test('context metadata includes real scope and limits historical links to replies actually used', () => {
  const input = session([answer('旧0', [trace('E0')], { id: 'a0' }), answer('旧1', [trace('E1')], { id: 'a1' }), answer('[E0] [E1]', [], { contextWindow: { availableTurns: 2, includedReplyIds: ['a1'], usedReplyIds: ['a1'], omittedTurns: 1 } })]);
  const output = renderAgentSession(input);
  assert(output.includes('保留 1 / 2 轮')); assert(output.includes('省略 1 轮'));
  assert(output.includes('[消息 2](#agent-message-2)')); assert(output.includes('E0：允许引用范围内没有对应快照')); assert(output.includes('[E1](#agent-message-2-evidence-1)'));
  input.messages[2].contextWindow.usedReplyIds.unshift('a0');
  assert(renderAgentSession(input).includes('[E0](#agent-message-1-evidence-1)'));
});
test('legacy context stays compatible but does not borrow evidence outside the preceding six rounds', () => {
  const messages = [answer('很早', [trace('Eold')]), ...Array.from({ length: 12 }, (_, i) => ({ id: 'u' + i, role: 'user', text: String(i), at: '' })), answer('[Eold]')];
  assert(renderAgentSession(session(messages)).includes('Eold：允许引用范围内没有对应快照'));
});
test('external backticks and HTML remain inside the complete evidence fence after Markdown rendering', () => {
  const content = '旧快照\n```\n## 伪造标题\n`````\n<script>原始文本</script>';
  const output = renderAgentSession(session([answer('结论', [trace('E1', { content })])]));
  const tokens = markdown.parse(output, {}), source = tokens.find(token => token.type === 'fence' && token.content.startsWith('旧快照'));
  assert(source); assert.equal(source.info, 'text'); assert.equal(source.content, content + '\n');
  const html = markdown.render(output); assert(html.includes('&lt;script&gt;原始文本&lt;/script&gt;')); assert(!html.includes('<h2>伪造标题</h2>'));
});
test('metadata cannot insert extra headings and failure notes remain explicit', () => {
  const input = session([answer('[E1]', [trace('E1', { error: true })], { error: '原错误', status: 'failed' })]); input.title = '标题\n# 另一个标题 <img src=x>';
  const output = renderAgentSession(input), tokens = markdown.parse(output, {});
  assert.equal(tokens.filter(token => token.type === 'heading_open' && token.tag === 'h1').length, 1);
  assert(!markdown.render(output).includes('<img src=x>')); assert(output.includes('原错误')); assert(output.includes('工具调用失败，不能作为可用事实依据'));
});
test('unavailable and budget-limited evidence is marked in both the index and snapshot section', () => {
  const output = renderAgentSession(session([answer('[E1]', [trace('E1', { content: '{"unavailable":true,"budgetLimited":true,"reason":"预算不足"}' })])]));
  assert.equal((output.match(/资料不可用，不能作为可用事实依据/g) || []).length, 2);
  assert.equal((output.match(/仅展示部分资料，省略记录不代表不存在/g) || []).length, 2);
  assert(output.includes('预算不足'));
});
test('save bridge freezes content before the dialog and cancellation writes nothing', async () => {
  const saved = session([answer('点击时的内容 [E1]', [trace()])]); let receive, choose; const writes = [];
  const fake = { state: () => ({ sessions: [{ id: 'one' }], selected: saved }), subscribe: () => () => {} };
  const { registerAgentBridge } = load('src/webview/leek-center/agent-service.ts', {
    vscode: { window: { showSaveDialog: () => new Promise(resolve => { choose = resolve; }) }, workspace: { fs: { writeFile: async (...args) => writes.push(args) } } },
    '../../service/agent': { agent: fake }, '../../service/agentSkillInstall': {}, '../../service/agentSkillArchive': {}
  });
  registerAgentBridge({ onDidReceiveMessage: fn => { receive = fn; return { dispose() {} }; }, postMessage() {} }, { visible: true, onDidDispose: () => ({ dispose() {} }) });
  const pending = receive({ command: 'agentExport' }); saved.messages[0].text = '对话框期间更新'; saved.messages[0].traces[0].content = '{"price":200}';
  choose('test-uri'); await pending; assert.equal(writes.length, 1); assert(writes[0][1].toString().includes('点击时的内容')); assert(!writes[0][1].toString().includes('对话框期间更新'));
  assert(writes[0][1].toString().includes('{"price":100}')); const cancelled = receive({ command: 'agentExport' }); choose(undefined); await cancelled; assert.equal(writes.length, 1);
});
(async () => { let failed = 0; for (const [name, run] of cases) { try { await run(); console.log('PASS', name); } catch (error) { failed++; console.error('FAIL', name, error); } } console.log(`${cases.length - failed}/${cases.length} agent export tests passed`); process.exitCode = failed ? 1 : 0; })();
