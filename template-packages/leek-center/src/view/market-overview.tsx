import React, { useState } from 'react';
import { Alert, Button, Card, Checkbox, Empty, Select, Space, Spin, Statistic, Table, Tag, Typography } from 'antd';
import { useHistory, useLocation } from 'react-router-dom';
import type { BoardKind, MarketIndices, MarketPage, StockChange } from '../../../../src/shared/market';
import type { RadarOverview } from '../../../../src/shared/sectorRadar';
import type { LimitSnapshot } from '../../../../src/shared/limitUp';
import { useMarketQuery, useMarketState } from '@/services/market';
import { MarketStatus, StockProfileModal } from '@/components/market/shared';
import ResearchEntry from '@/components/research-entry';
import BoardAgentEntry from '@/components/board-agent-entry';
import { marketColor, marketMoney, marketPercent } from '@/utils/market';
import { discoverBoards, DiscoveryFilter, DiscoverySort } from '@/utils/marketDiscovery';
import styles from './market-overview.module.less';
import { MarketOverviewOptions, marketOverviewOrigin, marketOverviewSearch, parseMarketOverviewSearch } from '@/utils/marketOverviewState';

const timestamp = (value?: string) => value && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '来源未提供';
const filterNotes = {
  all: '不附加指标条件；缺失值保留空缺。',
  expanding: '涨跌幅 > 0、主力净流入 > 0、上涨占比 ≥ 60%，须同时具备这三项数据。',
  persistent: '连续上涨至少 2 个已记录收盘日，须有可核对的本机收盘日期。',
  diverging: '涨跌幅 > 0、主力净流入 < 0，观察价格与资金方向的不同。',
};

function IndexOverview() {
  const query = useMarketQuery<MarketIndices>('indices', {}, 30000);
  return <Card title="A 股核心指数" size="small" className={styles.section} extra={<Button size="small" loading={query.loading} onClick={query.refresh}>刷新指数</Button>}>
    <MarketStatus result={query.result} error={query.error} />
    {query.result?.data.notes?.map(note => <Alert key={note} type="warning" showIcon message={note} style={{ marginBottom: 12 }} />)}
    {query.loading && !query.result ? <Spin /> : !query.result ? <Empty description="暂无可核对的指数行情" /> : <>
      {!!query.result.data.missingCodes.length && <Alert type="warning" showIcon message={`部分指数报价缺失：${query.result.data.missingCodes.join('、')}`} />}
      <div className={styles.indices}>{query.result.data.items.map(row => <div key={row.code} className={styles.index}>
        <Typography.Text strong>{row.name}</Typography.Text><div><Typography.Text type="secondary">{row.code}</Typography.Text></div>
        <div className={styles.quote} style={{ color: marketColor(row.percent) }}>{row.price?.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) ?? '—'}</div>
        <div style={{ color: marketColor(row.percent) }}>{marketPercent(row.percent)}</div>
        <Typography.Text type="secondary">行情（北京时间）：{timestamp(row.quoteTime)}</Typography.Text>
      </div>)}</div>
    </>}
    <Typography.Paragraph type="secondary" className={styles.note}>{query.result?.data.source || '指数行情源'}报价；各指数的成分可能重叠，不将其成交额相加作为全市场成交额。行情时间与采集时间分别展示。</Typography.Paragraph>
  </Card>;
}

