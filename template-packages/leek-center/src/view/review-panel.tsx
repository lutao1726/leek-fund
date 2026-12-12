import ReviewBook from './review-book';
import React, { useEffect, useState } from 'react';
import { Alert, Button, Card, Checkbox, Empty, Input, List, Select, Space, Switch, Table, Tabs, Tag, Typography } from 'antd';
import { useHistory } from 'react-router-dom';
import { postMessage } from '@/utils/common';
import type { DailySummarySnapshot } from '../../../../src/shared/dailySummary';
import type { QuietHours } from '../../../../src/shared/quietHours';
import type { CalendarItem, Movement, historySeries, reportChanges, followupReturns } from '../../../../src/shared/reviewInsights';

export interface Extra {
  entries?: Record<string, { price: number; time: string }>;
  gaps?: string[];
  diagnostics?: { hits: number; joined: number; requests: number; failed: number; average: number; active: number; cached: number; lastSuccess: string; ai: boolean };
  codes: string[];
  quiet: QuietHours;
  movements: Movement[];
  archive: { currency: string; points: ReturnType<typeof historySeries> }[];
  changes: ReturnType<typeof reportChanges>;
  contributions: { code: string; name: string; currency: string; profit?: number; todayProfit?: number }[];
  error: string;
}
type Summary = DailySummarySnapshot & { extra: Extra };
type Calendar = { pageIndex?: number; more?: string[]; codes: string[]; items: CalendarItem[]; gaps: string[] };
type Follow = NonNullable<ReturnType<typeof followupReturns>> & { id: string; code: string; created: string; authors: string[] };
const format = (n?: number) => n === undefined ? '—' : n.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
const pct = (n?: number) => n === undefined ? '—' : format(n) + '%';
const change = (n?: number) => <span className={!n ? '' : n > 0 ? 'red' : 'green'}>{format(n)}</span>;
const note = (text: string) => <Typography.Paragraph type="secondary">{text}</Typography.Paragraph>;

function Curve({ points: samples }: { points: ReturnType<typeof historySeries> }) {
  const [index, select] = useState<number>();
  const [cumulative, setCumulative] = useState(false);
  const points = cumulative ? samples.map(p => ({ ...p, percent: p.cumulative })) : samples;
  if (!points.length) return null;
  const active = points[index ?? points.length - 1] || points[points.length - 1];
  const min = Math.min(0, ...points.map(p => p.percent));
  const max = Math.max(0, ...points.map(p => p.percent));
  const x = (i: number) => 12 + 676 * i / Math.max(1, points.length - 1);
  const y = (value: number) => 128 - (value - min) / (max - min || 1) * 110;
  return <Card size="small" title={active.currency + (cumulative ? ' · 同持仓阶段累计变化' : ' · 持仓浮动收益率')}
    extra={<Button size="small" onClick={() => setCumulative(!cumulative)}>{cumulative ? '按成本查看' : '按阶段首日查看'}</Button>} style={{ marginBottom: 12 }}>
    <Space wrap><strong>{active.day}</strong><Tag color="blue">{pct(active.percent)}</Tag>浮盈亏 {change(active.profit)}　持仓市值 {format(active.value)}　截至当日最大回撤 {pct(active.drawdown)}</Space>
    <svg viewBox="0 0 700 146" width="100%" style={{ maxHeight: 210, display: 'block' }} role="img" aria-label={cumulative ? '同持仓阶段累计变化曲线' : '每日持仓浮动收益率曲线'}
      onMouseLeave={() => select(undefined)} onMouseMove={event => {
        const box = event.currentTarget.getBoundingClientRect();
        select(Math.round(Math.min(1, Math.max(0, ((event.clientX - box.left) / box.width * 700 - 12) / 676)) * (points.length - 1)));
      }}>
      <path d={'M12 ' + y(0) + ' H688'} stroke="currentColor" opacity=".3" strokeDasharray="4 4" />
      <path fill="none" stroke="#1890ff" strokeWidth="2.5" d={points.map((p, i) =>
        (i && p.basket === points[i - 1].basket ? 'L' : 'M') + x(i) + ' ' + y(p.percent)).join(' ')} />
      {points.map((p, i) => <circle key={p.day} cx={x(i)} cy={y(p.percent)} r={p === active ? 5 : 2} fill="#1890ff"><title>{p.day} · {pct(p.percent)}</title></circle>)}
    </svg>
    <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>{points[0].day}</span><span>{points.length} 个快照日</span><span>{points[points.length - 1].day}</span></div>
  </Card>;
}

