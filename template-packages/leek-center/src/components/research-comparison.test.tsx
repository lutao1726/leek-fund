import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ResearchComparisonButton from './research-comparison';
import { postMessage } from '@/utils/common';
import type { ResearchComparison } from '../../../../src/shared/researchComparison';

jest.mock('@/utils/common', () => ({ postMessage: jest.fn() }));
const emit = (command: string, data: any) => act(() => {
  window.dispatchEvent(new MessageEvent('message', { data: { command, data } }));
});
const requests = (command: string) => (postMessage as jest.Mock).mock.calls.filter(call => call[0] === command).map(call => call[1]);
const latest = (command: string) => requests(command).slice(-1)[0];
const candidates = [
  { id: 'recent', title: '较近的研究', createdAt: '2026-11-29T07:00:00Z' },
  { id: 'older', title: '更早的研究', createdAt: '2026-11-27T07:00:00Z' },
];
const source = { id: 'S2', title: '历史日线来源', status: 'available' as const, fetchedAt: '2026-11-30T07:00:00Z', asOf: '2026-11-30' };
const result = (summary = '本次判断原文'): ResearchComparison => ({
  code: 'sh600519', name: '贵州茅台', level: 'standard',
  baseline: { id: 'recent', title: '上一份研究记录', createdAt: candidates[0].createdAt, model: '原模型', range: '3m', capturedAt: candidates[0].createdAt, reusedFrom: 'original' },
  target: { id: 'current', title: '本次研究记录', createdAt: '2026-11-30T07:00:00Z', model: '本次模型', range: '3m', resumedFrom: 'interrupted' },
  sections: [
    { key: 'summary', title: '核心判断', baseline: ['上一份判断原文'], target: [summary], added: [summary], removed: ['上一份判断原文'], retained: [] },
    { key: 'conditions', title: '后续观察条件', baseline: ['保留的观察条件', '旧观察条件原文'], target: ['保留的观察条件', '新观察条件原文'], added: ['新观察条件原文'], removed: ['旧观察条件原文'], retained: ['保留的观察条件'] },
  ],
  quantitative: [{ key: 'change5', title: '5记录间隔涨跌', baseline: 1.25, target: 3.5, delta: 2.25, unit: 'percentage_points' },
    { key: 'close', title: '最近收盘', baseline: undefined, target: 120, delta: undefined, unit: 'price' }],
  sources: [{ id: 'S2', baseline: { ...source, fetchedAt: candidates[0].createdAt, asOf: '2026-11-29' }, target: source, change: 'changed', contentChanged: true }],
  notes: ['逐项比较保存结果；不验证结论正误。'],
});
const loadCandidates = () => {
  fireEvent.click(screen.getByRole('button', { name: '对比历史报告' }));
  const request = latest('getResearchComparisons');
  emit('researchComparisonCandidates', { ...request, result: candidates });
  return latest('compareResearchReports');
};

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', { writable: true, value: (query: string) => ({ matches: false, media: query, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
  const style = window.getComputedStyle; window.getComputedStyle = element => style(element);
});
beforeEach(() => jest.clearAllMocks());

test('loads candidates on demand, selects the newest baseline and displays both originals with change labels', () => {
  render(<ResearchComparisonButton targetId="current" />);
  expect(postMessage).not.toHaveBeenCalled();
  const request = loadCandidates();
  expect(request).toEqual(expect.objectContaining({ targetId: 'current', baselineId: 'recent' }));
  expect(requests('compareResearchReports')).toHaveLength(1);
  emit('researchComparison', { ...request, result: result() });
  const oldSummary = screen.getByText('上一份判断原文');
  const newSummary = screen.getByText('本次判断原文');
  expect(within(oldSummary).getByText('本次不再出现')).toBeInTheDocument();
  expect(within(newSummary).getByText('新增')).toBeInTheDocument();
  expect(screen.getAllByText('保留的观察条件')).toHaveLength(2);
  expect(screen.getByText('旧观察条件原文')).toBeInTheDocument();
  expect(screen.getByText('新观察条件原文')).toBeInTheDocument();
  expect(screen.getByText(/文字变化不代表事实变化/)).toBeInTheDocument();
  expect(screen.getByText('复用历史结果，保留原证据时点。')).toBeInTheDocument();
  expect(screen.getByText('继续原研究，保留原证据时点。')).toBeInTheDocument();
  expect(screen.getAllByText('报告生成：未提供')).toHaveLength(2);
  expect(screen.getByText('证据采集：未提供')).toBeInTheDocument();
  expect(screen.getByText('有变化')).toBeInTheDocument();
  expect(screen.getByText('原始内容变化')).toBeInTheDocument();
  expect(screen.getByText('+2.25 个百分点')).toBeInTheDocument();
  expect(screen.getByText('不可比 / 数据不足')).toBeInTheDocument();
});

