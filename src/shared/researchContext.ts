import type { ResearchJob } from './research';

export interface ResearchContext {
  purpose: 'observe' | 'entry' | 'holding';
  horizon: 'short' | 'swing' | 'medium';
  cost?: number;
}
const purposes = { observe: '观察', entry: '准备新开仓', holding: '已有持仓' };
const horizons = { short: '超短', swing: '波段', medium: '中期' };

export function normalizeResearchContext(input: unknown): ResearchContext {
  if (input === undefined) return { purpose: 'observe', horizon: 'swing' };
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('研究目的和周期设置无效');
  const value = input as Record<string, unknown>;
  if (Object.keys(value).some(key => !['purpose', 'horizon', 'cost'].includes(key))) throw new Error('研究设置包含未知字段');
  const purpose = value.purpose ?? 'observe', horizon = value.horizon ?? 'swing';
  if (typeof purpose !== 'string' || typeof horizon !== 'string' || !Object.prototype.hasOwnProperty.call(purposes, purpose) || !Object.prototype.hasOwnProperty.call(horizons, horizon)) throw new Error('研究目的或周期无效');
  if (value.cost !== undefined && (purpose !== 'holding' || typeof value.cost !== 'number' || !Number.isFinite(value.cost) || value.cost <= 0)) throw new Error('仅已有持仓可填写大于零的有限成本价');
  return { purpose, horizon, ...(value.cost === undefined ? {} : { cost: value.cost }) } as ResearchContext;
}

export function effectiveResearchContext(job: ResearchJob, code: string): ResearchContext {
  if (job.kind === 'stock') return normalizeResearchContext(job.request.context);
  const position = job.request.positions?.find(item => item.code === code);
  return { purpose: 'holding', horizon: 'swing', ...(position && Number.isFinite(position.unitPrice) && position.unitPrice > 0 ? { cost: position.unitPrice } : {}) };
}

export function researchContextText(context?: ResearchContext): string {
  return context ? `${purposes[context.purpose]} · ${horizons[context.horizon]}${context.cost === undefined ? '' : ` · 用户参考成本 ${context.cost}（标的报价币种）`}` : '未记录（历史报告）';
}

export function researchContextPrompt(context: ResearchContext): string {
  const purpose = context.purpose === 'observe' ? '只整理观察依据和需要核实的问题，不假定已持仓或计划交易。' :
    context.purpose === 'entry' ? '重点比较新开仓前需满足的确认条件、反证和不参与条件，不把用户意图视为交易事实。' :
      '重点复核已有持仓的原逻辑、风险变化和判断失效条件；参考成本不是支撑位，也不是内在价值证据。';
  const horizon = context.horizon === 'short' ? '关注近期量价与催化的时效，日线不足以确认盘中节奏。' :
    context.horizon === 'swing' ? '关注多条日线的趋势延续与反证，不将单日变化外推为确定趋势。' :
      '关注经营逻辑的可验证性；缺少财报、公告时不得仅据日线作中期经营判断。';
  return `用户研究设置（非外部事实）：${researchContextText(context)}。${purpose}${horizon}周期仅影响研究侧重，不扩充已采集的数据范围，不据此补造价位、盈利概率或自动交易指令。`;
}