function Risk({ data }: { data: Summary }) {
  const [comparison, setComparison] = useState('');
  useEffect(() => {
    const receive = (e: MessageEvent) => {
      if (e.data?.command !== 'reviewBenchmarkResult') return;
      const r = e.data.data;
      setComparison(r.error ? '需至少两个同持仓阶段的完整收盘快照及对应指数报价。' :
        r.from + ' 至 ' + r.to + ' · 持仓 ' + pct(r.portfolio) + ' · ' + r.code + ' ' + pct(r.index) + ' · 超额 ' + format(r.portfolio - r.index) + ' 个百分点');
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);
  return <>
    <Space wrap>人民币持仓同阶段收盘市值对比
      <Button onClick={() => postMessage('reviewBenchmark', { code: 'sh000300' })}>沪深300</Button>
      <Button onClick={() => postMessage('reviewBenchmark', { code: 'sh000905' })}>中证500</Button>
      {comparison}</Space>
    {data.currencies.map(row => <Card key={row.currency} size="small" title={row.currency + ' · 持仓集中度与盈亏贡献'} style={{ marginBottom: 12 }}>
      <p>最大单票 {pct(row.exposure?.largestPercent)}　前三大 {pct(row.exposure?.topThreePercent)}　缺报价 {row.missingQuotes}</p>
      <Space wrap>{row.exposure?.industries.map(item => <Tag key={item.name}>{item.name} {pct(item.percent)}</Tag>)}</Space>
      <Table size="small" rowKey="code" pagination={{ pageSize: 6, hideOnSinglePage: true }} dataSource={data.extra.contributions.filter(c => c.currency === row.currency)}
        columns={[{ title: '标的', render: (_, item) => item.name + ' · ' + item.code },
          { title: '浮盈亏贡献', render: (_, item) => change(item.profit) },
          { title: '行情日贡献', render: (_, item) => change(item.todayProfit) }]} />
    </Card>)}
    {!data.currencies.length && <Empty description="添加股票持仓后可查看风险分布" />}
    {data.extra.error && <Alert message={data.extra.error} type="warning" />}
    {note('按币种独立统计，股票报价完整且为当日时才记录。浮动收益率按持仓成本计算，阶段累计变化以本段首个快照为基准。换仓或成本变化后分段，回撤按各段市值峰值计算。无现金和已实现收益，无法还原历史交易。')}
    {data.extra.archive.map(row => <Curve key={row.currency} points={row.points} />)}
    {!data.extra.archive.length && note('自启用后开始积累每日快照，等待完整行情。')}
  </>;
}

function Quiet({ settings, codes }: { settings: QuietHours; codes: string[] }) {
  const [draft, set] = useState(settings);
  const [status, show] = useState('');
  useEffect(() => {
    const receive = (e: MessageEvent) => { if (e.data?.command === 'quietSaved') show(e.data.data ? '已保存' : '保存失败'); };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);
  const update = (patch: Partial<QuietHours>) => { set({ ...draft, ...patch }); show(''); };
  return <Space direction="vertical" size="middle" style={{ width: '100%' }}>
    <Space wrap><Switch checked={draft.enabled} onChange={enabled => update({ enabled })} />启用免打扰
      <Input type="time" aria-label="静默开始" value={draft.start} onChange={e => update({ start: e.target.value })} /> 至
      <Input type="time" aria-label="静默结束" value={draft.end} onChange={e => update({ end: e.target.value })} /></Space>
    <Checkbox.Group options={[{ value: 'price', label: '股价提醒' }, { value: 'research', label: '研究命中' }]} value={draft.types} onChange={values => update({ types: values.map(String) })} />
    <Select mode="tags" aria-label="免打扰标的" placeholder="全部标的，可选择或输入股票代码" style={{ width: '100%' }} value={draft.codes}
      options={codes.map(value => ({ value, label: value }))} onChange={values => update({ codes: values })} />
    {note('使用北京时间，可跨午夜，起止相同表示全天。标的留空适用于全部。静默期间不弹窗、不推送机器人，研究命中仍会记入复盘。')}
    <Space><Button type="primary" disabled={!draft.start || !draft.end || !draft.types.length || draft.codes.length > 500 || draft.codes.some(code => !/^[a-z0-9_.-]{1,48}$/i.test(code))}
      onClick={() => postMessage('saveQuietHours', draft)}>保存免打扰</Button>{status}</Space>
  </Space>;
}

export default function ReviewPanel({ data }: { data: Summary }) {
  const history = useHistory();
  const { codes, movements, changes } = data.extra;
  const [pages, setPages] = useState<Record<number, Calendar>>({});
  const [remaining, setRemaining] = useState(0);
  const [category, setCategory] = useState('全部');
  const [index, setIndex] = useState(0);
  const calendar = pages[index];
  const watchKey = data.extra.codes.join();
  useEffect(() => {
    setIndex(i => Math.min(i, Math.max(0, Math.ceil(data.extra.codes.length / 5) - 1)));
    setPages({});
  }, [watchKey, data.date, data.extra.codes.length]);
  const [id, setId] = useState<string>();
  const [code, setCode] = useState<string>();
  const [linked, setLinked] = useState('');
  useEffect(() => {
    const receive = (e: MessageEvent) => {
      if (e.data?.command === 'reviewBookSaved') setLinked(e.data.data);
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);
  const [direction, setDirection] = useState('观望');
  const [result, setResult] = useState<Follow>();
  const [busy, loading] = useState('');
  const [error, warn] = useState('');
  useEffect(() => {
    const receive = (e: MessageEvent) => {
      const { command, data: payload } = e.data || {};
      if (command !== 'reviewCalendarResult' && command !== 'reviewFollowupResult') return;
      setRemaining(payload.remaining || 0);
      if (!payload.remaining) loading('');
      warn(payload.error || '');
      if (payload.error) return;
      if (command === 'reviewCalendarResult') setPages(previous => {
        const key = payload.batchIndex ?? requested.current;
        const old = previous[key];
        if (!(payload.pageIndex > 1)) return { ...previous, [key]: payload };
        if (!old || old.codes.join() !== payload.codes.join()) return previous;
        const unique = new Map<string, CalendarItem>();
        for (const row of [...old.items, ...payload.items]) unique.set(JSON.stringify([row.code, row.date, row.title, row.source]), row);
        return { ...previous, [key]: { ...payload, gaps: Array.from(new Set([...old.gaps, ...payload.gaps])),
          items: Array.from(unique.values()).sort((a, b) => a.date.localeCompare(b.date)) } };
      });
      else setResult(payload);
    };
    const visible = () => { if (!document.hidden) loading(''); };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('message', receive);
    return () => { window.removeEventListener('message', receive); document.removeEventListener('visibilitychange', visible); };
  }, []);
  const requested = React.useRef(0);
  const query = (command: string, args: object) => { requested.current = index; loading(command); warn(''); postMessage(command, args); };
  const stocks = data.rows.filter(row => row.watched && row.quoteDate === data.date && row.percent !== undefined);
  const up = stocks.filter(row => row.percent! > 0).length;
  const down = stocks.filter(row => row.percent! < 0).length;
  const byMove = stocks.slice().sort((a, b) => Math.abs(b.percent!) - Math.abs(a.percent!));
  const announcements = calendar?.items.filter(item => item.category !== '计划解禁' && item.date === data.date);
  const followups = data.authorFollowups?.items || [];
  const batch = codes.slice(index * 5, index * 5 + 5);
  const validCalendar = calendar && batch.join() === calendar.codes.join() ? calendar : undefined;
  const picker = codes.length ? <Space wrap style={{ marginBottom: 12 }}>
    <Select aria-label="自选批次" style={{ width: 210 }} value={index} onChange={setIndex}
      options={Array.from({ length: Math.ceil(codes.length / 5) }, (_, value) => ({ value, label: '第 ' + (value + 1) + ' 批 · ' + codes[value * 5] + ' 起' }))} />
    <Button disabled={!!busy || !batch.length} loading={busy === 'reviewCalendar'} onClick={() => query('reviewCalendar', { index })}>加载本批公告与日历</Button>
    <Button disabled={!!busy} onClick={() => query('reviewCalendar', { all: true })}>加载全部批次首页{busy && remaining ? ' · 剩余 ' + remaining : ''}</Button>
    {!!validCalendar?.more?.length && <Button disabled={!!busy || (validCalendar.pageIndex || 1) >= 100}
      onClick={() => query('reviewCalendar', { index, page: (validCalendar.pageIndex || 1) + 1 })}>继续加载本批第 {(validCalendar.pageIndex || 1) + 1} 页</Button>}
    <Typography.Text type="secondary">{batch.join('、')}</Typography.Text>
  </Space> : note('暂无沪深北自选股票');
  const d = data.extra.diagnostics;
  const open = (job: string) => history.push('/research?job=' + encodeURIComponent(job));
  return <Card title="自选复盘与跟踪" style={{ marginBottom: 18 }}>
    {error && <Alert showIcon type="warning" message={error} />}
    <Tabs defaultActiveKey={sessionStorage.getItem('review.tab') || 'review'} onChange={key => sessionStorage.setItem('review.tab', key)}>
      <Tabs.TabPane key="review" tab="每日复盘">
        <Space wrap><Tag color="red">上涨 {up}</Tag><Tag>平盘 {stocks.length - up - down}</Tag><Tag color="green">下跌 {down}</Tag>
          当日报价 {stocks.length}/{data.counts.watched}　今日相关快讯 {data.news.today}　研究命中 {data.watches?.matchedToday || 0}</Space>
        <p style={{ marginTop: 14 }}>涨跌幅绝对值前五　{byMove.slice(0, 5).map(row => row.name + ' ' + pct(row.percent)).join(' · ') || '暂无当日行情'}</p>
        {data.news.items.filter(item => item.date === data.date).slice(0, 3).map(item => <Typography.Paragraph key={item.id} ellipsis={{ rows: 2, expandable: true }}>{item.text}</Typography.Paragraph>)}
        {data.watches?.items.filter(row => row.match?.tradeDate === data.date).map(row => <p key={row.id}>{row.name} · {row.condition} · 命中价 {row.match?.price}</p>)}
        {validCalendar && announcements && note('本批次今日披露 ' + announcements.length + ' 条')}
        {validCalendar && announcements?.slice(0, 5).map((row, i) => <p key={i}>{row.code} · {row.title}</p>)}
        {note('复盘使用北京时间当日行情与已有快讯。公告按需加载，和事件日历共享当前批次。')}
        {picker}
      </Tabs.TabPane>
      <Tabs.TabPane key="moves" tab={'自选异动 · ' + movements.length}>
        {note('沪深北自选股，每股显示今日最近一次异动。约 3 分钟涨跌达到 1.5%，近 1 分钟增量成交量达到前一分钟的 2 倍，或突破前 15 分钟采样区间。采样从扩展运行开始。')}
        <List dataSource={movements} locale={{ emptyText: '暂无异动或采样不足' }} renderItem={row => <List.Item><Space wrap><Button type="link" onClick={() => postMessage('openDailySummaryStock', { code: row.code })}>{row.name} · {row.code}</Button>{row.time}　{row.price}{row.signals.map(s => <Tag key={s} color="blue">{s}</Tag>)}</Space></List.Item>} />
      </Tabs.TabPane>
      <Tabs.TabPane key="risk" tab="持仓风险与收益">{!!data.extra.gaps?.length && <Alert type="warning" message={'收益快照待补，报价恢复后重新采样 · ' + data.extra.gaps.join('、')} />}<Risk data={data} /></Tabs.TabPane>
      <Tabs.TabPane key="reports" tab="AI 研究跟踪">
        {note('比较每只沪深北自选股最近两份已有报告，按文本和证据内容计算，无新增模型调用。研究目的和资料覆盖可能不同。')}
        <List dataSource={changes} locale={{ emptyText: '同一自选股有两份研究报告后即可比较' }} renderItem={row => <List.Item style={{ display: 'block' }}>
          <Space wrap><strong>{row.name} · {row.code}</strong><Tag>证据变化 {row.changed} 项</Tag><Button onClick={() => open(row.old)}>上期原文</Button><Button onClick={() => open(row.current)}>最新原文</Button></Space>
          {!!row.evidence.length && <p>证据变化 · {row.evidence.join('、')}</p>}
          <p>上期 · {row.previous}</p><p>最新 · {row.summary}</p>
          {row.added.map((s, i) => <p key={i}>新增失效条件 · {s}</p>)}{row.removed.map((s, i) => <p key={i}>移除失效条件 · {s}</p>)}
        </List.Item>} />
      </Tabs.TabPane>
      <Tabs.TabPane key="authors" tab="作者观点追踪">
        {note('选择已建档的待验证条件和关联股票。以建档后首个可用未复权收盘价为基准，计算后续有效报价变化。期间分红、除权可能影响结果，涨跌不自动判定观点对错。')}
        <Space wrap>
          <Select aria-label="作者观点" style={{ width: 300 }} placeholder="选择观点" value={id} onChange={value => {
            setId(value);
            const condition = followups.find(item => item.id === value)?.condition || '';
            const matches = codes.filter(c => condition.includes(c.slice(2)) || data.rows.some(row => row.code === c && row.name.length >= 2 && condition.includes(row.name)));
            setCode(matches.length === 1 ? matches[0] : undefined);
          }} options={followups.map(item => ({ value: item.id, label: item.condition }))} />
          <Select aria-label="观点关联股票" showSearch style={{ width: 175 }} placeholder="选择股票" value={code} onChange={setCode} options={codes.map(value => ({ value, label: value + ' ' + (data.rows.find(row => row.code === value)?.name || '') }))} />
          <Button disabled={!!busy || !id || !code} loading={busy === 'reviewFollowup'} onClick={() => { setResult(undefined); query('reviewFollowup', { id, code }); }}>核对后续行情</Button>
          <Select aria-label="观点方向" value={direction} onChange={setDirection} options={['看多','看空','观望'].map(value => ({ value, label: value }))} />
          <Button disabled={!id || !code} onClick={() => postMessage('changeReviewBook', { action: 'link', id, code, direction })}>确认关联并自动跟踪</Button>
          {linked && <span>{linked} · 详见复盘档案与提醒中的作者统计</span>}
          <Button onClick={() => history.push('/author-review')}>管理观点</Button>
        </Space>
        {result && result.id === id && result.code === code && <><p>{result.authors.join('、')} · {result.created} 建档 · {code} · {result.start} 基准 {result.price}</p>
          <p>基准后 {result.samples} 条有效报价内，区间最高相对变化 {pct(result.high)}，最低 {pct(result.low)}（含基准）</p>
          {result.intervals.map(row => <Tag key={row.n}>第 {row.n} 条 · {row.date || '样本不足'} · {pct(row.percent)}</Tag>)}</>}
      </Tabs.TabPane>
      <Tabs.TabPane key="calendar" tab="事件日历">
        {note('每批最多 5 只沪深北自选股，各来源从第 1 页开始，可继续加载。分红、股东会显示公告披露日期，财报显示披露或更新日，解禁显示未来 90 天计划日期。空白不代表没有安排。')}
        {picker}
        {validCalendar && <>
          {!!validCalendar.gaps.length && <Alert message={validCalendar.gaps.join('、')} type="warning" />}
          <Select aria-label="事件分类" value={category} onChange={setCategory} style={{ width: 175 }} options={['全部','分红','股东会','财报','计划解禁','其他公告'].map(value => ({ value, label: value }))} />
          <Table size="small" rowKey={(_, i) => String(i)} dataSource={validCalendar.items.filter(item => category === '全部' || item.category.startsWith(category))}
            columns={[{ title: '日期', dataIndex: 'date' }, { title: '股票', dataIndex: 'code' }, { title: '类别', dataIndex: 'category' }, { title: '事项', dataIndex: 'title' },
              { title: '来源', render: (_, item) => item.source + (item.stale ? '（旧缓存）' : '') }]} pagination={{ pageSize: 8 }} />
        </>}
      </Tabs.TabPane>
      <Tabs.TabPane forceRender key="book" tab="复盘档案与提醒"><ReviewBook codes={codes} today={data.date} /></Tabs.TabPane>
      <Tabs.TabPane key="health" tab="运行诊断">
        {d && <><p>本次运行 · 市场数据服务 · 请求 {d.requests} · 失败 {d.failed} · 平均 {d.average} ms · 进行中 {d.active}</p>
          <p>缓存 {d.cached} 项 · 命中 {d.hits} · 合并请求 {d.joined} · 最近成功 {d.lastSuccess ? new Date(d.lastSuccess).toLocaleString() : '尚无记录'}</p>
          <p>AI 配置{d.ai ? '已填写' : '不完整'}（未发起付费探测） · 快讯缓存 {data.news.cached} 条 · 缺少报价 {data.counts.missing} 只</p></>}
      </Tabs.TabPane>
      <Tabs.TabPane key="quiet" tab="消息免打扰"><Quiet settings={data.extra.quiet} codes={data.rows.map(row => row.code)} /></Tabs.TabPane>
    </Tabs>
  </Card>;
}
