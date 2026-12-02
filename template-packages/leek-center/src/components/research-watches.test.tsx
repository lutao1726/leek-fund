import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ResearchWatches from './research-watches';
import { postMessage } from '@/utils/common';
import type { ResearchWatchView } from '../../../../src/shared/researchWatch';
jest.mock('@/utils/common', () => ({ postMessage: jest.fn() }));
const emit = (data: any) => act(() => { window.dispatchEvent(new MessageEvent('message', { data: { command: 'researchWatchDetail', data } })); });
const rule = (id = 'one'): ResearchWatchView => ({ id, jobId: 'deleted-report', code: 'sh600519', name: '观察' + id,
  condition: '原观察条件', mode: 'close', direction: 'up', threshold: 100, createdAt: Date.parse('2026-11-30T01:00:00Z'),
  state: 'pending', hasSource: false, hasHistory: false, reportAvailable: false });
const request = () => (postMessage as jest.Mock).mock.calls.filter(call => call[0] === 'getResearchWatch').slice(-1)[0][1];
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', { writable: true, value: (query: string) => ({ matches: false, media: query, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
  const style = window.getComputedStyle; window.getComputedStyle = element => style(element);
});
beforeEach(() => jest.clearAllMocks());

test('list rendering makes no detail requests and legacy archive details still export', async () => {
  render(<ResearchWatches rules={[rule()]} onReport={jest.fn()} />);
  expect(postMessage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '查看复盘详情' }));
  const token = request(); expect(token.id).toBe('one');
  emit({ ...token, rule: rule() });
  expect(await screen.findByText('历史规则未保存原判断快照，仅保留所选条件。')).toBeInTheDocument();
  const dialog = screen.getByRole('dialog', { name: '研究复盘详情' });
  fireEvent.click(within(dialog).getByRole('button', { name: '导出复盘档案' }));
  expect(postMessage).toHaveBeenCalledWith('exportResearchWatch', { id: 'one' });
  expect(screen.getByRole('button', { name: '原报告' })).toBeDisabled();
});

test('switching, refreshing, closing and deleting rules reject late archive responses', async () => {
  const view = render(<ResearchWatches rules={[rule(), rule('two')]} onReport={jest.fn()} />);
  fireEvent.click(screen.getAllByRole('button', { name: '查看复盘详情' })[0]); const first = request();
  fireEvent.click(screen.getByRole('button', { name: '关闭详情' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  fireEvent.click(screen.getAllByRole('button', { name: '查看复盘详情' })[1]); const second = request();
  emit({ ...first, error: '旧请求错误不能覆盖新档案' });
  expect(screen.queryByText('旧请求错误不能覆盖新档案')).not.toBeInTheDocument();
  emit({ ...second, rule: { ...rule('two'), reviews: [{ at: Date.now(), outcome: 'uncertain', note: '第二条的完整复盘' }] } });
  expect(await screen.findByText(/第二条的完整复盘/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '刷新复盘记录' })); const third = request();
  expect(third.requestId).not.toBe(second.requestId);
  emit({ ...second, error: '过期刷新不能覆盖' }); expect(screen.queryByText('过期刷新不能覆盖')).not.toBeInTheDocument();
  view.rerender(<ResearchWatches rules={[rule()]} onReport={jest.fn()} />);
  emit({ ...third, rule: { ...rule('two'), reviews: [{ at: Date.now(), outcome: 'supported', note: '已删除规则的迟到响应' }] } });
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.queryByText(/已删除规则的迟到响应/)).not.toBeInTheDocument();
});

test('detail errors can retry and refresh failures preserve a previously loaded archive', async () => {
  render(<ResearchWatches rules={[rule()]} onReport={jest.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: '查看复盘详情' })); const first = request();
  emit({ ...first, error: '档案暂不可读' }); expect(await screen.findByText('档案暂不可读')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '刷新复盘记录' })); const second = request();
  emit({ ...second, rule: { ...rule(), reviews: [{ at: Date.now(), outcome: 'invalidated', note: '保留已载入复盘' }] } });
  expect(await screen.findByText(/保留已载入复盘/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '刷新复盘记录' }));
  emit({ ...request(), error: '刷新失败' });
  expect(await screen.findByText('刷新失败')).toBeInTheDocument(); expect(screen.getByText(/保留已载入复盘/)).toBeInTheDocument();
});
