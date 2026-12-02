import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import AIChat, { AIChatRef } from './index';
import { postMessage } from '@/utils/common';
jest.mock('@/utils/common', () => ({ postMessage: jest.fn() }));
const emit = (requestId: string, data: unknown) => act(() => {
  window.dispatchEvent(new MessageEvent('message', { data: { command: 'aiResponse', requestId, data } }));
});
const requests = () => (postMessage as jest.Mock).mock.calls.filter(call => call[0] === 'sendAIMessage');
function mount() {
  const ref = React.createRef<AIChatRef>();
  const view = render(<AIChat ref={ref} onConfigClick={() => {}} />);
  return { ...view, analyze: (text: string) => act(() => { ref.current!.analyze(text); }) };
}
beforeAll(() => {
  Element.prototype.scrollIntoView = jest.fn();
  Object.defineProperty(window, 'matchMedia', { writable: true, value: (media: string) => ({
    matches: false, media, onchange: null, addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
  }) });
});
beforeEach(() => { jest.clearAllMocks(); jest.useFakeTimers(); });
afterEach(() => {
  delete (window as any).marked; delete (window as any).DOMPurify;
  jest.useRealTimers();
});

test('rapid analysis triggers send once, and only the matching response completes the request', () => {
  const view = mount();
  view.analyze('首个问题'); view.analyze('重复问题');
  expect(requests()).toHaveLength(1);
  const id = requests()[0][1].requestId;
  expect(typeof id).toBe('string');
  emit('old-request', '过时回复');
  expect(screen.queryByText('过时回复')).not.toBeInTheDocument();
  expect(screen.getByText('AI正在思考...')).toBeInTheDocument();
  emit(id, '当前回复');
  expect(screen.getByText('当前回复')).toBeInTheDocument();
  emit(id, '重复回复');
  expect(screen.queryByText('重复回复')).not.toBeInTheDocument();
  act(() => { window.dispatchEvent(new MessageEvent('message', { data: { command: 'aiResponse', data: '没有请求的回复' } })); });
  expect(screen.queryByText('没有请求的回复')).not.toBeInTheDocument();
});

test('stop, close and route exit cancel the corresponding request; late replies stay hidden', () => {
  const view = mount(); view.analyze('第一次');
  const first = requests()[0][1].requestId;
  fireEvent.click(screen.getByRole('button', { name: '停止生成' }));
  expect(postMessage).toHaveBeenCalledWith('cancelAIMessage', first);
  expect(screen.queryByText('AI正在思考...')).not.toBeInTheDocument();
  view.analyze('第二次');
  const second = requests()[1][1].requestId;
  fireEvent.click(screen.getByRole('button', { name: '关闭聊天' }));
  expect(postMessage).toHaveBeenCalledWith('cancelAIMessage', second);
  view.analyze('第三次');
  const third = requests()[2][1].requestId;
  emit(second, '关闭前的迟到回复');
  expect(screen.queryByText('关闭前的迟到回复')).not.toBeInTheDocument();
  view.unmount();
  expect(postMessage).toHaveBeenCalledWith('cancelAIMessage', third);
});

test('a missing bridge reply eventually clears loading, cancels the request, and permits retry', () => {
  const view = mount(); view.analyze('会超时的问题');
  const id = requests()[0][1].requestId;
  act(() => { jest.advanceTimersByTime(130000); });
  expect(postMessage).toHaveBeenCalledWith('cancelAIMessage', id);
  expect(screen.getByText('AI 请求超时，请稍后重试。')).toBeInTheDocument();
  view.analyze('重试问题');
  expect(requests()).toHaveLength(2);
  emit(id, '超时前的回复');
  expect(screen.queryByText('超时前的回复')).not.toBeInTheDocument();
});

test.each(['missing parser', 'missing sanitizer', 'parser throws', 'sanitizer throws'])(
  'renders model HTML as text when %s', mode => {
    const payload = '<img src=x onerror=alert(1)><strong>不能注入的标记</strong>';
    if (mode !== 'missing parser') (window as any).marked = {
      parse: () => { if (mode === 'parser throws') throw Error('parser'); return payload; },
    };
    if (mode !== 'missing sanitizer') (window as any).DOMPurify = {
      sanitize: () => { if (mode === 'sanitizer throws') throw Error('sanitizer'); return payload; },
    };
    const view = mount(); view.analyze('问题');
    emit(requests()[0][1].requestId, payload);
    const reply = screen.getByText(payload);
    expect(reply.querySelector('img')).toBeNull();
    expect(reply.querySelector('strong')).toBeNull();
  }
);

test('uses sanitized Markdown when both rendering dependencies are ready', () => {
  (window as any).marked = { parse: jest.fn(text => text === '**允许的格式**' ? '<strong>允许的格式</strong><img src=x>' : text) };
  (window as any).DOMPurify = { sanitize: jest.fn(html => html.replace('<img src=x>', '')) };
  const view = mount(); view.analyze('问题');
  emit(requests()[0][1].requestId, '**允许的格式**');
  expect((window as any).DOMPurify.sanitize).toHaveBeenCalled();
  expect(screen.getByText('允许的格式').tagName).toBe('STRONG');
  expect(view.container.querySelector('.message img')).toBeNull();
});
