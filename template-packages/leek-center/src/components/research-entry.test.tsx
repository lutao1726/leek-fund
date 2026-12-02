import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ResearchEntry from './research-entry';
import { postMessage } from '@/utils/common';

jest.mock('@/utils/common', () => ({ postMessage: jest.fn() }));
const emit = (data: any) => act(() => { window.dispatchEvent(new MessageEvent('message', { data: { command: 'researchDraftResult', data } })); });
beforeEach(() => jest.clearAllMocks());

test('opens a draft with frozen stock and context instead of starting an AI job', () => {
  const context = { purpose: 'holding' as const, horizon: 'swing' as const, cost: 100 };
  const view = render(<ResearchEntry code="sh600519" name="测试" context={context} />);
  fireEvent.click(screen.getByRole('button', { name: '研究此股' }));
  const [command, request] = (postMessage as jest.Mock).mock.calls[0];
  expect(command).toBe('prepareStockResearch'); expect(request).toEqual(expect.objectContaining({ code: 'sh600519', name: '测试', context }));
  context.cost = 200; view.rerender(<ResearchEntry code="sh600519" name="测试" context={{ ...context }} />);
  expect(postMessage).toHaveBeenCalledTimes(1); expect(request.context.cost).toBe(100);
  emit({ requestId: 'unrelated', success: true }); expect(screen.getByRole('button')).toHaveClass('ant-btn-loading');
  emit({ requestId: request.requestId, success: true }); expect(screen.getByRole('button')).not.toHaveClass('ant-btn-loading');
  expect(postMessage).not.toHaveBeenCalledWith('startStockResearch', expect.anything());
});

test('displays correlated errors and lets the user retry with a new request', () => {
  render(<ResearchEntry code="hk00700" name="腾讯" />); fireEvent.click(screen.getByRole('button'));
  const request = (postMessage as jest.Mock).mock.calls[0][1]; emit({ requestId: request.requestId, success: false, error: '草稿打开失败' });
  expect(screen.getByRole('alert')).toHaveTextContent('草稿打开失败');
  fireEvent.click(screen.getByRole('button')); const next = (postMessage as jest.Mock).mock.calls[1][1];
  expect(next.requestId).not.toBe(request.requestId); expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('does not offer equity research for unsupported assets and respects disabled state', () => {
  const view = render(<ResearchEntry code="BTCUSDT" name="比特币" />);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  view.rerender(<ResearchEntry code="usr_aapl" name="苹果" disabled />);
  expect(screen.getByRole('button')).toBeDisabled(); expect(postMessage).not.toHaveBeenCalled();
});
