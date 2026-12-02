import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import XuangubaoNews from './index';
import { postMessage } from '@/utils/common';

jest.mock('@/utils/common', () => ({ postMessage: jest.fn() }));
const emit = (data: any) => act(() => {
  window.dispatchEvent(new MessageEvent('message', { data: { command: 'newsData', data } }));
});
const news = (title: string) => ({ id: title, title, summary: '正文', created_at: 1796169600 });
const refresh = () => screen.getByRole('button', { name: /刷新数据/ });

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', { writable: true, value: (query: string) => ({
    matches: false, media: query, onchange: null, addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
  }) });
  const computed = window.getComputedStyle;
  window.getComputedStyle = element => computed(element);
});
beforeEach(() => { jest.clearAllMocks(); jest.useFakeTimers(); });
afterEach(() => { (postMessage as jest.Mock).mockReset(); jest.useRealTimers(); });

test('registers its response listener before requesting the first snapshot', () => {
  (postMessage as jest.Mock).mockImplementation(() => {
    window.dispatchEvent(new MessageEvent('message', {
      data: { command: 'newsData', data: { messages: [news('即时快讯')], allDayMessages: [] } },
    }));
  });
  render(<XuangubaoNews />);
  expect(screen.getByText('即时快讯')).toBeInTheDocument();
  expect(refresh()).not.toHaveClass('ant-btn-loading');
});

test('partial failure preserves the failed list while updating the successful list', () => {
  render(<XuangubaoNews />);
  emit({ messages: [news('已有最新')], allDayMessages: [news('已有当日')] });
  fireEvent.click(refresh());
  emit({ allDayMessages: [news('新的当日')], error: '最新快讯获取失败，请稍后重试。' });
  expect(screen.getByText('已有最新')).toBeInTheDocument();
  expect(screen.getByText('最新快讯获取失败，请稍后重试。')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: '当日快讯' }));
  expect(screen.getByText('新的当日')).toBeInTheDocument();
  expect(screen.queryByText('已有当日')).not.toBeInTheDocument();
});

test('failed refresh keeps content and a later successful empty response clears it', () => {
  render(<XuangubaoNews />);
  emit({ messages: [news('保留快讯')], allDayMessages: [] });
  fireEvent.click(refresh());
  emit({ error: '快讯获取失败，请重试。' });
  expect(screen.getByText('保留快讯')).toBeInTheDocument();
  expect(screen.getByText('快讯获取失败，请重试。')).toBeInTheDocument();
  fireEvent.click(refresh());
  emit({ messages: [], allDayMessages: [] });
  expect(screen.queryByText('保留快讯')).not.toBeInTheDocument();
  expect(screen.queryByText('快讯获取失败，请重试。')).not.toBeInTheDocument();
  expect(refresh()).not.toHaveClass('ant-btn-loading');
});

test('waits for the bounded HTTP work, clears old timeouts, and releases the active timeout on exit', () => {
  const schedule = jest.spyOn(global, 'setTimeout');
  const cancel = jest.spyOn(global, 'clearTimeout');
  const view = render(<XuangubaoNews />);
  act(() => { jest.advanceTimersByTime(5000); });
  expect(refresh()).toHaveClass('ant-btn-loading');
  emit({ messages: [news('首批结果')], allDayMessages: [] });
  fireEvent.click(refresh());
  act(() => { jest.advanceTimersByTime(25000); });
  expect(refresh()).toHaveClass('ant-btn-loading');
  act(() => { jest.advanceTimersByTime(5000); });
  expect(screen.getByText('快讯请求超时，请稍后重试。')).toBeInTheDocument();
  expect(screen.getByText('首批结果')).toBeInTheDocument();
  fireEvent.click(refresh());
  const index = schedule.mock.calls.map(call => call[1]).lastIndexOf(30000);
  const timeout = schedule.mock.results[index].value;
  view.unmount();
  expect(cancel).toHaveBeenCalledWith(timeout);
  schedule.mockRestore(); cancel.mockRestore();
});
