import { equityCode, currencyOf } from './portfolio';
import type { DailySummarySnapshot } from './dailySummary';
import { validFollowupDate } from './authorFollowup';

export function ledger(csv: string, until: string) {
  if (typeof csv !== 'string' || csv.length > 250000 || !validFollowupDate(until)) throw new Error('流水或日期无效');
  const balances = new Map<string, { code: string; currency: string; amount: number; cost: number; realized: number; dividend: number }>();
  let previous = '';
  csv.trim().split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const fields = line.split(',').map(value => value.trim());
    const [date, code, action, qty, price, fee = '0'] = fields;
    const fail = () => new Error('流水第 ' + (i + 1) + ' 行无效，请检查日期顺序、代码、金额或可卖数量');
    if (fields.length < 5 || fields.length > 6 || !validFollowupDate(date) || date < previous ||
      !equityCode.test(code) || code !== code.toLowerCase() || !['买入', '卖出', '分红'].includes(action) ||
      ![qty, price, fee].every(x => /^\d{1,12}(?:\.\d{1,8})?$/.test(x)) || +qty <= 0 || +price <= 0) throw fail();
    previous = date;
    if (date > until) return;
    const row = balances.get(code) || { code, currency: currencyOf(code), amount: 0, cost: 0, realized: 0, dividend: 0 };
    const value = +qty * +price;
    if (action === '买入') {
      row.cost += value + +fee;
      row.amount += +qty;
    } else if (action === '卖出') {
      if (!row.amount || +qty > row.amount + 1e-9) throw fail();
      const cost = row.cost * +qty / row.amount;
      row.realized += value - +fee - cost;
      row.cost -= cost;
      row.amount -= +qty;
      if (Math.abs(row.amount) < 1e-9) row.cost = row.amount = 0;
    } else row.dividend += value - +fee;
    balances.set(code, row);
  });
  return Array.from(balances.values());
}

export function closeReport(snapshot: DailySummarySnapshot) {
  const rows = snapshot.rows.filter(row => row.watched && /^(sh|sz|bj)\d{6}$/.test(row.code) &&
    row.quoteDate === snapshot.date && row.percent !== undefined && (row.quoteTime || '').slice(11, 16) >= '15:00');
  if (!rows.length) return;
  const up = rows.filter(row => row.percent! > 0).length;
  const down = rows.filter(row => row.percent! < 0).length;
  const leaders = rows.sort((a, b) => Math.abs(b.percent!) - Math.abs(a.percent!)).slice(0, 5);
  const news = snapshot.news.items.filter(item => item.date === snapshot.date).slice(0, 5);
  return { date: snapshot.date, up, down, count: rows.length, text: [
    '## ' + snapshot.date + ' 沪深北自选复盘',
    '收盘报价 ' + rows.length + ' 只，上涨 ' + up + '，下跌 ' + down + '，平盘 ' + (rows.length - up - down),
    ...leaders.map(row => '- ' + row.name + ' ' + row.code + ' ' + row.percent + '% · ' + row.quoteTime),
    '研究价格命中 ' + (snapshot.watches?.matchedToday || 0) + ' 条，相关快讯 ' + snapshot.news.today + ' 条',
    ...news.map(item => '- [' + item.source + '] ' + item.text.slice(0, 240)),
    ...leaders.filter(row => row.latestReport).map(row => '- 已有研究 ' + row.code + ' · ' + row.latestReport!.at + ' · ' + row.latestReport!.summary.slice(0, 200))
  ].join('\n\n') };
}
export type CloseReport = NonNullable<ReturnType<typeof closeReport>>;

export interface Combo {
  code: string; above?: number; below?: number; rise?: number; volume?: number; near?: number; loss?: number;
  drawdown?: number;
  cooldown: number; channel: '记录' | '弹窗' | '弹窗和机器人';
}
export function validCombo(rule: Combo) {
  const keys = ['above', 'below', 'rise', 'volume', 'near', 'loss', 'drawdown'] as const;
  return !!rule && /^(sh|sz|bj)\d{6}$/.test(rule.code) && Number.isInteger(rule.cooldown) &&
    rule.cooldown >= 1 && rule.cooldown <= 1440 && ['记录', '弹窗', '弹窗和机器人'].includes(rule.channel) &&
    keys.some(key => rule[key] !== undefined) &&
    keys.every(key => rule[key] === undefined || (Number.isFinite(rule[key]) && rule[key]! > 0));
}
export function matchesCombo(rule: Combo, price: number, rise?: number, volume?: number, cost?: number, peak?: number) {
  return validCombo(rule) && price > 0 && Number.isFinite(price) &&
    (!rule.above || price >= rule.above) && (!rule.below || price <= rule.below) &&
    (!rule.rise || (rise !== undefined && rise >= rule.rise)) &&
    (!rule.volume || (volume !== undefined && volume >= rule.volume)) &&
    (!rule.drawdown || (!!peak && (1 - price / peak) * 100 >= rule.drawdown - 1e-8)) &&
    (!rule.near || (!!cost && Math.abs(price / cost - 1) * 100 <= rule.near + 1e-8)) &&
    (!rule.loss || (!!cost && (1 - price / cost) * 100 >= rule.loss - 1e-8));
}
