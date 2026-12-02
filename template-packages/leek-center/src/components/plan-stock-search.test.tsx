import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import PlanStockSearch from './plan-stock-search';
import fetch from '@/utils/fetch';
jest.mock('@/utils/fetch', () => ({ __esModule: true, default: jest.fn() }));
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', { writable: true, value: () => ({ matches: false, addListener() {}, removeListener() {} }) });
});
beforeEach(() => jest.clearAllMocks());
test.each([
  ['us', 'AAPL.OQ', '苹果', 'usr_aapl'],
  ['us', 'BRK.B.N', '伯克希尔', 'usr_brk.b'],
  ['us', 'TCEHY.PS', '腾讯ADR', 'usr_tcehy'],
  ['hk', '00700', '腾讯控股', 'hk00700'],
])('normalizes %s %s while preserving the stock identity', async (market, symbol, name, code) => {
  (fetch as jest.Mock).mockResolvedValue({ data: { data: { stock: [[market, symbol, name]] } } });
  const select = jest.fn();
  render(<PlanStockSearch value="" disabled={false} label="搜索标的" onSelect={select} />);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: name } });
  fireEvent.click(await screen.findByText(`${name} ${code}`));
  expect(select).toHaveBeenCalledWith({ name, code });
});

test('changing queries aborts prior searches and ignores late responses', async () => {
  let resolveFirst: (value: any) => void = () => {};
  (fetch as jest.Mock).mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }))
    .mockResolvedValueOnce({ data: { data: { stock: [['sh', '600519', '贵州茅台']] } } });
  render(<PlanStockSearch value="" disabled={false} label="搜索标的" onSelect={jest.fn()} />);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '旧查询' } });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
  const signal = (fetch as jest.Mock).mock.calls[0][0].signal;
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '茅台' } });
  expect(signal.aborted).toBe(true);
  expect(await screen.findByText('贵州茅台 sh600519')).toBeInTheDocument();
  await act(async () => { resolveFirst({ data: { data: { stock: [['sz', '000001', '迟到结果']] } } }); });
  expect(screen.queryByText(/迟到结果/)).not.toBeInTheDocument();
});

test('failed searches are visible and can retry by entering a new query', async () => {
  (fetch as jest.Mock).mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({ data: { data: { stock: [] } } });
  render(<PlanStockSearch value="" disabled={false} label="搜索标的" onSelect={jest.fn()} />);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '错误' } });
  expect(await screen.findByText('搜索失败，请重新输入重试')).toBeInTheDocument();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '未匹配' } });
  expect(await screen.findByText('未找到匹配股票')).toBeInTheDocument();
});

test.each([['sh600519', '600519'], ['hk00700', '00700'], ['usr_aapl', 'aapl']])('searches existing plugin code %s using the provider symbol', async (query, keyword) => {
  (fetch as jest.Mock).mockResolvedValue({ data: { data: { stock: [] } } });
  render(<PlanStockSearch value="" disabled={false} label="搜索标的" onSelect={jest.fn()} />);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: query } });
  await screen.findByText('未找到匹配股票');
  expect(fetch).toHaveBeenCalledWith(expect.objectContaining({ params: { q: keyword } }));
});

test('stocks already present in another row cannot be selected again', async () => {
  (fetch as jest.Mock).mockResolvedValue({ data: { data: { stock: [['sh', '600519', '贵州茅台']] } } });
  const select = jest.fn();
  render(<PlanStockSearch value="" disabled={false} label="搜索标的" excludedCodes={['SH600519']} onSelect={select} />);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '茅台' } });
  fireEvent.click(await screen.findByText('贵州茅台 sh600519（已添加）'));
  expect(select).not.toHaveBeenCalled();
});
