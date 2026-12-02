import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Router } from 'react-router-dom';
import { createMemoryHistory } from 'history';
import { applyWebviewNavigation, canReturnToNavigationSource } from '@/utils/webviewNavigation';
import Research from './research';
import { postMessage } from '@/utils/common';

jest.mock('@/utils/common', () => ({ postMessage: jest.fn() }));
jest.mock('@/stores', () => ({ __esModule: true, default: { stock: { stocks: [{ info: { code: 'sh600519', name: '测试股票' } }] } } }));
const emit = (command: string, data: any) => act(() => { window.dispatchEvent(new MessageEvent('message', { data: { command, data } })); });
const report = { summary: '需要核对趋势延续', support: ['[S1] 行情证据'], counter: ['缺少财报'], conditions: ['核对下一交易日量价'], invalidation: ['结构失效则重审'], limitations: ['资料覆盖有限'] };
const summary = { version: 1, id: 'job1', kind: 'stock', title: '测试股票 · 个股研究', status: 'running', stage: '生成研究报告', completed: 0, total: 1, createdAt: '2026-11-06T07:00:00Z', model: 'test-model', range: '3m', usage: [] };
const mount = () => render(<MemoryRouter initialEntries={['/research?job=job1']}><Research /></MemoryRouter>);
const mountDraft = (id = 'a'.repeat(24)) => render(<MemoryRouter initialEntries={['/research?draft=' + id]}><Research /></MemoryRouter>);
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', { writable: true, value: (query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; } }) });
  const computedStyle = window.getComputedStyle;
  window.getComputedStyle = element => computedStyle(element);
});
beforeEach(() => jest.clearAllMocks());

test('draft-to-job navigation and history selection preserve the verified return source', () => {
  const history = createMemoryHistory({ initialEntries: ['/portfolio'] });
  applyWebviewNavigation({ command: 'navigate', data: { route: '/research?draft=' + 'a'.repeat(24), mode: 'push' } }, history, () => {});
  const origin = history.location.state;
  render(<Router history={history}><Route path="/research" component={Research} /></Router>);
  expect(canReturnToNavigationSource(history)).toBe(true);
  emit('researchActionResult', { success: true, id: 'job1' });
  expect(history.location.search).toBe('?job=job1'); expect(history.location.state).toEqual(origin); expect(canReturnToNavigationSource(history)).toBe(true);
  emit('researchState', { jobs: [summary, { ...summary, id: 'job2', title: '另一份报告' }], stats: { input: 0, output: 0, calls: 0, byModel: [] } });
  fireEvent.click(screen.getByRole('button', { name: '另一份报告' }));
  expect(history.location.search).toBe('?job=job2'); expect(history.location.state).toEqual(origin); expect(canReturnToNavigationSource(history)).toBe(true);
  act(() => history.goBack()); expect(history.location.pathname).toBe('/portfolio');
  expect(postMessage).not.toHaveBeenCalledWith('cancelResearch', expect.anything());
});

test('loads history and selected detail; unmounting does not cancel extension jobs', () => {
  const view = mount();
  expect(postMessage).toHaveBeenCalledWith('getResearch');
  expect(postMessage).toHaveBeenCalledWith('selectResearch', { id: 'job1' });
  view.unmount();
  expect(postMessage).not.toHaveBeenCalledWith('cancelResearch', expect.anything());
});

test('loads a correlated entry draft without selecting old history or starting a paid task', () => {
  const id = 'a'.repeat(24); mountDraft(id);
  emit('researchState', { jobs: [summary] });
  const request = (postMessage as jest.Mock).mock.calls.find(call => call[0] === 'getResearchDraft')![1];
  expect(request.id).toBe(id); expect(postMessage).not.toHaveBeenCalledWith('selectResearch', expect.anything());
  expect(screen.getByRole('button', { name: '分析个股' })).toBeDisabled();
  const draft = { id, stock: { code: 'hk00700', name: '腾讯控股' }, context: { purpose: 'holding', horizon: 'medium', cost: 300 }, level: 'quick' };
  emit('researchDraftDetail', { ...request, requestId: 'old', draft });
  emit('researchDraftDetail', { ...request, id: 'wrong-draft', draft });
  expect(screen.queryByText(/研究标的：腾讯控股/)).not.toBeInTheDocument();
  emit('researchDraftDetail', { ...request, draft });
  expect(screen.getByText('研究标的：腾讯控股 hk00700')).toBeInTheDocument();
  expect(screen.getByRole('spinbutton', { name: '参考持仓成本' })).toHaveValue('300');
  expect(postMessage).not.toHaveBeenCalledWith('startStockResearch', expect.anything());
  fireEvent.click(screen.getByRole('button', { name: '分析个股' }));
  expect(postMessage).toHaveBeenCalledWith('startStockResearch', { ...draft.stock, context: draft.context, level: 'quick' });
});

