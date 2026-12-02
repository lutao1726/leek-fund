import React, { useState } from 'react';
import { Alert, Button, Modal, Space, Tag, Typography } from 'antd';
import type { PortfolioExposure, ResearchBody, ResearchSource, StockResearch } from '../../../../src/shared/research';

const timestamp = (value?: string) => value && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '未提供';

function CitationText({ text, onOpen }: { text: string; onOpen: (id: string) => void }) {
  const pattern = /\[([A-Za-z][A-Za-z0-9:_-]*)\]/g;
  const fragments: React.ReactNode[] = [];
  let last = 0, match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    if (match.index > last) fragments.push(text.slice(last, match.index));
    const id = match[1];
    fragments.push(<button key={match.index} type="button" aria-label={`查看引用 ${id}`} onClick={() => onOpen(id)}
      style={{ color: 'var(--vscode-textLink-foreground, #1890ff)', background: 'transparent', border: 0, padding: '0 2px', cursor: 'pointer', font: 'inherit' }}>{match[0]}</button>);
    last = pattern.lastIndex;
  }
  fragments.push(text.slice(last));
  return <>{fragments}</>;
}

function SourceSnapshot({ source }: { source: ResearchSource }) {
  const [expanded, setExpanded] = useState(false);
  const content = source.content || '';
  const shown = expanded ? content : content.slice(0, 6000);
  return <>
    <Typography.Title level={5}>{source.title}</Typography.Title>
    <Space wrap><Tag>{source.id}</Tag><Tag color={source.status === 'available' ? 'green' : 'orange'}>原记录状态：{source.status === 'available' ? '可用' : '缺失'}</Tag></Space>
    <Typography.Paragraph>数据截至：{source.asOf || '未提供'}<br />采集时间（北京时间）：{timestamp(source.fetchedAt)}</Typography.Paragraph>
    {source.stale && <Alert type="warning" showIcon message="这份报告采集时使用了过期缓存，请核对原采集时间。" />}
    {source.partial && <Alert type="warning" showIcon message="这份报告仅取得部分来源；未展示记录不代表不存在。" />}
    {source.notes?.map((note, index) => <Typography.Paragraph key={index} type="secondary">{note}</Typography.Paragraph>)}
    {source.url && /^https?:\/\//i.test(source.url) && <Typography.Paragraph><Typography.Link href={source.url} target="_blank" rel="noreferrer">打开原来源网页</Typography.Link></Typography.Paragraph>}
    <Alert type="info" showIcon message="下方为这份报告保存的原始快照。来源网页可能已更新；模型可能只接收选定记录或字段，完整快照不表示模型读过全部内容。" />
    {source.status !== 'available' && <Alert type="warning" showIcon message="这份报告记录的来源不可用，引用编号不能作为有效事实依据。" style={{ marginTop: 12 }} />}
    {content ? <pre aria-label="引用原始内容" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 400, overflow: 'auto', marginTop: 12 }}>{shown}</pre> :
      <Typography.Paragraph type="secondary" style={{ marginTop: 12 }}>这份快照没有保存原始内容。</Typography.Paragraph>}
    {content.length > 6000 && <Button size="small" onClick={() => setExpanded(value => !value)}>{expanded ? '收起原文' : `展开完整快照（${content.length} 字符）`}</Button>}
  </>;
}

type PortfolioReferences = { stocks: StockResearch[]; exposure?: PortfolioExposure; createdAt: string };

export default function ResearchReport({ report, checked, onWatch, sources = [], portfolio, scopeTitle = '本份个股报告' }: {
  report: ResearchBody; checked?: boolean; sources?: ResearchSource[]; portfolio?: PortfolioReferences; scopeTitle?: string;
  onWatch?: (section: 'conditions' | 'invalidation', index: number) => void;
}) {
  const [citation, setCitation] = useState<string>();
  const sections = [['支持依据', 'support'], ['反对依据', 'counter'], ['后续观察条件', 'conditions'],
    ['判断失效条件', 'invalidation'], ['数据缺口与限制', 'limitations']] as const;
  const candidates = !portfolio && citation ? sources.filter(source => source.id === citation) : [];
  const stockIndex = portfolio && citation && /^R[1-9]\d*$/.test(citation) ? Number(citation.slice(1)) - 1 : -1;
  const stock = portfolio?.stocks[stockIndex];
  const isExposure = !!portfolio && citation === 'P1';
  const open = (id: string) => setCitation(id);
  const missing = <Alert type="warning" showIcon message={candidates.length > 1 ? '存在重复证据编号，无法唯一定位此引用。' : '本份报告没有保存该引用的可核对内容。'}
    description="引用只在当前报告内解析，不使用其他股票或其他历史报告的同名编号补齐。" />;
  const referenceContent = () => {
    if (!citation) return null;
    if (!portfolio) return candidates.length === 1 ? <SourceSnapshot key={citation} source={candidates[0]} /> : missing;
    if (isExposure) {
      if (!portfolio.exposure) return missing;
      return <>
        <Typography.Paragraph>本次程序计算的组合指标 · 任务创建时间（北京时间）：{timestamp(portfolio.createdAt)}</Typography.Paragraph>
        <Alert type="info" showIcon message="指标来自该任务的冻结持仓和报价；不同币种分别计算，缺失数据不代表没有风险。" />
        <pre aria-label="组合指标快照" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(portfolio.exposure, null, 2)}</pre>
      </>;
    }
    if (!stock?.report) return missing;
    return <>
      <Typography.Title level={5}>{stock.name} · {stock.code}</Typography.Title>
      <Typography.Paragraph type="secondary">报告生成（北京时间）：{timestamp(stock.generatedAt)}<br />证据采集（北京时间）：{timestamp(stock.evidence?.capturedAt)}</Typography.Paragraph>
      {stock.reusedFrom && <Typography.Paragraph type="warning">此逐股结果复用了历史报告，证据仍为原始时点。</Typography.Paragraph>}
      <ResearchReport key={stock.code} report={stock.report} checked={stock.validation === 'references_checked'} sources={stock.evidence?.sources}
        scopeTitle={`${stock.name} · ${stock.code}`} />
    </>;
  };
  return <>
    <Typography.Paragraph type="secondary">{checked ? '引用编号与来源可用性已核对；不代表结论已被事实验证。' : '历史报告尚未进行引用校验，可按最新数据重新分析。'} 点击引用编号可查看这份报告的保存内容。</Typography.Paragraph>
    <Typography.Paragraph strong style={{ whiteSpace: 'pre-wrap' }}><CitationText text={report.summary} onOpen={open} /></Typography.Paragraph>
    {sections.map(([title, section]) => <div key={section} style={{ marginTop: 18 }}><Typography.Title level={5}>{title}</Typography.Title>
      <ul style={{ paddingLeft: 22 }}>{report[section].map((item, index) => <li key={index} style={{ whiteSpace: 'pre-wrap', marginBottom: 6 }}>
        <CitationText text={item} onOpen={open} />{onWatch && (section === 'conditions' || section === 'invalidation') &&
          <Button type="link" size="small" onClick={() => onWatch(section, index)}>加入观察</Button>}
      </li>)}</ul></div>)}
    <Modal title={`引用 [${citation || ''}] · ${scopeTitle}`} visible={citation !== undefined} onCancel={() => setCitation(undefined)} footer={null}
      width={860} bodyStyle={{ maxHeight: '75vh', overflow: 'auto' }} destroyOnClose>
      {referenceContent()}
    </Modal>
  </>;
}
