import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Checkbox, Empty, Progress, Select, Space, Spin, Statistic, Table, Tag, Typography } from 'antd';
import type { LimitSnapshot, LimitUpPool, MarketBreadth } from '../../../../src/shared/limitUp';
import { rankLimitTopics, summarizeLimitUp } from '@/utils/limitUp';
import { StockProfileModal } from '@/components/market/shared';
import { marketClient, useMarketQuery } from '@/services/market';
import { marketColor, marketMoney, marketPercent } from '@/utils/market';
import styles from './limit-up.module.less';

function shanghaiTime(value: string) {
  return new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
}

const metrics = [
  { name: '涨停家数', value: (row: MarketBreadth) => row.limitUp },
  { name: '最高连板', value: (row: MarketBreadth) => row.highest },
  { name: '炸板率', value: (row: MarketBreadth) => row.breakRate, percent: true },
  { name: '昨日连板反馈', value: (row: MarketBreadth) => row.feedback?.consecutive.mean, percent: true },
];

function LimitHistory({ rows, includeST, loading, error, backfill }: {
  rows: LimitSnapshot[];
  includeST: boolean;
  loading: boolean;
  error?: string;
  backfill: () => void;
}) {
  const [metric, setMetric] = useState(0);
  const selected = metrics[metric];
  const points = rows.slice(0, 30).reverse().map(row => ({
    date: row.tradeDate,
    value: selected.value(includeST ? row.includingST : row.excludingST),
  }));
  const scale = Math.max(1, ...points.map(point => Math.abs(point.value ?? 0)));
  return <Card title="每日情绪时间轴" size="small" className={styles.history} extra={
    <Space wrap><Select aria-label="历史指标" value={metric} onChange={setMetric} style={{ width: 144 }}
      options={metrics.map((item, index) => ({ label: item.name, value: index }))} />
      <Button size="small" loading={loading} onClick={backfill}>补齐最近数据</Button></Space>
  }>
    {error && <Alert type="warning" showIcon message={error} />}
    {!points.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无收盘快照，可补齐最近数据" /> :
      <div className={styles.timeline} role="list" aria-label={selected.name + '历史走势'}>
        {points.map(({ date, value }) => <div className={styles.timelinePoint} key={date} role="listitem" title={date}>
          <strong>{value === undefined ? '—' : selected.percent ? `${value.toFixed(1)}%` : value}</strong>
          <div className={styles.timelineTrack}>
            {value !== undefined && <div className={value < 0 ? styles.negativeBar : styles.positiveBar}
              style={{ height: `${Math.max(2, Math.abs(value) / scale * 49)}%` }} />}
          </div>
          <span>{date.slice(5)}</span>
        </div>)}
      </div>}
    <Typography.Text type="secondary">展示已保存的收盘快照，每次最多补齐 4 个最近交易日。缺失项以「—」显示。</Typography.Text>
  </Card>;
}

