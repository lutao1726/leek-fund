import { evaluateCombo } from './reviewBook';
import { requestLimit } from '../shared/requestLimit';
import { createHash } from 'crypto';
import { ExtensionContext } from 'vscode';
import type StockService from '../explorer/stockService';
import { events } from '../shared/events';
import { LeekFundConfig } from '../shared/leekConfig';
import { isMainlandStock } from '../shared/stockInformation';
import { shanghaiDate } from '../shared/limitUp';
import { defaultQuiet, validQuiet } from '../shared/quietHours';
import { marketClock, quoteClock, CalendarItem, disclosureCategory, followupReturns, HistoryPoint, historySeries, MovementTracker, recordHistory, reportChanges } from '../shared/reviewInsights';
import { marketData } from './marketData';
import { stockInformation } from './stockInformation';
import { portfolio } from './portfolio';
import { authorFollowup } from './authorFollowup';
import { research } from './research';

const storageKey = 'review.history.v1';
const watchlist = () => Array.from(new Set<string>(LeekFundConfig.getConfig('leek-fund.stocks', []))).filter(isMainlandStock);
const tracker = new MovementTracker(evaluateCombo);
let history: HistoryPoint[] = [];
let entries: Record<string, { price: number; time: string }> = {};
let error = '';
let gaps: string[] = [];
export function initializeInsights(context: ExtensionContext, stocks: StockService) {
  history = context.globalState.get<HistoryPoint[]>(storageKey, []);
  if (!Array.isArray(history)) history = [];
  entries = context.globalState.get('review.entries.v1', {});
  let saving = false;
  const sample = async () => {
    const now = Date.now();
    tracker.update(stocks.stockList.map(item => item.info), new Set(watchlist()), now);
    const watched = new Set<string>(LeekFundConfig.getConfig('leek-fund.stocks', []));
    const nextEntries = { ...entries };
    let changed = false;
    for (const key of Object.keys(entries)) {
      if (!watched.has(key)) { delete nextEntries[key]; changed = true; }
    }
    for (const { info } of stocks.stockList) {
      const price = Number(info.price);
      if (!watched.has(info.code) || nextEntries[info.code] || !info.time || !(price > 0) || !Number.isFinite(price)) continue;
      nextEntries[info.code] = { price, time: info.time };
      changed = true;
    }
    if (changed) {
      entries = nextEntries;
      void context.globalState.update('review.entries.v1', entries).then(undefined, () => { error = '自选基准价保存失败'; });
    }
    if (saving) return;
    const rows = portfolio.snapshot(stocks).rows;
    gaps = rows.filter(row => !row.isSellOut && /^(sh|sz|bj|hk|usr_)/i.test(row.code) &&
      (!row.marketValue || quoteClock(row.currency, row.quoteTime)?.day !== marketClock(row.currency, now).day))
      .map(row => row.code + (row.marketValue ? ' 非当前市场日期' : ' 缺少估值'));
    const next = recordHistory(history, rows, now,
      value => createHash('sha256').update(value).digest('hex'));
    if (next === history) return;
    saving = true;
    try {
      await context.globalState.update(storageKey, next);
      history = next;
      error = '';
    } catch { error = '收益快照写入失败，保留上次记录。'; }
    finally { saving = false; }
  };
  const listener = () => { void sample().catch(() => { error = '持仓采样失败'; }); };
  events.on('stockListUpdate', listener);
  context.subscriptions.push({ dispose: () => { events.off('stockListUpdate', listener); } });
}

export function insights(day: string) {
  const codes = watchlist();
  const quiet = LeekFundConfig.getConfig('leek-fund.quietHours');
  const archive = Array.from(new Set(history.map(point => point.currency))).map(currency => ({
    currency, points: historySeries(history.filter(row => row.currency === currency).sort((a, b) => a.day.localeCompare(b.day)).slice(-366)),
  }));
  const ai = LeekFundConfig.getConfig('leek-fund.aiConfig');
  return { codes, entries, gaps, diagnostics: { ...marketData.diagnostics(), ai: !!(ai?.model && ai?.baseUrl && ai?.apiKey) }, quiet: validQuiet(quiet) ? quiet : defaultQuiet, archive, error,
    movements: tracker.list(day).filter(item => codes.includes(item.code)), changes: reportChanges(research.history(), new Set(codes)) };
}

