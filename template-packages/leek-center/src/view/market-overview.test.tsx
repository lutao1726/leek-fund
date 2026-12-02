import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Router, Switch, useLocation } from 'react-router-dom';
import { createMemoryHistory } from 'history';
import SectorBoards from './sector-boards';
import MarketOverview from './market-overview';
import { useMarketActions, useMarketQuery, useMarketState } from '@/services/market';
import { postMessage } from '@/utils/common';

jest.mock('@/services/market', () => ({ useMarketQuery: jest.fn(), useMarketState: jest.fn(), useMarketActions: jest.fn() }));
jest.mock('@/utils/common', () => ({ postMessage: jest.fn() }));
const refresh = { indices: jest.fn(), dates: jest.fn(), metrics: jest.fn(), radar: jest.fn(), changes: jest.fn() };
const board = { code: 'BK1000', name: '扩散行业', kind: 'industry', percent: 2, netInflow: 100 };
const record = (data: any, fn = jest.fn()) => ({ result: { data, fetchedAt: '2026-12-01T07:00:00Z', stale: false }, loading: false, error: '', refresh: fn });
function Location() { const location = useLocation(); return <div data-testid="location">{location.pathname}{location.search}</div>; }
const mount = () => render(<MemoryRouter initialEntries={['/market-overview']}><MarketOverview /><Location /></MemoryRouter>);

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', { writable: true, value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
  const style = window.getComputedStyle; window.getComputedStyle = element => style(element);
});
beforeEach(() => {
  jest.clearAllMocks();
  (useMarketState as jest.Mock).mockReturnValue({ visible: true, watchedCodes: ['sh600519'], followedBoards: ['BK1000'], changeTypes: [] });
  (useMarketActions as jest.Mock).mockReturnValue({ busy: [], error: '', act: jest.fn() });
  (useMarketQuery as jest.Mock).mockImplementation((action, params) => {
    if (action === 'indices') return record({ items: [{ code: 'sh000001', name: '上证指数', price: 3000, percent: 0, quoteTime: '2026-12-01T07:00:00Z' }], missingCodes: ['sh000688'] }, refresh.indices);
    if (action === 'limitUpDates') return record(['2026-12-01', '2026-11-30'], refresh.dates);
    if (action === 'limitMetrics') return record({ tradeDate: '2026-12-01', closed: true, capturedAt: '2026-12-01T07:05:00Z', issues: [],
      excludingST: { limitUp: 10, highest: 3, limitDown: 0, breakRate: undefined, feedback: { consecutive: { mean: 0, quoted: 2, total: 4 } } },
      includingST: { limitUp: 12, highest: 4, limitDown: 1, breakRate: 10 } }, refresh.metrics);
    if (action === 'sectorRadar') return record({ industry: [board, { ...board, code: 'BK1001', name: '背离行业', percent: 3, netInflow: -100 }, { ...board, code: 'BK1002', name: '缺数据行业', percent: undefined, netInflow: undefined }],
      concept: [{ ...board, kind: 'concept', code: 'BK2000', name: '概念样本' }], partial: false, errors: [],
      radar: { closedDate: '2026-11-30', savedDates: ['2026-11-27', '2026-11-30'], notes: [], rows: [
        { code: 'BK1000', kind: 'industry', breadthPercent: 60, positiveDays: 2, incompleteStreak: true, history: [{ tradeDate: '2026-11-27', percent: 1 }, { tradeDate: '2026-11-30', percent: 2 }] },
        { code: 'BK1001', kind: 'industry', breadthPercent: 80, positiveDays: 1, incompleteStreak: false, history: [{ tradeDate: '2026-11-27', percent: -1 }, { tradeDate: '2026-11-30', percent: 3 }] },
      ] } }, refresh.radar);
    if (action === 'changes') return record({ items: [
      { id: 'a', code: 'sh600519', name: '自选股票', type: 8201, label: '火箭发射', direction: 'up', time: '10:00:00' },
      { id: 'b', code: 'sz000001', name: '其他股票', type: 8204, label: '加速下跌', direction: 'down', time: '10:01:00', date: '2026-12-01' },
    ], total: 200, partial: false }, refresh.changes);
    return { loading: false, error: '', refresh: jest.fn() };
  });
});

