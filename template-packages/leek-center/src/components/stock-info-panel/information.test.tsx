import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import StockInformation, { InformationList } from './information';
import StockEvents from '@/view/stock-events';
import { useMarketState } from '@/services/market';
import { requestStockInformation, requestWatchEvents, requestWatchLockups } from './information-service';
import { postMessage } from '@/utils/common';
import '@testing-library/jest-dom';

jest.mock('./information-service', () => ({ requestStockInformation: jest.fn(), requestWatchEvents: jest.fn(), requestWatchLockups: jest.fn() }));
jest.mock('@/utils/common', () => ({ postMessage: jest.fn() }));
jest.mock('@/services/market', () => ({ useMarketState: jest.fn() }));
type Pending = { code: string; kind: string; page: number; refresh: boolean; scope?: string; signal: AbortSignal; resolve: (value: any) => void; reject: (value: any) => void };
let requests: Pending[];
const result = (request: Pending, extra = {}) => ({ code: request.code, kind: request.kind, page: request.page, fetchedAt: '2026-12-01T01:00:00Z', stale: false,
  hasMore: true, items: [{ id: '1', title: `${request.code}标题`, summary: '正文摘要', publishedAt: '2026-12-01 09:00:00', source: '来源', url: 'https://finance.eastmoney.com/a/123.html' }], ...extra });
const settle = async (request: Pending, extra = {}) => { await act(async () => request.resolve(result(request, extra))); };
beforeEach(() => {
  window.matchMedia = jest.fn().mockImplementation(query => ({ matches: false, media: query, addListener: jest.fn(), removeListener: jest.fn() }));
  requests = []; jest.clearAllMocks();
  (useMarketState as jest.Mock).mockReturnValue({ watchedCodes: ['sh600519'], visible: true });
  (requestStockInformation as jest.Mock).mockImplementation((code, kind, page, refresh, signal, scope) => new Promise((resolve, reject) => requests.push({ code, kind, page, refresh, signal, scope, resolve, reject })));
  (requestWatchEvents as jest.Mock).mockImplementation((page, refresh, signal) => new Promise((resolve, reject) => requests.push({ code: 'watchlist', kind: 'events', page, refresh, signal, resolve, reject })));
  (requestWatchLockups as jest.Mock).mockImplementation((page, refresh, signal) => new Promise((resolve, reject) => requests.push({ code: 'watchlist', kind: 'lockups', scope: 'upcoming', page, refresh, signal, resolve, reject })));
});

