import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import AgentAnswer from './agent-answer';
import type { AgentMessage, AgentTrace } from '../../../../src/shared/agent';
const trace = (id = 'E1', content = '{"price":100}'): AgentTrace => ({ id, tool: 'quote', input: { code: 'sh600519' }, at: '2026-12-01T06:00:00Z', content });
const reply = (text: string, traces: AgentTrace[] = [], extra: Partial<AgentMessage> = {}): AgentMessage => ({ id: 'answer', role: 'assistant', at: '2026-12-01T06:01:00Z', status: 'completed', text, traces, ...extra });
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', { writable: true, value: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
  const style = window.getComputedStyle; window.getComputedStyle = element => style(element);
});
const open = (id = 'E1') => { fireEvent.click(screen.getByRole('button', { name: '查看证据 ' + id })); return within(screen.getByRole('dialog')); };
test('opens the exact saved trace with parameters, time and partial-data coverage', () => {
  const source = trace('E1', JSON.stringify({ source: '快讯', fetchedAt: '2026-12-01T05:00:00Z', evidenceBudget: { limited: true, counts: [{ path: 'items', available: 30, returned: 2 }] } }));
  render(<AgentAnswer message={reply('依据 [E1] 观察，结论尚待核验。', [source])} />);
  const dialog = open(); expect(dialog.getByText('当前回复证据')).toBeInTheDocument();
  expect(dialog.getByText(/记录时间（北京时间）/)).toHaveTextContent('sh600519');
  expect(dialog.getByLabelText('证据原始快照')).toHaveTextContent(source.content);
  expect(dialog.getByText('记录：展示 2 / 裁剪前 30 条')).toBeInTheDocument();
});
test('resolves grouped citations independently and marks earlier completed evidence as historical', () => {
  render(<AgentAnswer message={reply('核对 [E1， E2]。', [trace('E2')])} previous={[reply('旧结论 [E1]', [trace('E1', '{"price":80}')])]} />);
  const dialog = open('E1'); expect(dialog.getByText('历史快照')).toBeInTheDocument();
  expect(dialog.getByLabelText('证据原始快照')).toHaveTextContent('{"price":80}');
  expect(dialog.getByText(/不能视为本轮最新行情/)).toBeInTheDocument();
  fireEvent.click(dialog.getByRole('button', { name: 'Close' }));
  expect(open('E2').getByText('当前回复证据')).toBeInTheDocument();
});
test('missing and duplicate identifiers never select an arbitrary trace', () => {
  const view = render(<AgentAnswer message={reply('[Emissing] [E1]', [trace('E1'), trace('E1', '{"price":200}')])} />);
  expect(open('Emissing').getByText('没有保存与该编号匹配的证据。')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(open().getByText('存在重复证据编号，无法唯一定位此引用。')).toBeInTheDocument();
  expect(screen.queryByLabelText('证据原始快照')).toBeNull(); view.unmount();
});
test('failed previous replies, user text and evidence outside the six preceding rounds are not borrowed', () => {
  const excluded = [reply('旧', [trace('Eold')]), ...Array.from({ length: 12 }, (_, i) => reply(String(i), [trace('E' + i)], { id: String(i), role: i === 11 ? 'user' : 'assistant', status: i === 10 ? 'failed' : 'completed' }))];
  const view = render(<AgentAnswer message={reply('[Eold] [E10] [E11]')} previous={excluded} />);
  for (const id of ['Eold', 'E10', 'E11']) {
    expect(open(id).getByText('没有保存与该编号匹配的证据。')).toBeInTheDocument(); fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  }
  view.unmount();
});
test('errors and unavailability remain visible when an answer cites their identifiers', () => {
  render(<AgentAnswer message={reply('[E1]', [{ ...trace('E1', '{"unavailable":true,"reason":"资料预算不足"}'), error: true }])} />);
  const dialog = open(); expect(dialog.getByText(/引用编号不构成可用事实证据/)).toBeInTheDocument();
  expect(dialog.getByText('本项证据不可用')).toBeInTheDocument(); expect(dialog.getByText('资料预算不足')).toBeInTheDocument();
});
test('recorded model context excludes omitted replies but keeps evidence seen in an earlier tool round', () => {
  const contextWindow = { availableTurns: 2, includedReplyIds: ['a1'], usedReplyIds: ['a1'], omittedTurns: 1 };
  const previous = [reply('旧0', [trace('E0')], { id: 'a0' }), reply('旧1', [trace('E1')], { id: 'a1' })];
  const message = reply('[E0] [E1]', [], { contextWindow });
  const view = render(<AgentAnswer message={message} previous={previous} />);
  expect(open('E0').getByText('没有保存与该编号匹配的证据。')).toBeInTheDocument(); fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(open('E1').getByText('历史快照')).toBeInTheDocument(); fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  view.rerender(<AgentAnswer message={{ ...message, contextWindow: { ...contextWindow, usedReplyIds: ['a0', 'a1'] } }} previous={previous} />);
  expect(open('E0').getByText('历史快照')).toBeInTheDocument();
});
test('untrusted text remains plain text and only valid source links become external links', () => {
  const content = JSON.stringify({ url: 'broken-url', items: [{ url: 'javascript:alert(1)', title: '坏链接' }, { url: 'https://example.invalid/news', title: '<script>来源标题</script>' }, { url: 'https://example.invalid/news', title: '重复' }, { url: 'https://user:password@example.invalid/secret', title: '凭据地址' }] });
  const view = render(<AgentAnswer message={reply('<script>回答文本</script> [E1]', [trace('E1', content)])} />);
  expect(screen.getByText('<script>回答文本</script>', { exact: false })).toBeInTheDocument();
  const dialog = open(); expect(dialog.getAllByRole('link')).toHaveLength(1);
  expect(dialog.getByRole('link')).toHaveAttribute('href', 'https://example.invalid/news');
  expect(dialog.getByRole('link')).toHaveTextContent('<script>来源标题</script>'); expect(document.querySelector('script')).toBeNull();
});
test('long snapshots can be expanded without changing the stored evidence', () => {
  const content = '保存内容'.repeat(2000) + '尾部标记';
  render(<AgentAnswer message={reply('[E1]', [trace('E1', content)])} />); const dialog = open();
  expect(dialog.getByLabelText('证据原始快照')).not.toHaveTextContent('尾部标记');
  fireEvent.click(dialog.getByRole('button', { name: /展开完整快照/ })); expect(dialog.getByLabelText('证据原始快照')).toHaveTextContent('尾部标记');
});
