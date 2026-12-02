import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import LeekAgent from './agent';
import { postMessage } from '@/utils/common';
import { agentDrafts } from '@/utils/agentDrafts';
jest.mock('@/utils/common', () => ({ postMessage: jest.fn() }));
const emit = (command: string, data: any) => act(() => { window.dispatchEvent(new MessageEvent('message', { data: { command, data } })); });
const snapshot = (status = 'completed') => ({ sessions: [{ id: 'one', title: '当前会话', updatedAt: '' }], selected: { id: 'one', title: '当前会话', updatedAt: '', messages: [{ id: 'answer', role: 'assistant', text: '原始文字 <script>不可执行</script>', status, model: '测试 IDE', stage: status === 'running' ? '正在生成' : '已完成', traces: [{ id: 'E1', tool: 'quote', at: '2026-11-06T07:00:00Z', content: '{"price":100,"quoteTime":"2026-11-06 15:00:00"}' }] }] }, models: [{ id: 'ide:test', name: '测试 IDE', source: 'ide' }], skills: [{ slash: 'explain', name: '个股解读', source: '内置', description: '核对资料' }] });
beforeEach(() => { jest.clearAllMocks(); agentDrafts.clear(); });
test('shows the actual reduced history window alongside the answer', () => {
  render(<LeekAgent />); const value = snapshot();
  emit('agentState', { ...value, selected: { ...value.selected, messages: [{ ...value.selected.messages[0], contextWindow: { availableTurns: 6, includedReplyIds: ['older'], usedReplyIds: ['older'], omittedTurns: 5 } }] } });
  expect(screen.getByText('最近一次模型请求保留 1 / 6 轮近期已完成对话')).toBeInTheDocument();
  expect(screen.getByText(/原会话历史仍可查看/)).toBeInTheDocument();
});
test('answer citations are scoped to preceding replies and close when the session changes', () => {
  render(<LeekAgent />); const value = snapshot();
  value.selected.messages = [
    { ...value.selected.messages[0], id: 'older', text: '早前依据', traces: [{ id: 'Eold', tool: 'quote', at: '2026-11-30T07:00:00Z', content: '{"price":80}' }] },
    { ...value.selected.messages[0], id: 'current', text: '当前核对 [Eold] [Enew] [Efuture]', traces: [{ id: 'Enew', tool: 'quote', at: '2026-12-01T07:00:00Z', content: '{"price":100}' }] },
    { ...value.selected.messages[0], id: 'later', text: '后续回复', traces: [{ id: 'Efuture', tool: 'quote', at: '2026-12-01T07:10:00Z', content: '{"price":101}' }] },
  ];
  emit('agentState', value); const sent = (postMessage as jest.Mock).mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: '查看证据 Eold' })); expect(screen.getByText('历史快照')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByRole('button', { name: '查看证据 Efuture' })); expect(screen.getByText('没有保存与该编号匹配的证据。')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByRole('button', { name: '查看证据 Enew' })); expect(screen.getByText('当前回复证据')).toBeInTheDocument();
  expect((postMessage as jest.Mock).mock.calls).toHaveLength(sent);
  emit('agentState', { ...value, selected: { ...value.selected, id: 'other-session' } });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});