test('changing stock cancels old work and ignores late replies; unmount cancels current work', async () => {
  const view = render(<StockInformation code="sh600519" />);
  view.rerender(<StockInformation code="sz000001" />);
  expect(requests[0].signal.aborted).toBe(true);
  await settle(requests[1]); await settle(requests[0]);
  expect(screen.getByText('sz000001标题')).toBeInTheDocument(); expect(screen.queryByText('sh600519标题')).not.toBeInTheDocument();
  view.unmount(); expect(requests[1].signal.aborted).toBe(true);
});
test('pagination, refresh and opening original use correlated request inputs', async () => {
  render(<StockInformation code="sh600519" />); await settle(requests[0]);
  fireEvent.click(screen.getByText('sh600519标题'));
  expect(postMessage).toHaveBeenCalledWith('openStockInformation', { url: 'https://finance.eastmoney.com/a/123.html' });
  fireEvent.click(screen.getByRole('button', { name: '下一页' }));
  expect(requests[1].page).toBe(2); await settle(requests[1], { hasMore: false });
  expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: /刷\s*新/ }));
  expect(requests[2].page).toBe(2); expect(requests[2].refresh).toBe(true);
  await settle(requests[2], { stale: true, warning: '上游暂不可用，显示上次缓存；可能已过期。' });
  expect(screen.getByText(/显示上次缓存/)).toBeInTheDocument();
});
test('switching tabs cancels inactive requests and loads the announcement index on demand', async () => {
  render(<StockInformation code="sh600519" />);
  expect(requests.map(request => request.kind)).toEqual(['news']);
  fireEvent.click(screen.getByRole('tab', { name: '公司公告' }));
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(requests[0].signal.aborted).toBe(true); expect(requests[1].kind).toBe('announcements');
  await settle(requests[1], { items: [] });
  expect(screen.getByText('本页暂无公司公告')).toBeInTheDocument();
});
test('errors remain distinct from empty results and do not prevent retry', async () => {
  render(<StockInformation code="sh600519" />);
  await act(async () => requests[0].reject(new Error('新闻接口未返回文章列表，可能受到上游风控')));
  expect(screen.getByText(/可能受到上游风控/)).toBeInTheDocument();
  expect(screen.queryByText(/本页未返回新闻/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /刷\s*新/ })); await settle(requests[1], { items: [], hasMore: false });
  expect(screen.getByText(/本页未返回新闻/)).toBeInTheDocument();
});
test('unsupported markets do not trigger requests', () => {
  render(<StockInformation code="hk00700" />); expect(requests).toHaveLength(0);
  expect(screen.getByText('公司资料仅支持沪深北股票；指数、基金及港美股不适用')).toBeInTheDocument();
});
test.each(['sh000001', 'sz399001', 'sh510300', 'sz159915', 'sz600519'])('index, fund and conflicting identity %s cannot load company news', code => {
  render(<StockInformation code={code} />); expect(requests).toHaveLength(0);
});
test('financial and report tabs load on demand and display periods, disclosure dates, missing values and predictions', async () => {
  render(<StockInformation code="sh600519" />);
  fireEvent.click(screen.getByRole('tab', { name: '财报摘要' }));
  await waitFor(() => expect(requests).toHaveLength(2)); expect(requests[1].kind).toBe('financials');
  await settle(requests[1], { items: [{ id: 'f1', title: '三季报', reportPeriod: '2026-09-30', publishedAt: '2026-10-31', dateLabel: '来源披露/更新日（原始披露日未核验）', source: '新浪财经',
    fields: [{ label: '营业收入', value: '100 CNY元' }, { label: '净利润', value: '未提供' }] }], notes: ['年初累计，非单季度'], partial: true, warning: '现金流量表暂不可用' });
  expect(screen.getByText('报告期：2026-09-30')).toBeInTheDocument(); expect(screen.getByText(/原始披露日未核验.*2026-10-31/)).toBeInTheDocument();
  expect(screen.getByText('净利润：未提供')).toBeInTheDocument(); expect(screen.getByText('现金流量表暂不可用')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: '机构研报' })); await waitFor(() => expect(requests).toHaveLength(3));
  expect(requests[1].signal.aborted).toBe(true); expect(requests[2].kind).toBe('reports'); await settle(requests[2]);
  expect(screen.getByText(/机构评级和预测EPS不是实际业绩/)).toBeInTheDocument();
});
test('watch event page skips ineligible securities and batches requests instead of creating a poller', async () => {
  (useMarketState as jest.Mock).mockReturnValue({ watchedCodes: ['sh000001', 'sh510300'], visible: true });
  const view = render(<StockEvents />); expect(requests).toHaveLength(0); expect(screen.getByText('暂无可查询的沪深北自选股票')).toBeInTheDocument();
  (useMarketState as jest.Mock).mockReturnValue({ watchedCodes: ['sh600519', 'sz000001'], visible: true }); view.rerender(<StockEvents />);
  expect(requests).toHaveLength(1); expect(requests[0].code).toBe('watchlist');
  await settle(requests[0], { items: [{ id: 'e1', stockCode: 'sh600519', stockName: '贵州茅台', title: '回购方案', publishedAt: '2026-11-30', source: '东财' }] });
  expect(screen.getByText('贵州茅台 sh600519')).toBeInTheDocument(); fireEvent.click(screen.getByRole('button', { name: '下一批' }));
  expect(requests[1].page).toBe(2); await settle(requests[1], { hasMore: false });
});
test('hiding watch events cancels the request; returning reloads it without accepting an obsolete reply', async () => {
  const view = render(<InformationList code="watchlist" kind="events" watchlist visible />);
  view.rerender(<InformationList code="watchlist" kind="events" watchlist visible={false} />); expect(requests[0].signal.aborted).toBe(true);
  view.rerender(<InformationList code="watchlist" kind="events" watchlist visible />); expect(requests).toHaveLength(2);
  await settle(requests[1], { items: [] }); await settle(requests[0]); expect(screen.queryByText('watchlist标题')).not.toBeInTheDocument();
});

