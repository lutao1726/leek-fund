import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Portfolio from './portfolio';
import { postMessage } from '@/utils/common';

jest.mock('@/utils/common', () => ({ postMessage: jest.fn() }));
jest.mock('@/stores', () => ({ __esModule: true, default: { stock: { stocks: [] } } }));
const emit = (command: string, data: any) => act(() => { window.dispatchEvent(new MessageEvent('message', { data: { command, data } })); });
const row = { code: 'sh600519', name: '测试股票', amount: 10, unitPrice: 100, currency: 'CNY', cost: 1000, marketValue: 1200, price: 120, profit: 200, profitPercent: 20, todayProfit: 100, quoteTime: '2026-11-07 15:00:00' };

test('a held stock opens a research draft with its reference cost without editing the ledger', () => {
  render(<Portfolio />); emit('portfolioSnapshot', { rows: [row], totals: [] });
  (postMessage as jest.Mock).mockClear(); fireEvent.click(screen.getByRole('button', { name: '研究此股' }));
  expect(postMessage).toHaveBeenCalledWith('prepareStockResearch', expect.objectContaining({ code: row.code, name: row.name,
    context: { purpose: 'holding', horizon: 'swing', cost: 100 } }));
  expect(postMessage).not.toHaveBeenCalledWith('portfolioAction', expect.anything());
});

test('a closed stock enters observation without its old holding cost', () => {
  render(<Portfolio />); emit('portfolioSnapshot', { rows: [{ ...row, isSellOut: true }], totals: [] });
  fireEvent.click(screen.getByRole('button', { name: '研究此股' }));
  expect(postMessage).toHaveBeenCalledWith('prepareStockResearch', expect.objectContaining({ context: { purpose: 'observe', horizon: 'swing' } }));
});

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', { writable: true, value: (query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; } }) });
  const computedStyle = window.getComputedStyle;
  window.getComputedStyle = element => computedStyle(element);
});
beforeEach(() => jest.clearAllMocks());

test('loads the ledger and shows per-currency partial valuations', () => {
  render(<Portfolio />);
  expect(postMessage).toHaveBeenCalledWith('getPortfolio');
  emit('portfolioSnapshot', { rows: [row], totals: [{ currency: 'CNY', cost: 1000, marketValue: 1200, profit: 200, todayProfit: 100, missingQuotes: 1 }, { currency: 'USD', cost: 100, marketValue: 110, profit: 10, todayProfit: 5, missingQuotes: 0 }] });
  expect(screen.getByText('测试股票')).toBeInTheDocument();
  expect(screen.getByText('行情不完整')).toBeInTheDocument();
  expect(screen.getByText('USD 资产')).toBeInTheDocument();
});

test('saves through the bridge, retains form on error and closes on success', async () => {
  render(<Portfolio />);
  fireEvent.click(screen.getByText('新增持仓'));
  fireEvent.change(screen.getByLabelText('资产代码'), { target: { value: 'sh600519' } });
  fireEvent.change(screen.getByLabelText('资产名称'), { target: { value: '测试股票' } });
  fireEvent.change(screen.getByLabelText('持仓数量'), { target: { value: '10' } });
  fireEvent.change(screen.getByLabelText('平均成本价（股票原币种 / 交易对计价币）'), { target: { value: '100' } });
  fireEvent.click(screen.getByRole('button', { name: /保\s*存/ }));
  await waitFor(() => expect(postMessage).toHaveBeenCalledWith('portfolioAction', { action: 'save', position: { code: 'sh600519', name: '测试股票', amount: 10, unitPrice: 100, isSellOut: false } }));
  emit('portfolioResult', { success: false, error: '保存失败，请重试' });
  expect(screen.getByLabelText('资产代码')).toHaveValue('sh600519');
  emit('portfolioResult', { success: true });
  await waitFor(() => expect(screen.queryByLabelText('资产代码')).not.toBeInTheDocument());
});

test('closing a position sends its execution price, not a zero quantity', async () => {
  render(<Portfolio />);
  emit('portfolioSnapshot', { rows: [row], totals: [] });
  fireEvent.click(screen.getByRole('button', { name: /清\s*仓/ }));
  fireEvent.change(screen.getByLabelText('清仓成交价'), { target: { value: '125' } });
  fireEvent.click(screen.getByRole('button', { name: /保\s*存/ }));
  await waitFor(() => expect(postMessage).toHaveBeenCalledWith('portfolioAction', { action: 'close', code: 'sh600519', amount: undefined, price: 125 }));
});
