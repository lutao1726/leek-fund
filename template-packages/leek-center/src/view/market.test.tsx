import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Router, Switch, useHistory, useLocation } from 'react-router-dom';
import { createMemoryHistory } from 'history';
import { applyWebviewNavigation } from '@/utils/webviewNavigation';
import SectorBoards from './sector-boards';
import MarketCloudMap from './market-map';
import StockChanges from './stock-changes';
import LimitUp from './limit-up';
import { useMarketActions, useMarketQuery, useMarketState } from '@/services/market';
import { StockProfileModal } from '@/components/market/shared';
import { postMessage } from '@/utils/common';

jest.mock('@/services/market', () => ({ useMarketActions: jest.fn(), useMarketQuery: jest.fn(), useMarketState: jest.fn() }));
jest.mock('@/utils/common', () => ({ postMessage: jest.fn() }));
const actions = jest.fn(); const refresh = jest.fn();

test('market stock details prepare the loaded identity for research without adding it to the watchlist', () => {
  render(<MemoryRouter><StockProfileModal code="sh600519" onClose={jest.fn()} /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: '研究此股' }));
  expect(postMessage).toHaveBeenCalledWith('prepareStockResearch', expect.objectContaining({ code: 'sh600519', name: '贵州茅台' }));
  expect(actions).not.toHaveBeenCalled();
});
const board = { code: 'BK0475', name: '银行Ⅱ', kind: 'industry', price: 4485, percent: 1, marketCap: 1e12, netInflow: 8e8, turnoverRate: 1 };
const stock = { code: 'sh600519', name: '贵州茅台', price: 100, percent: 1, marketCap: 1e11 };
const snapshot = (data: any) => ({ result: { data, fetchedAt: '2026-11-07T00:00:00Z', asOf: '2026-11-06T07:00:00Z', stale: false }, error: '', loading: false, refresh });
function Location() { const location = useLocation(); return <div data-testid="location">{location.pathname}{location.search}</div>; }
const page = (path: string) => render(<MemoryRouter initialEntries={[path]}><Switch><Route path="/sector-boards/:bkCode?" component={SectorBoards} /><Route path="/market-map" component={MarketCloudMap} /><Route path="/stock-changes" component={StockChanges} /></Switch><Location /></MemoryRouter>);
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', { writable: true, value: (query: string) => ({ matches: false, media: query, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
  const computed = window.getComputedStyle; window.getComputedStyle = element => computed(element);
});
beforeEach(() => {
  jest.clearAllMocks();
  (useMarketActions as jest.Mock).mockReturnValue({ busy: [], error: '', act: actions });
  (useMarketState as jest.Mock).mockReturnValue({ visible: true, followedBoards: [], watchedCodes: [], changeTypes: [{ type: 8201, label: '火箭发射', direction: 'up' }, { type: 8204, label: '加速下跌', direction: 'down' }] });
  (useMarketQuery as jest.Mock).mockImplementation((action, params) => {
    if (action === 'overview' || action === 'sectorRadar') return snapshot({ industry: [board], concept: [{ ...board, code: 'BK0477', name: '酿酒概念', kind: 'concept' }], errors: [], partial: false });
    if (action === 'boardQuote') return snapshot(board);
    if (['members', 'universe', 'leaders'].includes(action)) return snapshot({ items: [stock], total: 1, page: 1, pageSize: 100 });
    if (action === 'profile') return snapshot({ code: params.code, name: '贵州茅台', company: '测试企业', description: '公开企业简介', industry: '食品饮料', concepts: ['酿酒概念'], quote: stock, errors: [] });
    if (action === 'changes') {
      const rows = [{ id: 'up', code: 'sh600519', name: '贵州茅台', direction: 'up', type: 8201, label: '火箭发射', time: '09:31:00' }, { id: 'down', code: 'sz000001', name: '测试股票', direction: 'down', type: 8204, label: '加速下跌', time: '09:32:00' }];
      return snapshot({ items: rows.filter(row => params.direction === 'all' || row.direction === params.direction), total: 2, page: 1, pageSize: 100 });
    }
    return { loading: false, error: '', refresh };
  });
});
test('boards can be followed, opened, and their constituents added to the existing watchlist', () => {
  page('/sector-boards');
  expect(screen.queryByRole('button', { name: '返回市场概览' })).not.toBeInTheDocument();
  const row = screen.getByRole('row', { name: /银行Ⅱ.*BK0475/ });
  fireEvent.click(within(row).getByRole('button', { name: /关\s*注/ }));
  expect(actions).toHaveBeenCalledWith('follow', 'BK0475', true);
  fireEvent.click(within(row).getByRole('button', { name: /银行Ⅱ.*BK0475/ }));
  expect(screen.getByTestId('location')).toHaveTextContent('/sector-boards/BK0475');
  expect(screen.getByText('成分股')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '加入自选' }));
  expect(actions).toHaveBeenCalledWith('addStock', 'sh600519');
});

