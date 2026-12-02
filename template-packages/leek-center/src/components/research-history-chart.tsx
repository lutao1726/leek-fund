import React, { useMemo, useState } from 'react';
import type { StockEvidence } from '../../../../src/shared/research';
import { buildResearchHistory, ResearchHistoryPoint } from '../../../../src/shared/researchHistory';
import styles from './research-history-chart.module.less';

type SeriesKey = 'close' | 'average5' | 'average20' | 'average60';
const series: { key: SeriesKey; label: string }[] = [
  { key: 'close', label: '收盘字段' }, { key: 'average5', label: 'MA5' },
  { key: 'average20', label: 'MA20' }, { key: 'average60', label: 'MA60' },
];
const WIDTH = 820, LEFT = 76, RIGHT = 794, TOP = 30, PRICE_HEIGHT = 200, VOLUME_TOP = 280, VOLUME_BOTTOM = 350;
const finite = (value?: number): value is number => typeof value === 'number' && Number.isFinite(value);
const number = (value?: number) => !finite(value) ? '未提供' : value !== 0 && (Math.abs(value) >= 1e9 || Math.abs(value) < .0001)
  ? value.toExponential(2) : value.toLocaleString('zh-CN', { maximumFractionDigits: 4 });
const timestamp = (value?: string) => value && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '未提供';