test('event filters search current records inclusively by disclosure day without requesting more data', async () => {
  render(<InformationList code="sh600519" kind="events" />);
  await settle(requests[0], { items: [
    { id: 'one', title: '回购计划甲', category: '股票回购', publishedAt: '2026-11-30', source: '东财', fields: [{ label: '金额', value: '120万元' }] },
    { id: 'two', title: '回购计划乙', category: '股票回购', publishedAt: '2026-12-01', source: '东财' },
    { id: 'three', title: '业绩预告丙', category: '业绩预告', publishedAt: '2026-11-30', source: '东财' },
  ] });
  fireEvent.click(screen.getByRole('radio', { name: '股票回购' }));
  expect(screen.getByText('当前页匹配 2 / 3 条')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('来源起始日期'), { target: { value: '2026-11-30' } });
  fireEvent.change(screen.getByLabelText('来源结束日期'), { target: { value: '2026-11-30' } });
  expect(screen.getByText('当前页匹配 1 / 3 条')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('事件关键词'), { target: { value: '120万元' } });
  expect(screen.getByText('回购计划甲')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('事件关键词'), { target: { value: '没有的内容' } });
  expect(screen.getByText(/当前已加载记录无匹配/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('来源起始日期'), { target: { value: '2026-12-02' } });
  expect(screen.getByText('来源起始日期不能晚于结束日期')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
  expect(screen.getByText('当前页匹配 3 / 3 条')).toBeInTheDocument();
  expect(requests).toHaveLength(1);
});

test('watch event research uses individual snapshot time and unprefixed id, awaiting correlated acknowledgement', async () => {
  render(<InformationList code="watchlist" kind="events" watchlist />);
  await settle(requests[0], { fetchedAt: '2026-12-01T01:00:00Z', items: [{ id: 'sz000001:survey:date', stockCode: 'sz000001', stockName: '平安银行', title: '机构调研',
    publishedAt: '2026-11-30', source: '东财', snapshotFetchedAt: '2026-12-01T01:00:02Z' }] });
  fireEvent.click(screen.getByRole('button', { name: '解读此事件' }));
  const call = (postMessage as jest.Mock).mock.calls.find(([command]) => command === 'prepareStockEventAgent');
  expect(call[1]).toMatchObject({ code: 'sz000001', id: 'survey:date', page: 1, fetchedAt: '2026-12-01T01:00:02Z' });
  act(() => { window.dispatchEvent(new MessageEvent('message', { data: { command: 'stockEventAgentPrepared', data: { requestId: 'other', success: false, error: '忽略错误' } } })); });
  expect(screen.queryByText('忽略错误')).not.toBeInTheDocument();
  act(() => { window.dispatchEvent(new MessageEvent('message', { data: { command: 'stockEventAgentPrepared', data: { requestId: call[1].requestId, success: false, error: '事件资料已更新，请刷新后重新选择' } } })); });
  expect(screen.getByRole('alert')).toHaveTextContent('事件资料已更新');
  expect((postMessage as jest.Mock).mock.calls.some(([command]) => command === 'agentSend')).toBe(false);
});

test('pledge records filter by explicitly labelled statistical date while coverage gaps remain visible', async () => {
  render(<InformationList code="sz000001" kind="events" />);
  await settle(requests[0], { items: [{ id: 'pledge:2026-11-27', title: '股权质押 · 周度统计', category: '股权质押', dateLabel: '统计日期（非披露日）', publishedAt: '2026-11-27', source: '东财', fields: [{ label: '质押占总股本', value: '0.23%' }] }], warning: '机构调研暂不可用' });
  fireEvent.click(screen.getByRole('radio', { name: '股权质押' }));
  expect(screen.getByText(/统计日期（非披露日）.*2026-11-27/)).toBeInTheDocument();
  expect(screen.getByText('质押占总股本：0.23%')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('来源起始日期'), { target: { value: '2026-11-28' } });
  expect(screen.getByText(/当前已加载记录无匹配/)).toBeInTheDocument();
  expect(screen.getByText('机构调研暂不可用')).toBeInTheDocument(); expect(requests).toHaveLength(1);
});

test('source coverage distinguishes empty, failed and unsupported and keeps original counts after filtering', async () => {
  render(<InformationList code="bj920002" kind="events" />);
  await settle(requests[0], { items: [{ id: 'r', title: '回购计划', category: '股票回购', publishedAt: '2026-11-30', source: '东财' }], eventCoverage: [
    { stockCode: 'bj920002', category: '股票回购', page: 1, status: 'available', loaded: 1, hasMore: true },
    { stockCode: 'bj920002', category: '业绩预告', page: 1, status: 'empty', loaded: 0, hasMore: false },
    { stockCode: 'bj920002', category: '机构调研', page: 1, status: 'unavailable' },
    { stockCode: 'bj920002', category: '股权质押', page: 1, status: 'unsupported' },
  ] });
  expect(screen.getByText('来源覆盖（4项）')).toBeInTheDocument();
  expect(screen.getByText(/股票回购.*1条；还有后续页/)).toBeInTheDocument();
  expect(screen.getByText(/业绩预告.*0条（本页无记录）/)).toBeInTheDocument();
  expect(screen.getByText(/机构调研.*获取失败，条数未知/)).toBeInTheDocument();
  expect(screen.getByText(/股权质押.*来源不覆盖/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('事件关键词'), { target: { value: '未匹配' } });
  expect(screen.getByText('当前页匹配 0 / 1 条')).toBeInTheDocument();
  expect(screen.getByText(/股票回购.*1条；还有后续页/)).toBeInTheDocument();
  expect(requests).toHaveLength(1);
});

test('lockup tab loads on demand, preserves planned date and batch units, and cancels when leaving', async () => {
  render(<StockInformation code="sz300750" />);
  fireEvent.click(screen.getByRole('tab', { name: '限售解禁' }));
  await waitFor(() => expect(requests).toHaveLength(2)); expect(requests[1].kind).toBe('lockups'); expect(requests[0].signal.aborted).toBe(true);
  await settle(requests[1], { hasMore: false, items: [{ id: 'l', title: '限售解禁 · 激励限售', dateLabel: '计划解禁日期（非披露日）', publishedAt: '2027-01-01', source: '东财',
    fields: [{ label: '本批计划解禁股数', value: '320.8269万股' }, { label: '来源实际可流通股数', value: '未提供' }] }] });
  expect(screen.getByText(/计划解禁日期（非披露日）.*2027-01-01/)).toBeInTheDocument();
  expect(screen.getByText('本批计划解禁股数：320.8269万股')).toBeInTheDocument(); expect(screen.getByText('来源实际可流通股数：未提供')).toBeInTheDocument();
  expect(screen.getByText(/解禁不等于减持/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: '个股新闻' })); await waitFor(() => expect(requests[1].signal.aborted).toBe(true));
});

test('switching lockup scope resets page and cancels old work without accepting late all-scope results', async () => {
  render(<InformationList code="sz300750" kind="lockups" />); await settle(requests[0]);
  fireEvent.click(screen.getByRole('button', { name: '下一页' })); expect(requests[1].page).toBe(2);
  fireEvent.click(screen.getByRole('radio', { name: '未来90天' }));
  expect(requests[1].signal.aborted).toBe(true); expect(requests[2].scope).toBe('upcoming'); expect(requests[2].page).toBe(1); expect(requests[2].refresh).toBe(false);
  await settle(requests[2], { items: [], hasMore: false, lockupScope: 'upcoming', dateRange: { from: '2026-12-02', to: '2027-03-02' } });
  await settle(requests[1]); expect(screen.queryByText('sz300750标题')).not.toBeInTheDocument();
  expect(screen.getByText('本次窗口：2026-12-02 至 2027-03-02（北京时间）')).toBeInTheDocument();
  expect(screen.getByText(/本窗口的当前页未返回解禁记录/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /刷\s*新/ })); expect(requests[3].scope).toBe('upcoming'); expect(requests[3].refresh).toBe(true);
  await settle(requests[3], { items: [], hasMore: false });
  fireEvent.click(screen.getByRole('radio', { name: '全部安排' })); expect(requests[4].scope).toBe('all'); expect(requests[4].page).toBe(1);
});

test('actual information request bridge carries scope and releases its pending work after cancellation', async () => {
  const { requestStockInformation: actual } = jest.requireActual('./information-service');
  const controller = new AbortController();
  const pending = actual('sz300750', 'lockups', 1, false, controller.signal, 'upcoming');
  const rejection = expect(pending).rejects.toThrow('请求已取消');
  const call = (postMessage as jest.Mock).mock.calls.find(([command]) => command === 'getStockInformation');
  expect(call[1]).toMatchObject({ scope: 'upcoming', code: 'sz300750', kind: 'lockups', page: 1 });
  controller.abort(); await rejection;
  expect(postMessage).toHaveBeenCalledWith('cancelStockInformation', call[1].sessionId);
});

test('financial comparison pivots current records without fetching again and preserves source gaps and zero amounts', async () => {
  render(<InformationList code="sh600519" kind="financials" />);
  const meta = { financialStatement: 'lrb', currency: 'CNY', statementBasis: '合并', source: '新浪财经', dateLabel: '来源更新日（原始披露日未核验）', url: 'https://money.finance.sina.com.cn/corp/' };
  await settle(requests[0], { warning: '现金流量表暂不可用', notes: ['累计数，非单季度'], items: [
    { ...meta, id: 'q3', title: '三季利润表', reportPeriod: '2026-09-30', publishedAt: '2026-10-31', fields: [{ label: '营业收入', value: '123 CNY元' }, { label: '净利润', value: '0 CNY元' }] },
    { ...meta, id: 'fy', title: '年度利润表', reportPeriod: '2025-12-31', publishedAt: '2026-04-30', fields: [{ label: '营业收入', value: '1,200 CNY元' }] },
  ] });
  fireEvent.click(screen.getByRole('radio', { name: '报告期对比' }));
  expect(screen.getByRole('region', { name: '利润表 CNY 合并' })).toBeInTheDocument();
  expect(screen.getByRole('table')).toHaveTextContent('123 CNY元'); expect(screen.getByRole('table')).toHaveTextContent('0 CNY元');
  expect(screen.getByRole('table')).toHaveTextContent('未提供'); expect(screen.getByRole('table')).toHaveTextContent('2026-10-31');
  expect(screen.getByText('现金流量表暂不可用')).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole('button', { name: '查看来源' })[0]); expect(postMessage).toHaveBeenCalledWith('openStockInformation', { url: meta.url });
  expect(requests).toHaveLength(1);
  fireEvent.click(screen.getByRole('radio', { name: '逐期列表' })); expect(screen.getByText('三季利润表')).toBeInTheDocument(); expect(screen.queryByRole('table')).not.toBeInTheDocument();
});

