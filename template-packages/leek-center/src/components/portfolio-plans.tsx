import React, { useEffect, useState } from 'react';
import { Alert, Button, Card, Input, InputNumber, Modal, Popconfirm, Select, Space, Table, Typography } from 'antd';
import type { PlanComparison, PortfolioPlanState } from '../../../../src/shared/portfolioPlans';
import type { Position } from '../../../../src/shared/portfolio';
import { postMessage } from '@/utils/common';
import PlanStockSearch from './plan-stock-search';

type Row = { uiKey: number; code: string; name: string; amount?: number; unitPrice?: number };
type Draft = { id?: string; revision?: number; name: string; positions: Row[] };
let rowSequence = 0;
const empty = (): Row => ({ uiKey: ++rowSequence, code: '', name: '', amount: 1, unitPrice: 1 });
export default function PortfolioPlans() {
  const [state, setState] = useState<PortfolioPlanState>({ plans: [] });
  const [selected, setSelected] = useState<string>(); const [draft, setDraft] = useState<Draft>();
  const [target, setTarget] = useState<string>(); const [comparison, setComparison] = useState<PlanComparison>();
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const { command, data } = event.data || {};
      if (command === 'researchPlans') {
        setState(data); setSelected(current => data.plans.some((plan: { id: string }) => plan.id === current) ? current : data.plans[0]?.id);
      }
      if (command === 'researchPlanResult') {
        setBusy(false); setError(data.success ? '' : data.error);
        if (data.success) { setDraft(undefined); if (data.id) setSelected(data.id); }
      }
      if (command === 'researchPlanSeed') {
        setBusy(false); setDraft({ name: '账本研究副本', positions: data.length ? data.slice(0, 50).map((row: Position) => ({ uiKey: ++rowSequence, code: row.code, name: row.name, amount: row.amount, unitPrice: row.unitPrice })) : [empty()] });
      }
      if (command === 'researchPlanComparison') { setBusy(false); setError(''); setComparison(data); }
    };
    window.addEventListener('message', receive); postMessage('getResearchPlans');
    return () => window.removeEventListener('message', receive);
  }, []);
  useEffect(() => {
    setTarget(current => current !== selected && state.plans.some(item => item.id === current) ? current : undefined);
  }, [selected, state.plans]);
  const plan = state.plans.find(item => item.id === selected);
  const comparisonVisible = !!comparison && comparison.baseline.id === selected && comparison.target.id === target &&
    state.plans.some(item => item.id === comparison.baseline.id && item.revision === comparison.baseline.revision) &&
    state.plans.some(item => item.id === comparison.target.id && item.revision === comparison.target.revision);
  const number = (value?: number) => value === undefined ? '数据不足' : value.toLocaleString('zh-CN', { maximumFractionDigits: 4 });
  const edit = (index: number, value: Partial<Row>) => setDraft(current => current && ({ ...current, positions: current.positions.map((row, i) => i === index ? { ...row, ...value } : row) }));
  const action = (command: string, data?: object) => { setBusy(true); setError(''); postMessage(command, data); };
  return <Card size="small" title="持仓研究方案" style={{ marginBottom: 16 }}>
    <Typography.Paragraph type="secondary">研究方案单独保存在本机，记录模拟数量和成本价，支持 A股、港股、美股。复制账本后可独立调整；不会写回真实成本账本。</Typography.Paragraph>
    <Space wrap>
      <Select aria-label="选择研究方案" disabled={busy} value={selected} onChange={setSelected} placeholder="选择已保存的研究方案" style={{ minWidth: 240 }} options={state.plans.map(item => ({ value: item.id, label: `${item.name} · 第${item.revision}版` }))} />
      <Button disabled={busy || state.readOnly} onClick={() => { setError(''); setDraft({ name: '', positions: [empty()] }); }}>新增研究方案</Button>
      <Button disabled={busy || state.readOnly} onClick={() => action('getResearchPlanSeed')}>从账本复制</Button>
      <Button disabled={!plan || busy || state.readOnly} onClick={() => plan && setDraft({ ...plan, positions: plan.positions.map(row => ({ ...row, uiKey: ++rowSequence })) })}>编辑方案</Button>
      <Button type="primary" disabled={!plan || busy} onClick={() => postMessage('startPortfolioResearch', { planId: selected })}>巡检选定方案</Button>
      {plan && <Popconfirm title="删除这份研究方案？已有巡检快照会保留。" onConfirm={() => action('deleteResearchPlan', { id: plan.id, revision: plan.revision })}><Button danger disabled={busy || state.readOnly}>删除方案</Button></Popconfirm>}
    </Space>
    {plan && <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>{plan.positions.length} 只模拟持仓 · {plan.positions.map(row => `${row.name} ${row.amount} × ${row.unitPrice}`).join('；')}</Typography.Paragraph>}
    {state.plans.length > 1 && <Space wrap style={{ marginTop: 12 }}>
      <Select aria-label="选择对比方案" disabled={busy} value={target} onChange={setTarget} placeholder="选择另一份方案" style={{ minWidth: 240 }} options={state.plans.filter(item => item.id !== selected).map(item => ({ value: item.id, label: `${item.name} · 第${item.revision}版` }))} />
      <Button disabled={!plan || !target || selected === target || busy} onClick={() => { setComparison(undefined); action('compareResearchPlans', { baselineId: selected, targetId: target }); }}>比较两份方案（无需 AI）</Button>
    </Space>}
    {(state.error || error) && <Alert type="error" showIcon message={error || state.error} style={{ marginTop: 12 }} />}
    <Modal visible={comparisonVisible} title="研究方案对比" width={1100} onCancel={() => setComparison(undefined)} footer={<Button onClick={() => setComparison(undefined)}>关闭对比</Button>} destroyOnClose>
      {comparison && <>
        <Typography.Paragraph strong>{comparison.baseline.name} 第{comparison.baseline.revision}版 → {comparison.target.name} 第{comparison.target.revision}版</Typography.Paragraph>
        <Typography.Paragraph type="secondary">共同缓存快照采集于 {new Date(comparison.capturedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}</Typography.Paragraph>
        <Table rowKey="currency" size="small" pagination={false} dataSource={comparison.currencies} scroll={{ x: 800 }} columns={[
          { title: '币种', dataIndex: 'currency' },
          { title: '原方案市值', render: (_, row) => number(row.baselineValue) }, { title: '对比方案市值', render: (_, row) => number(row.targetValue) },
          { title: '市值差额', render: (_, row) => number(row.valueChange) },
          { title: '原方案最大单票占比', render: (_, row) => row.baselineLargest === undefined ? '数据不足' : number(row.baselineLargest) + '%' },
          { title: '对比方案最大单票占比', render: (_, row) => row.targetLargest === undefined ? '数据不足' : number(row.targetLargest) + '%' },
        ]} />
        {comparison.currencies.filter(row => row.baselineMissing.length || row.targetMissing.length).map(row => <Alert key={row.currency} type="warning" message={`${row.currency} 报价缺口 · 原方案：${row.baselineMissing.join('、') || '无'} · 对比方案：${row.targetMissing.join('、') || '无'}`} style={{ marginTop: 8 }} />)}
        <Table rowKey="code" size="small" dataSource={comparison.rows} pagination={{ pageSize: 10, hideOnSinglePage: true }} scroll={{ x: 1000 }} style={{ marginTop: 16 }} columns={[
          { title: '股票', render: (_, row) => `${row.name} ${row.code} · ${row.currency}` },
          { title: '数量（原 → 对比）', render: (_, row) => `${number(row.baselineAmount)} → ${number(row.targetAmount)}` },
          { title: '成本（原 → 对比）', render: (_, row) => `${row.baselineCost === undefined ? '未持有' : number(row.baselineCost)} → ${row.targetCost === undefined ? '未持有' : number(row.targetCost)}` },
          { title: '数量差额', render: (_, row) => number(row.amountChange) }, { title: '市值差额', render: (_, row) => number(row.valueChange) },
          { title: '共用报价 / 行情时间', render: (_, row) => <>{number(row.price)}<div>{row.quoteTime || '未提供时间'}</div></> },
        ]} />
        {comparison.notes.map(note => <Typography.Paragraph type="secondary" key={note}>{note}</Typography.Paragraph>)}
      </>}
    </Modal>
    <Modal visible={!!draft} title={draft?.id ? '编辑持仓研究方案' : '新增持仓研究方案'} width={900} destroyOnClose onCancel={() => !busy && setDraft(undefined)} onOk={() => draft && action('saveResearchPlan', { ...draft, positions: draft.positions.map(({ uiKey, ...row }) => row) })} confirmLoading={busy} okText="保存研究方案" cancelText="取消" cancelButtonProps={{ disabled: busy }}>
      <Input aria-label="研究方案名称" placeholder="方案名称，最多60字" maxLength={60} value={draft?.name} disabled={busy} onChange={event => { const name = event.target.value; setDraft(current => current && ({ ...current, name })); }} style={{ marginBottom: 12 }} />
      <Table<Row & { index: number }> size="small" rowKey="uiKey" pagination={false} scroll={{ x: 650 }} dataSource={draft?.positions.map((row, index) => ({ ...row, index })) || []} columns={[
        { title: '股票搜索', render: (_, row) => <PlanStockSearch label={`方案股票代码${row.index + 1}`} disabled={busy} value={row.code} excludedCodes={draft?.positions.filter(item => item.uiKey !== row.uiKey).map(item => item.code)} onSelect={stock => edit(row.index, stock)} /> },
        { title: '名称', render: (_, row) => <Input aria-label={`方案股票名称${row.index + 1}`} disabled={busy} value={row.name} onChange={event => edit(row.index, { name: event.target.value })} /> },
        { title: '模拟数量', render: (_, row) => <InputNumber aria-label={`方案数量${row.index + 1}`} disabled={busy} min={0.00000001} value={row.amount} onChange={value => edit(row.index, { amount: typeof value === 'number' ? value : undefined })} /> },
        { title: '模拟成本（原币种）', render: (_, row) => <InputNumber aria-label={`方案成本${row.index + 1}`} disabled={busy} min={0.00000001} value={row.unitPrice} onChange={value => edit(row.index, { unitPrice: typeof value === 'number' ? value : undefined })} /> },
        { title: '操作', render: (_, row) => <Button disabled={busy} onClick={() => setDraft(current => current && ({ ...current, positions: current.positions.filter((_, i) => i !== row.index) }))}>移除股票</Button> },
      ]} />
      <Button disabled={busy || (draft?.positions.length || 0) >= 50} onClick={() => setDraft(current => current && ({ ...current, positions: [...current.positions, empty()] }))} style={{ marginTop: 12 }}>增加股票</Button>
      {error && <Alert type="error" message={error} style={{ marginTop: 12 }} />}
    </Modal>
  </Card>;
}