function HistoryChart({ evidence, history }: { evidence: StockEvidence; history: ReturnType<typeof buildResearchHistory> }) {
  const [range, setRange] = useState('60');
  const [date, setDate] = useState<string>();
  const [visible, setVisible] = useState<Record<SeriesKey, boolean>>({ close: true, average5: true, average20: true, average60: true });
  const rows: ResearchHistoryPoint[] = range === 'all' ? history.rows : history.rows.slice(-Number(range));
  const found = rows.findIndex(row => row.date === date);
  const selectedIndex = found < 0 ? rows.length - 1 : found;
  const selected = rows[selectedIndex];
  const select = (index: number) => {
    if (Number.isFinite(index) && rows.length) setDate(rows[Math.max(0, Math.min(rows.length - 1, Math.round(index)))].date);
  };
  const navigate = (event: React.KeyboardEvent) => {
    const index = ({ ArrowLeft: selectedIndex - 1, ArrowDown: selectedIndex - 1, ArrowRight: selectedIndex + 1, ArrowUp: selectedIndex + 1,
      Home: 0, End: rows.length - 1 } as Record<string, number>)[event.key];
    if (index !== undefined) { event.preventDefault(); select(index); }
  };
  const x = (index: number) => rows.length < 2 ? (LEFT + RIGHT) / 2 : LEFT + index / (rows.length - 1) * (RIGHT - LEFT);
  const values = rows.flatMap(row => series.filter(item => visible[item.key]).map(item => row[item.key]))
    .filter((value): value is number => finite(value) && value > 0);
  if (!values.length) values.push(...rows.map(row => row.close));
  const scale = Math.max(...values, Number.MIN_VALUE);
  const minimum = values.length ? Math.min(...values.map(value => value / scale)) : 0;
  const maximum = values.length ? Math.max(...values.map(value => value / scale)) : 1;
  const padding = maximum === minimum ? .04 : (maximum - minimum) * .08;
  const low = Math.max(0, minimum - padding), high = maximum + padding;
  const y = (value: number) => TOP + (high - value / scale) / (high - low) * PRICE_HEIGHT;
  const path = (key: SeriesKey) => {
    let connected = false;
    return rows.map((row, index) => {
      const value = row[key];
      if (!finite(value)) { connected = false; return ''; }
      const command = connected ? 'L' : 'M'; connected = true;
      return `${command}${x(index).toFixed(2)},${y(value).toFixed(2)}`;
    }).filter(Boolean).join(' ');
  };
  const volumes = rows.map(row => row.volume).filter((value): value is number => finite(value) && value >= 0);
  const maxVolume = Math.max(0, ...volumes);
  const selectFromMouse = (event: React.MouseEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width > 0) select(((event.clientX - bounds.left) / bounds.width * WIDTH - LEFT) / (RIGHT - LEFT) * (rows.length - 1));
  };
  const source = history.source;
  const safeUrl = source?.url && /^https?:\/\//i.test(source.url) ? source.url : undefined;
  return <section className={styles.chart} aria-label={`${evidence.name}冻结日线图`}>
    <h4>冻结日线与成交量</h4>
    {source && <div className={styles.metadata}>
      <span>来源：[{source.id}] {source.title}</span>
      <span>源数据截至：{source.asOf || '未提供'}</span>
      <span>来源采集：{timestamp(source.fetchedAt)}（北京时间）</span>
      {safeUrl && <a href={safeUrl} target="_blank" rel="noreferrer">查看来源</a>}
    </div>}
    {!rows.length ? <p role="status" className={styles.note}>暂无可用的冻结日线，不能绘制走势。</p> : <>
      <div className={styles.metadata}>
        <span>证据采集：{timestamp(evidence.capturedAt)}（北京时间）</span>
        <span>显示 {rows.length} / {history.rows.length} 条有效记录 · 最近日期 {history.rows[history.rows.length - 1].date}</span>
      </div>
      <div className={styles.controls}>
        <div role="group" aria-label="显示记录范围" className={styles.ranges}>
          {([['20', '最近20条'], ['60', '最近60条'], ['all', '全部记录']] as const).map(([value, label]) =>
            <button type="button" key={value} aria-pressed={range === value} onClick={() => { setRange(value); setDate(undefined); }}>{label}</button>)}
        </div>
        <div className={styles.legend}>
          {series.map(item => <label key={item.key} className={styles[item.key]}>
            <input type="checkbox" checked={visible[item.key]} onChange={event => setVisible({ ...visible, [item.key]: event.target.checked })} />
            <span className={styles.swatch} />{item.label}
          </label>)}
        </div>
      </div>
      <p className={styles.note}>仅展示保存证据；末条日线可能尚未完成，收盘字段不保证已经收盘。成交量使用供应商原始单位，未换算为股或手。</p>
      <svg className={styles.canvas} role="img" aria-label="冻结日线价格、均线与成交量图" viewBox={`0 0 ${WIDTH} 390`}
        tabIndex={0} onKeyDown={navigate} onMouseMove={selectFromMouse} onClick={selectFromMouse}>
        <title>{evidence.name} · 冻结日线价格与成交量</title>
        <desc>鼠标悬停或点击选择记录；方向键逐条移动，Home 与 End 跳到首尾。也可使用图下方的日线记录滑杆查看明细。</desc>
        <text x={LEFT} y={18}>价格（供应商口径）</text>
        {[0, .5, 1].map(fraction => <g key={fraction}>
          <line x1={LEFT} x2={RIGHT} y1={TOP + PRICE_HEIGHT * fraction} y2={TOP + PRICE_HEIGHT * fraction} className={styles.grid} />
          <text x={LEFT - 10} y={TOP + PRICE_HEIGHT * fraction + 4} textAnchor="end">{number(Math.min(Number.MAX_VALUE, (high - (high - low) * fraction) * scale))}</text>
        </g>)}
        {series.filter(item => visible[item.key]).map(item => {
          const last = rows.map((row, index) => ({ value: row[item.key], index })).filter(point => finite(point.value)).pop();
          return last && <g key={item.key} className={styles[item.key]}>
            <path data-series={item.key} d={path(item.key)} className={styles.line} />
            <circle data-series={item.key} cx={x(last.index)} cy={y(last.value!)} r={2.5} className={styles.dot} />
          </g>;
        })}
        <line x1={x(selectedIndex)} x2={x(selectedIndex)} y1={TOP} y2={VOLUME_BOTTOM} className={styles.cursor} />
        {visible.close && <circle cx={x(selectedIndex)} cy={y(selected.close)} r={4} className={styles.selectedDot} />}
        <text x={LEFT} y={262}>成交量（供应商原始单位）</text>
        {!!volumes.length && <>
          <text x={LEFT - 10} y={VOLUME_TOP + 4} textAnchor="end">{number(maxVolume)}</text>
          <text x={LEFT - 10} y={VOLUME_BOTTOM + 4} textAnchor="end">0</text>
        </>}
        <line x1={LEFT} x2={RIGHT} y1={VOLUME_BOTTOM} y2={VOLUME_BOTTOM} className={styles.grid} />
        {rows.map((row, index) => {
          if (!finite(row.volume) || row.volume < 0) return null;
          const height = maxVolume > 0 ? row.volume / maxVolume * (VOLUME_BOTTOM - VOLUME_TOP) : 0;
          const width = Math.max(1, Math.min(18, (RIGHT - LEFT) / rows.length * .65));
          return <rect key={row.date} data-volume={row.volume} data-date={row.date} x={x(index) - width / 2} y={VOLUME_BOTTOM - height}
            width={width} height={height} className={styles.volume} />;
        })}
        {!volumes.length && <text x={(LEFT + RIGHT) / 2} y={(VOLUME_TOP + VOLUME_BOTTOM) / 2} textAnchor="middle">成交量未提供</text>}
        {rows.length === 1 ? <text x={x(0)} y={376} textAnchor="middle">{rows[0].date}</text> : <>
          <text x={LEFT} y={376}>{rows[0].date}</text><text x={RIGHT} y={376} textAnchor="end">{rows[rows.length - 1].date}</text>
        </>}
      </svg>
      <label className={styles.slider}>选择日线记录
        <input type="range" aria-label="选择日线记录" min={0} max={rows.length - 1} value={selectedIndex}
          aria-valuetext={`${selected.date}，收盘字段 ${number(selected.close)}`} onKeyDown={navigate} onChange={event => select(Number(event.target.value))} />
      </label>
      <dl className={styles.details} aria-label="所选日线明细" aria-live="polite">
        {([['日期', selected.date], ['开盘', number(selected.open)], ['收盘字段', number(selected.close)],
          ['最高', number(selected.high)], ['最低', number(selected.low)], ['成交量（原始单位）', number(selected.volume)],
          ['MA5', number(selected.average5)], ['MA20', number(selected.average20)], ['MA60', number(selected.average60)]] as [string, string][])
          .map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
      <p className={styles.note}>均线按完整冻结序列的有效收盘字段计算后截取显示，需满 5 / 20 / 60 条记录；不足时留空。横轴按有效记录等距排列，不表示自然时间等间隔，不补齐停牌或缺失交易日。</p>
    </>}
    {!!history.notes.length && <ul className={styles.notes}>{history.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>}
  </section>;
}

export default function ResearchHistoryChart({ evidence }: { evidence: StockEvidence }) {
  const history = useMemo(() => buildResearchHistory(evidence), [evidence]);
  const snapshot = JSON.stringify([evidence.code, evidence.capturedAt, history.source, history.rows]);
  return <HistoryChart key={snapshot} evidence={evidence} history={history} />;
}
