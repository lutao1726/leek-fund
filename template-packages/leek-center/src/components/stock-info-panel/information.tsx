import React, { useEffect, useState } from 'react';
import { Alert, Button, Card, Empty, Input, List, Radio, Space, Spin, Tabs, Typography } from 'antd';
import { postMessage } from '@/utils/common';
import type { LockupScope, StockInformationKind, StockInformationPage } from '../../../../../src/shared/stockInformation';
import { isMainlandStock, STOCK_INFORMATION_LABELS } from '../../../../../src/shared/stockInformation';
import { requestStockInformation, requestWatchEvents, requestWatchLockups } from './information-service';
import StockEventAgentEntry from '../stock-event-agent-entry';
import StockEventCoverage from '../stock-event-coverage';
import FinancialComparison from './financial-comparison';
import InformationExport from './information-export';

export function InformationList({ code, kind, watchlist = false, visible = true }: { code: string; kind: StockInformationKind; watchlist?: boolean; visible?: boolean }) {
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [lockupScope, setLockupScope] = useState<LockupScope>('all');
  const [financialView, setFinancialView] = useState('list');
  const [response, setResponse] = useState<{ key: string; data: StockInformationPage }>();
  const queryKey = JSON.stringify([code, kind, page, watchlist, visible, lockupScope]);
  const result = response?.key === queryKey ? response.data : undefined;
  const [category, setCategory] = useState('全部');
  const [keyword, setKeyword] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const invalidRange = !!from && !!to && from > to;
  const filtering = kind === 'events' && (category !== '全部' || !!keyword.trim() || !!from || !!to);
  const items = result?.items.filter(item => {
    if (kind !== 'events') return true;
    if (invalidRange || (category !== '全部' && item.category !== category)) return false;
    const date = item.publishedAt.slice(0, 10);
    if ((from || to) && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || (from && date < from) || (to && date > to))) return false;
    const haystack = [item.title, item.summary, item.stockCode, item.stockName, item.category, ...(item.fields || []).map(value => `${value.label} ${value.value}`)].join(' ').toLowerCase();
    return haystack.includes(keyword.trim().toLowerCase());
  }) || [];
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    if (!visible) return () => controller.abort();
    setLoading(true); setError(''); setResponse(undefined);
    const request = watchlist ? (kind === 'lockups' ? requestWatchLockups : requestWatchEvents)(page, revision > 0, controller.signal) : requestStockInformation(code, kind, page, revision > 0, controller.signal, kind === 'lockups' ? lockupScope : 'all');
    request.then(data => {
      if (!controller.signal.aborted) setResponse({ key: queryKey, data });
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason?.message || '资讯获取失败，请稍后重试');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [code, kind, page, revision, watchlist, visible, queryKey, lockupScope]);
  return <div>
    <Space wrap style={{ marginBottom: 12 }}>
      <Button disabled={loading || !visible} onClick={() => setRevision(value => value + 1)}>刷新</Button>
      <InformationExport key={`${queryKey}:${result?.exportId || ''}`} exportId={result?.exportId} recordIds={items.map(item => item.id)} disabled={loading || !visible} />
      <Typography.Text type="secondary">{({ news: '东财关键词检索；关联内容需核实', announcements: '巨潮公告索引；打开原文查看完整披露', events: '预告和回购计划不等于实际完成；各类资料各自分页；质押按统计日', financials: '报告期与披露日分开；累计数非单季度，金额为原币种元', reports: '机构评级和预测EPS不是实际业绩；未读取PDF正文', lockups: '计划解禁日非披露日；本批数量与实际可流通分列，解禁不等于减持；未来安排可能缺失' })[kind]}</Typography.Text>
      {result && <Typography.Text type="secondary">采集于 {new Date(result.fetchedAt).toLocaleString('zh-CN')}</Typography.Text>}
    </Space>
    {kind === 'financials' && <Radio.Group aria-label="财报展示方式" value={financialView} onChange={event => setFinancialView(event.target.value)} style={{ marginBottom: 12 }}>
      <Radio.Button value="list">逐期列表</Radio.Button><Radio.Button value="comparison">报告期对比</Radio.Button>
    </Radio.Group>}
    {kind === 'lockups' && <Space direction="vertical" style={{ display: 'flex', marginBottom: 12 }}>
      {!watchlist && <Radio.Group aria-label="解禁查询范围" value={lockupScope} onChange={event => { setLockupScope(event.target.value); setPage(1); setRevision(0); }}>
        <Radio.Button value="all">全部安排</Radio.Button><Radio.Button value="upcoming">未来90天</Radio.Button>
      </Radio.Group>}
      <Typography.Text type="secondary">未来窗口由来源端按查询发起时的北京时间筛选，含当日与截止日；每页最多20条，空列表不代表没有解禁安排。</Typography.Text>
      {result?.dateRange && <Typography.Text>本次窗口：{result.dateRange.from} 至 {result.dateRange.to}（北京时间）</Typography.Text>}
    </Space>}
    {kind === 'events' && <Space direction="vertical" style={{ display: 'flex', marginBottom: 12 }}>
      <Radio.Group aria-label="事件类型" value={category} onChange={event => setCategory(event.target.value)}>
        {['全部', '业绩预告', '股东增减持', '股票回购', '机构调研', '股权质押'].map(value => <Radio.Button key={value} value={value}>{value}</Radio.Button>)}
      </Radio.Group>
      <Space wrap>
        <Input aria-label="事件关键词" placeholder="股票、标题或事件内容" maxLength={100} allowClear value={keyword} onChange={event => setKeyword(event.target.value)} style={{ width: 220 }} />
        <label>披露/统计日期从 <Input aria-label="来源起始日期" type="date" value={from} onChange={event => setFrom(event.target.value)} style={{ width: 150 }} /></label>
        <label>至 <Input aria-label="来源结束日期" type="date" value={to} onChange={event => setTo(event.target.value)} style={{ width: 150 }} /></label>
        <Button disabled={!filtering} onClick={() => { setCategory('全部'); setKeyword(''); setFrom(''); setTo(''); }}>清除筛选</Button>
      </Space>
      <Typography.Text type="secondary">筛选仅作用于已加载的当前{watchlist ? '批次' : '页'}，不增加取数；日期按记录标注的披露日或统计日筛选，不代表事件发生日。解读此事件仅准备 AI 草稿，发送后才调用模型。</Typography.Text>
      {result && <Typography.Text>当前{watchlist ? '批次' : '页'}匹配 {items.length} / {result.items.length} 条</Typography.Text>}
      {invalidRange && <Alert type="warning" showIcon message="来源起始日期不能晚于结束日期" />}
    </Space>}
    {error && <Alert type="error" showIcon message={error} description="请刷新重试；获取失败不代表没有新闻或公告。" />}
    {result?.warning && <Alert type="warning" showIcon message={result.warning} />}
    {(kind === 'events' || (watchlist && kind === 'lockups')) && result && <StockEventCoverage key={queryKey} snapshot={result} watchlist={watchlist} />}
    {result?.notes?.map(note => <Typography.Paragraph key={note} type="secondary">{note}</Typography.Paragraph>)}
    <Spin spinning={loading}>
      {result && kind === 'financials' && financialView === 'comparison' && <FinancialComparison items={items} />}
      {result && !(kind === 'financials' && financialView === 'comparison') && <List dataSource={items} locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={filtering ? '当前已加载记录无匹配，请调整筛选或继续翻页；不代表没有相关事件' : kind === 'news' ? '本页未返回新闻，不代表没有相关新闻' : kind === 'lockups' && (watchlist || lockupScope === 'upcoming') ? watchlist ? '本批次窗口内的已加载来源未返回解禁记录，不代表没有解禁安排' : '本窗口的当前页未返回解禁记录，不代表没有解禁安排' : `本页暂无${STOCK_INFORMATION_LABELS[kind]}`} /> }}
        renderItem={item => <List.Item key={item.id} actions={kind === 'events' && isMainlandStock(watchlist ? item.stockCode : code) ? [<StockEventAgentEntry key={`${item.id}:${result.fetchedAt}`} code={watchlist ? item.stockCode! : code}
          id={watchlist && item.id.startsWith(`${item.stockCode}:`) ? item.id.slice(item.stockCode!.length + 1) : item.id} page={watchlist ? 1 : page} fetchedAt={item.snapshotFetchedAt || result.fetchedAt} />] : undefined}>
          <List.Item.Meta title={item.url ? <Button type="link" style={{ padding: 0, whiteSpace: 'normal', height: 'auto', textAlign: 'left' }}
            onClick={() => postMessage('openStockInformation', { url: item.url })}>{item.title}</Button> : item.title}
            description={<div>{watchlist && <Typography.Text strong>{item.stockName} {item.stockCode}</Typography.Text>}<div>{item.source} · {item.dateLabel || '披露/发布时间'}：{item.publishedAt ? (/Z$/.test(item.publishedAt) ? new Date(item.publishedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : item.publishedAt) : '未知'} {item.category}</div>
              {item.reportPeriod && <div>报告期：{item.reportPeriod}</div>}
              {item.summary && <Typography.Paragraph style={{ marginBottom: 0 }}>{item.summary}</Typography.Paragraph>}
              {item.fields?.map(value => <div key={value.label}>{value.label}：{value.value}</div>)}</div>} />
        </List.Item>} />}
      {loading && <div style={{ minHeight: 60 }} />}
    </Spin>
    <Space style={{ marginTop: 12 }}>
      <Button disabled={loading || !visible || page === 1} onClick={() => { setRevision(0); setPage(value => value - 1); }}>{watchlist ? '上一批' : '上一页'}</Button>
      <span>第 {page} {watchlist ? '批' : '页'}</span>
      <Button disabled={loading || !visible || !result?.hasMore || page >= 100} onClick={() => { setRevision(0); setPage(value => value + 1); }}>{watchlist ? '下一批' : '下一页'}</Button>
    </Space>
  </div>;
}

export default function StockInformation({ code }: { code: string }) {
  if (!isMainlandStock(code)) return <Card title="个股资料"><Empty description="公司资料仅支持沪深北股票；指数、基金及港美股不适用" /></Card>;
  return <Card title="个股资料" style={{ marginTop: 12 }}>
    <Tabs defaultActiveKey="news" destroyInactiveTabPane>
      {(Object.keys(STOCK_INFORMATION_LABELS) as StockInformationKind[]).map(kind => <Tabs.TabPane tab={STOCK_INFORMATION_LABELS[kind]} key={kind}>
        <InformationList key={`${code}:${kind}`} code={code} kind={kind} />
      </Tabs.TabPane>)}
    </Tabs>
  </Card>;
}
