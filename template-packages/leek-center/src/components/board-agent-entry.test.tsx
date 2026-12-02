import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import BoardAgentEntry from './board-agent-entry';
import { postMessage } from '@/utils/common';
jest.mock('@/utils/common', () => ({ postMessage: jest.fn() }));
beforeEach(() => jest.clearAllMocks());
test('freezes a normalized board and accepts only its correlated acknowledgement', () => {
  const view = render(<BoardAgentEntry code="bk0475" />);
  fireEvent.click(screen.getByRole('button'));
  const [command, request] = (postMessage as jest.Mock).mock.calls[0];
  expect(command).toBe('prepareBoardAgent'); expect(request.code).toBe('BK0475');
  view.rerender(<BoardAgentEntry code="BK0420" />);
  const emit = (requestId: string) => act(() => { window.dispatchEvent(new MessageEvent('message', { data: { command: 'boardAgentPrepared', data: { requestId, success: false, error: '入口失败' } } })); });
  emit('old'); expect(screen.queryByRole('alert')).toBeNull();
  emit(request.requestId); expect(screen.getByRole('alert')).toHaveTextContent('入口失败');
  fireEvent.click(screen.getByRole('button'));
  expect((postMessage as jest.Mock).mock.calls[1][1].code).toBe('BK0420');
  expect((postMessage as jest.Mock).mock.calls.every(([name]) => name === 'prepareBoardAgent')).toBe(true);
});
test('hides board research for non-board identities', () => {
  render(<BoardAgentEntry code="sh600519" />); expect(screen.queryByRole('button')).toBeNull(); expect(postMessage).not.toHaveBeenCalled();
});
test('freezes the stock and board pair without submitting a model request', () => {
  const view = render(<BoardAgentEntry code="bk0475" stockCode="SH600519" />);
  fireEvent.click(screen.getByRole('button', { name: '研究板块联动' }));
  expect(postMessage).toHaveBeenCalledWith('prepareBoardAgent', expect.objectContaining({ code: 'BK0475', stockCode: 'sh600519' }));
  view.rerender(<BoardAgentEntry code="BK0420" stockCode="sz000001" />);
  expect(postMessage).toHaveBeenCalledTimes(1);
  view.rerender(<BoardAgentEntry code="BK0420" stockCode="BTCUSDT" />);
  expect(screen.queryByRole('button')).toBeNull();
});
