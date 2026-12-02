import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PortfolioPlans from './portfolio-plans';
import { postMessage } from '@/utils/common';
import fetch from '@/utils/fetch';
jest.mock('@/utils/common', () => ({ postMessage: jest.fn() }));
jest.mock('@/utils/fetch', () => ({ __esModule: true, default: jest.fn() }));
const emit = (command: string, data: any) => act(() => { window.dispatchEvent(new MessageEvent('message', { data: { command, data } })); });
const plan = { id: 'a'.repeat(24), name: '模拟成长组合', revision: 1, updatedAt: '2026-11-30T07:00:00Z', positions: [{ code: 'sh600519', name: '样本股票', amount: 10, unitPrice: 100 }] };
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', { writable: true, value: (query: string) => ({ matches: false, media: query, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
  const style = window.getComputedStyle; window.getComputedStyle = element => style(element);
});
beforeEach(() => jest.clearAllMocks());
test('searching a stock fills both code and name and saves the selected stock', async () => {
  (fetch as jest.Mock).mockResolvedValue({ data: { data: { stock: [['sh', '600519', '贵州茅台', 'gzmt']] } } });
  render(<PortfolioPlans />);
  fireEvent.click(screen.getByRole('button', { name: '新增研究方案' }));
  fireEvent.change(screen.getByLabelText('研究方案名称'), { target: { value: '搜索添加方案' } });
  fireEvent.change(screen.getByRole('combobox', { name: '方案股票代码1' }), { target: { value: '茅台' } });
  fireEvent.click(await screen.findByText('贵州茅台 sh600519'));
  expect(screen.getByLabelText('方案股票名称1')).toHaveValue('贵州茅台');
  fireEvent.click(screen.getByRole('button', { name: '保存研究方案' }));
  expect(postMessage).toHaveBeenCalledWith('saveResearchPlan', expect.objectContaining({ positions: [{ code: 'sh600519', name: '贵州茅台', amount: 1, unitPrice: 1 }] }));
});
test('loads independent plans and starts inspection with the selected identity', () => {
  render(<PortfolioPlans />); expect(postMessage).toHaveBeenCalledWith('getResearchPlans');
  emit('researchPlans', { plans: [plan] });
  expect(screen.getByText(/1 只模拟持仓/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '巡检选定方案' }));
  expect(postMessage).toHaveBeenCalledWith('startPortfolioResearch', { planId: plan.id });
  expect(postMessage).not.toHaveBeenCalledWith('portfolioAction', expect.anything());
});

test('removing a preceding row cancels only its search and preserves the following row search', async () => {
  (fetch as jest.Mock).mockImplementation(() => new Promise(() => {}));
  render(<PortfolioPlans />);
  fireEvent.click(screen.getByRole('button', { name: '新增研究方案' }));
  fireEvent.click(screen.getByRole('button', { name: '增加股票' }));
  fireEvent.change(screen.getByRole('combobox', { name: '方案股票代码1' }), { target: { value: '前一行' } });
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  fireEvent.change(screen.getByRole('combobox', { name: '方案股票代码2' }), { target: { value: '后一行' } });
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  const first = (fetch as jest.Mock).mock.calls[0][0].signal, second = (fetch as jest.Mock).mock.calls[1][0].signal;
  fireEvent.click(screen.getAllByRole('button', { name: '移除股票' })[0]);
  expect(first.aborted).toBe(true); expect(second.aborted).toBe(false);
  expect(screen.getAllByRole('button', { name: '移除股票' })).toHaveLength(1);
});
test('edits use the expected revision and failed saves preserve the user draft', () => {
  render(<PortfolioPlans />); emit('researchPlans', { plans: [plan] });
  fireEvent.click(screen.getByRole('button', { name: '编辑方案' }));
  fireEvent.change(screen.getByLabelText('研究方案名称'), { target: { value: '改名后的方案' } });
  fireEvent.change(screen.getByLabelText('方案数量1'), { target: { value: '20' } });
  fireEvent.click(screen.getByRole('button', { name: '保存研究方案' }));
  expect(postMessage).toHaveBeenCalledWith('saveResearchPlan', expect.objectContaining({ id: plan.id, revision: 1, name: '改名后的方案', positions: [expect.objectContaining({ amount: 20 })] }));
  emit('researchPlanResult', { success: false, error: '方案已变化，请重新选择' });
  expect(screen.getByLabelText('研究方案名称')).toHaveValue('改名后的方案');
  expect(screen.getAllByText('方案已变化，请重新选择').length).toBeGreaterThan(0);
});
test('copying the ledger creates a new editable research plan without mutating the ledger', () => {
  render(<PortfolioPlans />); fireEvent.click(screen.getByRole('button', { name: '从账本复制' }));
  expect(postMessage).toHaveBeenCalledWith('getResearchPlanSeed', undefined);
  emit('researchPlanSeed', plan.positions);
  fireEvent.change(screen.getByLabelText('方案成本1'), { target: { value: '80' } });
  fireEvent.click(screen.getByRole('button', { name: '保存研究方案' }));
  expect(postMessage).toHaveBeenCalledWith('saveResearchPlan', { name: '账本研究副本', positions: [{ code: 'sh600519', name: '样本股票', amount: 10, unitPrice: 80 }] });
  expect(plan.positions[0].unitPrice).toBe(100);
  expect(postMessage).not.toHaveBeenCalledWith('portfolioAction', expect.anything());
});

test('compares selected plans without AI and hides results when either saved version changes', async () => {
  render(<PortfolioPlans />); const other = { ...plan, id: 'b'.repeat(24), name: '另一方案' };
  emit('researchPlans', { plans: [plan, other] });
  await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: '选择对比方案' })); });
  await act(async () => { fireEvent.click(screen.getByText('另一方案 · 第1版')); });
  fireEvent.click(screen.getByRole('button', { name: '比较两份方案（无需 AI）' }));
  expect(postMessage).toHaveBeenCalledWith('compareResearchPlans', { baselineId: plan.id, targetId: other.id });
  emit('researchPlanComparison', { capturedAt: plan.updatedAt, baseline: plan, target: other, currencies: [{ currency: 'CNY', baselineValue: 1000, targetValue: 2000, valueChange: 1000, baselineLargest: 100, targetLargest: 100, baselineMissing: [], targetMissing: [] }], rows: [], notes: ['本次不调用 AI，也不是交易指令。'] });
  expect(screen.getByRole('dialog', { name: '研究方案对比' })).toBeInTheDocument();
  expect(screen.getByText('本次不调用 AI，也不是交易指令。')).toBeInTheDocument();
  emit('researchPlans', { plans: [plan, { ...other, revision: 2 }] });
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '研究方案对比' })).not.toBeInTheDocument());
});
