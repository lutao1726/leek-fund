import React, { useState } from 'react';
import { Alert, Button, Modal, Space, Tag, Typography } from 'antd';
import type { AgentMessage, AgentTrace } from '../../../../src/shared/agent';
import AgentEvidenceNotice from './agent-evidence-notice';

type Reference = { trace: AgentTrace; historical: boolean };
const timestamp = (value: string) => Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '未提供有效时间';

function sourceLinks(content: string) {
  const links: { url: string; title: string }[] = [];
  try {
    const data = content.length <= 16000 ? JSON.parse(content) : undefined;
    const candidates = [data, data?.source, ...(Array.isArray(data?.items) ? data.items : []), ...(Array.isArray(data?.results) ? data.results : [])];
    for (const item of candidates) {
      if (!item || typeof item.url !== 'string' || item.url.length > 2048) continue;
      try {
        const url = new URL(item.url);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || links.some(link => link.url === url.href)) continue;
        links.push({ url: url.href, title: typeof item.title === 'string' ? item.title.slice(0, 200) : '原来源网页' });
      } catch { continue; }
      if (links.length === 10) break;
    }
  } catch { /* Historical snapshots may contain plain text rather than structured JSON. */ }
  return links;
}

function EvidenceSnapshot({ reference }: { reference: Reference }) {
  const [expanded, setExpanded] = useState(false); const { trace, historical } = reference;
  const links = sourceLinks(trace.content);
  return <>
    <Space wrap><Tag>{trace.id}</Tag><Tag>{trace.tool}</Tag><Tag color={historical ? 'orange' : 'blue'}>{historical ? '历史快照' : '当前回复证据'}</Tag></Space>
    <Typography.Paragraph style={{ marginTop: 12 }}>记录时间（北京时间）：{timestamp(trace.at)}<br />查询参数：{JSON.stringify(trace.input || {})}</Typography.Paragraph>
    {historical && <Alert showIcon type="info" message="这是此前已完成回复保存的历史快照，不能视为本轮最新行情。" description="本轮模型上下文可能只包含其中部分内容，打开完整快照不表示模型读取过全部内容。" />}
    {trace.error && <Alert showIcon type="warning" message="这次工具调用失败，引用编号不构成可用事实证据。" />}
    <AgentEvidenceNotice content={trace.content} />
    {links.length > 0 && <div style={{ marginTop: 12 }}><Typography.Text type="secondary">快照中的来源链接（最多10项，网页内容可能已更新）：</Typography.Text>
      <ul>{links.map(link => <li key={link.url}><a href={link.url} target="_blank" rel="noopener noreferrer">{link.title}</a></li>)}</ul></div>}
    <Typography.Paragraph type="secondary" style={{ marginTop: 12 }}>下方是保存的工具结果，来源时间与覆盖范围以其中字段为准。存在引用不代表结论已经核实。</Typography.Paragraph>
    <pre aria-label="证据原始快照" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 400, overflow: 'auto' }}>{expanded ? trace.content : trace.content.slice(0, 6000)}</pre>
    {trace.content.length > 6000 && <Button size="small" onClick={() => setExpanded(value => !value)}>{expanded ? '收起快照' : `展开完整快照（${trace.content.length} 字符）`}</Button>}
  </>;
}

export default function AgentAnswer({ message, previous = [] }: { message: AgentMessage; previous?: AgentMessage[] }) {
  const [citation, setCitation] = useState<string>();
  const references = new Map<string, Reference[]>();
  const add = (trace: AgentTrace, historical: boolean) => references.set(trace.id, [...(references.get(trace.id) || []), { trace, historical }]);
  (message.traces || []).forEach(trace => add(trace, false));
  const usedReplyIds = message.contextWindow ? new Set(Array.isArray(message.contextWindow.usedReplyIds) ? message.contextWindow.usedReplyIds : []) : undefined;
  previous.slice(-12).filter(item => item.role === 'assistant' && item.status === 'completed' && (!usedReplyIds || usedReplyIds.has(item.id)))
    .forEach(item => (item.traces || []).forEach(trace => add(trace, true)));
  const fragments: React.ReactNode[] = [];
  const pattern = /\[(E[A-Za-z0-9_-]{1,64}(?:\s*[,，、;；]\s*E[A-Za-z0-9_-]{1,64})*)\]/g;
  let last = 0, match: RegExpExecArray | null;
  while ((match = pattern.exec(message.text))) {
    fragments.push(message.text.slice(last, match.index));
    const tokens = match[1].split(/(\s*[,，、;；]\s*)/);
    fragments.push(<React.Fragment key={match.index}>[{tokens.map((token, index) => {
      if (index % 2) return token;
      const candidates = references.get(token) || [];
      return <button key={index} type="button" aria-label={`查看证据 ${token}`} onClick={() => setCitation(token)}
        title={candidates.length !== 1 ? '引用未能唯一匹配，请核对证据' : candidates[0].historical ? '查看历史证据快照' : '查看当前回复证据'}
        style={{ color: candidates.length === 1 ? 'var(--vscode-textLink-foreground, #1890ff)' : 'var(--vscode-editorWarning-foreground, #d48806)', background: 'transparent', border: 0, padding: '0 1px', cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>{token}</button>;
    })}]</React.Fragment>);
    last = pattern.lastIndex;
  }
  fragments.push(message.text.slice(last));
  const candidates = citation ? references.get(citation) || [] : [];
  return <>
    {fragments}
    <Modal title={`证据 [${citation || ''}]`} visible={citation !== undefined} onCancel={() => setCitation(undefined)} footer={null} width={860} destroyOnClose bodyStyle={{ maxHeight: '75vh', overflow: 'auto' }}>
      {candidates.length === 1 ? <EvidenceSnapshot key={citation} reference={candidates[0]} /> : <Alert showIcon type="warning"
        message={candidates.length > 1 ? '存在重复证据编号，无法唯一定位此引用。' : '没有保存与该编号匹配的证据。'}
        description="仅核对当前回复及允许历史范围内的保存内容，不使用其他会话或后续回复的同名编号补齐。" />}
    </Modal>
  </>;
}
