import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Collapse, Empty, Input, Popconfirm, Select, Space, Tag, Typography } from 'antd';
import type { AgentState } from '../../../../src/shared/agent';
import { postMessage } from '@/utils/common';
import styles from './agent.module.less';
import AgentSkills from '@/components/agent-skills';
import AgentEvidenceNotice from '@/components/agent-evidence-notice';
import AgentAnswer from '@/components/agent-answer';
import AgentContextNotice from '@/components/agent-context-notice';
import { AgentInputDraft, agentDrafts, UNASSIGNED_AGENT_DRAFT } from '@/utils/agentDrafts';

type AgentView = { state: AgentState; key: string; draft: AgentInputDraft; ready: boolean; error: string; selection?: { from: string; target?: string } };
const selectedModel = (state: AgentState, draft: AgentInputDraft) => draft.model
  ? state.models.some(item => item.id === draft.model) ? draft.model : '' : state.models[0]?.id || '';

export default function LeekAgent() {
  const [view, setView] = useState<AgentView>(() => ({ state: { sessions: [], skills: [], models: [] }, key: UNASSIGNED_AGENT_DRAFT, draft: agentDrafts.read(UNASSIGNED_AGENT_DRAFT), ready: false, error: '' }));
  const viewRef = useRef(view);
  const commit = useCallback((next: AgentView) => { viewRef.current = next; setView(next); }, []);
  const setError = useCallback((error: string) => commit({ ...viewRef.current, error }), [commit]);
  const updateText = useCallback((text: string) => {
    const current = viewRef.current;
    agentDrafts.update(current.key, { text, model: current.draft.model || selectedModel(current.state, current.draft) });
  }, []);
  const { state, draft, error } = view; const { text, incoming } = draft; const model = selectedModel(state, draft);
  const sending = agentDrafts.isSending(view.key), switching = !!view.selection;
  const setModel = (model: string) => agentDrafts.update(viewRef.current.key, { model });
  const setIncoming = (incoming?: string) => agentDrafts.update(viewRef.current.key, { incoming });
  const end = useRef<HTMLDivElement>(null); const follow = useRef(true);
  const selected = state.selected; const messages = selected?.messages || [];
  const current = messages[messages.length - 1]; const running = current?.status === 'running';
  useEffect(() => {
    const stopDrafts = agentDrafts.subscribe(() => { const current = viewRef.current; commit({ ...current, draft: agentDrafts.read(current.key) }); });
    const receive = (event: MessageEvent) => {
      agentDrafts.receive(event.data);
      if (event.data?.command === 'agentState') {
        const nextState: AgentState = event.data.data, key = nextState.selected?.id || UNASSIGNED_AGENT_DRAFT;
        const current = viewRef.current, pending = current.selection;
        const resolved = pending && (pending.target ? pending.target === key : pending.from !== key);
        commit({ ...current, state: nextState, key, draft: agentDrafts.read(key), ready: true, selection: resolved ? undefined : pending });
      }
      if (event.data?.command === 'agentError') commit({ ...viewRef.current, error: event.data.data, selection: undefined });
    };
    window.addEventListener('message', receive); postMessage('getAgent'); postMessage('agentModels');
    return () => { window.removeEventListener('message', receive); stopDrafts(); };
  }, [commit]);
  useEffect(() => { if (follow.current) end.current?.scrollIntoView?.({ block: 'nearest' }); }, [current?.text, current?.stage, selected?.id]);
  const chooseSession = (target?: string) => {
    const current = viewRef.current; if (!current.ready || current.selection || agentDrafts.isSending(current.key)) return;
    commit({ ...current, error: '', selection: { from: current.key, target } }); follow.current = true;
    if (target) postMessage('agentSelect', { id: target }); else postMessage('agentNew');
  };
  const send = () => {
    const current = viewRef.current, draft = agentDrafts.read(current.key), model = selectedModel(current.state, draft);
    const messages = current.state.selected?.messages || [];
    if (!current.ready || current.selection || agentDrafts.isSending(current.key) || !draft.text.trim() || !model || messages[messages.length - 1]?.status === 'running') return;
    setError(''); follow.current = true;
    try { const requestId = agentDrafts.beginSend(current.key, model); postMessage('agentSend', { text: draft.text.trim(), model, sessionId: current.state.selected?.id || null, requestId }); }
    catch { agentDrafts.receive({ command: 'agentError' }); setError('发送确认未完成，请先查看当前会话是否已开始，再决定是否重试。'); }
  };
  return <div className={styles.agent} style={{ maxWidth: 1100, margin: '0 auto', padding: 12, minWidth: 0 }}>
    <Space wrap style={{ marginBottom: 12 }}><Typography.Title level={4} style={{ margin: 0 }}>LeekAgent</Typography.Title>
      <Button disabled={!view.ready || switching || sending} onClick={() => chooseSession()}>新会话</Button>
      <Select aria-label="会话" placeholder="选择历史会话" style={{ width: 200 }} value={selected?.id} loading={switching} disabled={!view.ready || switching || sending} onChange={id => chooseSession(id)} options={state.sessions.map(s => ({ value: s.id, label: s.title }))} />
      <Button disabled={!selected || switching} onClick={() => postMessage('agentExport')}>导出</Button>
      <Popconfirm title="删除当前会话？正在生成的回答也会停止。" onConfirm={() => { agentDrafts.remove(viewRef.current.key); postMessage('agentDelete'); }}><Button disabled={!selected || switching}>删除</Button></Popconfirm>
    </Space>
    <Space wrap style={{ marginBottom: 12 }}>
      <Select aria-label="模型来源" style={{ width: 260, maxWidth: '100%' }} placeholder="选择模型" value={model || undefined} onChange={setModel} disabled={running || sending || switching || !view.ready} options={state.models.map(m => ({ value: m.id, label: m.name }))} />
      <Button onClick={() => postMessage('agentModels')}>刷新模型</Button><Button onClick={() => postMessage('agentConfig')}>API 配置</Button><AgentSkills state={state} onUse={slash => updateText('/' + slash + ' ')} />
    </Space>
    <Typography.Paragraph type="secondary">发送时，问题和所需行情、资讯或持仓资料将提交给所选模型。工具只读；保留最近 10 个会话，每个会话最近 10 轮。模型上下文最多使用最近 6 轮完整回答。</Typography.Paragraph>
    {!model && <Alert type={draft.model ? 'warning' : 'info'} showIcon message={draft.model ? '草稿所选模型暂不可用，请刷新模型或重新选择后发送。' : '未发现模型。请刷新 IDE 模型列表，或填写 API 配置后再刷新。'} style={{ marginBottom: 12 }} />}
    {(error || state.error) && <Alert closable onClose={() => setError('')} showIcon type="warning" message={error || state.error} style={{ marginBottom: 12 }} />}
    {incoming && <Alert type="info" showIcon style={{ marginBottom: 12 }} message="收到新的研究问题，当前未发送输入已保留。" description={<>
      <pre style={{ whiteSpace: 'pre-wrap' }}>{incoming}</pre><Space>
        <Button size="small" onClick={() => { updateText(incoming); setIncoming(undefined); }}>载入新问题</Button>
        <Button size="small" onClick={() => setIncoming(undefined)}>保留当前输入</Button>
      </Space></>} />}
    <Space wrap style={{ marginBottom: 12 }}>{state.skills.map(skill => <Button key={skill.slash} size="small" title={`${skill.description} · ${skill.source}`} onClick={() => updateText('/' + skill.slash + ' ')}>/{skill.slash} · {skill.name}</Button>)}</Space>
    <div role="log" aria-label="LeekAgent 对话" aria-live="polite" onScroll={event => { const node = event.currentTarget; follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 80; }} style={{ maxHeight: '55vh', minHeight: 180, overflowY: 'auto', overflowWrap: 'anywhere' }}>
      {!messages.length && <Empty description="直接提问，或选择 Skill。个股解读示例：/explain sh600519" />}
      {messages.map((item, index) => <Card key={item.id} size="small" style={{ marginBottom: 12 }} title={<Space wrap>{item.role === 'user' ? '你' : 'LeekAgent'}{item.model && <Tag>{item.model}</Tag>}{item.stage && <Typography.Text type="secondary">{item.stage}</Typography.Text>}</Space>}>
        <AgentContextNotice context={item.contextWindow} />
        <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', marginBottom: 0 }}>{item.text ? item.role === 'assistant' ? <AgentAnswer key={`${selected?.id}:${item.id}`} message={item} previous={messages.slice(Math.max(0, index - 12), index)} /> : item.text : (item.status === 'running' ? '正在准备…' : '未生成内容')}</Typography.Paragraph>
        {item.error && <Alert showIcon type="warning" message={item.error} style={{ marginTop: 8 }} />}
        {!!item.traces?.length && <Collapse style={{ marginTop: 8 }}><Collapse.Panel header={`数据工具与原始证据（${item.traces.length}）`} key="evidence">{item.traces.map(trace => <div key={trace.id} style={{ marginBottom: 12 }}>
          <Space wrap><Tag color={trace.error ? 'orange' : 'blue'}>{trace.id}</Tag><strong>{trace.tool}</strong><small>{new Date(trace.at).toLocaleString()}</small></Space>
          <AgentEvidenceNotice content={trace.content} />
          <pre style={{ maxHeight: 200, overflow: 'auto', whiteSpace: 'pre-wrap', marginTop: 6 }}>{trace.content}</pre>
        </div>)}</Collapse.Panel></Collapse>}
      </Card>)}<div ref={end} />
    </div>
    <Input.TextArea aria-label="向 LeekAgent 提问" value={text} disabled={!view.ready || switching} maxLength={8000} autoSize={{ minRows: 3, maxRows: 8 }} placeholder="输入问题，Enter 发送，Shift+Enter 换行" onChange={e => updateText(e.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !(event.nativeEvent as any).isComposing) { event.preventDefault(); send(); } }} />
    <Space wrap style={{ marginTop: 8 }}><Button type="primary" disabled={!view.ready || switching || sending || !text.trim() || !model || running} onClick={send}>发送</Button>
      <Button danger disabled={!running} onClick={() => postMessage('agentStop')}>停止生成</Button>
      <Typography.Text type="secondary">{running ? `${current?.stage || '正在生成'} · ${current?.model || '准备模型'}` : '切换页面后任务继续，可返回查看或手动停止。'}</Typography.Text>
    </Space>
  </div>;
}