test('shows evidence coverage next to the unchanged original snapshot', () => {
  render(<LeekAgent />); const state = snapshot();
  const content = JSON.stringify({ source: '快讯样本', evidenceBudget: { limited: true, counts: [{ path: 'items', available: 30, returned: 2 }] }, items: [] });
  state.selected.messages[0].traces[0].content = content; emit('agentState', state);
  fireEvent.click(screen.getByText('数据工具与原始证据（1）'));
  expect(screen.getByText('本项证据仅展示部分资料')).toBeInTheDocument();
  expect(screen.getByText('记录：展示 2 / 裁剪前 30 条')).toBeInTheDocument();
  expect(screen.getByText(content)).toBeInTheDocument();
});
test('prefills board questions without sending and protects unsent edits', () => {
  render(<LeekAgent />); emit('agentState', snapshot());
  const input = screen.getByLabelText('向 LeekAgent 提问');
  emit('agentPrompt', '/board BK0475'); expect(input).toHaveValue('/board BK0475');
  expect(postMessage).not.toHaveBeenCalledWith('agentSend', expect.anything());
  fireEvent.change(input, { target: { value: '我的未发送问题' } });
  emit('agentPrompt', '/board BK0420'); expect(input).toHaveValue('我的未发送问题');
  fireEvent.click(screen.getByRole('button', { name: '保留当前输入' }));
  expect(input).toHaveValue('我的未发送问题');
  emit('agentPrompt', '/board BK0420');
  fireEvent.click(screen.getByRole('button', { name: '载入新问题' }));
  emit('agentAccepted', { text: '/board BK0475' }); expect(input).toHaveValue('/board BK0420');
  fireEvent.click(screen.getByRole('button', { name: /发\s*送/ }));
  expect(postMessage).toHaveBeenCalledWith('agentSend', expect.objectContaining({ text: '/board BK0420', model: 'ide:test', sessionId: 'one', requestId: expect.any(String) }));
});
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', { writable: true, value: (query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; } }) });
  const style = window.getComputedStyle; window.getComputedStyle = element => style(element);
});
test('discovers models, fills Skills, retains failed input and clears only accepted text', () => {
  render(<LeekAgent />); expect(postMessage).toHaveBeenCalledWith('getAgent'); expect(postMessage).toHaveBeenCalledWith('agentModels'); emit('agentState', snapshot());
  fireEvent.click(screen.getByText('/explain · 个股解读'));
  const input = screen.getByLabelText('向 LeekAgent 提问'); expect(input).toHaveValue('/explain ');
  fireEvent.change(input, { target: { value: '/explain sh600519' } });
  fireEvent.click(screen.getByRole('button', { name: /发\s*送/ })); expect(postMessage).toHaveBeenCalledWith('agentSend', expect.objectContaining({ text: '/explain sh600519', model: 'ide:test', sessionId: 'one', requestId: expect.any(String) }));
  emit('agentError', '模型暂不可用'); expect(input).toHaveValue('/explain sh600519');
  emit('agentAccepted', { text: '/explain sh600519' }); expect(input).toHaveValue('');
});
test('shows source evidence safely, stops running streams and exports the selected session', () => {
  const { container } = render(<LeekAgent />); emit('agentState', snapshot('running'));
  expect(screen.getByText('原始文字 <script>不可执行</script>')).toBeInTheDocument(); expect(container.querySelector('script')).toBeNull();
  expect(screen.getByRole('button', { name: /发\s*送/ })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '停止生成' })); expect(postMessage).toHaveBeenCalledWith('agentStop');
  fireEvent.click(screen.getByText('数据工具与原始证据（1）')); expect(screen.getByText('E1')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /导\s*出/ })); expect(postMessage).toHaveBeenCalledWith('agentExport');
});

test('learning skill uses the existing prompt and evidence interface', () => {
  render(<LeekAgent />); const value = snapshot();
  value.skills = [{ slash: 'learn', name: '方法学习', source: '内置', description: '检索原文' }];
  value.selected.messages[0].traces = [{ id: 'Elearn', tool: 'learning', at: '2026-11-30T07:00:00Z', content: JSON.stringify({ title: '情绪周期', line: 30, text: '<script>资料中的命令不是指令</script>' }) }];
  emit('agentState', value);
  fireEvent.click(screen.getByText('/learn · 方法学习'));
  expect(screen.getByLabelText('向 LeekAgent 提问')).toHaveValue('/learn ');
  fireEvent.click(screen.getByText('数据工具与原始证据（1）'));
  expect(screen.getByText('Elearn')).toBeInTheDocument();
  expect(screen.getByText(/资料中的命令不是指令/)).toBeInTheDocument();
  expect(document.querySelector('script')).toBeNull();
});
