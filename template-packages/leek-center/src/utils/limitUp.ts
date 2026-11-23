import type { LimitUpPool, LimitUpStock } from '../../../../src/shared/limitUp';

export function rankLimitTopics(stocks: LimitUpStock[], labels: (stock: LimitUpStock) => string[]) {
  const groups = new Map<string, { name: string; count: number; consecutive: number; highest: number }>();
  for (const stock of stocks) {
    for (const name of labels(stock)) {
      const group = groups.get(name) ?? { name, count: 0, consecutive: 0, highest: 0 };
      group.count++;
      if (stock.streak > 1) group.consecutive++;
      group.highest = Math.max(group.highest, stock.streak);
      groups.set(name, group);
    }
  }
  return Array.from(groups.values()).sort((a, b) => b.count - a.count || b.highest - a.highest || a.name.localeCompare(b.name, 'zh-CN'));
}

export function summarizeLimitUp(current: LimitUpPool, previous: LimitUpPool | undefined, includeST: boolean) {
  const stocks = current.items.filter(stock => includeST || !stock.isST);
  const levels = new Map<number, LimitUpStock[]>();
  for (const stock of stocks) {
    const level = levels.get(stock.streak) ?? [];
    level.push(stock);
    levels.set(stock.streak, level);
  }
  const ladder = Array.from(levels, ([streak, items]) => ({
    streak,
    items: items.sort((a, b) => (a.openCount ?? Infinity) - (b.openCount ?? Infinity) ||
      (a.firstSeal ?? '99').localeCompare(b.firstSeal ?? '99') || a.code.localeCompare(b.code)),
  })).sort((a, b) => b.streak - a.streak);
  const promotions = new Map<number, { from: number; base: number; advanced: number }>();
  if (previous && !previous.partial && !current.partial) {
    const currentByCode = new Map(stocks.map(stock => [stock.code, stock]));
    for (const stock of previous.items) {
      if (!includeST && stock.isST) continue;
      const group = promotions.get(stock.streak) ?? { from: stock.streak, base: 0, advanced: 0 };
      group.base++;
      if (currentByCode.get(stock.code)?.streak === stock.streak + 1) group.advanced++;
      promotions.set(stock.streak, group);
    }
  }
  const firstBoards = levels.get(1)?.length ?? 0;
  return {
    count: stocks.length,
    firstBoards,
    consecutive: stocks.length - firstBoards,
    maxStreak: ladder[0]?.streak,
    reopened: stocks.every(stock => stock.openCount !== undefined) ? stocks.filter(stock => stock.openCount! > 0).length : undefined,
    turnover: stocks.every(stock => stock.turnover !== undefined) ? stocks.reduce((sum, stock) => sum + stock.turnover!, 0) : undefined,
    ladder,
    stocks,
    promotions: Array.from(promotions.values()).sort((a, b) => a.from - b.from),
  };
}
