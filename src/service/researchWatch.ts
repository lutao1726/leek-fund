import { randomUUID } from 'crypto';
import { commands, ExtensionContext, window } from 'vscode';
import { closeCutoff, shanghaiDate } from '../shared/limitUp';
import { assertStock } from '../shared/market';
import { LeekFundConfig } from '../shared/leekConfig';
import { ResearchWatchRule, watchMatches } from '../shared/researchWatch';
import { marketData } from './marketData';
import { research } from './research';
import { webhook } from './webhook';

const storageKey = 'researchWatch.v1';

class ResearchWatch {
  private context?: ExtensionContext;
  private queue: Promise<void> = Promise.resolve();
  private timer?: NodeJS.Timeout;
  private request?: AbortController;
  private listeners = new Set<() => void>();
  private prices = new Map<string, { price: number; time: number }>();
  private lastCloseCheck = new Map<string, string>();

  initialize(context: ExtensionContext) {
    this.context = context;
    this.timer = setInterval(() => { void this.evaluate(); }, 60000);
    void this.evaluate();
  }

  list(): ResearchWatchRule[] {
    return this.context?.globalState.get<ResearchWatchRule[]>(storageKey, []) ?? [];
  }

  subscribe(callback: () => void) {
    this.listeners.add(callback);
    return () => { this.listeners.delete(callback); };
  }

  private change(update: (rules: ResearchWatchRule[]) => ResearchWatchRule[] | undefined) {
    const task = this.queue.then(async () => {
      if (!this.context) throw new Error('观察服务未初始化');
      const next = update(this.list());
      if (!next) return;
      await this.context.globalState.update(storageKey, next);
      this.listeners.forEach(callback => callback());
    });
    this.queue = task.catch(() => {});
    return task;
  }

  async add(data: { id?: unknown; code?: unknown; section?: unknown; index?: unknown }) {
    const code = assertStock(data.code);
    const job = typeof data.id === 'string' && research.find(data.id);
    const stock = job && job.stocks.find(item => item.code === code);
    const { section, index } = data;
    const condition = stock && stock.report && (section === 'conditions' || section === 'invalidation') &&
      typeof index === 'number' && Number.isInteger(index) && stock.report[section][index];
    if (!job || !stock || !condition) throw new Error('找不到这条个股研究条件');
    const mode = await window.showQuickPick([
      { label: '盘中价格穿越', description: '从阈值一侧穿过时提醒', value: 'cross' as const },
      { label: '收盘价核验', description: '用对应交易日未复权收盘价核验', value: 'close' as const },
    ], { title: '选择研究条件的核验方式' });
    if (!mode) return;
    const direction = await window.showQuickPick([
      { label: mode.value === 'cross' ? '向上穿越' : '收盘价达到或高于', value: 'up' as const },
      { label: mode.value === 'cross' ? '向下穿越' : '收盘价达到或低于', value: 'down' as const },
    ], { title: '选择价格方向' });
    if (!direction) return;
    const value = await window.showInputBox({
      title: stock.name + ' · 设置观察价格',
      prompt: condition.slice(0, 180),
      validateInput: text => /^\d+(?:\.\d{1,4})?$/.test(text.trim()) && Number(text) > 0 &&
        Number(text) <= 1000000 ? undefined : '请输入大于 0 的价格，最多 4 位小数',
    });
    if (value === undefined) return;
    const threshold = Number(value);
    await this.change(rules => {
      if (rules.some(rule => !rule.match && rule.jobId === job.id && rule.code === code &&
        rule.condition === condition && rule.mode === mode.value && rule.direction === direction.value && rule.threshold === threshold)) {
        throw new Error('这条观察规则已存在');
      }
      if (rules.filter(rule => !rule.match).length >= 20) throw new Error('最多同时观察 20 条规则');
      return [{
        id: randomUUID(), jobId: job.id, code, name: stock.name, condition, mode: mode.value,
        direction: direction.value, threshold, createdAt: Date.now(),
      }, ...rules].slice(0, 100);
    });
    void this.evaluate();
  }

  remove(id: unknown) {
    if (typeof id !== 'string' || id.length > 64) throw new Error('观察规则编号无效');
    return this.change(rules => rules.filter(rule => rule.id !== id));
  }