function ShortTermFeedback({ includeST, onIncludeST }: { includeST: boolean; onIncludeST: (value: boolean) => void }) {
  const history = useHistory();
  const dates = useMarketQuery<string[]>('limitUpDates', {}, 60000);
  const tradeDate = dates.result?.data[0], previousDate = dates.result?.data[1];
  const intraday = !!tradeDate && Date.now() < Date.parse(tradeDate + 'T15:05:00+08:00');
  const query = useMarketQuery<LimitSnapshot>('limitMetrics', { tradeDate, previousDate }, intraday ? 30000 : 0, !!tradeDate);
  // Also verify the provider payload date before combining it with the selected calendar.
  const snapshot = query.result?.data.tradeDate === tradeDate ? query.result?.data : undefined;
  const row = snapshot && (includeST ? snapshot.includingST : snapshot.excludingST);
  return <Card title="短线样本反馈" size="small" className={styles.section} extra={<Space wrap>
    <Checkbox checked={includeST} onChange={event => onIncludeST(event.target.checked)}>包括 ST</Checkbox>
    <Button size="small" loading={dates.loading || query.loading} onClick={() => { dates.refresh(); query.refresh(); }}>刷新短线</Button>
    <Button size="small" onClick={() => history.push('/limit-up')}>查看连板与历史</Button>
  </Space>}>
    <MarketStatus result={dates.result} error={dates.error} />
    {tradeDate && <Typography.Text type="secondary">最近可用交易日 {tradeDate} · 上一交易日 {previousDate || '未提供'}</Typography.Text>}
    <MarketStatus result={snapshot ? query.result : undefined} error={query.error} />
    {!!snapshot?.issues.length && <Alert type="warning" showIcon message={snapshot.issues.join('；')} />}
    {snapshot && <Typography.Paragraph type="secondary">{snapshot.closed ? '收盘快照' : '盘中快照'} · 快照采集（北京时间）：{timestamp(snapshot.capturedAt)}</Typography.Paragraph>}
    {(dates.loading || query.loading) && !row && <Spin />}
    <div className={styles.metrics}>
      <Statistic title="涨停家数" value={row?.limitUp ?? '—'} /><Statistic title="最高连板" value={row?.highest ?? '—'} />
      <Statistic title="跌停家数" value={row?.limitDown ?? '—'} />
      <Statistic title="炸板率" value={row?.breakRate === undefined ? '—' : row.breakRate.toFixed(1) + '%'} />
      <div><Statistic title="昨日连板反馈" value={marketPercent(row?.feedback?.consecutive.mean)} />
        {row?.feedback && <Typography.Text type="secondary">报价覆盖 {row.feedback.consecutive.quoted}/{row.feedback.consecutive.total}</Typography.Text>}</div>
    </div>
    <Typography.Paragraph type="secondary" className={styles.note}>东方财富涨停及相关样本；不代表全部 A 股涨跌宽度。炸板率为炸板/(涨停+炸板)，昨日反馈按上一交易日对应样本在本交易日的已覆盖报价求均值。日期不可用时不以本机日期补齐。</Typography.Paragraph>
  </Card>;
}

function SectorDiscovery({ options, onChange }: { options: MarketOverviewOptions; onChange: (value: Partial<MarketOverviewOptions>) => void }) {
  const { kind, filter, sort, onlyFollowed } = options;
  const state = useMarketState(); const history = useHistory();
  const query = useMarketQuery<RadarOverview>('sectorRadar', {}, 60000);
  const data = query.result?.data;
  const result = discoverBoards(data, kind, filter, sort, onlyFollowed ? state.followedBoards : undefined);
  const origin = marketOverviewOrigin(marketOverviewSearch(options));
  return <Card title="题材与行业发现" size="small" className={styles.section} extra={<Button size="small" loading={query.loading} onClick={query.refresh}>刷新板块</Button>}>
    <MarketStatus result={query.result} error={query.error} />
    {data?.partial && <Alert type="warning" showIcon message="板块源返回不完整，以下仅为已取得样本。" />}
    {!!data?.errors.length && <Alert type="warning" showIcon message={data.errors.join('；')} />}
    <div className={styles.controls}>
      <Select aria-label="发现分类" value={kind} onChange={(kind: BoardKind) => onChange({ kind })} style={{ width: 100 }} options={[{ value: 'industry', label: '行业' }, { value: 'concept', label: '概念' }]} />
      <Select aria-label="发现条件" value={filter} onChange={(filter: DiscoveryFilter) => onChange({ filter })} style={{ width: 160 }} options={[
        { value: 'all', label: '全部样本' }, { value: 'expanding', label: '价格、资金与宽度同向' },
        { value: 'persistent', label: '已记录收盘延续' }, { value: 'diverging', label: '上涨但资金流出' },
      ]} />
      <Select aria-label="发现排序" value={sort} onChange={(sort: DiscoverySort) => onChange({ sort })} style={{ width: 160 }} options={[
        { value: 'percent', label: '按涨跌幅降序' }, { value: 'flow', label: '按主力净流入降序' },
        { value: 'breadth', label: '按上涨占比降序' }, { value: 'streak', label: '按收盘延续天数降序' },
      ]} />
      <Checkbox checked={onlyFollowed} onChange={event => onChange({ onlyFollowed: event.target.checked })}>只看关注板块</Checkbox>
      <Button size="small" onClick={() => history.push('/sector-boards?kind=' + kind, origin)}>完整板块页</Button>
    </div>
    <Typography.Paragraph type="secondary">{filterNotes[filter]} 当前匹配 {result.matched}/{result.total} 个板块，最多展示前 10 个；这是条件筛选，不是题材主线认定或买卖建议。</Typography.Paragraph>
    <Table size="small" rowKey={row => row.board.kind + ':' + row.board.code} dataSource={result.rows} loading={query.loading && !data} pagination={false} scroll={{ x: 720 }} columns={[
      { title: '板块', key: 'name', render: (_, { board }) => <Button type="link" onClick={() => history.push(`/sector-boards/${board.code}?kind=${kind}`, origin)}>{board.name} {board.code}</Button> },
      { title: '涨跌幅', key: 'percent', render: (_, { board }) => <span style={{ color: marketColor(board.percent) }}>{marketPercent(board.percent)}</span> },
      { title: '主力净流入', key: 'flow', render: (_, { board }) => <span style={{ color: marketColor(board.netInflow) }}>{marketMoney(board.netInflow)}</span> },
      { title: '上涨占比', key: 'breadth', render: (_, { metric }) => metric?.breadthPercent === undefined ? '—' : metric.breadthPercent.toFixed(1) + '%' },
      { title: '已记录收盘延续', key: 'streak', render: (_, { metric }) => !data?.radar?.closedDate || metric?.positiveDays === undefined ? '记录不足' : `${metric.incompleteStreak ? '≥ ' : ''}${metric.positiveDays} 天` },
      { title: '研究', key: 'research', render: (_, { board }) => <BoardAgentEntry code={board.code} /> },
    ]} />
    <Typography.Paragraph type="secondary" className={styles.note}>东方财富行业/概念口径。上涨占比 = 上涨/(上涨+下跌)，不含平盘；概念成分可能重叠。收盘延续截至 {data?.radar?.closedDate || '本机尚无可核对日期'}，≥ 表示历史记录不足、仅为天数下界；盘中涨幅不能证明收盘延续。</Typography.Paragraph>
    {data?.radar?.notes.map((note, index) => <Typography.Paragraph type="secondary" key={index}>{note}</Typography.Paragraph>)}
  </Card>;
}

