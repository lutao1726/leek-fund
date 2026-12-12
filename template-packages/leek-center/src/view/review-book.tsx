import React, { useEffect, useState } from 'react';
import { Button, Input, InputNumber, Select, Space, Table, Tabs, Typography } from 'antd';
import { postMessage } from '@/utils/common';
import type { Combo, CloseReport, ledger } from '../../../../src/shared/reviewBook';

interface Link { created?: string; id: string; code: string; authors: string[]; direction: string; updated?: string; error?: string;
  results?: { n: number; percent?: number; excess?: number }[] }
type Book = { alerts?: string[]; links?: Link[]; reports: CloseReport[]; csv: string; balances: ReturnType<typeof ledger>; rules: Combo[];
  notices: { at: number; text: string; pending: boolean; count: number }[]; failure: string };
const fields = { above: '价格 ≥', below: '价格 ≤', rise: '5分钟涨幅 ≥ %', volume: '分钟增量成交量倍数 ≥', near: '距成本 ≤ %', loss: '浮亏 ≥ %', drawdown: '本次运行峰值回撤 ≥ %', cooldown: '冷却分钟' };
const fmt = (value: number) => value.toLocaleString('zh-CN', { maximumFractionDigits: 4 });

export default function ReviewBook({ codes, today }: { codes: string[]; today: string }) {
  const [book, setBook] = useState<Book>();
  const [ai, setAi] = useState<{ end: string; text: string }>();
  const [busy, loading] = useState(false);
  const [day, setDay] = useState('');
  const [period, setPeriod] = useState('日报');
  const [draft, edit] = useState<string>();
  const [asOf, select] = useState('');
  const [past, setPast] = useState<{ date: string; rows: Book['balances'] }>();
  const [message, show] = useState('');
  const [alerts, setAlerts] = useState<string[]>();
  const [rule, configure] = useState<Combo>({ code: '', cooldown: 15, channel: '记录' });
  useEffect(() => {
    const receive = (e: MessageEvent) => {
      const { command, data } = e.data || {};
      if (command === 'reviewAIResult') { setAi(data); loading(false); }
      if (command === 'reviewBookData') setBook(data);
      if (command === 'reviewBookSaved') show(data);
      if (command === 'reviewBalance') setPast(data);
    };
    window.addEventListener('message', receive);
    postMessage('loadReviewBook');
    const visible = () => { if (!document.hidden) loading(false); };
    document.addEventListener('visibilitychange', visible);
    return () => { window.removeEventListener('message', receive); document.removeEventListener('visibilitychange', visible); };
  }, []);
  useEffect(() => {
    if (asOf) postMessage('reviewBalance', { date: asOf });
  }, [asOf, book?.csv]);
  if (!book) return <p>正在加载本地复盘记录…</p>;
  const end = day || book.reports[0]?.date || today;
  const date = new Date(end + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  const start = period === '日报' ? end : period === '周报' ? date.toISOString().slice(0, 10) : end.slice(0, 7) + '-01';
  const reports = book.reports.filter(row => row.date >= start && row.date <= end);
  const text = ['# ' + period + ' ' + start + ' 至 ' + end, '已记录 ' + reports.length + ' 天，上涨 ' +
    reports.reduce((a, r) => a + r.up, 0) + ' 股次，下跌 ' + reports.reduce((a, r) => a + r.down, 0) + ' 股次',
    ...reports.map(row => row.text)].join('\n\n');
  const save = (data: object) => { show('正在保存'); postMessage('changeReviewBook', data); };
  const links = book.links || [];
  const changes = links.filter(link => link.created && link.direction !== '观望').flatMap(link => link.authors.map(author => {
    const previous = links.filter(other => other.code === link.code && other.created && other.created < link.created! &&
      other.authors.includes(author) && other.direction !== '观望').sort((a, b) => b.created!.localeCompare(a.created!))[0];
    return previous && previous.direction !== link.direction ? [link.created!.slice(0, 10), author, link.code, previous.direction + ' → ' + link.direction].join(' · ') : '';
  })).filter(Boolean);
  const stats = Array.from(new Set(links.flatMap(row => row.authors))).flatMap(author =>
    ['看多','看空','观望'].flatMap(direction => [5,20].map(n => {
      const matches = links.filter(row => row.authors.includes(author) && row.direction === direction && !row.error);
      const samples = matches.map(row => row.results?.find(r => r.n === n)).filter(r => r?.percent !== undefined);
      const excess = samples.flatMap(r => r?.excess === undefined ? [] : [r.excess]);
      const hits = samples.filter(r => direction === '看多' ? r!.percent! > 0 : r!.percent! < 0);
      return { author, direction, n, count: samples.length, hit: direction === '观望' ? '—' : fmt(100 * hits.length / samples.length) + '%',
        excess: excess.length ? fmt(excess.reduce((a, b) => a + b, 0) / excess.length) + ' (' + excess.length + ')' : '—' };
    }))).filter(r => r.count);
  return <>
    <Typography.Text type="warning">{book.failure || message}</Typography.Text>
    <Tabs>
      <Tabs.TabPane key="reports" tab="历史复盘">
        <p>扩展运行且收到当日收盘报价时自动存档，保留最近 366 份。周报从周一开始，月报从当月 1 日开始，均截至选定日期。</p>
        <Space wrap>
          <Select style={{ width: 170 }} value={end} onChange={setDay} options={book.reports.map(r => ({ value: r.date, label: r.date }))} />
          <Select value={period} onChange={setPeriod} options={['日报','周报','月报'].map(value => ({ value, label: value }))} />
          <Button disabled={!reports.length} onClick={() => postMessage('exportReview', { end, period })}>导出 Markdown</Button>
          <Button loading={busy} disabled={!reports.length || period !== '日报'} onClick={() => { loading(true); postMessage('reviewAI', { end }); }}>发送日报至已配置模型总结（可能计费）</Button>
        </Space>
        {ai?.end === end && period === '日报' && <pre style={{ whiteSpace: 'pre-wrap' }}>{ai.text}</pre>}
        <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 420, overflow: 'auto' }}>{reports.length ? text : '尚无收盘记录'}</pre>
      </Tabs.TabPane>
      <Tabs.TabPane key="authors" tab="作者统计">
        <p>在作者观点中确认关联后自动复查。按引用作者和人工指定方向分组，使用基准后第 5、20 条未复权报价，平盘不算命中。超额为同期相对沪深300的百分点（样本数）。共同引用不代表每位作者均持该方向。</p>
        <Table size="small" dataSource={stats} rowKey={(_, i) => String(i)} columns={['作者','方向','报价序号','样本','方向命中','平均超额'].map((title, i) =>
          ({ title, dataIndex: ['author','direction','n','count','hit','excess'][i] }))} />
        {changes.map((change, i) => <p key={i}>关联方向反转 · {change}</p>)}
        {Array.from(new Set(links.map(row => row.code))).map(code => {
          const related = links.filter(row => row.code === code);
          const latest = new Map<string, string>();
          related.sort((a,b) => (a.created || '').localeCompare(b.created || '')).forEach(row => row.authors.forEach(author => latest.set(author, row.direction)));
          return latest.size > 1 && <p key={code}>{code} · 各作者最新关联方向 {['看多','看空','观望'].map(direction =>
            direction + ' ' + Array.from(latest.values()).filter(value => value === direction).length).join(' / ')}</p>;
        })}
        {links.map(item => <p key={item.id}>{item.code} · {item.authors.join('、')} · {item.direction} · {item.updated || '等待复查'} {item.error}
          <Button type="link" onClick={() => save({ action: 'unlink', id: item.id })}>停止并移除</Button></p>)}
      </Tabs.TabPane>
      <Tabs.TabPane key="rules" tab="组合提醒">
        <p>事件提醒每 15 分钟检查当天公告首页关键词、研究摘要或失效条件变化、关联多位作者，按研究静默设置记录与弹窗。首次检查可能包含已发生的事件。</p>
        <Select mode="multiple" aria-label="事件提醒标的" style={{ width: '70%' }} options={codes.map(value => ({ value, label: value }))}
          value={alerts ?? book.alerts ?? []} onChange={values => setAlerts(values)} />
        <Button onClick={() => save({ action: 'events', codes: alerts ?? book.alerts ?? [] })}>保存事件提醒</Button>
        <p>每只沪深北自选股一条规则，所有已填条件同时满足才触发。至少填写一个条件，依赖行情采样和股票提醒总开关。</p>
        <Space wrap>
          <Select placeholder="选择标的" value={rule.code || undefined} style={{ width: 150 }} options={codes.map(value => ({ value, label: value }))}
            onChange={code => configure(book.rules.find(r => r.code === code) || { code, cooldown: 15, channel: '记录' })} />
          {Object.entries(fields).map(([key, label]) => <label key={key}>{label} <InputNumber aria-label={label} min={0}
            value={rule[key as keyof typeof fields]} onChange={value => configure({ ...rule, [key]: value ?? undefined })} /></label>)}
          <Select style={{ width: 160 }} value={rule.channel} onChange={channel => configure({ ...rule, channel })}
            options={['记录','弹窗','弹窗和机器人'].map(value => ({ value, label: value }))} />
          <Button type="primary" disabled={!rule.code} onClick={() => save({ action: 'rule', rule })}>保存组合条件</Button>
        </Space>
        {book.rules.map(item => <p key={item.code}><Button onClick={() => configure(item)}>{item.code}</Button> {item.channel} · {item.cooldown} 分钟
          <Button danger type="link" onClick={() => save({ action: 'remove', code: item.code })}>删除</Button></p>)}
      </Tabs.TabPane>
      <Tabs.TabPane key="notices" tab="消息中心">
        <Table size="small" rowKey={(_, i) => String(i)} dataSource={book.notices} columns={[
          { title: '时间', render: (_, row) => new Date(row.at).toLocaleString() },
          { title: '提醒', dataIndex: 'text' }, { title: '次数', dataIndex: 'count' },
          { title: '静默', render: (_, row) => row.pending ? '等待汇总' : '—' }]} />
      </Tabs.TabPane>
      <Tabs.TabPane key="ledger" tab="交易流水">
        <p>独立本地账本，不修改资产管理。按日期升序填写无表头 CSV，每行依次为日期、代码、买入/卖出/分红、数量、单价或每股分红、费用。移动平均成本，卖出盈亏已扣费用，分红单列。保存会替换完整流水。</p>
        <input type="file" accept=".csv" onChange={async e => {
          const file = e.target.files?.[0];
          if (!file) return;
          if (file.size > 500000) return show('文件过大');
          try { edit(await file.text()); } catch { show('读取失败'); }
        }} />
        <Input.TextArea rows={5} value={draft ?? book.csv} onChange={e => edit(e.target.value)} placeholder="2026-01-05,sh600519,买入,100,1350,5" />
        <Space wrap><Button disabled={draft === undefined} onClick={() => save({ action: 'ledger', csv: draft })}>保存完整流水</Button>
          <Button onClick={() => edit(undefined)}>还原已保存内容</Button>
          截至 <Input type="date" max={today} value={asOf || today} onChange={e => select(e.target.value)} /></Space>
        <Table size="small" rowKey="code" dataSource={asOf ? past?.date === asOf ? past.rows : [] : book.balances}
          columns={[{ title: '代码', dataIndex: 'code' }, { title: '币种', dataIndex: 'currency' },
            ...['数量','剩余成本','已实现盈亏','净分红'].map((title, i) => ({ title, dataIndex: ['amount','cost','realized','dividend'][i], render: fmt }))]} />
      </Tabs.TabPane>
    </Tabs>
  </>;
}
