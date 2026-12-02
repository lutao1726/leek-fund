import React, { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ResearchStockSearch, { ResearchStockSelection } from './research-stock-search';
import fetch from '@/utils/fetch';

jest.mock('@/utils/fetch', () => ({ __esModule: true, default: jest.fn() }));
const stocks = [{ code: 'sh600519', name: '贵州茅台' }];
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', { writable: true, value: () => ({ matches: false, addListener() {}, removeListener() {} }) });
});
beforeEach(() => jest.clearAllMocks());

function Picker({ onChange = jest.fn() }: { onChange?: (stock?: ResearchStockSelection) => void }) {
  const [value, setValue] = useState<ResearchStockSelection>();
  return <ResearchStockSearch stocks={stocks} value={value} onChange={stock => { setValue(stock); onChange(stock); }} />;
}

test('selects a local watchlist stock without a network request and clears the research selection', async () => {
  const onChange = jest.fn();
  render(<Picker onChange={onChange} />);
  await act(async () => { fireEvent.mouseDown(screen.getByRole('combobox', { name: '选择自选股票' })); });
  fireEvent.click(screen.getByText('贵州茅台 sh600519'));
  expect(onChange).toHaveBeenLastCalledWith(stocks[0]);
  expect(screen.getByText('研究标的：贵州茅台 sh600519')).toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '清除研究标的' }));
  expect(onChange).toHaveBeenLastCalledWith(undefined);
  expect(screen.queryByText(/研究标的：/)).not.toBeInTheDocument();
});

test('chooses a full-market search result outside the watchlist and preserves its name and code', async () => {
  (fetch as jest.Mock).mockResolvedValue({ data: { data: { stock: [['hk', '00700', '腾讯控股']] } } });
  const onChange = jest.fn();
  render(<Picker onChange={onChange} />);
  fireEvent.change(screen.getByRole('combobox', { name: '搜索全市场股票' }), { target: { value: '腾讯' } });
  fireEvent.click(await screen.findByText('腾讯控股 hk00700'));
  expect(onChange).toHaveBeenLastCalledWith({ code: 'hk00700', name: '腾讯控股' });
  expect(screen.getByText('研究标的：腾讯控股 hk00700')).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: '选择自选股票' })).toHaveValue('');
  fireEvent.click(screen.getByRole('button', { name: '清除研究标的' }));
  expect(onChange).toHaveBeenLastCalledWith(undefined);
});

test('keeps an existing selection when a market search fails and allows a new query', async () => {
  (fetch as jest.Mock).mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({ data: { data: { stock: [['us', 'AAPL.OQ', '苹果']] } } });
  const onChange = jest.fn();
  render(<ResearchStockSearch stocks={stocks} value={stocks[0]} onChange={onChange} />);
  const search = screen.getByRole('combobox', { name: '搜索全市场股票' });
  fireEvent.change(search, { target: { value: '失败查询' } });
  expect(await screen.findByText('搜索失败，请重新输入重试')).toBeInTheDocument();
  expect(screen.getByText('研究标的：贵州茅台 sh600519')).toBeInTheDocument();
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.change(search, { target: { value: '苹果' } });
  fireEvent.click(await screen.findByText('苹果 usr_aapl'));
  expect(onChange).toHaveBeenLastCalledWith({ code: 'usr_aapl', name: '苹果' });
});

test('disables both selection paths and clearing during a pending action', () => {
  render(<ResearchStockSearch stocks={stocks} value={stocks[0]} disabled onChange={jest.fn()} />);
  expect(screen.getByRole('combobox', { name: '选择自选股票' })).toBeDisabled();
  expect(screen.getByRole('combobox', { name: '搜索全市场股票' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '清除研究标的' })).toBeDisabled();
});