test('legacy financial records cannot be guessed into the comparison and remain accessible in the list', async () => {
  render(<InformationList code="sh600519" kind="financials" />); await settle(requests[0]);
  fireEvent.click(screen.getByRole('radio', { name: '报告期对比' }));
  expect(screen.getByText(/1条记录缺少有效报表类型/)).toBeInTheDocument(); expect(screen.queryByRole('table')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('radio', { name: '逐期列表' })); expect(screen.getByText('sh600519标题')).toBeInTheDocument(); expect(requests).toHaveLength(1);
});

test('export freezes current filtered IDs, ignores unrelated acknowledgements and never transmits page text', async () => {
  render(<InformationList code="sh600519" kind="events" />);
  await settle(requests[0], { exportId: 'a'.repeat(64), items: [
    { id: 'buy', title: '回购标题', publishedAt: '2026-12-01', category: '股票回购', source: '东财' },
    { id: 'survey', title: '调研标题', publishedAt: '2026-12-01', category: '机构调研', source: '东财' },
  ] });
  fireEvent.click(screen.getByRole('radio', { name: '股票回购' })); fireEvent.click(screen.getByRole('button', { name: '导出当前记录' }));
  const call = (postMessage as jest.Mock).mock.calls.find(([command]) => command === 'exportStockInformation');
  expect(call[1]).toEqual({ requestId: expect.any(String), exportId: 'a'.repeat(64), recordIds: ['buy'] });
  fireEvent.click(screen.getByRole('radio', { name: '机构调研' }));
  expect((postMessage as jest.Mock).mock.calls.filter(([command]) => command === 'exportStockInformation')).toHaveLength(1);
  act(() => { window.dispatchEvent(new MessageEvent('message', { data: { command: 'stockInformationExported', data: { requestId: 'other', success: true, count: 9 } } })); });
  expect(screen.queryByText('已导出 9 条记录')).not.toBeInTheDocument();
  act(() => { window.dispatchEvent(new MessageEvent('message', { data: { command: 'stockInformationExported', data: { requestId: call[1].requestId, success: true, count: 1 } } })); });
  expect(screen.getByRole('status')).toHaveTextContent('已导出 1 条记录'); expect(requests).toHaveLength(1);
});

