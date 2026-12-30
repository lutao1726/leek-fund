import { equityCode } from '../../shared/portfolio';
import { bookView, changeBook, summarizeReview } from '../../service/reviewBook';
import { compareBenchmark, calendarBatch, followupPrice, insights } from '../../service/reviewInsights';
import { validQuiet } from '../../shared/quietHours';
import { ledger } from '../../shared/reviewBook';
import { commands, WebviewPanel, window, workspace } from 'vscode';
import StockService from '../../explorer/stockService';
import FlashNewsDaemon from '../../output/flash-news/FlashNewsDaemon';
import { buildDailySummary, DailySummarySnapshot } from '../../shared/dailySummary';
import { LeekFundConfig } from '../../shared/leekConfig';
import { events } from '../../shared/events';
import { portfolio } from '../../service/portfolio';
import { research } from '../../service/research';
import { researchWatch } from '../../service/researchWatch';
import { authorFollowup } from '../../service/authorFollowup';

/** One visible summary page consumes shared quotes/news; it owns no network poller. */
export class DailySummaryBridge {
  private pending = new Map<string, AbortController>();
  private active = false;
  private disposed = false;
  private timer?: NodeJS.Timeout;
  private clockTimer?: NodeJS.Timeout;
  private signature = '';
  private refreshing = false;
  private latest?: DailySummarySnapshot;
  private disposables: { dispose(): unknown }[] = [];
  private stopResearch: () => void;
  private stopNews: () => void;
  private stopWatches: () => void;
  private stopAuthorFollowups: () => void;

  constructor(private panel: WebviewPanel, private stocks: StockService) {
    const bookChanged = () => this.sendBook();
    events.on('reviewBookChanged', bookChanged);
    this.disposables.push({ dispose: () => events.off('reviewBookChanged', bookChanged) });
    this.stopResearch = research.subscribe(this.schedule);
    this.stopNews = FlashNewsDaemon.onNews(this.schedule);
    this.stopWatches = researchWatch.subscribe(this.schedule);
    this.stopAuthorFollowups = authorFollowup.subscribe(this.schedule);
    const scheduleEvents = ['stockListUpdate', 'portfolioChanged', 'onDidChangeConfiguration'] as const;
    scheduleEvents.forEach(event => events.on(event, this.schedule));
    this.disposables.push(panel.webview.onDidReceiveMessage(message => { void this.receive(message); }),
      panel.onDidChangeViewState(() => this.visibility()), panel.onDidDispose(() => this.dispose()));
  }