test('shows independent dates, missing quotes and real zero values without claiming all-market coverage', () => {
  mount();
  expect(screen.getByText('行情总览与题材发现')).toBeInTheDocument();
  expect(screen.getByText('上证指数')).toBeInTheDocument();
  expect(screen.getByText(/部分指数报价缺失：sh000688/)).toBeInTheDocument();
  expect(screen.getAllByText('0.00%')).toHaveLength(2);
  expect(screen.getByText(/报价覆盖 2\/4/)).toBeInTheDocument();
  expect(screen.getByText(/不代表全部 A 股涨跌宽度/)).toBeInTheDocument();
  expect(screen.getByText('≥ 2 天')).toBeInTheDocument();
  expect(screen.getByText('日期未提供 10:00:00')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox', { name: '包括 ST' }));
  expect(screen.getByText('10.0%')).toBeInTheDocument();
});

test('sector filtering requires all observed conditions and can drill into the matching board', async () => {
  mount();
  await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: '发现条件' })); });
  fireEvent.click(screen.getByText('价格、资金与宽度同向'));
  expect(screen.getByRole('button', { name: '扩散行业 BK1000' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '背离行业 BK1001' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '缺数据行业 BK1002' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '扩散行业 BK1000' }));
  expect(screen.getByTestId('location')).toHaveTextContent('/sector-boards/BK1000?kind=industry');
});
test('deep links restore filters and browser navigation updates all overview controls', () => {
  const history = createMemoryHistory({ initialEntries: ['/market-overview?kind=concept&condition=diverging&sort=flow&followed=1&st=1&watch=0'] });
  render(<Router history={history}><MarketOverview /><Location /></Router>);
  expect(screen.getByRole('checkbox', { name: '包括 ST' })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: '只看关注板块' })).toBeChecked(); expect(screen.getByRole('checkbox', { name: '只看自选异动' })).not.toBeChecked();
  expect(screen.getByText('上涨但资金流出')).toBeInTheDocument(); expect(screen.getByText('按主力净流入降序')).toBeInTheDocument();
  act(() => history.push('/market-overview'));
  expect(screen.getByRole('checkbox', { name: '包括 ST' })).not.toBeChecked(); expect(screen.getByRole('checkbox', { name: '只看自选异动' })).toBeChecked();
  expect(screen.getByRole('button', { name: '扩散行业 BK1000' })).toBeInTheDocument();
  act(() => history.goBack()); expect(screen.getByRole('checkbox', { name: '包括 ST' })).toBeChecked(); expect(screen.getByText('上涨但资金流出')).toBeInTheDocument();
});
test('changing controls replaces the current entry and preserves the other module choices', async () => {
  const history = createMemoryHistory({ initialEntries: ['/market-overview'] });
  render(<Router history={history}><MarketOverview /><Location /></Router>);
  fireEvent.click(screen.getByRole('checkbox', { name: '包括 ST' })); fireEvent.click(screen.getByRole('checkbox', { name: '只看自选异动' }));
  await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: '发现排序' })); }); fireEvent.click(screen.getByText('按主力净流入降序'));
  expect(history.length).toBe(1); expect(history.location.search).toBe('?sort=flow&st=1&watch=0');
  expect(screen.getByRole('checkbox', { name: '包括 ST' })).toBeChecked(); expect(screen.getByRole('button', { name: '其他股票 sz000001' })).toBeInTheDocument();
});
test('overview-to-board return restores the original research choices through the full board list', () => {
  const original = (useMarketQuery as jest.Mock).getMockImplementation()!;
  (useMarketQuery as jest.Mock).mockImplementation((action, ...args) => action === 'boardQuote' ? record({ ...board, price: 100 }) :
    action === 'members' ? record({ items: [], total: 0, page: 1, pageSize: 100 }) : original(action, ...args));
  const initial = '/market-overview?condition=persistent&sort=breadth&st=1&watch=0';
  const history = createMemoryHistory({ initialEntries: [initial] });
  render(<Router history={history}><Switch><Route path="/market-overview" component={MarketOverview} /><Route path="/sector-boards/:bkCode?" component={SectorBoards} /></Switch><Location /></Router>);
  fireEvent.click(screen.getByRole('button', { name: '扩散行业 BK1000' }));
  expect(screen.getByRole('button', { name: '返回市场概览' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '返回板块列表' })); expect(screen.getByRole('button', { name: '返回市场概览' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '扩散行业 BK1000' })); expect(screen.getByRole('button', { name: '返回板块列表' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '返回市场概览' })); expect(history.location.pathname + history.location.search).toBe(initial);
  expect(screen.getByRole('combobox', { name: '发现条件' }).closest('.ant-select')).toHaveTextContent('已记录收盘延续'); expect(screen.getByText('按上涨占比降序')).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: '包括 ST' })).toBeChecked(); expect(screen.getByRole('checkbox', { name: '只看自选异动' })).not.toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: '完整板块页' })); expect(screen.getByRole('button', { name: '返回市场概览' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '返回市场概览' })); expect(history.location.pathname + history.location.search).toBe(initial);
});

