import React, { useEffect, useState } from 'react';
import { Alert, Button, Card, Col, Collapse, Empty, Input, List, Popconfirm, Progress, Row, Select, Space, Statistic, Table, Tag, Typography, message } from 'antd';
import { useHistory, useLocation } from 'react-router-dom';
import type { ResearchJob, ResearchLevel, ResearchState, StockEvidence } from '../../../../src/shared/research';
import type { ResearchWatchView } from '../../../../src/shared/researchWatch';
import ResearchWatches from '@/components/research-watches';
import PortfolioPlans from '@/components/portfolio-plans';
import ResearchStockSearch, { ResearchStockSelection } from '@/components/research-stock-search';
import ResearchComparisonButton from '@/components/research-comparison';
import ResearchHistoryChart from '@/components/research-history-chart';
import ResearchContextForm, { contextLabel } from '@/components/research-context';
import type { ResearchContext } from '../../../../src/shared/researchContext';
import Report from '@/components/research-report';
import { postMessage } from '@/utils/common';
import state from '@/stores';
import { observer } from 'mobx-react';

const active = (status: string) => status === 'queued' || status === 'running';
const labels: Record<string, string> = { queued: '排队中', running: '进行中', completed: '已完成', partial: '部分完成', failed: '失败', cancelled: '已取消', interrupted: '已中断' };
const levelLabels = { quantitative: '量化速览（无需 AI）', quick: 'AI 快速研判', standard: 'AI 标准研究' };
const timestamp = (value?: string) => value ? new Date(value).toLocaleString('zh-CN') : '未提供';
const safeLink = (url?: string) => url && /^https?:\/\//i.test(url) ? url : undefined;
let draftSequence = 0;

function Evidence({ evidence }: { evidence: StockEvidence }) {
  return <Collapse style={{ marginTop: 16 }}><Collapse.Panel header="原始证据、来源与时间" key="sources">
    <Typography.Paragraph type="secondary">采集于 {timestamp(evidence.capturedAt)}。行情时间与采集时间分别记录，历史报告保留当时快照。</Typography.Paragraph>
    {evidence.limitations.map((item, index) => <Typography.Paragraph type="secondary" key={index}>{item}</Typography.Paragraph>)}
    {evidence.sources.map(source => <Card size="small" key={source.id} style={{ marginTop: 10 }} title={<Space wrap><Tag>{source.id}</Tag>{source.title}<Tag color={source.status === 'available' ? 'green' : 'orange'}>{source.status === 'available' ? '可用' : '缺失'}</Tag></Space>}>
      <div>数据截至：{source.asOf || '未提供'} · 采集时间：{timestamp(source.fetchedAt)}</div>
      {safeLink(source.url) && <Typography.Link href={safeLink(source.url)} target="_blank" rel="noreferrer">查看来源</Typography.Link>}
      {source.content && <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 240, overflow: 'auto', marginTop: 10 }}>{source.content}</pre>}
    </Card>)}
  </Collapse.Panel></Collapse>;
}

