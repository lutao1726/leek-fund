import { randomBytes } from 'crypto';
import { PortfolioPlan, PortfolioPlanState, validatePlanInput } from '../shared/portfolioPlans';

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
export class PortfolioPlanStore {
  private plans: PortfolioPlan[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private error?: string;
  private unreadable = false;
  private listeners = new Set<() => void>();
  constructor(private read: () => Promise<unknown>, private write: (value: unknown) => Promise<void>) {}
  async initialize() {
    try {
      const saved = await this.read() as { version?: number; plans?: PortfolioPlan[] };
      if (saved.version !== 1 || !Array.isArray(saved.plans) || saved.plans.length > 20) throw new Error('Invalid plans');
      const ids = new Set<string>();
      this.plans = saved.plans.map(plan => {
        if (!plan || !/^[a-f0-9]{24}$/.test(plan.id) || !Number.isInteger(plan.revision) || plan.revision < 1 || ids.has(plan.id) || !Number.isFinite(Date.parse(plan.updatedAt))) throw new Error('Invalid plan');
        ids.add(plan.id);
        return { ...validatePlanInput(plan), id: plan.id, revision: plan.revision, updatedAt: plan.updatedAt };
      });
    } catch (error) {
      if (!['FileNotFound', 'ENOENT'].includes((error as { code?: string }).code || '')) {
        this.unreadable = true; this.error = '研究方案文件读取失败，已禁止覆盖；请检查扩展存储目录。';
      }
    }
  }
  state(): PortfolioPlanState { return { plans: copy(this.plans), error: this.error, readOnly: this.unreadable }; }
  find(id: string) { const plan = this.plans.find(item => item.id === id); return plan && copy(plan); }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private change(update: () => PortfolioPlan[]) {
    const task = this.queue.then(async () => {
      if (this.unreadable) throw new Error(this.error);
      const next = update();
      try { await this.write({ version: 1, plans: next }); }
      catch { this.error = '研究方案保存失败，已有方案保持原样，请重试。'; this.listeners.forEach(listener => listener()); throw new Error(this.error); }
      this.plans = next; this.error = undefined; this.listeners.forEach(listener => listener());
    });
    this.queue = task.catch(() => {}); return task;
  }
  save(input: unknown) {
    const data = validatePlanInput(input);
    const { id, revision } = input as { id?: unknown; revision?: unknown };
    let saved: PortfolioPlan;
    return this.change(() => {
      const old = typeof id === 'string' ? this.plans.find(plan => plan.id === id) : undefined;
      if (id !== undefined && (!old || old.revision !== revision)) throw new Error('方案已变化或被删除，请重新选择后编辑');
      if (!old && this.plans.length >= 20) throw new Error('最多保存20份研究方案');
      const plan: PortfolioPlan = { ...data, id: old?.id || randomBytes(12).toString('hex'), revision: (old?.revision || 0) + 1, updatedAt: new Date().toISOString() };
      saved = plan;
      return [plan, ...this.plans.filter(item => item.id !== plan.id)];
    }).then(() => copy(saved));
  }
  remove(id: unknown, revision: unknown) {
    return this.change(() => {
      const old = typeof id === 'string' && this.plans.find(plan => plan.id === id);
      if (!old || old.revision !== revision) throw new Error('方案已变化或被删除，请刷新后重试');
      return this.plans.filter(plan => plan.id !== id);
    });
  }
}