  private sendBook() {
    if (this.visible()) void this.panel.webview.postMessage({ command: 'reviewBookData', data: bookView() });
  }
  private visible() { return this.active && this.panel.visible && !this.disposed; }
  private schedule = () => {
    if (!this.visible() || this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; this.post(); }, 300);
  };
  private visibility() {
    if (this.timer) clearTimeout(this.timer);
    if (this.clockTimer) clearInterval(this.clockTimer);
    this.timer = undefined; this.clockTimer = undefined;
    if (!this.visible()) {
      this.pending.forEach(request => request.abort());
      this.pending.clear();
      return;
    }
    this.post(true);
    this.clockTimer = setInterval(() => this.post(), 60000);
  }
  private post(force = false) {
    if (!this.visible()) return;
    try {
      const snapshot = buildDailySummary({ watched: LeekFundConfig.getConfig('leek-fund.stocks', []),
        positions: portfolio.read(), quotes: this.stocks.stockList.map(item => item.info),
        jobs: research.history(), researchError: research.state().storageError, news: FlashNewsDaemon.cachedNews(), watches: researchWatch.list() });
      snapshot.authorFollowups = authorFollowup.state();
      const extra = { ...insights(snapshot.date), contributions: portfolio.snapshot(this.stocks).rows
        .filter(row => row.currency && /^(sh|sz|bj|hk|usr_)/i.test(row.code))
        .map(({ code, name, currency, profit, todayProfit }) => ({ code, name, currency, profit, todayProfit })) };
      this.latest = snapshot;
      const signature = JSON.stringify({ ...snapshot, extra, generatedAt: '' });
      if (force || signature !== this.signature) {
        this.signature = signature;
        void this.panel.webview.postMessage({ command: 'dailySummarySnapshot', data: { ...snapshot, extra } });
      }
    } catch {
      void this.panel.webview.postMessage({ command: 'dailySummaryError', data: '摘要暂时无法生成，请刷新重试；已有数据保留。' });
    }
  }
  private async receive(message: any) {
    if (this.disposed) return;
    switch (message?.command) {
      case 'reviewAI': {
        if (!this.visible() || this.pending.has('reviewAI')) return;
        const request = new AbortController();
        this.pending.set('reviewAI', request);
        const end = message.data?.end;
        let text = '总结失败，请检查模型配置和网络';
        try { text = await summarizeReview(end, request.signal); }
        catch { /* Never forward provider credentials or error bodies. */ }
        finally { if (this.pending.get('reviewAI') === request) this.pending.delete('reviewAI'); }
        if (this.visible() && !request.signal.aborted) void this.panel.webview.postMessage({ command: 'reviewAIResult', data: { end, text } });
        return;
      }
      case 'reviewStocks': {
        if (!this.visible()) return;
        const { action, codes } = message.data || {};
        const current: string[] = LeekFundConfig.getConfig('leek-fund.stocks', []);
        try {
          if (action === 'export') {
            const uri = await window.showSaveDialog({ filters: { CSV: ['csv'] } });
            if (uri) await workspace.fs.writeFile(uri, Buffer.from(current.filter(c => equityCode.test(c)).join('\n'), 'utf8'));
            return;
          }
          if (!Array.isArray(codes) || !codes.length || codes.length > 500 || codes.some(c => typeof c !== 'string' || !equityCode.test(c))) throw new Error();
          if (!['add','remove'].includes(action)) return;
          const next = action === 'add' ? Array.from(new Set([...current, ...codes])) : current.filter(c => !codes.includes(c));
          const label = action === 'add' ? '添加' : '移除';
          if (await window.showWarningMessage('确认' + label + ' ' + Math.abs(next.length - current.length) + ' 只自选股票？', { modal: true }, '确认') !== '确认') return;
          if (JSON.stringify(current) !== JSON.stringify(LeekFundConfig.getConfig('leek-fund.stocks', []))) throw new Error();
          await LeekFundConfig.setConfig('leek-fund.stocks', next);
        } catch { void window.showErrorMessage('自选操作失败，请检查代码、数量、自选变化或文件权限'); }
        return;
      }
      case 'reviewBalance':
        if (!this.visible()) return;
        try {
          const date = message.data?.date;
          const rows = ledger(bookView().csv, date);
          void this.panel.webview.postMessage({ command: 'reviewBalance', data: { date, rows } });
        } catch { return; }
        return;
      case 'exportReview': {
        if (!this.visible()) return;
        const { end, period } = message.data || {};
        const { reports } = bookView();
        if (!reports.some(r => r.date === end) || !['日报','周报','月报'].includes(period)) return;
        const date = new Date(end + 'T00:00:00Z');
        date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
        const start = period === '日报' ? end : period === '周报' ? date.toISOString().slice(0, 10) : end.slice(0, 7) + '-01';
        const selected = reports.filter(r => r.date >= start && r.date <= end);
        const text = ['# ' + period + ' ' + start + ' 至 ' + end, '已记录 ' + selected.length + ' 天，上涨 ' +
          selected.reduce((a, r) => a + r.up, 0) + ' 股次，下跌 ' + selected.reduce((a, r) => a + r.down, 0) + ' 股次',
          ...selected.map(r => r.text)].join('\n\n');
        try {
          const uri = await window.showSaveDialog({ filters: { Markdown: ['md'] } });
          if (uri) await workspace.fs.writeFile(uri, Buffer.from(text, 'utf8'));
        } catch { void window.showErrorMessage('复盘导出失败'); }
        return;
      }
      case 'loadReviewBook': this.sendBook(); return;
      case 'changeReviewBook':
        if (!this.visible()) return;
        try {
          await changeBook(message.data);
          if (this.visible()) void this.panel.webview.postMessage({ command: 'reviewBookSaved', data: '已保存' });
        } catch (e) {
          if (this.visible()) void this.panel.webview.postMessage({ command: 'reviewBookSaved', data: (e as Error).message });
        }
        return;
      case 'startDailySummary': this.active = true; this.visibility(); return;
      case 'stopDailySummary': this.active = false; this.visibility(); return;
      case 'saveQuietHours':
        if (!this.visible() || !validQuiet(message.data)) return;
        try {
          const { enabled, start, end, types, codes } = message.data;
          await LeekFundConfig.setConfig('leek-fund.quietHours', { enabled, start, end, types, codes });
          this.post(true);
          if (this.visible()) void this.panel.webview.postMessage({ command: 'quietSaved', data: true });
        } catch {
          if (this.visible()) void this.panel.webview.postMessage({ command: 'quietSaved', data: false });
        }
        return;
      case 'reviewBenchmark':
      case 'reviewCalendar':
      case 'reviewFollowup': {
        if (!this.visible()) return;
        const key = message.command;
        this.pending.get(key)?.abort();
        const controller = new AbortController();
        this.pending.set(key, controller);
        const send = (data: unknown) => {
          if (this.visible() && !controller.signal.aborted) void this.panel.webview.postMessage({ command: key + 'Result', data });
        };
        try {
          if (key === 'reviewBenchmark') send(await compareBenchmark(message.data?.code, controller.signal));
          else if (key === 'reviewCalendar' && message.data?.all === true) {
            const codes = insights(this.latest!.date).codes;
            for (let i = 0; i * 5 < codes.length; i++) {
              const result = await calendarBatch(i, controller.signal, 1, true);
              if (result.codes.join() !== codes.slice(i * 5, i * 5 + 5).join()) throw new Error('自选范围已变化');
              send({ ...result, batchIndex: i, remaining: Math.ceil(codes.length / 5) - i - 1 });
            }
          } else send(key === 'reviewCalendar' ? await calendarBatch(message.data?.index, controller.signal, message.data?.page)
            : await followupPrice(message.data?.id, message.data?.code, controller.signal));
        } catch { send({ error: '数据不可用，请检查自选范围、日期覆盖和网络后重试。' }); }
        finally { if (this.pending.get(key) === controller) this.pending.delete(key); }
        return;
      }
      case 'refreshDailySummary':
        if (!this.visible() || this.refreshing) return;
        this.refreshing = true;
        void this.panel.webview.postMessage({ command: 'dailySummaryRefreshing', data: true });
        try { await commands.executeCommand('leek-fund.refreshStock'); }
        catch { if (this.visible()) void this.panel.webview.postMessage({ command: 'dailySummaryError', data: '行情刷新失败，保留已有摘要，可稍后重试。' }); }
        finally {
          this.refreshing = false;
          if (this.visible()) {
            this.post(true);
            void this.panel.webview.postMessage({ command: 'dailySummaryRefreshing', data: false });
          }
        }
        return;
      case 'openDailySummaryStock': {
        const code = message.data?.code;
        if (!this.visible() || typeof code !== 'string' || !this.latest?.rows.some(row => row.code === code)) return;
        if (!this.stocks.stockList.some(item => item.info.code.toLowerCase() === code)) {
          void this.panel.webview.postMessage({ command: 'dailySummaryError', data: '该标的行情尚未加载，请刷新后重试。' });
          return;
        }
        void this.panel.webview.postMessage({ command: 'navigate', data: { route: '/my-stocks', code } });
        return;
      }
    }
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.visibility();
    (['stockListUpdate', 'portfolioChanged', 'onDidChangeConfiguration'] as const).forEach(event => events.off(event, this.schedule));
    this.stopResearch(); this.stopNews(); this.stopWatches(); this.stopAuthorFollowups();
    this.disposables.splice(0).forEach(item => item.dispose());
  }
}
