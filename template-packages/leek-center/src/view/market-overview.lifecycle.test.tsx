import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import MarketOverview from './market-overview';
import { marketClient } from '@/services/market';
import { postMessage } from '@/utils/common';

jest.mock('@/utils/common', () => ({ postMessage: jest.fn() }));
const emit = (command: string, data: any) => window.dispatchEvent(new MessageEvent('message', { data: { command, data } }));
const state = (visible: boolean) => ({ visible, watchedCodes: [], followedBoards: [], changeTypes: [] });
const calls = () => (postMessage as jest.Mock).mock.calls.filter(call => call[0] === 'marketRequest').map(call => call[1]);

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', { writable: true, value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
  const style = window.getComputedStyle; window.getComputedStyle = element => style(element);
});
beforeEach(() => { jest.useFakeTimers(); jest.clearAllMocks(); marketClient.state = state(true); });
afterEach(() => { act(() => { emit('marketState', state(false)); window.dispatchEvent(new Event('pagehide')); }); jest.useRealTimers(); });

test('overview sources load independently within the request budget and every owner stops on hide or unmount', async () => {
  const view = render(<MemoryRouter initialEntries={['/market-overview']}><MarketOverview /></MemoryRouter>);
  expect(calls().map(call => call.action).sort()).toEqual(['changes', 'indices', 'limitUpDates', 'sectorRadar']);
  fireEvent.click(screen.getByRole('checkbox', { name: '包括 ST' }));
  fireEvent.click(screen.getByRole('checkbox', { name: '只看关注板块' }));
  fireEvent.click(screen.getByRole('checkbox', { name: '只看自选异动' }));
  expect(screen.getByRole('checkbox', { name: '包括 ST' })).toBeChecked();
  expect(calls()).toHaveLength(4);
  const calendar = calls().find(call => call.action === 'limitUpDates');
  await act(async () => { emit('marketReply', { id: calendar.id, success: true, value: {
    data: ['2026-12-01', '2026-11-30'], fetchedAt: '2026-12-01T07:00:00Z', stale: false,
  } }); await Promise.resolve(); });
  expect(calls()).toHaveLength(5);
  expect(calls().find(call => call.action === 'limitMetrics').params).toEqual({ tradeDate: '2026-12-01', previousDate: '2026-11-30' });
  await act(async () => { emit('marketState', state(false)); await Promise.resolve(); });
  const hiddenCount = calls().length;
  act(() => { jest.advanceTimersByTime(120000); }); expect(calls()).toHaveLength(hiddenCount);
  const cancelled = (postMessage as jest.Mock).mock.calls.filter(call => call[0] === 'cancelMarket').map(call => call[1]);
  expect(new Set(cancelled).size).toBe(4);
  await act(async () => { emit('marketState', state(true)); await Promise.resolve(); });
  expect(calls()).toHaveLength(hiddenCount + 5);
  const activeIds = calls().slice(-5).map(call => call.id);
  view.unmount(); await act(async () => { await Promise.resolve(); });
  const stoppedIds = (postMessage as jest.Mock).mock.calls.filter(call => call[0] === 'cancelMarket').map(call => call[1]);
  activeIds.forEach(id => expect(stoppedIds).toContain(id));
  const finalCount = calls().length; act(() => { jest.advanceTimersByTime(120000); }); expect(calls()).toHaveLength(finalCount);
  expect(jest.getTimerCount()).toBe(0);
});
