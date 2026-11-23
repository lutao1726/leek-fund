export interface ResearchWatchRule {
  id: string;
  jobId: string;
  code: string;
  name: string;
  condition: string;
  mode: 'cross' | 'close';
  direction: 'up' | 'down';
  threshold: number;
  createdAt: number;
  match?: { price: number; time: number; tradeDate: string };
}

export function watchMatches(rule: Pick<ResearchWatchRule, 'mode' | 'direction' | 'threshold'>, price: number, previous?: number) {
  const hit = rule.direction === 'up' ? price >= rule.threshold : price <= rule.threshold;
  if (!hit || rule.mode === 'close') return hit;
  return previous !== undefined && (rule.direction === 'up' ? previous < rule.threshold : previous > rule.threshold);
}