test('export requires a service snapshot and shows expiration and cancellation as distinct states', async () => {
  render(<InformationList code="sh600519" kind="news" />); await settle(requests[0]);
  expect(screen.getByRole('button', { name: '导出当前记录' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: /刷\s*新/ })); await settle(requests[1], { exportId: 'b'.repeat(64), items: [] });
  fireEvent.click(screen.getByRole('button', { name: '导出当前记录' }));
  let call = (postMessage as jest.Mock).mock.calls.filter(([command]) => command === 'exportStockInformation').pop(); expect(call[1].recordIds).toEqual([]);
  act(() => { window.dispatchEvent(new MessageEvent('message', { data: { command: 'stockInformationExported', data: { requestId: call[1].requestId, success: false, error: '资料快照已过期，请刷新' } } })); });
  expect(screen.getByRole('alert')).toHaveTextContent('资料快照已过期');
  fireEvent.click(screen.getByRole('button', { name: '导出当前记录' }));
  call = (postMessage as jest.Mock).mock.calls.filter(([command]) => command === 'exportStockInformation').pop();
  act(() => { window.dispatchEvent(new MessageEvent('message', { data: { command: 'stockInformationExported', data: { requestId: call[1].requestId, success: true, cancelled: true } } })); });
  expect(screen.getByRole('status')).toHaveTextContent('已取消导出'); expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('watch calendar loads only when selected, cancels the event tab and batches stocks rather than time pages', async () => {
  const view = render(<StockEvents />); expect(requests[0].kind).toBe('events');
  fireEvent.click(screen.getByRole('tab', { name: '未来解禁日历' }));
  await waitFor(() => expect(requests).toHaveLength(2)); expect(requests[0].signal.aborted).toBe(true); expect(requests[1].kind).toBe('lockups');
  expect(screen.queryByRole('radio', { name: '全部安排' })).not.toBeInTheDocument();
  await settle(requests[1], { dateRange: { from: '2026-12-02', to: '2027-03-02' }, items: [{ id: 'plan', title: '未来解禁计划', stockCode: 'sh688172', stockName: '燕东微', publishedAt: '2026-12-02', source: '东财' }] });
  await settle(requests[0]); expect(screen.queryByText('watchlist标题')).not.toBeInTheDocument();
  expect(screen.getByText('燕东微 sh688172')).toBeInTheDocument(); expect(screen.getByText(/本次窗口：2026-12-02 至 2027-03-02/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '下一批' })); expect(requests[2].page).toBe(2); expect(requests[2].kind).toBe('lockups');
  await settle(requests[2], { items: [], hasMore: false }); expect(screen.getByText(/本批次窗口内的已加载来源未返回解禁记录/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: '公司事件' })); await waitFor(() => expect(requests).toHaveLength(4)); expect(requests[2].signal.aborted).toBe(true); expect(requests[3].kind).toBe('events');
  view.unmount(); expect(requests[3].signal.aborted).toBe(true);
});

test('calendar request bridge carries watchlist kind and batch without sending client stock codes', async () => {
  const { requestWatchLockups: actual } = jest.requireActual('./information-service');
  const controller = new AbortController(), pending = actual(2, true, controller.signal);
  const rejection = expect(pending).rejects.toThrow('请求已取消');
  const call = (postMessage as jest.Mock).mock.calls.find(([command]) => command === 'getStockInformation');
  expect(call[1]).toMatchObject({ watchlist: true, kind: 'lockups', page: 2, refresh: true }); expect(call[1].code).toBeUndefined();
  controller.abort(); await rejection; expect(postMessage).toHaveBeenCalledWith('cancelStockInformation', call[1].sessionId);
});