function Detail({ job }: { job: ResearchJob }) {
  const exposure = job.exposure;
  return <>
    {job.kind === 'stock' && <Typography.Paragraph type="secondary">本次研究设置：{contextLabel(job.request?.context)}。目的与周期影响研究侧重，不改变实际数据覆盖范围。</Typography.Paragraph>}
    {job.request?.plan && <Alert type="info" showIcon message={`研究方案「${job.request.plan.name}」第${job.request.plan.revision}版 · 模拟持仓快照，不是实际账本`} style={{ marginBottom: 16 }} />}
    {job.error && <Alert showIcon type="warning" message={job.error} style={{ marginBottom: 16 }} />}
    {!!job.failures?.length && <Collapse style={{ marginBottom: 16 }}><Collapse.Panel header={`报告校验记录（${job.failures.length}条）`} key="validation">
      <Typography.Paragraph type="secondary">格式或引用错误最多自动修复一次，修复调用计入本次用量。这里保留最近4次未通过校验的模型返回，供排查原因，不作为有效研究结论。</Typography.Paragraph>
      {job.failures.map((failure, index) => <Card size="small" key={index} style={{ marginTop: 10 }} title={`${failure.scope} · ${failure.attempt === 'repair' ? '修复返回' : '首次返回'}`}>
        <Typography.Paragraph type="secondary">{timestamp(failure.at)}</Typography.Paragraph>
        <Alert type="warning" showIcon message={failure.error} />
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 300, overflow: 'auto', marginTop: 10 }}>{failure.response || '模型返回为空'}</pre>
        {failure.truncated && <Typography.Text type="secondary">返回内容过长，仅保留前16000字符。</Typography.Text>}
      </Card>)}
    </Collapse.Panel></Collapse>}
    {job.usage.some(usage => usage.evidence) && <Collapse style={{ marginBottom: 16 }}><Collapse.Panel header="模型实际输入范围" key="input">
      <Typography.Paragraph type="secondary">按完整记录或字段选择资料，原始证据保留。字符预算不等于模型 Token 容量；省略不代表没有其他证据。组合报告的反证、观察条件和失效条件不按字符截断，超出预算会停止汇总。</Typography.Paragraph>
      {job.usage.filter(usage => usage.evidence).map((usage, index) => <div key={index} style={{ marginBottom: 12 }}>
        <strong>{usage.scope || usage.model}</strong> · {usage.evidence!.packedCharacters}/{usage.evidence!.budget} 字符（选取前 {usage.evidence!.originalCharacters}）
        <div>{usage.evidence!.reduced.length ? usage.evidence!.reduced.map(source => `[${source.sourceId}] ${source.originalCharacters} → ${source.visibleCharacters} 字符`).join('；') : '未省略来源内容'}</div>
      </div>)}
    </Collapse.Panel></Collapse>}
    {exposure && <Card size="small" title="组合客观指标 · 同币种持仓市值口径" style={{ marginBottom: 16 }}>
      <Table size="small" rowKey="currency" pagination={false} scroll={{ x: 650 }} dataSource={exposure.currencies} columns={[
        { title: '币种', dataIndex: 'currency' }, { title: '报价覆盖', render: (_, row) => `${row.quotedCount}/${row.count}` },
        { title: '已知市值', render: (_, row) => row.marketValue.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) },
        { title: '最大单票占比', render: (_, row) => row.largestPercent === undefined ? '数据不足' : `${row.largestPercent.toFixed(1)}%` },
        { title: '前三大占比', render: (_, row) => row.topThreePercent === undefined ? '数据不足' : `${row.topThreePercent.toFixed(1)}%` },
      ]} />
      {exposure.currencies.map(currency => <div key={currency.currency} style={{ marginTop: 12 }}>{currency.currency} 行业分布：{currency.industries.length ? currency.industries.map(industry => <Tag key={industry.name}>{industry.name} {industry.percent.toFixed(1)}%</Tag>) : '数据不足，暂不计算'}</div>)}
      {exposure.notes.map(note => <Typography.Paragraph type="secondary" key={note} style={{ marginTop: 8, marginBottom: 0 }}>{note}</Typography.Paragraph>)}
      {!!exposure.missingQuotes.length && <Alert type="warning" message={`缺少报价：${exposure.missingQuotes.join('、')}`} style={{ marginTop: 10 }} />}
      {!!exposure.unclassified.length && <Typography.Paragraph type="secondary">行业未知：{exposure.unclassified.join('、')}</Typography.Paragraph>}
    </Card>}
    {job.resumedFrom && <Alert type="info" showIcon message="本次继续原研究，使用原有证据与持仓快照，仅补齐未完成结果。" style={{ marginBottom: 16 }} />}
    {job.kind === 'portfolio' && job.report && <Card title="组合巡检结论" style={{ marginBottom: 16 }}>
      <Typography.Paragraph type="secondary">[P1] 为上方组合客观指标；[R数字] 对应下方相同编号的个股研究报告。</Typography.Paragraph>
      <Report report={job.report} checked={job.validation === 'references_checked'} scopeTitle="本份组合报告"
        portfolio={{ stocks: job.stocks, exposure: job.exposure, createdAt: job.createdAt }} />
    </Card>}
    {!job.stocks.length && <Empty description={active(job.status) ? '任务正在准备，可离开此页，稍后回来查看' : '本次没有生成研究结果'} />}
    {job.stocks.map((stock, index) => <Card title={`${job.kind === 'portfolio' ? `[R${index + 1}] ` : ''}${stock.name} · ${stock.code}`} key={stock.code} style={{ marginBottom: 16 }}>
      {stock.quantitative && <>
        <Typography.Paragraph strong>量化速览 · 数据截至 {stock.quantitative.asOf || '未提供'} · {stock.quantitative.samples} 条有效日线 · 未调用 AI</Typography.Paragraph>
        <Row gutter={[12, 12]}>{([
          ['最近收盘', stock.quantitative.close, ''], ['5记录间隔涨跌', stock.quantitative.change5, '%'], ['20记录间隔涨跌', stock.quantitative.change20, '%'],
          ['5记录收盘均值', stock.quantitative.average5, ''], ['20记录收盘均值', stock.quantitative.average20, ''], ['60记录收盘均值', stock.quantitative.average60, ''],
        ] as [string, number | undefined, string][]).map(([title, value, suffix]) => <Col xs={12} md={8} key={title}><Statistic title={title} value={value === undefined ? '数据不足' : value.toFixed(2) + suffix} /></Col>)}</Row>
        {stock.quantitative.notes.map(note => <Typography.Paragraph type="secondary" key={note}>{note}</Typography.Paragraph>)}
      </>}
      {stock.evidence && (job.kind === 'portfolio' ? <Collapse style={{ margin: '16px 0' }}>
        <Collapse.Panel header="查看冻结日线与成交量" key="history"><ResearchHistoryChart evidence={stock.evidence} /></Collapse.Panel>
      </Collapse> : <ResearchHistoryChart evidence={stock.evidence} />)}
      {stock.reusedFrom && <Typography.Paragraph type="secondary">复用已有个股报告 · 生成于 {timestamp(stock.generatedAt)} · 证据仍为原始时点</Typography.Paragraph>}
      {stock.report ? <Report report={stock.report} checked={stock.validation === 'references_checked'} sources={stock.evidence?.sources} scopeTitle={`${stock.name} · ${stock.code}`} onWatch={/^(sh|sz|bj)\d{6}$/.test(stock.code) ? (section, index) => {
        postMessage('addResearchWatch', { id: job.id, code: stock.code, section, index });
      } : undefined} /> : stock.error ? <Alert showIcon type="warning" message={stock.error} /> : !stock.quantitative && <Typography.Text type="secondary">{active(job.status) ? '正在采集证据或生成报告…' : '任务未完成，未生成报告'}</Typography.Text>}
      {stock.evidence && <Evidence evidence={stock.evidence} />}
    </Card>)}
  </>;
}

