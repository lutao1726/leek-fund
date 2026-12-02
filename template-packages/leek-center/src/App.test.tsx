import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Router } from 'react-router-dom';
import { createMemoryHistory } from 'history';
import App from './App';
import state from './stores';
import { postMessage } from './utils/common';
import { agentDrafts } from './utils/agentDrafts';

jest.mock('./components/layout/Header', () => () => null);
jest.mock('./components/layout/Footer', () => () => null);
jest.mock('./router-config', () => [{ path: '/', component: () => null }]);
jest.mock('./stores', () => ({ stock: { stocks: [{ info: { code: 'sh600519', name: '标的' } }], setStockPanelInfo: jest.fn() } }));
jest.mock('./utils/common', () => ({ postMessage: jest.fn() }));
const emit = (data: any) => act(() => { window.dispatchEvent(new MessageEvent('message', { data })); });
beforeEach(() => { jest.clearAllMocks(); agentDrafts.clear(); });

test('research and agent drill-downs preserve filters and board origin state through browser back', () => {
  const overview = '/market-overview?condition=persistent&sort=flow&st=1';
  const origin = { from: 'market-overview', overviewSearch: '?condition=persistent&sort=flow&st=1' };
  const history = createMemoryHistory({ initialEntries: [overview, '/sector-boards/BK0475?kind=industry'], initialIndex: 1 });
  history.replace(history.location.pathname + history.location.search, origin);
  render(<Router history={history}><App /></Router>);
  emit({ command: 'navigate', data: { route: '/agent', mode: 'push' } }); expect(history.length).toBe(3); expect(history.location.pathname).toBe('/agent');
  emit({ command: 'navigate', data: { route: '/agent', mode: 'push' } }); expect(history.length).toBe(3);
  const sent = (postMessage as jest.Mock).mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: '返回来源页面' })); expect(history.location.pathname).toBe('/sector-boards/BK0475'); expect(history.location.state).toEqual(origin);
  expect((postMessage as jest.Mock).mock.calls).toHaveLength(sent);
  act(() => history.goBack()); expect(history.location.pathname + history.location.search).toBe(overview);
  const research = '/research?draft=' + 'a'.repeat(24);
  emit({ command: 'navigate', data: { route: research, mode: 'push' } }); expect(history.location.pathname + history.location.search).toBe(research);
  fireEvent.click(screen.getByRole('button', { name: '返回来源页面' })); expect(history.location.pathname + history.location.search).toBe(overview);
  act(() => history.goForward()); expect(history.location.pathname + history.location.search).toBe(research);
  expect(screen.getByRole('button', { name: '返回来源页面' })).toBeInTheDocument();
});
test('native opens replace by default and still select only a known stock', () => {
  const history = createMemoryHistory({ initialEntries: ['/market-overview'] }); render(<Router history={history}><App /></Router>);
  emit({ command: 'navigate', data: { route: '/my-stocks', code: 'sh600519' } });
  expect(history.length).toBe(1); expect(history.location.pathname).toBe('/my-stocks'); expect(state.stock.setStockPanelInfo).toHaveBeenCalledWith(state.stock.stocks[0]);
  emit({ command: 'navigate', data: { route: '/research', code: 'missing', mode: 'unsupported' } });
  expect(history.length).toBe(1); expect(history.location.pathname).toBe('/research'); expect(state.stock.setStockPanelInfo).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: '返回来源页面' })).not.toBeInTheDocument();
});
test('malformed, external and unsupported destinations do not navigate or select a stock', () => {
  const history = createMemoryHistory({ initialEntries: ['/market-overview'] }); render(<Router history={history}><App /></Router>);
  for (const data of [undefined, null, [], 'bad', {}, { route: 1 }, { route: 'https://example.invalid' }, { route: '//example.invalid/agent' }, { route: 'javascript:alert(1)' }, { route: '/agent/unknown' }, { route: '/agent/../settings' }, { route: '/sector-boards/not-a-board' }]) {
    emit({ command: 'navigate', data: data && typeof data === 'object' && !Array.isArray(data) ? { ...data, code: 'sh600519', mode: 'push' } : data });
  }
  expect(history.location.pathname).toBe('/market-overview'); expect(history.length).toBe(1); expect(state.stock.setStockPanelInfo).not.toHaveBeenCalled();
});
test('equivalent push destinations do not duplicate entries or erase their navigation state', () => {
  const history = createMemoryHistory({ initialEntries: ['/agent/'] }); history.replace('/agent/', { retained: true }); render(<Router history={history}><App /></Router>);
  emit({ command: 'navigate', data: { route: '/agent?#', mode: 'push' } });
  expect(history.length).toBe(1); expect(history.location.state).toEqual({ retained: true });
});
test('a changed preceding entry invalidates the old return marker rather than returning somewhere unexpected', () => {
  const history = createMemoryHistory({ initialEntries: ['/portfolio'] }); render(<Router history={history}><App /></Router>);
  emit({ command: 'navigate', data: { route: '/agent', mode: 'push' } }); expect(screen.getByRole('button', { name: '返回来源页面' })).toBeInTheDocument();
  act(() => { history.goBack(); history.replace('/market-overview'); history.goForward(); });
  expect(history.location.pathname).toBe('/agent'); expect(screen.queryByRole('button', { name: '返回来源页面' })).not.toBeInTheDocument();
});
test('send acknowledgement updates the draft cache while the agent page is unmounted', () => {
  const history = createMemoryHistory({ initialEntries: ['/portfolio'] }); render(<Router history={history}><App /></Router>);
  agentDrafts.update('one', { text: '已发送的问题', model: 'ide:test' }); const requestId = agentDrafts.beginSend('one', 'ide:test');
  emit({ command: 'agentAccepted', data: { requestId, sessionId: 'one', text: '已发送的问题' } });
  expect(agentDrafts.read('one').text).toBe(''); expect(agentDrafts.read('one').model).toBe('ide:test'); expect(agentDrafts.isSending('one')).toBe(false);
});