export async function compareBenchmark(code: string, signal: AbortSignal) {
  if (!['sh000300', 'sh000905'].includes(code)) throw new Error();
  const quotes = await marketData.conditionCloses(code, signal);
  if (quotes.stale) throw new Error();
  const rows = history.filter(row => row.currency === 'CNY').sort((a, b) => a.day.localeCompare(b.day));
  const last = rows[rows.length - 1];
  if (!last) throw new Error();
  const start = rows.map(row => row.basket !== last.basket).lastIndexOf(true) + 1;
  const common = rows.slice(start).filter(row => quotes.data[row.day] && row.closed);
  if (common.length < 2) throw new Error();
  const first = common[0], end = common[common.length - 1];
  return { code, from: first.day, to: end.day, portfolio: (end.value / first.value - 1) * 100,
    index: (quotes.data[end.day] / quotes.data[first.day] - 1) * 100 };
}

const scheduleCalendar = requestLimit(3);
export async function calendarBatch(index: number, signal: AbortSignal, pageIndex = 1, background = false) {
  if (!Number.isInteger(pageIndex) || pageIndex < 1 || pageIndex > 100) throw new Error('无效页码');
  const more: string[] = [];
  if (!Number.isInteger(index) || index < 0) throw new Error('无效批次');
  const codes = watchlist().slice(index * 5, index * 5 + 5);
  if (!codes.length) throw new Error('自选范围已变化');
  const items: CalendarItem[] = [];
  const gaps: string[] = [];
  for (const code of codes) {
    if (signal.aborted) throw new Error('已取消');
    await Promise.all((['announcements', 'lockups', 'financials'] as const).map(async kind => {
      const label = kind === 'announcements' ? '公告' : kind === 'financials' ? '财报' : '解禁';
      try {
        const page = await scheduleCalendar(() => stockInformation.query(code, kind, pageIndex, signal, false,
          kind === 'lockups' ? 'upcoming' : 'all'), signal, background ? 0 : 1);
        if (page.hasMore) more.push(code + ' ' + label);
        if (page.partial || page.warning || page.stale) gaps.push(code + ' ' + label + ' 部分或缓存数据');
        for (const row of page.items) {
          const time = Date.parse(row.publishedAt);
          if (!Number.isFinite(time)) continue;
          items.push({ code, date: shanghaiDate(time), category: kind === 'announcements' ? disclosureCategory(row.title)
            : kind === 'financials' ? '财报披露/更新' : '计划解禁', title: row.title, source: row.source, stale: page.stale });
        }
      } catch { gaps.push(code + ' ' + label + ' 不可用'); }
    }));
  }
  if (signal.aborted) throw new Error('已取消');
  return { codes, pageIndex, more, items: items.sort((a, b) => a.date.localeCompare(b.date)), gaps };
}

export async function followupPrice(id: string, code: string, signal: AbortSignal) {
  if (!watchlist().includes(code)) throw new Error('请选择自选股票');
  const item = authorFollowup.find(id);
  const created = Date.parse(item.createdAt);
  const quotes = await marketData.conditionCloses(code, signal);
  if (quotes.stale) throw new Error('日线缓存过期');
  const calendar = await marketData.limitUpDates(signal, false, 400);
  if (calendar.stale || !calendar.data.some(day => Date.parse(day + 'T15:00:00+08:00') <= created)) {
    throw new Error('建档日期超出可核验窗口');
  }
  const data = followupReturns(quotes.data, created);
  if (!data) throw new Error('建档后暂无有效收盘价');
  return { ...data, id, code, created: shanghaiDate(created), authors: Array.from(new Set(item.sources.map(row => row.author))) };
}
