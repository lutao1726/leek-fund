import { randomUUID } from 'crypto';
import { commands, ExtensionContext, window } from 'vscode';
import { closeCutoff, shanghaiDate } from '../shared/limitUp';
import { assertStock } from '../shared/market';
import { LeekFundConfig } from '../shared/leekConfig';
import { ResearchWatchCheck, ResearchWatchRule, researchWatchMarkdown, summarizeWatches, watchDeadline, watchMatches, watchSource, watchState } from '../shared/researchWatch';
import { marketData } from './marketData';
import { research } from './research';
import { muted, noticeLog } from '../shared/quietHours';
import { webhook } from './webhook';
import Log from '../shared/log';

const storageKey = 'researchWatch.v1';

function checked(rule: ResearchWatchRule, check: ResearchWatchCheck): ResearchWatchRule {
  const previous = rule.lastCheck;
  const same = previous?.outcome === check.outcome && previous?.tradeDate === check.tradeDate && previous?.note === check.note;
  if (same && previous && check.at - previous.at < 3600000 && check.quoteTime === undefined) return rule;
  const append = !same || !rule.checks?.length || check.at - rule.checks[0].at >= 3600000;
  const verifiedThrough = rule.mode === 'close' && check.outcome === 'sampled' ? check.tradeDate : rule.verifiedThrough;
  return { ...rule, verifiedThrough, lastCheck: check, checks: append ? [check, ...(rule.checks || [])].slice(0, 50) : rule.checks };
}

class ResearchWatch {
  private context?: ExtensionContext;
  private queue: Promise<void> = Promise.resolve();
  private timer?: NodeJS.Timeout;
  private request?: AbortController;
  private listeners = new Set<() => void>();
  private prices = new Map<string, { price: number; time: number }>();
  private disposed = false;

  initialize(context: ExtensionContext) {
    this.context = context;
    this.disposed = false;
    this.timer = setInterval(() => { void this.evaluate().catch(() => Log.warn('Research watch evaluation failed')); }, 60000);
    void this.evaluate().catch(() => Log.warn('Research watch evaluation failed'));
  }

  list(): ResearchWatchRule[] {
    return this.context?.globalState.get<ResearchWatchRule[]>(storageKey, []) ?? [];
  }
  snapshot() { return summarizeWatches(this.list(), Date.now()); }

  detail(id: unknown): ResearchWatchRule {
    if (typeof id !== 'string' || id.length > 64) throw new Error('观察规则编号无效');
    const rule = this.list().find(item => item.id === id);
    if (!rule) throw new Error('观察规则已不存在');
    return JSON.parse(JSON.stringify(rule));
  }

  exportMarkdown(id: unknown) {
    return researchWatchMarkdown(this.detail(id), Date.now());
  }

  subscribe(callback: () => void) {
    this.listeners.add(callback);
    return () => { this.listeners.delete(callback); };
  }