test('self-selected changes keep their source date and open a draft without starting AI', () => {
  mount();
  expect(screen.getByRole('button', { name: '自选股票 sh600519' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '其他股票 sz000001' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '研究此股' }));
  expect(postMessage).toHaveBeenCalledWith('prepareStockResearch', expect.objectContaining({ code: 'sh600519', name: '自选股票' }));
  expect(postMessage).not.toHaveBeenCalledWith('startStockResearch', expect.anything());
  fireEvent.click(screen.getByRole('checkbox', { name: '只看自选异动' }));
  expect(screen.getByRole('button', { name: '其他股票 sz000001' })).toBeInTheDocument();
  expect(screen.getByText('2026-12-01 10:01:00')).toBeInTheDocument();
});

test('a failed index source and unavailable trading calendar do not block sector and anomaly modules', () => {
  const original = (useMarketQuery as jest.Mock).getMockImplementation()!;
  (useMarketQuery as jest.Mock).mockImplementation((action, ...args) => action === 'indices' ? { loading: false, error: '指数源离线', refresh: refresh.indices } :
    action === 'limitUpDates' ? { loading: false, error: '交易日不可用', refresh: refresh.dates } : original(action, ...args));
  mount();
  expect(screen.getByText('指数源离线')).toBeInTheDocument(); expect(screen.getByText('交易日不可用')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '扩散行业 BK1000' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '自选股票 sh600519' })).toBeInTheDocument();
  expect((useMarketQuery as jest.Mock).mock.calls.find(call => call[0] === 'limitMetrics')![3]).toBe(false);
  expect(screen.queryByText('报价覆盖 2/4')).not.toBeInTheDocument();
});

test('refresh buttons operate on their own source and old-session metrics are not relabelled as a new day', () => {
  const original = (useMarketQuery as jest.Mock).getMockImplementation()!;
  (useMarketQuery as jest.Mock).mockImplementation((action, ...args) => action === 'limitMetrics' ? record({
    tradeDate: '2026-11-30', excludingST: { limitUp: 999, highest: 99 }, issues: [],
  }) : original(action, ...args));
  mount();
  expect(screen.queryByText('999')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '刷新指数' })); expect(refresh.indices).toHaveBeenCalledTimes(1);
  expect(refresh.radar).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '刷新板块' })); expect(refresh.radar).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '刷新异动' })); expect(refresh.changes).toHaveBeenCalledTimes(1);
});

test('loading or cached partial boards preserve other modules and expose their limitations', () => {
  const original = (useMarketQuery as jest.Mock).getMockImplementation()!;
  (useMarketQuery as jest.Mock).mockImplementation((action, ...args) => {
    const value = original(action, ...args);
    return action === 'sectorRadar' ? { ...value, error: '刷新失败', result: { ...value.result, stale: true,
      data: { ...value.result.data, partial: true, errors: ['概念部分失败'] } } } : value;
  });
  mount();
  expect(screen.getByText('刷新失败')).toBeInTheDocument();
  expect(screen.getByText(/板块源返回不完整/)).toBeInTheDocument(); expect(screen.getByText('概念部分失败')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '扩散行业 BK1000' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '自选股票 sh600519' })).toBeInTheDocument();
});

test('an index backup source is explicitly named without marking its fresh snapshot as a cached primary quote', () => {
  const original = (useMarketQuery as jest.Mock).getMockImplementation()!;
  (useMarketQuery as jest.Mock).mockImplementation((action, ...args) => {
    const value = original(action, ...args);
    return action === 'indices' ? { ...value, result: { ...value.result, data: { ...value.result.data, source: '腾讯财经（备用）', notes: ['已切换腾讯来源，未合并两家报价'] } } } : value;
  });
  mount();
  expect(screen.getByText('已切换腾讯来源，未合并两家报价')).toBeInTheDocument();
  expect(screen.getByText(/腾讯财经（备用）报价/)).toBeInTheDocument();
  expect(screen.getByText('上证指数')).toBeInTheDocument();
});