test('sector radar displays bounded closing streaks and filters breadth without treating missing history as zero', () => {
  const original = (useMarketQuery as jest.Mock).getMockImplementation()!;
  (useMarketQuery as jest.Mock).mockImplementation((action, ...args) => action === 'sectorRadar' ? snapshot({
    industry: [board, { ...board, code: 'BK0476', name: '样本行业' }], concept: [], errors: [], partial: false,
    radar: { closedDate: '2026-11-06', savedDates: ['2026-11-06'], notes: ['收盘记录缺日即停止'], rows: [
      { code: board.code, kind: 'industry', breadthPercent: 75, positiveDays: 2, incompleteStreak: true, history: [{ tradeDate: '2026-11-06', percent: 1 }] },
      { code: 'BK0476', kind: 'industry', incompleteStreak: false, history: [{ tradeDate: '2026-11-06' }] },
    ] },
  }) : original(action, ...args));
  page('/sector-boards');
  expect(screen.getByText('板块持续性观察')).toBeInTheDocument();
  const row = screen.getByRole('row', { name: /银行Ⅱ.*BK0475/ });
  expect(within(row).getByText('75.0%')).toBeInTheDocument();
  expect(within(row).getByText('≥ 2 天')).toBeInTheDocument();
  expect(screen.getByText('记录不足')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox', { name: '上涨占比 ≥ 60%（涨跌样本）' }));
  expect(screen.queryByRole('row', { name: /样本行业.*BK0476/ })).not.toBeInTheDocument();
  expect(screen.getByRole('row', { name: /银行Ⅱ.*BK0475/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox', { name: '只看关注板块' }));
  expect(screen.queryByRole('row', { name: /银行Ⅱ.*BK0475/ })).not.toBeInTheDocument();
});

test('sector constituents associate only loaded page members with watchlist codes', () => {
  (useMarketState as jest.Mock).mockReturnValue({ visible: true, followedBoards: [], watchedCodes: [stock.code, 'sz000001'], changeTypes: [] });
  page('/sector-boards/BK0475');
  expect(screen.getByText('本页关联自选 · 1 只')).toBeInTheDocument();
  expect(screen.getByText(/仅对当前加载的第 1 页成分股匹配自选/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /贵州茅台 \+1.00%/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '研究板块联动' }));
  expect(postMessage).toHaveBeenCalledWith('prepareBoardAgent', expect.objectContaining({ code: 'BK0475', stockCode: 'sh600519' }));
  expect(postMessage).not.toHaveBeenCalledWith('agentSend', expect.anything());
});
test('constituent pagination survives agent drill-down and back without a page-one request on remount', () => {
  const original = (useMarketQuery as jest.Mock).getMockImplementation()!;
  (useMarketQuery as jest.Mock).mockImplementation((action, params, ...args) => action === 'members' ? snapshot({ items: [{ ...stock, name: `第${params.page}页标的` }], total: 250, page: params.page, pageSize: 100 }) : original(action, params, ...args));
  function Navigation() {
    const history = useHistory(); React.useEffect(() => { const receive = (event: MessageEvent) => { applyWebviewNavigation(event.data, history, () => {}); }; window.addEventListener('message', receive); return () => window.removeEventListener('message', receive); }, [history]); return null;
  }
  const history = createMemoryHistory({ initialEntries: ['/sector-boards/BK0475?kind=industry&kw=银行'] });
  const origin = { from: 'market-overview', overviewSearch: '?sort=flow' }; history.replace(history.location.pathname + history.location.search, origin);
  render(<Router history={history}><Navigation /><Switch><Route path="/sector-boards/:bkCode?" component={SectorBoards} /><Route path="/agent" render={() => <div>研究页面</div>} /></Switch><Location /></Router>);
  fireEvent.click(screen.getByTitle('2')); expect(history.length).toBe(1); expect(new URLSearchParams(history.location.search).get('page')).toBe('2');
  expect(new URLSearchParams(history.location.search).get('kw')).toBe('银行'); expect(history.location.state).toEqual(origin);
  fireEvent.click(screen.getByRole('button', { name: '研究板块联动' }));
  expect(postMessage).toHaveBeenCalledWith('prepareBoardAgent', expect.objectContaining({ code: 'BK0475', stockCode: 'sh600519' }));
  act(() => { window.dispatchEvent(new MessageEvent('message', { data: { command: 'navigate', data: { route: '/agent', mode: 'push' } } })); });
  expect(screen.getByText('研究页面')).toBeInTheDocument(); (useMarketQuery as jest.Mock).mockClear();
  act(() => history.goBack()); expect(screen.getByRole('button', { name: '第2页标的 sh600519' })).toBeInTheDocument();
  const requests = (useMarketQuery as jest.Mock).mock.calls.filter(call => call[0] === 'members'); expect(requests.length).toBeGreaterThan(0); expect(requests.every(call => call[1].page === 2)).toBe(true);
  expect(screen.getByRole('button', { name: '返回市场概览' })).toBeInTheDocument();
});
test('switching followed boards resets the member page before requesting the new identity', () => {
  const original = (useMarketQuery as jest.Mock).getMockImplementation()!;
  (useMarketQuery as jest.Mock).mockImplementation((action, params, ...args) => action === 'members' ? snapshot({ items: [], total: 250, page: params.page, pageSize: 100 }) : original(action, params, ...args));
  (useMarketState as jest.Mock).mockReturnValue({ visible: true, followedBoards: ['BK0476'], watchedCodes: [], changeTypes: [] });
  const history = createMemoryHistory({ initialEntries: ['/sector-boards/BK0475?kind=concept&page=2'] });
  render(<Router history={history}><Route path="/sector-boards/:bkCode?" component={SectorBoards} /></Router>);
  (useMarketQuery as jest.Mock).mockClear(); fireEvent.click(screen.getByText('BK0476'));
  expect(history.location.pathname).toBe('/sector-boards/BK0476'); expect(history.location.search).toBe('?kind=concept');
  const requests = (useMarketQuery as jest.Mock).mock.calls.filter(call => call[0] === 'members'); expect(requests.length).toBeGreaterThan(0); expect(requests.every(call => call[1].code === 'BK0476' && call[1].page === 1)).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '返回板块列表' })); expect(history.location.search).toBe('?kind=concept');
});
test('loading constituents do not claim that the requested page has zero watchlist matches', () => {
  const original = (useMarketQuery as jest.Mock).getMockImplementation()!;
  (useMarketQuery as jest.Mock).mockImplementation((action, ...args) => action === 'members' ? { loading: true, error: '', refresh } : original(action, ...args));
  page('/sector-boards/BK0475?page=2');
  expect(screen.getByText('本页关联自选 · 待加载')).toBeInTheDocument(); expect(screen.getByText(/暂不判断自选匹配/)).toBeInTheDocument();
  expect(screen.queryByText('本页未匹配到自选标的')).not.toBeInTheDocument(); expect(screen.queryByText('本页关联自选 · 0 只')).not.toBeInTheDocument();
});
test('a provider page mismatch is not presented as the requested constituent sample', () => {
  page('/sector-boards/BK0475?page=2');
  expect(screen.getByText('来源返回第 1 页，与当前请求第 2 页不一致，暂不展示成分股。')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '贵州茅台 sh600519' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '研究板块联动' })).not.toBeInTheDocument();
  expect(screen.getByText('本页关联自选 · 待加载')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '返回第一页' }));
  expect(screen.queryByText('来源返回第 1 页，与当前请求第 2 页不一致，暂不展示成分股。')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '贵州茅台 sh600519' })).toBeInTheDocument();
  expect(screen.getByTestId('location')).toHaveTextContent('/sector-boards/BK0475'); expect(screen.getByTestId('location')).not.toHaveTextContent('page=');
});
test('clamped backup pages can be selected explicitly without being labelled as the originally requested page', () => {
  const original = (useMarketQuery as jest.Mock).getMockImplementation()!;
  (useMarketQuery as jest.Mock).mockImplementation((action, ...args) => action === 'members' ? snapshot({ items: [stock], total: 1000, availableTotal: 500, page: 5, pageSize: 100, partial: true }) : original(action, ...args));
  page('/sector-boards/BK0475?page=10');
  expect(screen.getByText('来源返回第 5 页，与当前请求第 10 页不一致，暂不展示成分股。')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '贵州茅台 sh600519' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '查看来源返回第 5 页' }));
  expect(screen.getByTestId('location')).toHaveTextContent('page=5'); expect(screen.getByRole('button', { name: '贵州茅台 sh600519' })).toBeInTheDocument();
  expect(screen.getByText('备用行情接口仅提供排名前 500 只，共 1000 只。')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '查看来源返回第 5 页' })).not.toBeInTheDocument();
});
test('heatmap drills from board area to constituent stocks and back to the board table', () => {
  page('/market-map');
  fireEvent.click(screen.getByRole('button', { name: '银行Ⅱ +1.00%' }));
  expect(screen.getByTestId('location')).toHaveTextContent('/market-map?board=BK0475');
  expect(screen.getByText(/当前展示第 1 页/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '贵州茅台 +1.00%' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '板块行情' }));
  expect(screen.getByTestId('location')).toHaveTextContent('/sector-boards/BK0475');
});
test('anomaly direction filtering preserves unknown dates and exposes company/concept navigation', () => {
  page('/stock-changes');
  expect(screen.getAllByText(/交易日期未提供/).length).toBeGreaterThan(0);
  fireEvent.mouseDown(screen.getByRole('combobox', { name: '异动方向' }));
  fireEvent.click(screen.getByText('看跌类信号'));
  expect(useMarketQuery).toHaveBeenCalledWith('changes', expect.objectContaining({ direction: 'down', page: 1 }), 15000);
  expect(screen.queryByText('火箭发射')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '企业简介与概念' }));
  expect(screen.getByText('公开企业简介')).toBeInTheDocument();
  fireEvent.click(screen.getByText('酿酒概念'));
  expect(screen.getByTestId('location')).toHaveTextContent('/sector-boards?kind=concept&kw=');
});