test('an expired draft remains visible as a failure rather than redirecting into another report', () => {
  mountDraft(); emit('researchState', { jobs: [summary] });
  const request = (postMessage as jest.Mock).mock.calls.find(call => call[0] === 'getResearchDraft')![1];
  emit('researchDraftDetail', { ...request, error: '研究草稿已过期' });
  expect(screen.getByText('研究草稿已过期')).toBeInTheDocument();
  expect(postMessage).not.toHaveBeenCalledWith('selectResearch', expect.anything());
  expect(screen.getByRole('button', { name: '分析个股' })).toBeDisabled();
});
test('starts portfolio inspection and shows configuration errors', () => {
  mount(); fireEvent.click(screen.getByRole('button', { name: '一键持仓巡检' }));
  expect(postMessage).toHaveBeenCalledWith('startPortfolioResearch', undefined);
  emit('researchActionResult', { success: false, error: '请先配置模型' });
  expect(screen.getAllByText('请先配置模型').length).toBeGreaterThan(0);
});
test('shows structured report, source evidence and cancellation actions', () => {
  mount(); emit('researchState', { jobs: [summary] });
  emit('researchDetail', { ...summary, request: { stocks: [], quotes: [] }, stocks: [{ code: 'sh600519', name: '测试股票', report,
    evidence: { capturedAt: '2026-11-06T07:00:00Z', limitations: ['原始资料有限'], sources: [{ id: 'S1', title: '行情快照', status: 'available', content: '原始行情120', fetchedAt: '2026-11-06T07:00:00Z', asOf: '2026-11-06 15:00:00' }] } }] });
  expect(screen.getByText('需要核对趋势延续')).toBeInTheDocument();
  expect(screen.getByText('反对依据')).toBeInTheDocument();
  expect(screen.getByText('判断失效条件')).toBeInTheDocument();
  fireEvent.click(screen.getByText('原始证据、来源与时间'));
  expect(screen.getByText('原始行情120')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '取消任务' }));
  expect(postMessage).toHaveBeenCalledWith('cancelResearch', { id: 'job1' });
});
test('retains partial reports and offers retry and Markdown export', () => {
  mount(); const partial = { ...summary, status: 'partial', completed: 1, error: '部分数据缺失' };
  emit('researchState', { jobs: [partial] });
  emit('researchDetail', { ...partial, stocks: [{ code: 'sh600519', name: '测试股票', report }] });
  expect(screen.getByText('部分数据缺失')).toBeInTheDocument();
  expect(screen.getByText('需要核对趋势延续')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '导出 Markdown' }));
  expect(postMessage).toHaveBeenCalledWith('exportResearch', { id: 'job1' });
  fireEvent.click(screen.getByRole('button', { name: '按最新数据重新分析' }));
  expect(postMessage).toHaveBeenCalledWith('retryResearch', { id: 'job1' });
});

test('shows validation scope and bounded failed model responses as text rather than report content', () => {
  mount(); const failed = { ...summary, status: 'failed', error: '引用校验失败' };
  emit('researchState', { jobs: [failed] });
  const response = '<script>window.untrusted = true</script>';
  emit('researchDetail', { ...failed, stocks: [], failures: [{ at: summary.createdAt, scope: '生成惠丰钻石的研究报告',
    attempt: 'repair', error: '支持依据第2条引用了不可用的证据 [S3]', response, truncated: true }] });
  fireEvent.click(screen.getByText('报告校验记录（1条）'));
  expect(screen.getByText(/生成惠丰钻石的研究报告 · 修复返回/)).toBeInTheDocument();
  expect(screen.getByText('支持依据第2条引用了不可用的证据 [S3]')).toBeInTheDocument();
  const raw = screen.getByText(response); expect(raw.tagName).toBe('PRE'); expect(raw.querySelector('script')).toBeNull();
  expect(screen.getByText(/仅保留前16000字符/)).toBeInTheDocument();
  expect(screen.queryByText('核心判断')).not.toBeInTheDocument();
});