function WatchlistChanges({ onlyWatched, onOnlyWatched }: { onlyWatched: boolean; onOnlyWatched: (value: boolean) => void }) {
  const [selected, setSelected] = useState<string>();
  const state = useMarketState(); const history = useHistory();
  const query = useMarketQuery<MarketPage<StockChange>>('changes', { direction: 'all', page: 1 }, 30000);
  const sample = query.result?.data.items || [];
  const rows = sample.filter(row => !onlyWatched || state.watchedCodes.some(code => code.toLowerCase() === row.code.toLowerCase())).slice(0, 12);
  return <Card title="自选关联与最新异动" size="small" className={styles.section} extra={<Space wrap>
    <Checkbox checked={onlyWatched} onChange={event => onOnlyWatched(event.target.checked)}>只看自选异动</Checkbox>
    <Button size="small" loading={query.loading} onClick={query.refresh}>刷新异动</Button>
    <Button size="small" onClick={() => history.push('/stock-changes')}>完整异动页</Button>
  </Space>}>
    <MarketStatus result={query.result} error={query.error} />
    {query.result?.data.partial && <Alert type="warning" showIcon message="异动记录不完整，以下为已解析样本。" />}
    <Typography.Paragraph type="secondary">东方财富最新一页最多 100 条，当前筛选 {rows.length} 条（最多展示 12 条），不代表全部自选都没有其他异动。源未提供日期时只显示时分秒，不以本机日期代替交易日。</Typography.Paragraph>
    <Table size="small" rowKey="id" dataSource={rows} loading={query.loading && !query.result} pagination={false} scroll={{ x: 640 }} locale={{ emptyText: '当前样本未发现匹配异动' }} columns={[
      { title: '股票', key: 'name', render: (_, row) => <Button type="link" onClick={() => setSelected(row.code)}>{row.name} {row.code}</Button> },
      { title: '信号', dataIndex: 'label', render: (value, row) => <Tag color={row.direction === 'up' ? 'red' : 'green'}>{value}</Tag> },
      { title: '源时间', key: 'time', render: (_, row) => `${row.date || '日期未提供'} ${row.time}` },
      { title: '研究', key: 'research', render: (_, row) => <ResearchEntry code={row.code} name={row.name} /> },
    ]} />
    <StockProfileModal code={selected} onClose={() => setSelected(undefined)} />
  </Card>;
}

export default function MarketOverview() {
  const history = useHistory(); const location = useLocation(); const options = parseMarketOverviewSearch(location.search);
  const update = (patch: Partial<MarketOverviewOptions>) => {
    if (history.location.pathname.replace(/\/+$/, '') !== '/market-overview') return;
    const next = { ...parseMarketOverviewSearch(history.location.search), ...patch };
    history.replace({ ...history.location, search: marketOverviewSearch(next) });
  };
  return <div className={styles.page}>
    <div className={styles.header}><div><Typography.Title level={3} style={{ margin: 0 }}>行情总览与题材发现</Typography.Title>
      <Typography.Text type="secondary">指数、板块、短线与异动分别采集，保留各自时间和覆盖范围；不同模块不拼接为同一时点的市场结论。</Typography.Text></div></div>
    <IndexOverview /><ShortTermFeedback includeST={options.includeST} onIncludeST={includeST => update({ includeST })} />
    <SectorDiscovery options={options} onChange={update} /><WatchlistChanges onlyWatched={options.onlyWatched} onOnlyWatched={onlyWatched => update({ onlyWatched })} />
  </div>;
}