function Research() {
  const history = useHistory();
  const params = new URLSearchParams(useLocation().search);
  const selected = params.get('job');
  const draftId = params.get('draft');
  const [draftLoading, setDraftLoading] = useState(false);
  const [draftError, setDraftError] = useState('');
  const [snapshot, setSnapshot] = useState<ResearchState>({ jobs: [] });
  const [watches, setWatches] = useState<ResearchWatchView[]>([]);
  const [detail, setDetail] = useState<ResearchJob>();
  const [selection, setSelection] = useState<ResearchStockSelection>();
  const [context, setContext] = useState<ResearchContext>({ purpose: 'observe', horizon: 'swing' });
  const [level, setLevel] = useState<ResearchLevel>('standard');
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = snapshot.jobs.find(job => job.id === selected);
  const job = detail?.id === selected ? detail : undefined;
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const { command, data } = event.data || {};
      if (command === 'researchState') setSnapshot(data);
      if (command === 'researchWatches') setWatches(data);
      if (command === 'researchWatchError') message.error(data.error);
      if (command === 'researchDetail') setDetail(data || undefined);
      if (command === 'researchActionResult') {
        setBusy(false);
        if (data.success) { setError(''); history.replace(data.id ? `/research?job=${data.id}` : '/research', history.location.state); }
        else { setError(data.error); message.error(data.error); }
      }
    };
    window.addEventListener('message', receive);
    postMessage('getResearch');
    return () => window.removeEventListener('message', receive);
  }, [history]);
  useEffect(() => { if (selected) postMessage('selectResearch', { id: selected }); }, [selected]);
  useEffect(() => {
    setDraftError('');
    if (!draftId || selected) { setDraftLoading(false); return; }
    const requestId = `research-draft-${Date.now()}-${++draftSequence}`;
    setDraftLoading(true); setSelection(undefined);
    const receive = (event: MessageEvent) => {
      const { command, data } = event.data || {};
      if (command !== 'researchDraftDetail' || data?.requestId !== requestId || data.id !== draftId) return;
      setDraftLoading(false);
      if (data.error) { setDraftError(data.error); return; }
      setSelection(data.draft.stock); setContext(data.draft.context); setLevel(data.draft.level);
    };
    window.addEventListener('message', receive);
    postMessage('getResearchDraft', { requestId, id: draftId });
    return () => window.removeEventListener('message', receive);
  }, [draftId, selected]);
  useEffect(() => {
    if (!selected && !draftId && snapshot.jobs.length) history.replace(`/research?job=${snapshot.jobs[0].id}`, history.location.state);
  }, [selected, draftId, snapshot.jobs, history]);
  const act = (command: string, data?: object) => { setBusy(true); setError(''); postMessage(command, data); };
  const usage = snapshot.jobs.reduce((sum, item) => {
    item.usage.forEach(entry => { sum.input += entry.input || 0; sum.output += entry.output || 0; sum.estimate += (entry.estimatedInput || 0) + (entry.estimatedOutput || 0); sum.calls++; });
    return sum;
  }, { input: 0, output: 0, estimate: 0, calls: 0 });
  const jobs = snapshot.jobs.filter(item => (kind === 'all' || item.kind === kind) && item.title.toLowerCase().includes(search.toLowerCase()));
  const watchlist = state.stock.stocks.map(stock => ({ code: stock.info.code, name: stock.info.name }));
  return <div style={{ padding: 24, maxWidth: 1600, margin: '0 auto' }}>
    <Typography.Title level={3} style={{ marginTop: 0 }}>AI 研究与持仓巡检</Typography.Title>
    {draftId && !selected && <Alert type={draftError ? 'warning' : 'info'} showIcon style={{ marginBottom: 16 }}
      message={draftLoading ? '正在载入研究草稿…' : draftError || '已载入研究表单，请确认股票、目的、周期与参考成本后点击开始。尚未调用模型。'} />}
    <PortfolioPlans />
    {!!watches.length && <Collapse style={{ marginBottom: 16 }}>
      <Collapse.Panel header={`研究条件观察 · ${watches.filter(rule => rule.state ? rule.state === 'pending' : !rule.match).length} 条待核验`} key="watches">
        <ResearchWatches rules={watches} availableReports={snapshot.jobs.map(item => item.id)} editable onReport={id => history.replace('/research?job=' + encodeURIComponent(id), history.location.state)} />
      </Collapse.Panel>
    </Collapse>}
    <Typography.Paragraph type="secondary">基于冻结证据生成报告，保留支持依据、反对依据和后续验证条件。任务在扩展后台运行，关闭页面后可继续。</Typography.Paragraph>
    <Space wrap style={{ marginBottom: 18 }}>
      <ResearchStockSearch value={selection} stocks={watchlist} disabled={busy || draftLoading} onChange={next => {
        if (next?.code !== selection?.code) setContext(({ purpose, horizon }) => ({ purpose, horizon }));
        setSelection(next);
      }} />
      <Select aria-label="研究级别" value={level} disabled={busy || draftLoading} onChange={setLevel} style={{ minWidth: 180 }} options={Object.entries(levelLabels).map(([value, label]) => ({ value, label }))} />
      <ResearchContextForm value={context} disabled={busy || draftLoading} onChange={setContext} />
      <Button type="primary" disabled={!selection || busy || (context.cost !== undefined && (!Number.isFinite(context.cost) || context.cost <= 0))} onClick={() => selection && act('startStockResearch', { ...selection, level, context })}>{level === 'quantitative' ? '查看量化速览' : '分析个股'}</Button>
      <Button disabled={busy} onClick={() => act('startPortfolioResearch')}>一键持仓巡检</Button>
      <Button onClick={() => postMessage('executeCommand', 'leek-fund.openAiConfig')}>AI 配置</Button>
    </Space>
    {error && <Alert showIcon type="error" message={error} style={{ marginBottom: 16 }} />}
    {snapshot.storageError && <Alert showIcon type="warning" message={snapshot.storageError} style={{ marginBottom: 16 }} />}
    <Card size="small" style={{ marginBottom: 18 }}>
      <Row gutter={16}><Col xs={12} md={6}><Statistic title="真实输入 Token" value={usage.input} /></Col><Col xs={12} md={6}><Statistic title="真实输出 Token" value={usage.output} /></Col><Col xs={12} md={6}><Statistic title="单独估算 Token" value={usage.estimate} /></Col><Col xs={12} md={6}><Statistic title="已返回的模型调用" value={usage.calls} /></Col></Row>
      <Typography.Text type="secondary">仅统计保留的最近30份研究任务；估算按字符粗算，不并入真实用量。删除记录会同步移出统计。</Typography.Text>
    </Card>
    <Row gutter={[20, 20]}><Col xs={24} lg={8}><Card title="分析历史" size="small">
      <Input.Search value={search} onChange={event => setSearch(event.target.value)} placeholder="搜索股票名称或报告标题" allowClear />
      <Select value={kind} onChange={setKind} style={{ width: '100%', marginTop: 10 }} options={[{ value: 'all', label: '全部研究' }, { value: 'stock', label: '个股研究' }, { value: 'portfolio', label: '持仓巡检' }]} />
      <List dataSource={jobs} locale={{ emptyText: '暂无研究记录' }} renderItem={item => <List.Item style={{ display: 'block', padding: 12, borderLeft: selected === item.id ? '3px solid #1890ff' : undefined }}>
        <Button type="link" style={{ padding: 0, height: 'auto', whiteSpace: 'normal', textAlign: 'left' }} onClick={() => history.replace(`/research?job=${item.id}`, history.location.state)}>{item.title}</Button>
        <div style={{ marginTop: 6 }}><Tag color={active(item.status) ? 'blue' : item.status === 'failed' ? 'red' : 'default'}>{labels[item.status]}</Tag><Typography.Text type="secondary">{timestamp(item.createdAt)}</Typography.Text></div>
        <Typography.Text type="secondary">{item.stage}</Typography.Text>
        <div><Tag>{levelLabels[item.level || 'standard']}</Tag></div>
        {item.kind === 'stock' && <div><Typography.Text type="secondary">{contextLabel(item.context)}</Typography.Text></div>}
      </List.Item>} />
    </Card></Col><Col xs={24} lg={16}>
      {current ? <><Card size="small" title={current.title} style={{ marginBottom: 16 }} extra={<Tag>{labels[current.status]}</Tag>}>
        <Typography.Paragraph type="secondary">{timestamp(current.createdAt)} · {levelLabels[current.level || 'standard']} · {current.model} · 历史范围 {current.range}</Typography.Paragraph>
        <Progress percent={Math.round(current.completed / Math.max(1, current.total) * 100)} status={current.status === 'failed' ? 'exception' : active(current.status) ? 'active' : 'normal'} />
        <Typography.Paragraph>{current.stage}</Typography.Paragraph>
        <Space wrap>
          {active(current.status) ? <Button disabled={busy} onClick={() => act('cancelResearch', { id: current.id })}>取消任务</Button> : <Button disabled={busy} onClick={() => act('retryResearch', { id: current.id })}>按最新数据重新分析</Button>}
          {!active(current.status) && current.resumable && <Button disabled={busy} onClick={() => act('resumeResearch', { id: current.id })}>继续未完成研究</Button>}
          <Button disabled={!job} onClick={() => postMessage('exportResearch', { id: current.id })}>导出 Markdown</Button>
          {job?.kind === 'stock' && !active(job.status) && job.stocks.some(stock => stock.report || stock.quantitative) && <ResearchComparisonButton key={job.id} targetId={job.id} />}
          {!active(current.status) && <Popconfirm title="删除这份研究记录及其证据？" onConfirm={() => act('deleteResearch', { id: current.id })}><Button danger disabled={busy}>删除记录</Button></Popconfirm>}
        </Space>
        {!!current.usage.length && <Typography.Paragraph type="secondary" style={{ marginTop: 10, marginBottom: 0 }}>本次真实用量 {current.usage.reduce((sum, item) => sum + (item.input || 0) + (item.output || 0), 0)} Token · 返回 {current.usage.length} 次 · {current.finishedAt ? `结束于 ${timestamp(current.finishedAt)}` : '进行中'}</Typography.Paragraph>}
      </Card>{job ? <Detail key={job.id} job={job} /> : <Card loading />}</> : <Card><Empty description="选择股票并开始研究，或开始持仓巡检" /></Card>}
    </Col></Row>
  </div>;
}

export default observer(Research);