test('sends the exact source condition and displays linked watch results', () => {
  mount();
  emit('researchState', { jobs: [summary] });
  emit('researchDetail', { ...summary, stocks: [{ code: 'sh600519', name: '测试股票', report }] });
  fireEvent.click(screen.getAllByRole('button', { name: '加入观察' })[0]);
  expect(postMessage).toHaveBeenCalledWith('addResearchWatch', { id: 'job1', code: 'sh600519', section: 'conditions', index: 0 });
  emit('researchWatches', [{ id: 'watch1', jobId: 'job1', code: 'sh600519', name: '测试股票', condition: report.conditions[0],
    threshold: 100, mode: 'close', direction: 'up', match: { price: 102, tradeDate: '2026-11-11' } }]);
  fireEvent.click(screen.getByRole('button', { name: /研究条件观察/ }));
  expect(screen.getByText('价格规则已命中')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '原报告' })).toBeEnabled();
});

test('retains the original judgment and exports review archives after the full report is deleted', async () => {
  mount();
  emit('researchState', { jobs: [] });
  const rule = { id: 'watch1', jobId: 'deleted-report', code: 'sh600519', name: '复盘标的', condition: '原条件',
    threshold: 100, mode: 'close', direction: 'up', state: 'pending', createdAt: Date.parse(summary.createdAt),
    source: { title: '原报告标题', model: '原模型', createdAt: summary.createdAt, report,
      sources: [{ id: 'S1', title: '当时的报价索引', status: 'available', fetchedAt: summary.createdAt }] } };
  const { source, ...compact } = rule;
  emit('researchWatches', [{ ...compact, hasSource: true, hasHistory: false }]);
  fireEvent.click(screen.getByRole('button', { name: /研究条件观察/ }));
  expect(screen.getByRole('button', { name: '原报告' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '查看复盘详情' }));
  const request = (postMessage as jest.Mock).mock.calls.find(call => call[0] === 'getResearchWatch')![1];
  emit('researchWatchDetail', { ...request, rule });
  await screen.findByText(report.summary);
  expect(screen.getByText(report.summary)).toBeInTheDocument();
  expect(screen.getByText(report.counter[0])).toBeInTheDocument();
  expect(screen.getByText(/当时的报价索引/)).toBeInTheDocument();
  fireEvent.click(within(screen.getByRole('dialog', { name: '研究复盘详情' })).getByRole('button', { name: '导出复盘档案' }));
  expect(postMessage).toHaveBeenCalledWith('exportResearchWatch', { id: 'watch1' });
});

test('offers continuation only for unfinished reports with complete evidence', () => {
  mount();
  const partial = { ...summary, status: 'partial', resumable: true, execution: { configId: 'config', promptVersion: 'v2', snapshotHash: 'hash' } };
  emit('researchState', { jobs: [partial] });
  emit('researchDetail', { ...partial, request: { stocks: [{ code: 'sh600519' }], quotes: [] }, stocks: [
    { code: 'sh600519', name: '测试股票', error: '模型超时', evidence: { capturedAt: summary.createdAt, limitations: [], sources: [] } },
  ] });
  fireEvent.click(screen.getByRole('button', { name: '继续未完成研究' }));
  expect(postMessage).toHaveBeenCalledWith('resumeResearch', { id: 'job1' });
  emit('researchState', { jobs: [{ ...partial, resumable: false }] });
  emit('researchDetail', { ...partial, request: { stocks: [{ code: 'sh600519' }], quotes: [] }, stocks: [{ code: 'sh600519', error: '采集失败' }] });
  expect(screen.queryByRole('button', { name: '继续未完成研究' })).not.toBeInTheDocument();
});

test('shows reused report times, validation limits and portfolio citation mapping', () => {
  mount();
  const completed = { ...summary, kind: 'portfolio', status: 'completed', validation: 'references_checked', resumedFrom: 'old' };
  emit('researchState', { jobs: [completed] });
  emit('researchDetail', { ...completed, request: { stocks: [{ code: 'sh600519' }], quotes: [] }, report: { ...report, support: ['[R1] 个股依据'] }, stocks: [
    { code: 'sh600519', name: '测试股票', report, reusedFrom: 'original', generatedAt: summary.createdAt, validation: 'references_checked' },
  ] });
  expect(screen.getByText(/复用已有个股报告/)).toBeInTheDocument();
  expect(screen.getByText(/\[R1\] 测试股票/)).toBeInTheDocument();
  expect(screen.getAllByText(/不代表结论已被事实验证/)).toHaveLength(2);
  expect(screen.getByText(/本次继续原研究/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '继续未完成研究' })).not.toBeInTheDocument();
});