test('limit-up page displays the ladder, calculates promotions and applies ST filtering to both dates', () => {
  (useMarketQuery as jest.Mock).mockImplementation((action, params) => {
    if (action === 'limitUpDates') return snapshot(['2026-11-09', '2026-11-06']);
    if (action === 'limitUpPool') {
      const streak = params.tradeDate === '2026-11-09' ? 2 : 1;
      return snapshot({ tradeDate: params.tradeDate, partial: false, items: [
        { code: 'sz000001', name: '测试甲', streak, isST: false },
        { code: 'sz000002', name: '*ST测试乙', streak, isST: true },
      ] });
    }
    return { loading: false, error: '', refresh };
  });
  render(<MemoryRouter><LimitUp /></MemoryRouter>);
  expect(screen.getByText('连板梯队')).toBeInTheDocument();
  expect(screen.getByText('1/1')).toBeInTheDocument();
  expect(screen.queryByText('*ST测试乙')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox', { name: '显示 ST' }));
  expect(screen.getByText('*ST测试乙')).toBeInTheDocument();
  expect(screen.getByText('2/2')).toBeInTheDocument();
});

test('short-term review shows saved history, feedback coverage, and topic filtering', () => {
  const breadth = { limitUp: 2, highest: 2, broken: 1, limitDown: 0, breakRate: 100 / 3,
    feedback: { all: { quoted: 1, total: 2, mean: 3 }, consecutive: { quoted: 1, total: 1, mean: 3 } } };
  const day = { tradeDate: '2026-11-09', capturedAt: '2026-11-09T07:10:00Z', closed: true,
    issues: [], excludingST: breadth, includingST: breadth };
  (useMarketQuery as jest.Mock).mockImplementation((action, params) => {
    if (action === 'limitUpDates') return snapshot(['2026-11-09', '2026-11-06']);
    if (action === 'limitHistory') return snapshot([day]);
    if (action === 'limitMetrics') return snapshot(day);
    if (action === 'limitUpPool') return snapshot({ tradeDate: params.tradeDate, partial: false, items: [
      { code: 'sz000001', name: '股票甲', streak: 2, isST: false, industry: '银行' },
      { code: 'sz000002', name: '股票乙', streak: 1, isST: false, industry: '通信' },
    ] });
    return { loading: false, error: '', refresh };
  });
  render(<MemoryRouter><LimitUp /></MemoryRouter>);
  expect(screen.getByRole('list', { name: '涨停家数历史走势' })).toHaveTextContent('11-09');
  expect(screen.getByText('33.3%')).toBeInTheDocument();
  expect(screen.getByText('报价覆盖 1/2')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '银行' }));
  expect(screen.getByRole('button', { name: '股票甲' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '股票乙' })).not.toBeInTheDocument();
});
