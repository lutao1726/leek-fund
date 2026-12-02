import React, { useEffect, useState } from 'react';
import { Alert, Button, Card, Col, Collapse, Empty, Modal, Row, Select, Space, Spin, Table, Tag, Typography } from 'antd';
import type { ResearchSource } from '../../../../src/shared/research';
import type { ResearchComparison } from '../../../../src/shared/researchComparison';
import { postMessage } from '@/utils/common';
import { contextLabel } from './research-context';

type Candidate = { id: string; title: string; createdAt: string };
let sequence = 0;
const requestId = () => `report-comparison-${Date.now()}-${++sequence}`;
const timestamp = (value?: string) => value && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '未提供';
const number = (value?: number) => value === undefined ? '—' : value.toFixed(2);

function Source({ source }: { source?: Omit<ResearchSource, 'content'> }) {
  if (!source) return <Typography.Text type="secondary">无该来源</Typography.Text>;
  return <div>
    <div>{source.title} · {source.status === 'available' ? '可用' : '缺失'}</div>
    <div>数据截至：{source.asOf || '未提供'}</div>
    <div>采集：{timestamp(source.fetchedAt)}</div>
    {source.url && /^https?:\/\//i.test(source.url) && <Typography.Link href={source.url} target="_blank" rel="noreferrer">查看来源</Typography.Link>}
  </div>;
}

function Comparison({ comparison }: { comparison: ResearchComparison }) {
  return <Space direction="vertical" size={16} style={{ width: '100%' }}>
    <Typography.Text strong>{comparison.name} · {comparison.code}</Typography.Text>
    <Alert type="info" showIcon message="逐项比较原文，不调用 AI。文字变化不代表事实变化；本次不再出现的条件仍需独立核验。"
      description="两份报告的证据编号分别对应各自来源，请结合数据时间和来源变化阅读。" />
    <Row gutter={[12, 12]} style={{ width: '100%' }}>
      {([['上一份', comparison.baseline], ['本次', comparison.target]] as const).map(([label, meta]) => <Col xs={24} md={12} key={label}>
        <Card size="small" title={label}>
          <Typography.Paragraph strong>{meta.title}</Typography.Paragraph>
          <div>创建：{timestamp(meta.createdAt)}</div>
          <div>报告生成：{timestamp(meta.generatedAt)}</div>
          <div>证据采集：{timestamp(meta.capturedAt)}</div>
          <div>模型：{meta.model} · 历史区间：{meta.range}</div>
          <div>研究设置：{contextLabel(meta.context)}</div>
          {meta.asOf && <div>日线截至：{meta.asOf} · 有效样本：{meta.samples ?? '未提供'}</div>}
          {meta.reusedFrom && <Typography.Text type="warning">复用历史结果，保留原证据时点。</Typography.Text>}
          {meta.resumedFrom && <Typography.Text type="warning">继续原研究，保留原证据时点。</Typography.Text>}
        </Card>
      </Col>)}
    </Row>
    {comparison.notes.map(note => <Typography.Paragraph type="secondary" key={note} style={{ marginBottom: 0 }}>{note}</Typography.Paragraph>)}
    {!!comparison.sections.length && <Collapse defaultActiveKey={['summary', 'conditions', 'invalidation']} style={{ width: '100%' }}>
      {comparison.sections.map(section => <Collapse.Panel key={section.key} header={`${section.title} · 新增 ${section.added.length} · 本次不再出现 ${section.removed.length} · 保留 ${section.retained.length}`}>
        <Row gutter={[16, 16]}>
          {(['baseline', 'target'] as const).map(side => <Col xs={24} md={12} key={side}>
            <Typography.Title level={5}>{side === 'baseline' ? '上一份原文' : '本次原文'}</Typography.Title>
            {!section[side].length && <Typography.Text type="secondary">未生成该栏目</Typography.Text>}
            {section[side].map((text, index) => <Typography.Paragraph key={index} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {side === 'baseline' && section.removed.includes(text) ? <Tag color="orange">本次不再出现</Tag> :
                side === 'target' && section.added.includes(text) ? <Tag color="blue">新增</Tag> : <Tag>保留</Tag>}{text}
            </Typography.Paragraph>)}
          </Col>)}
        </Row>
      </Collapse.Panel>)}
    </Collapse>}
    {!!comparison.quantitative.length && <Card title="量化指标对照" size="small" style={{ width: '100%' }}>
      <Table rowKey="key" size="small" pagination={false} dataSource={comparison.quantitative} scroll={{ x: 500 }} columns={[
        { title: '指标', dataIndex: 'title' },
        { title: '上一份', key: 'baseline', render: (_, row) => `${number(row.baseline)}${row.baseline !== undefined && row.unit === 'percentage_points' ? '%' : ''}` },
        { title: '本次', key: 'target', render: (_, row) => `${number(row.target)}${row.target !== undefined && row.unit === 'percentage_points' ? '%' : ''}` },
        { title: '差值（本次 − 上一份）', key: 'delta', render: (_, row) => row.delta === undefined ? '不可比 / 数据不足' : `${row.delta > 0 ? '+' : ''}${number(row.delta)}${row.unit === 'percentage_points' ? ' 个百分点' : ''}` },
      ]} />
    </Card>}
    <Card title="证据来源变化" size="small" style={{ width: '100%' }}>
      <Table rowKey="id" size="small" pagination={false} dataSource={comparison.sources} scroll={{ x: 650 }} columns={[
        { title: '编号', dataIndex: 'id' },
        { title: '上一份', key: 'baseline', render: (_, row) => <Source source={row.baseline} /> },
        { title: '本次', key: 'target', render: (_, row) => <Source source={row.target} /> },
        { title: '变化', key: 'change', render: (_, row) => <>{({ added: '新增来源', removed: '本次未采集', changed: '有变化', unchanged: '无变化' })[row.change]}{row.contentChanged && <div>原始内容变化</div>}</> },
      ]} />
    </Card>
  </Space>;
}

export default function ResearchComparisonButton({ targetId }: { targetId: string }) {
  const [open, setOpen] = useState(false);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [baselineId, setBaselineId] = useState<string>();
  const [comparison, setComparison] = useState<ResearchComparison>();
  const [loadingList, setLoadingList] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setCandidates([]); setBaselineId(undefined); setComparison(undefined); setError('');
    if (!open) return;
    const id = requestId();
    setLoadingList(true);
    const receive = (event: MessageEvent) => {
      const { command, data } = event.data || {};
      if (command !== 'researchComparisonCandidates' || data?.requestId !== id || data.targetId !== targetId) return;
      setLoadingList(false);
      if (data.error) { setError(data.error); return; }
      setCandidates(data.result); setBaselineId(data.result[0]?.id);
    };
    window.addEventListener('message', receive);
    postMessage('getResearchComparisons', { requestId: id, targetId });
    return () => window.removeEventListener('message', receive);
  }, [open, targetId]);

  useEffect(() => {
    setComparison(undefined);
    if (!open || !baselineId) { setLoading(false); return; }
    const id = requestId();
    setLoading(true); setError('');
    const receive = (event: MessageEvent) => {
      const { command, data } = event.data || {};
      if (command !== 'researchComparison' || data?.requestId !== id || data.targetId !== targetId || data.baselineId !== baselineId) return;
      setLoading(false);
      if (data.error) setError(data.error);
      else setComparison(data.result);
    };
    window.addEventListener('message', receive);
    postMessage('compareResearchReports', { requestId: id, targetId, baselineId });
    return () => window.removeEventListener('message', receive);
  }, [open, targetId, baselineId]);

  return <>
    <Button onClick={() => setOpen(true)}>对比历史报告</Button>
    <Modal title="个股研究报告对比" visible={open} onCancel={() => setOpen(false)} footer={null} width={1100} bodyStyle={{ maxHeight: '75vh', overflow: 'auto' }} destroyOnClose>
      <Typography.Paragraph type="secondary">选择同一股票、相同研究级别的较早结果。比较使用保存的报告，无需模型或重新获取行情。</Typography.Paragraph>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} />}
      <Select aria-label="选择对比基线" value={baselineId} onChange={setBaselineId} loading={loadingList} disabled={loadingList || !candidates.length}
        style={{ width: '100%', marginBottom: 16 }} placeholder="选择较早的一份报告"
        options={candidates.map(item => ({ value: item.id, label: `${timestamp(item.createdAt)} · ${item.title}` }))} />
      {loadingList || loading ? <Spin tip="正在读取保存的研究结果" /> : comparison ? <Comparison comparison={comparison} /> :
        !error && <Empty description="暂无同股票、同级别的较早研究结果，可按最新数据重新分析后比较。" />}
    </Modal>
  </>;
}
