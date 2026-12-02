import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { MarketClient, marketClient, useMarketQuery } from './market';
import { postMessage } from '@/utils/common';
jest.mock('@/utils/common', () => ({ postMessage: jest.fn() }));
const emit = (command: string, data: any) => act(() => { window.dispatchEvent(new MessageEvent('message', { data: { command, data } })); });
const state = (visible: boolean) => ({ visible, watchedCodes: [], followedBoards: [], changeTypes: [] });
const value = (name: string) => ({ data: { name }, fetchedAt: '2026-11-07T00:00:00Z', stale: false });
const calls = () => (postMessage as jest.Mock).mock.calls.filter(([command]) => command === 'marketRequest').map(([, data]) => data);
function Probe({ page = 1 }: { page?: number }) { const query = useMarketQuery<{ name: string }>('members', { code: 'BK0475', page }, 1000); return <div>{query.result?.data.name || 'empty'}{query.error}</div>; }
beforeEach(() => { jest.useFakeTimers(); jest.clearAllMocks(); marketClient.state = state(true); });
afterEach(() => { act(() => { window.dispatchEvent(new Event('pagehide')); }); jest.useRealTimers(); });

test('the first render after changing action or parameters never exposes the previous identity', async () => {
  const seen: { action: string; code: string; page: number; name?: string; error: string; loading: boolean }[] = [];
  function IdentityProbe({ action, code, page }: { action: string; code: string; page: number }) {
    const query = useMarketQuery<{ name: string }>(action, { code, page }, 0);
    seen.push({ action, code, page, name: query.result?.data.name, error: query.error, loading: query.loading });
    return <div>{query.result?.data.name || 'empty'}</div>;
  }
  const view = render(<IdentityProbe action="members" code="BK0475" page={1} />);
  await act(async () => { emit('marketReply', { id: calls()[0].id, success: true, value: value('old-board') }); await Promise.resolve(); });
  expect(screen.getByText('old-board')).toBeInTheDocument();
  view.rerender(<IdentityProbe action="members" code="BK0420" page={1} />);
  const boardRenders = seen.filter(item => item.code === 'BK0420');
  expect(boardRenders.length).toBeGreaterThan(0); expect(boardRenders.every(item => item.name === undefined && item.error === '' && item.loading)).toBe(true);
  await act(async () => { emit('marketReply', { id: calls()[1].id, success: false, error: 'old-board-error' }); await Promise.resolve(); });
  view.rerender(<IdentityProbe action="members" code="BK0420" page={2} />);
  expect(seen.filter(item => item.page === 2).every(item => item.error === '' && item.name === undefined && item.loading)).toBe(true);
  await act(async () => { emit('marketReply', { id: calls()[2].id, success: true, value: value('page-two') }); await Promise.resolve(); });
  view.rerender(<IdentityProbe action="leaders" code="BK0420" page={2} />);
  expect(seen.filter(item => item.action === 'leaders').every(item => item.name === undefined && item.error === '' && item.loading)).toBe(true);
  await act(async () => { view.unmount(); await Promise.resolve(); });
  const requestCount = calls().length;
  act(() => { jest.advanceTimersByTime(60000); }); expect(calls()).toHaveLength(requestCount);
});

test('request replacement settles the old promise and ignores obsolete replies', async () => {
  const send = jest.fn(); const client = new MarketClient(send); const controller = new AbortController();
  const first = client.request('members', {}, 'same', controller.signal);
  const firstError = expect(first).rejects.toThrow('更新操作替代');
  const oldId = send.mock.calls.find(([command]) => command === 'marketRequest')![1].id;
  const second = client.request('members', {}, 'same', controller.signal);
  const newId = send.mock.calls.filter(([command]) => command === 'marketRequest')[1][1].id;
  emit('marketReply', { id: oldId, success: true, value: 'old' });
  emit('marketReply', { id: newId, success: true, value: 'new' });
  await firstError; await expect(second).resolves.toBe('new'); expect(jest.getTimerCount()).toBe(0); client.dispose();
});

test('same-identity refresh retains its snapshot on failure and clears the error only for a new attempt', async () => {
  let query: { result?: { data: { name: string } }; error: string; loading: boolean; refresh: () => void } = { error: '', loading: false, refresh: () => {} };
  function RefreshProbe() { query = useMarketQuery<{ name: string }>('profile', { code: 'sh600519' }, 0); return <div>{query.result?.data.name}</div>; }
  const view = render(<RefreshProbe />);
  await act(async () => { emit('marketReply', { id: calls()[0].id, success: true, value: value('saved-profile') }); await Promise.resolve(); });
  act(() => query.refresh()); expect(query.result?.data.name).toBe('saved-profile'); expect(query.loading).toBe(true); expect(calls()[1].force).toBe(true);
  await act(async () => { emit('marketReply', { id: calls()[1].id, success: false, error: 'network-failure' }); await Promise.resolve(); });
  expect(query.result?.data.name).toBe('saved-profile'); expect(query.error).toBe('network-failure'); expect(query.loading).toBe(false);
  act(() => query.refresh()); expect(query.error).toBe(''); expect(query.result?.data.name).toBe('saved-profile');
  await act(async () => { emit('marketReply', { id: calls()[2].id, success: true, value: value('updated-profile') }); await Promise.resolve(); });
  expect(query.result?.data.name).toBe('updated-profile'); expect(query.loading).toBe(false);
  await act(async () => { view.unmount(); await Promise.resolve(); }); act(() => { jest.advanceTimersByTime(60000); });
});

