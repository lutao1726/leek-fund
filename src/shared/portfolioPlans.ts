import { calculatePortfolio, currencyOf, equityCode, Position, Quote, validatePosition } from './portfolio';

export interface PortfolioPlanIdentity { id: string; name: string; revision: number }
export interface PortfolioPlan extends PortfolioPlanIdentity { positions: Position[]; updatedAt: string }
export interface PortfolioPlanState { plans: PortfolioPlan[]; error?: string; readOnly?: boolean }
export interface PlanComparison {
  capturedAt: string;
  baseline: PortfolioPlanIdentity;
  target: PortfolioPlanIdentity;
  currencies: { currency: string; baselineValue?: number; targetValue?: number; valueChange?: number; baselineLargest?: number; targetLargest?: number; baselineMissing: string[]; targetMissing: string[] }[];
  rows: { code: string; name: string; currency: string; baselineAmount: number; targetAmount: number; amountChange: number; baselineCost?: number; targetCost?: number; price?: number; quoteTime?: string; valueChange?: number }[];
  notes: string[];
}
export function comparePortfolioPlans(baseline: PortfolioPlan, target: PortfolioPlan, quotes: Quote[], now: number): PlanComparison {
  if (baseline.id === target.id) throw new Error('请选择两份不同的研究方案');
  const today = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  const before = calculatePortfolio(baseline.positions, quotes, today).rows;
  const after = calculatePortfolio(target.positions, quotes, today).rows;
  const summary = (rows: typeof before, currency: string) => {
    const group = rows.filter(row => row.currency === currency);
    const missing = group.filter(row => row.marketValue === undefined || !Number.isFinite(row.marketValue)).map(row => row.code);
    const value = group.reduce((sum, row) => sum + (row.marketValue || 0), 0);
    const complete = !missing.length && Number.isFinite(value);
    return { value: complete ? value : undefined, missing,
      largest: complete && value > 0 ? Math.max(...group.map(row => row.marketValue!)) / value * 100 : undefined };
  };
  const currencies = Array.from(new Set([...before, ...after].map(row => row.currency))).map(currency => {
    const a = summary(before, currency), b = summary(after, currency);
    return { currency, baselineValue: a.value, targetValue: b.value, valueChange: a.value === undefined || b.value === undefined ? undefined : b.value - a.value,
      baselineLargest: a.largest, targetLargest: b.largest, baselineMissing: a.missing, targetMissing: b.missing };
  });
  const quoteMap = new Map(quotes.map(quote => [quote.code, quote]));
  const rows = Array.from(new Set([...baseline.positions, ...target.positions].map(row => row.code))).map(code => {
    const a = baseline.positions.find(row => row.code === code), b = target.positions.find(row => row.code === code);
    const quote = quoteMap.get(code); const price = Number(quote?.price);
    const validPrice = Number.isFinite(price) && price > 0 ? price : undefined;
    const amountChange = (b?.amount || 0) - (a?.amount || 0);
    const valueChange = validPrice === undefined ? undefined : validPrice * amountChange;
    return { code, name: b?.name || a!.name, currency: currencyOf(code), baselineAmount: a?.amount || 0, targetAmount: b?.amount || 0,
      amountChange, baselineCost: a?.unitPrice, targetCost: b?.unitPrice, price: validPrice, quoteTime: quote?.time,
      valueChange: valueChange !== undefined && Number.isFinite(valueChange) ? valueChange : undefined };
  });
  const identity = ({ id, name, revision }: PortfolioPlan) => ({ id, name, revision });
  return { capturedAt: new Date(now).toISOString(), baseline: identity(baseline), target: identity(target), currencies, rows,
    notes: ['两份方案使用同一份本机行情缓存计算；各市场报价日期可能不同，请核对逐股行情时间。',
      '按币种分别比较股票市值与内部集中度，不含现金、费用、汇率及实际成交。缺少报价时不计算该币种的合计或差额。',
      '数量和市值差额仅描述两个模拟方案的区别，不是交易指令、资金需求或收益改善评价。本次不调用 AI。'] };
}
export function validatePlanInput(input: unknown): { name: string; positions: Position[] } {
  const value = input as { name?: unknown; positions?: unknown };
  if (!value || typeof value.name !== 'string' || !value.name.trim() || value.name.trim().length > 60) throw new Error('方案名称须为1至60字');
  if (!Array.isArray(value.positions) || !value.positions.length || value.positions.length > 50) throw new Error('每份研究方案须包含1至50只股票');
  const positions = value.positions.map(row => {
    const position = validatePosition(row);
    if (!equityCode.test(position.code) || position.isSellOut) throw new Error('研究方案仅支持未清仓的 A股、港股和美股');
    return { code: position.code.toLowerCase(), name: position.name, amount: position.amount, unitPrice: position.unitPrice };
  });
  if (new Set(positions.map(position => position.code)).size !== positions.length) throw new Error('研究方案包含重复股票代码');
  return { name: value.name.trim(), positions };
}