  private async finish(rule: ResearchWatchRule, price: number, time: number, tradeDate: string) {
    if (this.request?.signal.aborted || !LeekFundConfig.getConfig('leek-fund.stockRemindSwitch', true)) return;
    let saved = false;
    await this.change(rules => {
      if (!rules.some(item => item.id === rule.id && !item.match)) return undefined;
      saved = true;
      return rules.map(item => item.id === rule.id ? { ...item, match: { price, time, tradeDate } } : item);
    });
    if (!saved) return;
    const label = rule.mode === 'cross' ? '盘中价格' : '收盘价';
    const text = `研究观察触发：${rule.name} ${label} ${price}，阈值 ${rule.threshold}（${tradeDate}）`;
    void webhook.notify('research:' + rule.id, text);
    void window.showWarningMessage(text, '查看原报告').then(action => {
      if (action === '查看原报告') return commands.executeCommand('leek-fund.openResearch', rule.jobId);
    });
  }

  private async evaluate() {
    if (this.request) return;
    if (!LeekFundConfig.getConfig('leek-fund.stockRemindSwitch', true)) { this.prices.clear(); return; }
    const rules = this.list().filter(rule => !rule.match);
    const ids = new Set(rules.map(rule => rule.id));
    for (const id of this.prices.keys()) if (!ids.has(id)) this.prices.delete(id);
    for (const id of this.lastCloseCheck.keys()) if (!ids.has(id)) this.lastCloseCheck.delete(id);
    if (!rules.length) return;
    const controller = new AbortController();
    this.request = controller;
    const signal = controller.signal;
    const now = Date.now();
    const today = shanghaiDate(now);
    try {
      const start = Date.parse(today + 'T09:30:00+08:00');
      const lunch = Date.parse(today + 'T11:30:00+08:00');
      const afternoon = Date.parse(today + 'T13:00:00+08:00');
      const end = Date.parse(today + 'T15:00:00+08:00');
      const live = rules.filter(rule => rule.mode === 'cross');
      if (live.length && ((now >= start && now <= lunch) || (now >= afternoon && now <= end))) {
        const quotes = await marketData.conditionQuotes(Array.from(new Set(live.map(rule => rule.code))), signal);
        for (const rule of live) {
          const quote = quotes.get(rule.code);
          if (!quote || quote.time <= rule.createdAt || quote.time > now + 30000 || now - quote.time > 120000 ||
            shanghaiDate(quote.time) !== today) continue;
          const previous = this.prices.get(rule.id);
          if (previous && quote.time <= previous.time) continue;
          const baseline = previous && quote.time - previous.time <= 180000 && shanghaiDate(previous.time) === today
            ? previous.price : undefined;
          if (watchMatches(rule, quote.price, baseline)) await this.finish(rule, quote.price, quote.time, today);
          this.prices.set(rule.id, quote);
        }
      }
    } catch { /* A failed quote is not a usable crossing sample. */ }
    try {
      const closing = rules.filter(rule => rule.mode === 'close');
      if (closing.length && !signal.aborted) {
        const { data: dates, stale } = await marketData.limitUpDates(signal);
        const date = !stale && dates.find(day => now >= closeCutoff(day));
        if (date) {
          const cutoff = Date.parse(date + 'T15:00:00+08:00');
          const eligible = closing.filter(rule => rule.createdAt < cutoff && this.lastCloseCheck.get(rule.id) !== date);
          const codes = Array.from(new Set(eligible.map(rule => rule.code)));
          for (let offset = 0; offset < codes.length && !signal.aborted; offset += 3) {
            await Promise.allSettled(codes.slice(offset, offset + 3).map(async code => {
              const result = await marketData.conditionClose(code, date, signal);
              if (result.stale) return;
              for (const rule of eligible.filter(item => item.code === code)) {
                if (watchMatches(rule, result.data)) await this.finish(rule, result.data, cutoff, date);
                else this.lastCloseCheck.set(rule.id, date);
              }
            }));
          }
        }
      }
    } catch { /* Missing history is retried while the rule remains pending. */ }
    finally { if (this.request === controller) this.request = undefined; }
  }

  dispose() {
    if (this.timer) clearInterval(this.timer);
    this.request?.abort();
    this.prices.clear();
    this.lastCloseCheck.clear();
    this.listeners.clear();
  }
}

export const researchWatch = new ResearchWatch();