test('stale refresh callbacks and layout effects cannot refresh the previous identity during a switch', async () => {
  let refresh = () => {};
  function RefreshProbe({ code, refreshOnCommit = false }: { code: string; refreshOnCommit?: boolean }) {
    const query = useMarketQuery<{ name: string }>('profile', { code }, 0); refresh = query.refresh;
    React.useLayoutEffect(() => { if (refreshOnCommit) query.refresh(); }, [code, refreshOnCommit, query.refresh]);
    return <div>{query.result?.data.name}</div>;
  }
  const view = render(<RefreshProbe code="sh600519" />); const oldRefresh = refresh;
  await act(async () => { emit('marketReply', { id: calls()[0].id, success: true, value: value('first') }); await Promise.resolve(); });
  view.rerender(<RefreshProbe code="sz000001" refreshOnCommit />);
  expect(calls().map(call => call.params.code)).toEqual(['sh600519', 'sz000001']);
  act(() => oldRefresh()); expect(calls()).toHaveLength(2);
  act(() => refresh()); expect(calls()).toHaveLength(3); expect(calls()[2].params.code).toBe('sz000001'); expect(calls()[2].force).toBe(true);
  expect(postMessage).toHaveBeenCalledWith('cancelMarket', calls()[1].id);
  await act(async () => { view.unmount(); await Promise.resolve(); }); act(() => { jest.advanceTimersByTime(60000); });
});

test('disabled identities expose no prior result or loading state and never request until enabled', async () => {
  const seen: { code: string; enabled: boolean; name?: string; loading: boolean }[] = [];
  function DisabledProbe({ code, enabled }: { code: string; enabled: boolean }) {
    const query = useMarketQuery<{ name: string }>('profile', { code }, 0, enabled);
    seen.push({ code, enabled, name: query.result?.data.name, loading: query.loading }); return <div>{query.result?.data.name}</div>;
  }
  const view = render(<DisabledProbe code="sh600519" enabled />);
  await act(async () => { emit('marketReply', { id: calls()[0].id, success: true, value: value('first-profile') }); await Promise.resolve(); });
  view.rerender(<DisabledProbe code="sz000001" enabled={false} />);
  expect(calls()).toHaveLength(1); expect(seen.filter(row => row.code === 'sz000001').every(row => row.name === undefined && !row.loading)).toBe(true);
  view.rerender(<DisabledProbe code="sz000001" enabled />); expect(calls()).toHaveLength(2);
  await act(async () => { view.unmount(); await Promise.resolve(); }); act(() => { jest.advanceTimersByTime(60000); });
});
test('cancellation settles callbacks even when a closing bridge throws', async () => {
  const send = jest.fn((command: string) => { if (command === 'cancelMarket') throw new Error('closed'); });
  const client = new MarketClient(send); const controller = new AbortController();
  const result = client.request('members', {}, 'query', controller.signal); const rejected = expect(result).rejects.toThrow('取消');
  controller.abort(); await rejected; expect(jest.getTimerCount()).toBe(0); client.dispose();
});
test('query polling never overlaps and stops while the editor panel is hidden', async () => {
  const view = render(<Probe />); expect(calls().length).toBe(1);
  act(() => { jest.advanceTimersByTime(5000); }); expect(calls().length).toBe(1);
  await act(async () => { emit('marketReply', { id: calls()[0].id, success: true, value: value('first') }); await Promise.resolve(); });
  expect(screen.getByText('first')).toBeInTheDocument();
  act(() => { jest.advanceTimersByTime(1001); }); expect(calls().length).toBe(2);
  await act(async () => { emit('marketState', state(false)); await Promise.resolve(); });
  act(() => { jest.advanceTimersByTime(60000); }); expect(calls().length).toBe(2);
  await act(async () => { emit('marketState', state(true)); await Promise.resolve(); });
  expect(calls().length).toBe(3);
  await act(async () => { view.unmount(); await Promise.resolve(); });
  expect(postMessage).toHaveBeenCalledWith('cancelMarket', calls()[2].id);
  act(() => { jest.advanceTimersByTime(60000); }); expect(calls().length).toBe(3);
});
test('switching constituent pages cannot paint the previous page response', async () => {
  const view = render(<Probe page={1} />); const oldId = calls()[0].id;
  view.rerender(<Probe page={2} />); const current = calls()[calls().length - 1];
  expect(current.params.page).toBe(2);
  await act(async () => { emit('marketReply', { id: oldId, success: true, value: value('old-page') }); emit('marketReply', { id: current.id, success: true, value: value('new-page') }); await Promise.resolve(); });
  expect(screen.queryByText('old-page')).not.toBeInTheDocument(); expect(screen.getByText('new-page')).toBeInTheDocument(); view.unmount();
});
