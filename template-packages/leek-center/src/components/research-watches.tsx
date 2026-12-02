import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Collapse, List, Modal, Popconfirm, Space, Spin, Tag, Typography } from 'antd';
import type { ResearchWatchRule, ResearchWatchView } from '../../../../src/shared/researchWatch';
import { postMessage } from '@/utils/common';
import { contextLabel } from './research-context';

const time = (value?: number) => value === undefined ? '未提供' : new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
const reviewLabels = { supported: '逻辑得到支持（人工）', invalidated: '逻辑被推翻（人工）', uncertain: '证据不足（人工）' };
const checkLabels = { sampled: '已采样', unavailable: '数据不可用', paused: '核验已暂停', matched: '价格规则命中', expired: '观察已到期' };
let requestSequence = 0;

export default function ResearchWatches({ rules, onReport, availableReports, editable = false }: {
  rules: ResearchWatchView[];
  onReport: (id: string) => void;
  availableReports?: string[];
  editable?: boolean;
}) {
  const [opened, setOpened] = useState<string>();
  const [detail, setDetail] = useState<ResearchWatchRule>();
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const pending = useRef<{ id: string; requestId: string }>();
  const close = () => { pending.current = undefined; setOpened(undefined); setDetail(undefined); setBusy(false); setError(''); };
  const load = (id: string) => {
    const requestId = `${Date.now().toString(36)}-${++requestSequence}`;
    pending.current = { id, requestId }; setOpened(id); setBusy(true); setError('');
    setDetail(current => current?.id === id ? current : undefined);
    postMessage('getResearchWatch', { id, requestId });
  };
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const { command, data } = event.data || {};
      if (command !== 'researchWatchDetail' || !pending.current || data?.id !== pending.current.id || data?.requestId !== pending.current.requestId) return;
      pending.current = undefined; setBusy(false);
      if (data.error || data.rule?.id !== data.id) { setError(data.error || '复盘详情返回异常，请重试'); return; }
      setDetail(data.rule); setError('');
    };
    window.addEventListener('message', receive);
    return () => { pending.current = undefined; window.removeEventListener('message', receive); };
  }, []);
  useEffect(() => { if (opened && !rules.some(rule => rule.id === opened)) close(); }, [opened, rules]);
  return <>
    <Typography.Paragraph type="secondary">自动核验只判断价格规则；研究逻辑由人工复盘记录。编辑器关闭、预警关闭或数据缺失时无法连续核验。盘中每分钟采样，收盘核对最近可用交易日，不补跑离线期间全部交易日。</Typography.Paragraph>
    <Typography.Paragraph type="secondary">最多保留 100 条规则，新增时优先保留待核验规则；需长期留存的复盘可导出档案。</Typography.Paragraph>
    <List size="small" pagination={{ pageSize: 5, hideOnSinglePage: true }} dataSource={rules} rowKey="id" renderItem={rule => {
      const state = rule.state || (rule.match ? 'matched' : rule.expiredAt !== undefined ? 'expired' : 'pending');
      return <List.Item style={{ display: 'block' }}>
        <Space wrap><strong>{rule.name}</strong>
          {rule.section && <Tag>{rule.section === 'invalidation' ? '失效条件' : '观察条件'}</Tag>}
          <Tag color={state === 'matched' ? 'green' : state === 'expired' ? 'orange' : 'blue'}>{state === 'matched' ? '价格规则已命中' : state === 'expired' ? '已到期 · 未记录触发' : '待核验'}</Tag>
          <span>{rule.mode === 'cross' ? (rule.direction === 'up' ? '盘中上穿' : '盘中下穿') : (rule.direction === 'up' ? '收盘 ≥' : '收盘 ≤')} {rule.threshold}</span>
          {rule.match && <span>{rule.match.tradeDate} · {rule.match.price}</span>}
        </Space>
        <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', margin: '8px 0' }}>{rule.condition}</Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 6 }}>截止：{rule.expiresAt === undefined ? '未设期限（历史规则）' : time(rule.expiresAt)}
          {rule.lastCheck && <> · 最近核验：{checkLabels[rule.lastCheck.outcome]} · {time(rule.lastCheck.at)}{rule.lastCheck.price !== undefined && ` · 价格 ${rule.lastCheck.price}`}</>}
        </Typography.Paragraph>
        {rule.lastCheck?.note && <Typography.Paragraph type="secondary">{rule.lastCheck.note}</Typography.Paragraph>}
        {rule.latestReview && <Typography.Paragraph><Tag>{reviewLabels[rule.latestReview.outcome]}</Tag>{rule.latestReview.note}</Typography.Paragraph>}
        <Space wrap>
          <Button type="link" disabled={rule.reportAvailable === false || (availableReports !== undefined && !availableReports.includes(rule.jobId))} onClick={() => onReport(rule.jobId)}>原报告</Button>
          <Button type="link" onClick={() => load(rule.id)}>查看复盘详情</Button>
          <Button type="link" onClick={() => postMessage('exportResearchWatch', { id: rule.id })}>导出复盘档案</Button>
          {editable && <Button type="link" onClick={() => postMessage('reviewResearchWatch', { id: rule.id })}>记录复盘</Button>}
          {editable && <Popconfirm title="移除这条观察规则及其核验、复盘记录？" onConfirm={() => postMessage('removeResearchWatch', { id: rule.id })}><Button type="link">移除</Button></Popconfirm>}
        </Space>
      </List.Item>;
    }} />
    <Modal visible={!!opened} title="研究复盘详情" width={900} onCancel={close} destroyOnClose footer={<Space>
      <Button disabled={busy} onClick={() => opened && load(opened)}>刷新复盘记录</Button>
      <Button onClick={() => opened && postMessage('exportResearchWatch', { id: opened })}>导出复盘档案</Button>
      <Button onClick={close}>关闭详情</Button>
    </Space>}>
      {error && <Alert type="error" showIcon message={error} />}
      <Spin spinning={busy}>
        {detail && <>
          <Typography.Paragraph strong>{detail.name} {detail.code}</Typography.Paragraph>
          <Typography.Paragraph style={{ whiteSpace: 'pre-wrap' }}>{detail.condition}</Typography.Paragraph>
          <Typography.Paragraph type="secondary">详情为加载时快照，可刷新查看后续核验与人工复盘记录。</Typography.Paragraph>
          <WatchArchive rule={detail} />
        </>}
      </Spin>
    </Modal>
  </>;
}