  private change(update: (rules: ResearchWatchRule[]) => ResearchWatchRule[] | undefined) {
    const task = this.queue.then(async () => {
      if (!this.context || this.disposed) throw new Error('观察服务未初始化或已关闭');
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
    const source = watchSource(job, stock);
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
    const duration = await window.showQuickPick([
      { label: '观察 7 个自然日', value: 7 }, { label: '观察 30 个自然日', value: 30 },
      { label: '自定义截止日期', value: 0 },
    ], { title: '设置观察期限（截至所选日期北京时间 23:59:59）' });
    if (!duration) return;
    let expiresAt: number;
    if (duration.value) {
      expiresAt = watchDeadline(shanghaiDate(Date.now() + duration.value * 86400000))!;
    } else {
      const date = await window.showInputBox({ title: '观察截止日期', prompt: '北京时间 YYYY-MM-DD，最长一年',
        validateInput: text => {
          const deadline = watchDeadline(text.trim());
          return deadline !== undefined && deadline > Date.now() && deadline <= Date.now() + 366 * 86400000 ? undefined : '请输入今天起一年内的有效日期，如 2026-12-31';
        } });
      if (date === undefined) return;
      expiresAt = watchDeadline(date.trim())!;
    }
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw new Error('截止日期已过，请重新添加观察');
    await this.change(rules => {
      if (rules.some(rule => watchState(rule, Date.now()) === 'pending' && rule.jobId === job.id && rule.code === code &&
        rule.condition === condition && rule.mode === mode.value && rule.direction === direction.value && rule.threshold === threshold)) {
        throw new Error('这条观察规则已存在');
      }
      if (rules.filter(rule => watchState(rule, Date.now()) === 'pending').length >= 20) throw new Error('最多同时观察 20 条规则');
      const added: ResearchWatchRule = {
        id: randomUUID(), jobId: job.id, code, name: stock.name, condition, mode: mode.value,
        direction: direction.value, threshold, createdAt: Date.now(), section, expiresAt, source,
      };
      const pending = rules.filter(rule => watchState(rule, Date.now()) === 'pending');
      const completed = rules.filter(rule => watchState(rule, Date.now()) !== 'pending');
      return [added, ...pending, ...completed.slice(0, 99 - pending.length)];
    });
    void this.evaluate().catch(() => Log.warn('Research watch evaluation failed'));
  }

  async review(id: unknown) {
    if (typeof id !== 'string' || id.length > 64 || !this.list().some(rule => rule.id === id)) throw new Error('观察规则已不存在');
    const result = await window.showQuickPick([
      { label: '证据不足，继续观察', value: 'uncertain' as const },
      { label: '研究逻辑得到支持', value: 'supported' as const },
      { label: '研究逻辑被推翻', value: 'invalidated' as const },
    ], { title: '记录人工复盘结论（独立于价格规则是否命中）' });
    if (!result) return;
    const note = await window.showInputBox({ title: '填写复盘依据', prompt: '记录核对的事实、来源或仍缺少的证据（最多 1000 字）',
      validateInput: text => text.trim().length > 0 && text.trim().length <= 1000 ? undefined : '请填写 1 至 1000 字的复盘依据' });
    if (note === undefined) return;
    if (!note.trim() || note.trim().length > 1000) throw new Error('复盘依据须为 1 至 1000 字');
    await this.change(rules => {
      if (!rules.some(rule => rule.id === id)) throw new Error('观察规则已不存在');
      return rules.map(rule => rule.id === id ? { ...rule, reviews: [{ at: Date.now(), outcome: result.value, note: note.trim() }, ...(rule.reviews || [])].slice(0, 20) } : rule);
    });
  }

  remove(id: unknown) {
    if (typeof id !== 'string' || id.length > 64) throw new Error('观察规则编号无效');
    return this.change(rules => rules.filter(rule => rule.id !== id));
  }

  private async finish(rule: ResearchWatchRule, price: number, time: number, tradeDate: string) {
    if (this.request?.signal.aborted || !LeekFundConfig.getConfig('leek-fund.stockRemindSwitch', true)) return;
    let saved = false;
    await this.change(rules => {
      if (this.request?.signal.aborted || !rules.some(item => item.id === rule.id && !item.match && item.expiredAt === undefined &&
        (item.expiresAt === undefined || time <= item.expiresAt))) return undefined;
      saved = true;
      return rules.map(item => item.id === rule.id ? checked({ ...item, match: { price, time, tradeDate } },
        { at: Date.now(), outcome: 'matched', price, quoteTime: time, tradeDate }) : item);
    });
    if (!saved || this.disposed || this.request?.signal.aborted) return;
    const silent = muted(LeekFundConfig.getConfig('leek-fund.quietHours'), 'research', rule.code);
    const label = rule.mode === 'cross' ? '盘中价格' : '收盘价';
    const prefix = rule.mode === 'close' && tradeDate !== shanghaiDate(Date.now()) ? '历史补查 · ' : '';
    const text = `${prefix}研究价格规则命中：${rule.name} ${label} ${price}，阈值 ${rule.threshold}（${tradeDate}）；研究逻辑仍需复盘核验`;
    noticeLog.record?.(rule.code, text, 'research', silent);
    if (silent) return;
    void webhook.notify('research:' + rule.id, text);
    void window.showWarningMessage(text, '查看原报告').then(action => {
      if (action === '查看原报告') return commands.executeCommand('leek-fund.openResearch', rule.jobId);
    });
  }

  private async evaluate() {
    if (this.request || this.disposed) return;
    const controller = new AbortController();
    this.request = controller;
    const signal = controller.signal;
    const now = Date.now();
    const today = shanghaiDate(now);
    const checks = new Map<string, ResearchWatchCheck>();
    const record = (rule: ResearchWatchRule, check: Omit<ResearchWatchCheck, 'at'>) => checks.set(rule.id, { ...check, at: now });
    try {
      const rules = this.list().filter(rule => !rule.match && rule.expiredAt === undefined &&
        (rule.mode === 'close' || watchState(rule, now) === 'pending'));
      const ids = new Set(rules.map(rule => rule.id));
      for (const id of this.prices.keys()) if (!ids.has(id)) this.prices.delete(id);
      if (signal.aborted || !rules.length) return;
      if (!LeekFundConfig.getConfig('leek-fund.stockRemindSwitch', true)) {
        this.prices.clear();
        rules.forEach(rule => record(rule, { outcome: 'paused', note: '价格预警已关闭，暂停自动核验。' }));
        return;
      }
      const start = Date.parse(today + 'T09:30:00+08:00');
      const lunch = Date.parse(today + 'T11:30:00+08:00');
      const afternoon = Date.parse(today + 'T13:00:00+08:00');
      const end = Date.parse(today + 'T15:00:00+08:00');
      const live = rules.filter(rule => rule.mode === 'cross');
      if (live.length && ((now >= start && now <= lunch) || (now >= afternoon && now <= end))) {
        try {
          const quotes = await marketData.conditionQuotes(Array.from(new Set(live.map(rule => rule.code))), signal);
          for (const rule of live) {
            const quote = quotes.get(rule.code);
            if (!quote || quote.time <= rule.createdAt || quote.time > now + 30000 || now - quote.time > 120000 ||
              shanghaiDate(quote.time) !== today || !Number.isFinite(quote.price) || quote.price <= 0) {
              record(rule, { outcome: 'unavailable', tradeDate: today, note: '缺少有效且及时的盘中报价。' });
              continue;
            }
            const previous = this.prices.get(rule.id);
            if (previous && quote.time <= previous.time) continue;
            const baseline = previous && quote.time - previous.time <= 180000 && shanghaiDate(previous.time) === today
              ? previous.price : undefined;
            if (watchMatches(rule, quote.price, baseline)) await this.finish(rule, quote.price, quote.time, today);
            else record(rule, { outcome: 'sampled', price: quote.price, quoteTime: quote.time, tradeDate: today,
              note: baseline === undefined ? '已建立价格基线，尚不能判断穿越。' : '本次相邻采样未命中穿越规则。' });
            this.prices.set(rule.id, quote);
          }
        } catch {
          live.forEach(rule => record(rule, { outcome: 'unavailable', tradeDate: today, note: '盘中行情获取失败，本次未完成核验。' }));
        }
      }
      const closing = rules.filter(rule => rule.mode === 'close');
      if (closing.length && !signal.aborted) {
        try {
          const calendar = await marketData.limitUpDates(signal, false, 400);
          if (calendar.stale || !calendar.data.length) throw new Error('交易日不可用');
          const dates = calendar.data.filter(day => now >= closeCutoff(day)).sort();
          const batches = new Map<string, Array<{ rule: ResearchWatchRule; days: string[] }>>();
          for (const rule of closing) {
            const days = dates.filter(day => {
              const time = closeCutoff(day) - 300000;
              return (!rule.verifiedThrough || day > rule.verifiedThrough) && time > rule.createdAt && time <= (rule.expiresAt ?? Infinity) &&
                !(rule.lastCheck?.outcome === 'sampled' && rule.lastCheck.tradeDate === day) &&
                !rule.checks?.some(check => check.outcome === 'sampled' && check.tradeDate === day);
            });
            if (!days.length) continue;
            const group = batches.get(rule.code) || [];
            group.push({ rule, days });
            batches.set(rule.code, group);
          }
          const groups = Array.from(batches);
          for (let offset = 0; offset < groups.length && !signal.aborted; offset += 3) {
            await Promise.all(groups.slice(offset, offset + 3).map(async ([code, group]) => {
              try {
                const result = await marketData.conditionCloses(code, signal);
                if (signal.aborted) return;
                if (result.stale) throw new Error('行情已过期');
                for (const { rule, days } of group) {
                  let missing = 0;
                  let last: string | undefined;
                  for (const day of days) {
                    const price = result.data[day];
                    if (!Number.isFinite(price) || price <= 0) { missing++; continue; }
                    if (watchMatches(rule, price)) {
                      await this.finish(rule, price, closeCutoff(day) - 300000, day);
                      last = undefined;
                      missing = 0;
                      break;
                    }
                    last = day;
                  }
                  if (missing) record(rule, { outcome: 'unavailable', note: missing + ' 个交易日缺少有效收盘价，将重试核验。' });
                  else if (last) record(rule, { outcome: 'sampled', price: result.data[last], quoteTime: closeCutoff(last) - 300000,
                    tradeDate: last, note: '已核验 ' + days.length + ' 个交易日的未复权收盘价，未命中规则。' });
                }
              } catch {
                if (!signal.aborted) group.forEach(({ rule }) => record(rule, { outcome: 'unavailable', note: '未复权收盘价核验失败，稍后重试。' }));
              }
            }));
          }
        } catch {
          closing.forEach(rule => record(rule, { outcome: 'unavailable', note: '交易日数据获取失败，本次未完成核验。' }));
        }
      }
    } finally {
      try {
        if (!signal.aborted && (checks.size || this.list().some(rule => !rule.match && !rule.expiredAt && watchState(rule, now) === 'expired'))) await this.change(rows => {
          if (signal.aborted) return undefined;
          let changed = false;
          const next = rows.map(rule => {
            const check = checks.get(rule.id);
            if (rule.match || rule.expiredAt !== undefined) return rule;
            const incomplete = check?.outcome === 'unavailable' || check?.outcome === 'paused';
            if (watchState(rule, now) === 'expired' && (!incomplete || now - rule.expiresAt! > 7 * 86400000)) {
              changed = true;
              const sampled = check ? checked(rule, check) : rule;
              return checked({ ...sampled, expiredAt: rule.expiresAt },
                { at: now, outcome: 'expired', note: incomplete ? '观察已结束，部分交易日未能核验。' : '观察期限已结束，未记录价格规则命中；不代表期间从未满足条件。' });
            }
            if (!check) return rule;
            const result = checked(rule, check);
            if (result !== rule) changed = true;
            return result;
          });
          return changed ? next : undefined;
        });
      } finally { if (this.request === controller) this.request = undefined; }
    }
  }

  dispose() {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    this.request?.abort();
    this.prices.clear();
    this.listeners.clear();
  }
}

export const researchWatch = new ResearchWatch();