test('keeps expired price rules separate from manual research reviews and offers review actions', () => {
  mount(); emit('researchState', { jobs: [summary] });
  emit('researchWatches', [{ id: 'expired', jobId: 'job1', code: 'sh600519', name: '观察样本', condition: '原始条件快照',
    threshold: 100, mode: 'close', direction: 'up', state: 'expired', expiresAt: Date.parse('2026-11-10T23:59:59+08:00'),
    lastCheck: { at: Date.parse('2026-11-11T10:00:00+08:00'), outcome: 'expired', note: '到期不代表从未成立' },
    latestReview: { at: Date.parse('2026-11-11T11:00:00+08:00'), outcome: 'uncertain', note: '需补充公告原文' } }]);
  fireEvent.click(screen.getByRole('button', { name: /研究条件观察/ }));
  expect(screen.getByText('已到期 · 未记录触发')).toBeInTheDocument();
  expect(screen.getByText('证据不足（人工）')).toBeInTheDocument();
  expect(screen.getByText('原始条件快照')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '记录复盘' }));
  expect(postMessage).toHaveBeenCalledWith('reviewResearchWatch', { id: 'expired' });
  expect(screen.queryByText('价格规则已命中')).not.toBeInTheDocument();
});

test('quantitative records display computed metrics without claiming AI report completion', () => {
  mount(); const quant = { ...summary, status: 'completed', level: 'quantitative', model: '无需 AI 模型', completed: 1 };
  emit('researchState', { jobs: [quant] });
  emit('researchDetail', { ...quant, stocks: [{ code: 'sh600519', name: '测试股票', quantitative: {
    samples: 6, asOf: '2026-11-30', close: 120, average5: 115, change5: 20, notes: ['有效日线记录口径'],
  } }] });
  expect(screen.getByText(/6 条有效日线 · 未调用 AI/)).toBeInTheDocument();
  expect(screen.getByText('20.00%')).toBeInTheDocument(); expect(screen.getAllByText('数据不足').length).toBeGreaterThan(0);
  expect(screen.queryByText('支持依据')).not.toBeInTheDocument();
});

test('starts the selected quantitative level through the research bridge', async () => {
  mount();
  await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: '选择自选股票' })); });
  await act(async () => { fireEvent.click(screen.getByText('测试股票 sh600519')); });
  await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: '研究级别' })); });
  await act(async () => { fireEvent.click(screen.getByText('量化速览（无需 AI）')); });
  fireEvent.click(screen.getByRole('button', { name: '查看量化速览' }));
  expect(postMessage).toHaveBeenCalledWith('startStockResearch', { code: 'sh600519', name: '测试股票', level: 'quantitative', context: { purpose: 'observe', horizon: 'swing' } });
});

test('explains exactly which source inputs were reduced without hiding original evidence', () => {
  mount();
  const checked = { ...summary, status: 'completed', usage: [{ model: 'test', at: summary.createdAt, scope: '生成测试股票的研究报告',
    evidence: { budget: 12000, originalCharacters: 20000, packedCharacters: 9000, reduced: [{ sourceId: 'S2', originalCharacters: 15000, visibleCharacters: 4000 }] } }] };
  emit('researchState', { jobs: [checked] });
  emit('researchDetail', { ...checked, stocks: [{ code: 'sh600519', name: '测试股票', report }] });
  fireEvent.click(screen.getByText('模型实际输入范围'));
  expect(screen.getByText(/9000\/12000 字符/)).toBeInTheDocument();
  expect(screen.getByText('[S2] 15000 → 4000 字符')).toBeInTheDocument();
  expect(screen.getByText(/字符预算不等于模型 Token 容量/)).toBeInTheDocument();
});

const historyEvidence = (code = 'sh600519', name = '测试股票') => ({ code, name, capturedAt: summary.createdAt, limitations: [], sources: [
  { id: 'S2', kind: 'price_history', title: '本次保存的日线来源', status: 'available', fetchedAt: summary.createdAt, asOf: '2026-11-06',
    content: '日期,开盘,收盘,最高,最低,成交量\n' + Array.from({ length: 6 }, (_, index) => `2026-11-0${index + 1},10,${10 + index},20,9,100`).join('\n') },
] });

test('freezes the selected purpose, cycle and optional cost in the submitted request', async () => {
  mount();
  await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: '选择自选股票' })); });
  fireEvent.click(screen.getByText('测试股票 sh600519'));
  await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: '研究目的' })); });
  fireEvent.click(screen.getByText('已有持仓'));
  await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: '研究周期' })); });
  fireEvent.click(screen.getByText('中期'));
  fireEvent.change(screen.getByRole('spinbutton', { name: '参考持仓成本' }), { target: { value: '123.45' } });
  fireEvent.click(screen.getByRole('button', { name: '分析个股' }));
  expect(postMessage).toHaveBeenCalledWith('startStockResearch', { code: 'sh600519', name: '测试股票', level: 'standard', context: { purpose: 'holding', horizon: 'medium', cost: 123.45 } });
});

