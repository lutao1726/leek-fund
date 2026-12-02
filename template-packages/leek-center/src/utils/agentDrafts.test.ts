import { AgentDrafts, UNASSIGNED_AGENT_DRAFT } from './agentDrafts';
test('session drafts, model choices and incoming questions remain separate in bounded window memory', () => {
  const drafts = new AgentDrafts(); drafts.update('one', { text: '问题A', model: 'ide:a' });
  drafts.receive({ command: 'agentState', data: { selected: { id: 'one' } } }); drafts.receive({ command: 'agentPrompt', data: '新的板块问题' });
  drafts.update('two', { text: '问题B', model: 'ide:b' });
  expect(drafts.read('one')).toEqual(expect.objectContaining({ text: '问题A', model: 'ide:a', incoming: '新的板块问题' }));
  expect(drafts.read('two')).toEqual(expect.objectContaining({ text: '问题B', model: 'ide:b' })); expect(drafts.read('two').incoming).toBeUndefined();
  const copy = drafts.read('one'); copy.text = '外部修改'; expect(drafts.read('one').text).toBe('问题A');
  for (let i = 0; i < 21; i++) drafts.update('extra' + i, { text: String(i) });
  expect(drafts.read('one').text).toBe(''); expect(drafts.read('extra20').text).toBe('20');
});
test('acceptance is correlated to its request and session and is idempotent', () => {
  const drafts = new AgentDrafts(); drafts.update('one', { text: '待发送' }); const requestId = drafts.beginSend('one', 'ide:a');
  expect(() => drafts.beginSend('one', 'ide:a')).toThrow();
  drafts.receive({ command: 'agentAccepted', data: { text: '待发送', sessionId: 'one', requestId: 'wrong' } }); expect(drafts.read('one').text).toBe('待发送');
  drafts.receive({ command: 'agentAccepted', data: { text: '待发送', sessionId: 'two', requestId } }); expect(drafts.read('one').text).toBe('待发送');
  drafts.receive({ command: 'agentAccepted', data: { text: '待发送', sessionId: 'one', requestId } }); expect(drafts.read('one').text).toBe(''); expect(drafts.isSending('one')).toBe(false);
  drafts.update('one', { text: '下一问题' }); drafts.receive({ command: 'agentAccepted', data: { text: '待发送', sessionId: 'one', requestId } }); expect(drafts.read('one').text).toBe('下一问题');
});
test('edits made after send survive late acceptance even when edited back to the original text', () => {
  const drafts = new AgentDrafts(); drafts.update('one', { text: '原问题' }); const requestId = drafts.beginSend('one', 'ide:a');
  drafts.update('one', { text: '新问题' }); drafts.update('one', { text: '原问题' });
  drafts.receive({ command: 'agentAccepted', data: { text: '原问题', sessionId: 'one', requestId } }); expect(drafts.read('one').text).toBe('原问题');
});
test('new-session binding preserves edits and later acknowledgements target the new session', () => {
  const drafts = new AgentDrafts(); drafts.update(UNASSIGNED_AGENT_DRAFT, { text: '第一问', model: 'ide:a' }); const requestId = drafts.beginSend(UNASSIGNED_AGENT_DRAFT, 'ide:a');
  drafts.update(UNASSIGNED_AGENT_DRAFT, { text: '接着问' }); drafts.receive({ command: 'agentState', data: { selected: { id: 'new-session' } } });
  expect(drafts.read('new-session').text).toBe('接着问'); expect(drafts.read(UNASSIGNED_AGENT_DRAFT).text).toBe('');
  drafts.receive({ command: 'agentAccepted', data: { text: '第一问', sessionId: 'new-session', requestId } }); expect(drafts.read('new-session').text).toBe('接着问');
});
test('send failures retain input and a retry does not accept an obsolete request acknowledgement', () => {
  const drafts = new AgentDrafts(); drafts.update('one', { text: '原问题' }); const old = drafts.beginSend('one', 'ide:a');
  drafts.receive({ command: 'agentError', data: '暂不可用' }); expect(drafts.isSending('one')).toBe(false); expect(drafts.read('one').text).toBe('原问题');
  const current = drafts.beginSend('one', 'ide:a'); expect(current).not.toBe(old);
  drafts.receive({ command: 'agentAccepted', data: { text: '原问题', sessionId: 'one', requestId: old } }); expect(drafts.read('one').text).toBe('原问题'); expect(drafts.isSending('one')).toBe(true);
});
test('oversized fields never discard valid question edits and removal clears the pending owner', () => {
  const drafts = new AgentDrafts(); drafts.update('one', { text: '有效问题', model: 'x'.repeat(201) }); expect(drafts.read('one').text).toBe('有效问题'); expect(drafts.read('one').model).toBe('');
  drafts.update('one', { text: 'x'.repeat(8001), incoming: 'x'.repeat(8001) }); expect(drafts.read('one').text).toBe('有效问题'); expect(drafts.read('one').incoming).toBeUndefined();
  drafts.beginSend('one', 'ide:a'); drafts.remove('one'); expect(drafts.isSending('one')).toBe(false); expect(drafts.read('one').text).toBe('');
});