test('ignores unrelated candidate lists before choosing a baseline', () => {
  render(<ResearchComparisonButton targetId="current" />);
  fireEvent.click(screen.getByRole('button', { name: '对比历史报告' }));
  const request = latest('getResearchComparisons');
  emit('researchComparisonCandidates', { ...request, requestId: 'stale', result: candidates });
  emit('researchComparisonCandidates', { ...request, targetId: 'another', result: candidates });
  expect(requests('compareResearchReports')).toHaveLength(0);
  emit('researchComparisonCandidates', { ...request, result: candidates });
  expect(latest('compareResearchReports')).toEqual(expect.objectContaining({ baselineId: 'recent' }));
});

test('requests the selected older baseline and rejects stale, wrong-target and wrong-baseline replies', async () => {
  render(<ResearchComparisonButton targetId="current" />);
  const first = loadCandidates();
  emit('researchComparison', { ...first, result: result() });
  await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: '选择对比基线' })); });
  fireEvent.click(screen.getByText(/更早的研究/));
  const second = latest('compareResearchReports');
  expect(second.baselineId).toBe('older');
  expect(second.requestId).not.toBe(first.requestId);
  emit('researchComparison', { ...first, result: result('旧请求内容') });
  emit('researchComparison', { ...second, targetId: 'another', result: result('其他标的内容') });
  emit('researchComparison', { ...second, baselineId: 'recent', result: result('错误基线内容') });
  expect(screen.queryByText('本次判断原文')).not.toBeInTheDocument();
  expect(screen.queryByText('旧请求内容')).not.toBeInTheDocument();
  expect(screen.queryByText('其他标的内容')).not.toBeInTheDocument();
  expect(screen.queryByText('错误基线内容')).not.toBeInTheDocument();
  emit('researchComparison', { ...second, result: result('选定基线的比较结果') });
  expect(screen.getByText('选定基线的比较结果')).toBeInTheDocument();
});

test('closing and reopening rejects both the old candidate list and the old comparison response', async () => {
  render(<ResearchComparisonButton targetId="current" />);
  const firstComparison = loadCandidates();
  const firstList = latest('getResearchComparisons');
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: '对比历史报告' }));
  const secondList = latest('getResearchComparisons');
  expect(secondList.requestId).not.toBe(firstList.requestId);
  const count = requests('compareResearchReports').length;
  emit('researchComparisonCandidates', { ...firstList, result: candidates });
  expect(requests('compareResearchReports')).toHaveLength(count);
  emit('researchComparisonCandidates', { ...secondList, result: candidates });
  const secondComparison = latest('compareResearchReports');
  expect(secondComparison.requestId).not.toBe(firstComparison.requestId);
  emit('researchComparison', { ...firstComparison, result: result('关闭前的过期结果') });
  expect(screen.queryByText('关闭前的过期结果')).not.toBeInTheDocument();
  emit('researchComparison', { ...secondComparison, result: result('重新打开后的结果') });
  expect(screen.getByText('重新打开后的结果')).toBeInTheDocument();
});

test('changing the target discards previous results and asks for that target’s candidates', () => {
  const view = render(<ResearchComparisonButton targetId="current" />);
  const first = loadCandidates();
  emit('researchComparison', { ...first, result: result() });
  view.rerender(<ResearchComparisonButton targetId="next" />);
  expect(screen.queryByText('本次判断原文')).not.toBeInTheDocument();
  const request = latest('getResearchComparisons');
  expect(request.targetId).toBe('next');
  emit('researchComparison', { ...first, result: result('上个目标的结果') });
  expect(screen.queryByText('上个目标的结果')).not.toBeInTheDocument();
  emit('researchComparisonCandidates', { ...request, result: [] });
  expect(screen.getByText(/暂无同股票、同级别的较早研究结果/)).toBeInTheDocument();
});

test('explains when there is no compatible earlier result', () => {
  render(<ResearchComparisonButton targetId="current" />);
  fireEvent.click(screen.getByRole('button', { name: '对比历史报告' }));
  emit('researchComparisonCandidates', { ...latest('getResearchComparisons'), result: [] });
  expect(screen.getByText(/暂无同股票、同级别的较早研究结果/)).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: '选择对比基线' })).toBeDisabled();
  expect(requests('compareResearchReports')).toHaveLength(0);
});

test('shows list failures without presenting them as an empty history', () => {
  render(<ResearchComparisonButton targetId="current" />);
  fireEvent.click(screen.getByRole('button', { name: '对比历史报告' }));
  emit('researchComparisonCandidates', { ...latest('getResearchComparisons'), error: '目标研究记录已不存在' });
  expect(screen.getByText('目标研究记录已不存在')).toBeInTheDocument();
  expect(screen.queryByText(/暂无同股票、同级别的较早研究结果/)).not.toBeInTheDocument();
});

test.each(['对比基线已删除', '仅可比较同一股票和相同研究级别的结果'])('shows comparison rejection: %s', error => {
  render(<ResearchComparisonButton targetId="current" />);
  const request = loadCandidates();
  emit('researchComparison', { ...request, error });
  expect(screen.getByText(error)).toBeInTheDocument();
  expect(screen.queryByText(/暂无同股票、同级别的较早研究结果/)).not.toBeInTheDocument();
  expect(screen.queryByText('本次判断原文')).not.toBeInTheDocument();
});
