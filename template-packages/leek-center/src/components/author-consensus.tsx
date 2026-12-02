import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Collapse, Popconfirm, Select, Space, Tag, Typography } from 'antd';
import type { ConsensusJob, ConsensusSummary, OpinionPoint } from '../../../../src/shared/authorConsensus';
import type { AuthorArticleSummary } from '../../../../src/shared/authorReview';
import { postMessage } from '@/utils/common';
const labels = { running: '整理中', completed: '已完成', failed: '失败', cancelled: '已取消', interrupted: '已中断' };
function Point({ value }: { value: OpinionPoint }) {
  return <div style={{ marginBottom: 16 }}><Typography.Paragraph>{value.text}</Typography.Paragraph>{value.evidence.map((row, i) => <blockquote key={i}>[{row.id}] {row.quote}</blockquote>)}</div>;
}
export default function AuthorConsensus({ articles }: { articles: AuthorArticleSummary[] }) {
  const [state, setState] = useState<{ jobs: ConsensusSummary[]; error?: string; readOnly?: boolean }>({ jobs: [] });
  const [selected, setSelected] = useState<string>(); const current = useRef<string>(); const starting = useRef(false);
  const [detail, setDetail] = useState<ConsensusJob>(); const [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const { command, data } = event.data || {};
      if (command === 'authorConsensusState') {
        setState(data);
        if (current.current && !data.jobs.some((row: ConsensusSummary) => row.id === current.current)) { current.current = undefined; setSelected(undefined); setDetail(undefined); }
      }
      if (command === 'authorConsensusDetail' && data && (starting.current || current.current === data.id)) { current.current = data.id; setSelected(data.id); setDetail(data); }
      if (command === 'authorConsensusResult') { setBusy(false); starting.current = false; setError(data.success ? '' : data.error); }
    };
    window.addEventListener('message', receive); postMessage('getAuthorConsensus');
    return () => { current.current = undefined; starting.current = false; window.removeEventListener('message', receive); };
  }, []);
  const active = state.jobs.some(row => row.status === 'running');
  const action = (command: string, data: object, start = false) => { setBusy(true); setError(''); starting.current = start; postMessage(command, data); };
  return <Card title="AI 作者观点整理" style={{ marginBottom: 20 }}>
    <Typography.Paragraph type="secondary">显式选择文章后调用已配置模型，最多20篇、65000字符，保留完整输入。整理作者观点与待验证条件，不核实市场事实。报告保留最近20份；取消请求不保证服务商尚未计费。</Typography.Paragraph>
    <Space wrap>
      <Button type="primary" disabled={!articles.length || active || busy || state.readOnly} onClick={() => action('startAuthorConsensus', { ids: articles.map(row => row.id) }, true)}>整理选中文章（调用 AI）</Button>
      <span>选中 {articles.length} 篇</span>
      <Select aria-label="选择作者观点报告" style={{ minWidth: 280 }} placeholder="查看历史观点报告" value={selected} disabled={busy} onChange={id => { current.current = id; setSelected(id); setDetail(undefined); postMessage('selectAuthorConsensus', { id }); }} options={state.jobs.map(row => ({ value: row.id, label: `${new Date(row.createdAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })} · ${row.articleCount}篇 · ${labels[row.status]}` }))} />
    </Space>
    <div style={{ marginTop: 8 }}>{articles.map(row => <Tag key={row.id}>{row.author}：{row.title}</Tag>)}</div>
    {(error || state.error) && <Alert type="error" message={error || state.error} style={{ marginTop: 12 }} />}
    {detail && <>
      <Typography.Paragraph style={{ marginTop: 16 }}><Tag>{labels[detail.status]}</Tag>{detail.model} · {detail.articles.length} 篇冻结文章</Typography.Paragraph>
      <Space wrap style={{ marginBottom: 12 }}>
        {detail.status === 'running' ? <Button disabled={busy} onClick={() => action('cancelAuthorConsensus', { id: detail.id })}>取消整理</Button> : <Button disabled={busy || active || state.readOnly} onClick={() => action('retryAuthorConsensus', { id: detail.id }, true)}>按原文章重新整理（调用 AI）</Button>}
        <Button onClick={() => postMessage('exportAuthorConsensus', { id: detail.id })}>导出观点复盘</Button>
        <Popconfirm title="删除这份观点报告及冻结文章？" onConfirm={() => action('deleteAuthorConsensus', { id: detail.id })}><Button danger disabled={busy || active || state.readOnly}>删除观点报告</Button></Popconfirm>
      </Space>
      {detail.error && <Alert type="warning" message={detail.error} />}
      {detail.usage && <Typography.Paragraph type="secondary">输入：{detail.usage.input ?? detail.usage.estimatedInput ?? '未知'}{detail.usage.input === undefined ? '（粗估）' : '（实际）'} · 输出：{detail.usage.output ?? detail.usage.estimatedOutput ?? '未知'}{detail.usage.output === undefined ? '（粗估）' : '（实际）'}</Typography.Paragraph>}
      {detail.report && <>
        <Alert type="info" message="引文已与冻结正文匹配；不代表观点、共识或市场事实已经独立验证。" style={{ marginBottom: 12 }} />
        <Point value={detail.report.summary} />
        <Typography.Title level={5}>共识</Typography.Title>{detail.report.consensus.length ? detail.report.consensus.map((row, i) => <Point key={i} value={row} />) : <Typography.Paragraph>未提炼出有足够原文依据的共同观点。</Typography.Paragraph>}
        <Typography.Title level={5}>分歧</Typography.Title>{detail.report.disagreements.length ? detail.report.disagreements.map((row, i) => <Point key={i} value={row} />) : <Typography.Paragraph>未提炼出有足够原文依据的分歧。</Typography.Paragraph>}
        <Typography.Title level={5}>逐位作者观点</Typography.Title>{detail.report.authors.map(row => <div key={row.author}><Typography.Text strong>{row.author}</Typography.Text><Point value={row.view} /></div>)}
        <Typography.Title level={5}>待验证条件</Typography.Title>{detail.report.verification.map((row, i) => <Point key={i} value={row} />)}
        <Typography.Title level={5}>资料限制</Typography.Title>{detail.report.limitations.map((row, i) => <Typography.Paragraph key={i}>{row}</Typography.Paragraph>)}
      </>}
      <Collapse><Collapse.Panel key="sources" header="冻结文章与原文来源">{detail.articles.map((row, i) => <div key={row.id} style={{ marginBottom: 20 }}><Typography.Text strong>[A{i + 1}] {row.title} · {row.author}</Typography.Text><Typography.Paragraph>发布 {row.publishedAt || '未知'} · 归档 {row.importedAt}<br />{row.url || '未提供原文链接'}</Typography.Paragraph>{row.source === 'xueqiu' && <Typography.Paragraph type="secondary">雪球时间线返回内容，可能为节选。</Typography.Paragraph>}<Typography.Paragraph style={{ whiteSpace: 'pre-wrap' }}>{row.content}</Typography.Paragraph></div>)}</Collapse.Panel></Collapse>
    </>}
  </Card>;
}