function Ladder({ tradeDate, previousDate, latest, includeST, refreshHistory }: {
  tradeDate: string;
  previousDate?: string;
  latest: boolean;
  includeST: boolean;
  refreshHistory: () => void;
}) {
  const [selectedStock, setSelectedStock] = useState<string>();
  const [topicMode, setTopicMode] = useState<'industry' | 'concept'>('industry');
  const [topic, setTopic] = useState<string>();
  const current = useMarketQuery<LimitUpPool>('limitUpPool', { tradeDate }, latest ? 30000 : 0);
  const previous = useMarketQuery<LimitUpPool>('limitUpPool', { tradeDate: previousDate }, 0, !!previousDate);
  const intraday = Date.now() < Date.parse(tradeDate + 'T15:05:00+08:00');
  const market = useMarketQuery<LimitSnapshot>('limitMetrics', { tradeDate, previousDate }, latest && intraday ? 30000 : 0);
  const concepts = useMarketQuery<Record<string, string[]>>('limitConcepts', { tradeDate }, 0, topicMode === 'concept');
  const snapshot = market.result?.data;
  const breadth = snapshot && (includeST ? snapshot.includingST : snapshot.excludingST);
  const savedAt = snapshot?.closed && !snapshot.issues.length ? snapshot.capturedAt : undefined;
  useEffect(() => { if (savedAt) refreshHistory(); }, [savedAt, refreshHistory]);
  const pool = current.result?.data;
  const previousResult = previous.result;
  const previousClosed = previousResult &&
    Date.parse(previousResult.fetchedAt) >= Date.parse(previousResult.data.tradeDate + 'T15:00:00+08:00');
  const previousPool = previousClosed ? previousResult?.data : undefined;
  const summary = pool && summarizeLimitUp(pool, previousPool, includeST);
  const labels = (stock: NonNullable<typeof summary>['stocks'][number]) => topicMode === 'industry'
    ? [stock.industry || '未分类'] : concepts.result?.data[stock.code] ?? [];
  const topics = summary ? rankLimitTopics(summary.stocks, labels) : [];
  const covered = summary?.stocks.filter(stock => labels(stock).length).length ?? 0;
  const promotionPending = !!previousDate && !previousResult && !previous.error;
  const promotionUnavailable = !previousPool || previousPool.partial || pool?.partial;
  const refresh = () => {
    current.refresh();
    previous.refresh();
    market.refresh();
    if (topicMode === 'concept') concepts.refresh();
  };
  const currentError = current.error || current.result?.error;

  return <>
    <div className={styles.status}>
      <Typography.Text type="secondary">
        东方财富涨停池 · {tradeDate}{current.result && ` · 北京时间 ${shanghaiTime(current.result.fetchedAt)} 采集`}
        {current.result?.stale || (current.error && pool) ? ' · 缓存快照' : ''}
      </Typography.Text>
      <Button onClick={refresh} loading={current.loading || previous.loading || market.loading}>刷新盘面</Button>
    </div>
    {currentError && <Alert type={pool ? 'warning' : 'error'} showIcon message={currentError} />}
    {pool?.partial && <Alert type="warning" showIcon message="涨停池返回不完整，梯队仅展示已识别个股，晋级率暂不可算。" />}
    {!summary && current.loading && <div className={styles.loading}><Spin tip="正在加载涨停池" /></div>}
    {summary && <>
      <div className={styles.metrics}>
        <Card size="small"><Statistic title="涨停家数" value={summary.count} /></Card>
        <Card size="small"><Statistic title="连板家数" value={summary.consecutive} /><Typography.Text type="secondary">首板 {summary.firstBoards} 家</Typography.Text></Card>
        <Card size="small"><Statistic title="最高连板" value={summary.maxStreak ?? '—'} suffix={summary.maxStreak ? '板' : undefined} /></Card>
        <Card size="small"><Statistic title="开板后回封" value={summary.reopened ?? '—'} /></Card>
        <Card size="small"><Statistic title="涨停股成交额" value={marketMoney(summary.turnover)} /><Typography.Text type="secondary">当前涨停池内成交额合计</Typography.Text></Card>
      </div>
      <Card title="盘面反馈" size="small" className={styles.history} loading={market.loading && !breadth}
        extra={snapshot && <Typography.Text type="secondary">{snapshot.closed ? '收盘快照' : '盘中快照'} · {shanghaiTime(snapshot.capturedAt)}</Typography.Text>}>
        {(market.error || market.result?.error || !!snapshot?.issues.length) && <Alert type="warning" showIcon
          message={market.error || market.result?.error || snapshot?.issues.join('、')} />}
        <div className={styles.metrics}>
          <Statistic title="炸板家数" value={breadth?.broken ?? '—'} />
          <Statistic title="跌停家数" value={breadth?.limitDown ?? '—'} />
          <Statistic title={snapshot?.closed ? '最终炸板率' : '盘中炸板率'} value={breadth?.breakRate === undefined ? '—' : `${breadth.breakRate.toFixed(1)}%`} />
          {(['all', 'consecutive'] as const).map((group, index) => {
            const feedback = breadth?.feedback?.[group];
            return <div key={group}>
              <Statistic title={index === 0 ? '昨日涨停反馈' : '昨日连板反馈'} value={marketPercent(feedback?.mean)} />
              {feedback && <Typography.Text type="secondary">报价覆盖 {feedback.quoted}/{feedback.total}</Typography.Text>}
            </div>;
          })}
        </div>
        <Typography.Text type="secondary">炸板率按炸板家数除以涨停与炸板家数之和计算。反馈按上一交易日对应样本在本交易日的涨跌幅取均值。</Typography.Text>
      </Card>
      <div className={styles.panels}>
        <Card title="连板梯队" size="small" extra={topic && <Tag closable onClose={() => setTopic(undefined)}>{topic}</Tag>}>
          {(topic ? !topics.some(item => item.name === topic) : !summary.ladder.length) &&
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前筛选下暂无涨停股" />}
          {summary.ladder.map(level => ({ ...level, items: level.items.filter(stock => !topic || labels(stock).includes(topic)) }))
            .filter(level => level.items.length > 0).map(level => <section key={level.streak} className={styles.level}>
            <Typography.Title level={5}>{level.streak === 1 ? '首板' : `${level.streak} 板`} <Typography.Text type="secondary">· {level.items.length} 家</Typography.Text></Typography.Title>
            <div className={styles.stocks}>
              {level.items.map(stock => <div className={styles.stock} key={stock.code}>
                <div className={styles.stockHeading}>
                  <Button type="link" onClick={() => setSelectedStock(stock.code)}>{stock.name}</Button>
                  <strong style={{ color: marketColor(stock.percent) }}>{marketPercent(stock.percent)}</strong>
                </div>
                <div className={styles.stockMeta}>
                  <Typography.Text type="secondary">{stock.code.toUpperCase()}</Typography.Text>
                  {stock.industry && <Tag>{stock.industry}</Tag>}
                  {stock.isST && <Tag>ST</Tag>}
                </div>
                <Typography.Text type="secondary">
                  首封 {stock.firstSeal ?? '—'} · 末封 {stock.lastSeal ?? '—'} · 开板 {stock.openCount ?? '—'} 次
                </Typography.Text>
              </div>)}
            </div>
          </section>)}
        </Card>
        <Space direction="vertical" style={{ width: '100%' }} size={16}>
        <Card title="封板晋级" size="small">
          <Space direction="vertical" style={{ width: '100%' }}>
            {previousDate && <Typography.Text type="secondary">{previousDate} → {tradeDate}</Typography.Text>}
            {promotionPending ? <Spin size="small" tip="正在读取上一交易日" /> :
              promotionUnavailable ? <Alert type="warning" showIcon message="晋级率暂不可算"
                description={previous.error || previousResult?.error || '需要两份完整涨停池及上一交易日的收盘后快照。'} /> :
              summary.promotions.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="上一交易日无符合筛选的涨停股" /> :
              summary.promotions.map(({ from, base, advanced }) => <div key={from}>
                <div className={styles.promotionLabel}><strong>{from} 进 {from + 1}</strong><span>{advanced}/{base}</span></div>
                <Progress percent={Math.round(advanced / base * 1000) / 10} size="small" />
              </div>)}
            {previousPool && (previousResult?.stale || previous.error) && <Typography.Text type="warning">上一交易日使用缓存快照。</Typography.Text>}
            <Typography.Text type="secondary">分母为上一交易日对应板数的涨停家数。个股本交易日仍在涨停池且连板数增加一板，计为晋级。盘中数据会变化。</Typography.Text>
          </Space>
        </Card>
        <Card title="涨停题材热度" size="small" extra={<Select aria-label="热度分类" value={topicMode} style={{ width: 85 }}
          options={[{ value: 'industry', label: '行业' }, { value: 'concept', label: '概念' }]}
          onChange={value => { setTopicMode(value); setTopic(undefined); }} />}>
          {topicMode === 'concept' && <>
            {(concepts.error || concepts.result?.error) && <Alert type="warning" showIcon message={concepts.error || concepts.result?.error} />}
            <Typography.Paragraph type="secondary">按东方财富当前概念标签归类，标签覆盖 {covered}/{summary.count}。同一股票可计入多个概念。</Typography.Paragraph>
          </>}
          <Table size="small" rowKey="name" dataSource={topics} loading={topicMode === 'concept' && concepts.loading}
            pagination={{ pageSize: 8, hideOnSinglePage: true }}
            columns={[
              { title: topicMode === 'industry' ? '行业' : '概念', dataIndex: 'name',
                render: name => <Button type="link" size="small" onClick={() => setTopic(name === topic ? undefined : name)}>{name}</Button> },
              { title: '涨停', dataIndex: 'count' },
              { title: '连板', dataIndex: 'consecutive' },
              { title: '最高板', dataIndex: 'highest' },
            ]} />
        </Card>
        </Space>
      </div>
    </>}
    <StockProfileModal code={selectedStock} onClose={() => setSelectedStock(undefined)} />
  </>;
}

export default function LimitUp() {
  const [selection, setSelection] = useState('latest');
  const [includeST, setIncludeST] = useState(false);
  const sessions = useMarketQuery<string[]>('limitUpDates', {}, 60000);
  const history = useMarketQuery<LimitSnapshot[]>('limitHistory', {}, 0);
  const backfillRequest = useRef<AbortController>();
  const [backfilling, setBackfilling] = useState(false);
  const [backfillError, setBackfillError] = useState('');
  useEffect(() => () => backfillRequest.current?.abort(), []);
  const backfill = async () => {
    if (backfillRequest.current) return;
    const controller = new AbortController();
    backfillRequest.current = controller;
    setBackfilling(true);
    setBackfillError('');
    try {
      const { missed } = await marketClient.request<{ missed: string[] }>(
        'backfillLimitHistory', {}, 'limit-history-backfill', controller.signal,
      );
      if (missed.length) setBackfillError(`部分交易日暂未取得完整数据 · ${missed.join('、')}`);
      history.refresh();
    } catch (error) {
      if (!controller.signal.aborted && (error as Error).name !== 'AbortError') setBackfillError((error as Error).message);
    } finally {
      backfillRequest.current = undefined;
      if (!controller.signal.aborted) setBackfilling(false);
    }
  };
  const dates = sessions.result?.data ?? [];
  const selectedIndex = dates.indexOf(selection);
  const dateIndex = selectedIndex >= 0 ? selectedIndex : 0;
  const tradeDate = dates[dateIndex];
  const sessionError = sessions.error || sessions.result?.error;

  return <div className={styles.page}>
    <div className={styles.header}>
      <div>
        <Typography.Title level={3} style={{ margin: 0 }}>短线连板</Typography.Title>
        <Typography.Text type="secondary">A 股涨停池、连板梯队和相邻交易日晋级</Typography.Text>
      </div>
      <Space wrap>
        <Select aria-label="交易日" style={{ minWidth: 160 }} value={selectedIndex >= 0 ? selection : 'latest'} onChange={setSelection}
          options={[{ value: 'latest', label: '最近交易日' }, ...dates.map(date => ({ value: date, label: date }))]} />
        <Checkbox checked={includeST} onChange={event => setIncludeST(event.target.checked)}>显示 ST</Checkbox>
      </Space>
    </div>
    {sessionError && <Alert type={tradeDate ? 'warning' : 'error'} showIcon message={sessionError}
      action={<Button size="small" loading={sessions.loading} onClick={sessions.refresh}>重试交易日</Button>} />}
    <LimitHistory rows={history.result?.data ?? []} includeST={includeST} loading={backfilling}
      error={backfillError || history.error} backfill={() => { void backfill(); }} />
    {tradeDate ? <Ladder key={tradeDate} tradeDate={tradeDate} previousDate={dates[dateIndex + 1]}
      latest={dateIndex === 0} includeST={includeST} refreshHistory={history.refresh} /> :
      sessions.loading && <div className={styles.loading}><Spin tip="正在获取交易日" /></div>}
  </div>;
}