function WatchArchive({ rule }: { rule: ResearchWatchRule }) {
  return <>
        {rule.source ? <Collapse ghost defaultActiveKey={['source']}>
          <Collapse.Panel header="建立观察时的原判断快照" key="source">
            <Typography.Paragraph type="secondary">{rule.source.title} · 模型 {rule.source.model}<br />报告生成：{rule.source.generatedAt || '未提供'} · 证据采集：{rule.source.capturedAt || '未提供'}</Typography.Paragraph>
            {rule.source.plan && <Typography.Paragraph>模拟研究方案：{rule.source.plan.name} · 第{rule.source.plan.revision}版</Typography.Paragraph>}
            <Typography.Paragraph>原研究设置：{contextLabel(rule.source.context)}</Typography.Paragraph>
            <Typography.Paragraph style={{ whiteSpace: 'pre-wrap' }}>{rule.source.report.summary}</Typography.Paragraph>
            {([
              ['支持依据', rule.source.report.support], ['反对依据', rule.source.report.counter], ['后续观察条件', rule.source.report.conditions],
              ['判断失效条件', rule.source.report.invalidation], ['数据缺口与限制', rule.source.report.limitations],
            ] as [string, string[]][]).map(([title, items]) => <div key={title}><Typography.Text strong>{title}</Typography.Text>{items.map((item, index) => <Typography.Paragraph key={index} style={{ whiteSpace: 'pre-wrap' }}>{item}</Typography.Paragraph>)}</div>)}
            <Typography.Text strong>原资料索引</Typography.Text>
            {rule.source.sources.map(source => <Typography.Paragraph key={source.id}>[{source.id}] {source.title} · {source.status === 'available' ? '可用' : '缺失'}<br />数据时间：{source.asOf || '未提供'} · 采集时间：{source.fetchedAt}<br />{source.url}</Typography.Paragraph>)}
            <Typography.Paragraph type="secondary">快照保留原判断与资料索引，不包含原始资料正文。原报告删除后仍可复盘此快照；引用编号、价格命中不等于逻辑验证。</Typography.Paragraph>
          </Collapse.Panel>
        </Collapse> : <Typography.Paragraph type="secondary">历史规则未保存原判断快照，仅保留所选条件。</Typography.Paragraph>}
        {(!!rule.checks?.length || !!rule.reviews?.length) && <Collapse ghost defaultActiveKey={['history']}>
          <Collapse.Panel header="核验与复盘记录" key="history">
            <Typography.Paragraph type="secondary">保留最近 50 条采样状态记录（同状态每小时最多一条）和 20 条人工复盘。价格规则命中不等于逻辑得到验证。</Typography.Paragraph>
            {rule.checks?.map((check, index) => <Typography.Paragraph key={'check' + index}>{time(check.at)} · {checkLabels[check.outcome]}{check.tradeDate && ` · 行情日 ${check.tradeDate}`}{check.price !== undefined && ` · 价格 ${check.price}`}<br />{check.note}</Typography.Paragraph>)}
            {rule.reviews?.map((review, index) => <Typography.Paragraph key={'review' + index}>{time(review.at)} · {reviewLabels[review.outcome]}<br />{review.note}</Typography.Paragraph>)}
          </Collapse.Panel>
        </Collapse>}
  </>;
}