test('clears reference cost when changing research purpose or selected stock', async () => {
  mount();
  await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: '研究目的' })); });
  fireEvent.click(screen.getByText('已有持仓'));
  const input = () => screen.getByRole('spinbutton', { name: '参考持仓成本' });
  fireEvent.change(input(), { target: { value: '100' } });
  await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: '选择自选股票' })); });
  fireEvent.click(screen.getByText('测试股票 sh600519'));
  expect(input()).toHaveValue('');
  fireEvent.change(input(), { target: { value: '100' } });
  await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: '研究目的' })); });
  fireEvent.click(screen.getByText('准备新开仓'));
  expect(screen.queryByRole('spinbutton', { name: '参考持仓成本' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '分析个股' }));
  expect(postMessage).toHaveBeenCalledWith('startStockResearch', expect.objectContaining({ context: { purpose: 'entry', horizon: 'swing' } }));
});

test('displays saved research settings independently from the current form', () => {
  mount(); const completed = { ...summary, status: 'completed' };
  const context = { purpose: 'holding', horizon: 'short', cost: 88 };
  emit('researchState', { jobs: [{ ...completed, context }] });
  emit('researchDetail', { ...completed, request: { context }, stocks: [{ code: 'sh600519', name: '测试股票', report }] });
  expect(screen.getByText(/本次研究设置：已有持仓 · 超短 · 参考成本 88/)).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: '研究目的' }).parentElement?.textContent).not.toContain('已有持仓');
});

test('citation viewing uses saved content without new requests and switching reports closes the old citation', () => {
  mount();
  const first = { ...summary, status: 'completed' };
  const second = { ...first, id: 'job2', title: '另一份历史报告', createdAt: '2026-11-07T07:00:00Z' };
  emit('researchState', { jobs: [first, second] });
  const evidence = { code: 'sh600519', name: '测试股票', capturedAt: summary.createdAt, limitations: [], sources: [
    { id: 'S1', title: '旧报价', status: 'available', content: '原引用的冻结内容', fetchedAt: summary.createdAt },
  ] };
  emit('researchDetail', { ...first, stocks: [{ code: 'sh600519', name: '测试股票', report, evidence }] });
  (postMessage as jest.Mock).mockClear();
  fireEvent.click(screen.getByRole('button', { name: '查看引用 S1' }));
  expect(screen.getByText('原引用的冻结内容')).toBeInTheDocument();
  expect(postMessage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '另一份历史报告' }));
  emit('researchDetail', { ...second, stocks: [{ code: 'sh600519', name: '测试股票', report, evidence }] });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('standard research shows its frozen history and chart navigation never requests new quotes or AI', () => {
  mount();
  const completed = { ...summary, status: 'completed', completed: 1 };
  emit('researchState', { jobs: [completed] });
  emit('researchDetail', { ...completed, stocks: [{ code: 'sh600519', name: '测试股票', report, evidence: historyEvidence() }] });
  const chart = screen.getByRole('img', { name: '冻结日线价格、均线与成交量图' });
  expect(screen.getByText('冻结日线与成交量')).toBeInTheDocument();
  expect(screen.getByText(/本次保存的日线来源/)).toBeInTheDocument();
  (postMessage as jest.Mock).mockClear();
  fireEvent.keyDown(chart, { key: 'Home' });
  expect(within(screen.getByLabelText('所选日线明细')).getByText('2026-11-01')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '全部记录' }));
  expect(postMessage).not.toHaveBeenCalled();
});

test('portfolio histories render only when expanded so large inspections do not mount every chart', () => {
  mount();
  const completed = { ...summary, kind: 'portfolio', status: 'completed', completed: 2, total: 2 };
  emit('researchState', { jobs: [completed] });
  emit('researchDetail', { ...completed, stocks: [
    { code: 'sh600519', name: '测试股票', report, evidence: historyEvidence() },
    { code: 'sz000001', name: '另一股票', report, evidence: historyEvidence('sz000001', '另一股票') },
  ] });
  expect(screen.queryByRole('img', { name: '冻结日线价格、均线与成交量图' })).not.toBeInTheDocument();
  fireEvent.click(screen.getAllByRole('button', { name: /查看冻结日线与成交量/ })[0]);
  expect(screen.getAllByRole('img', { name: '冻结日线价格、均线与成交量图' })).toHaveLength(1);
});
