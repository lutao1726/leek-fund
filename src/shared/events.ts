import { EventEmitter } from 'events';

/**
 * 全局事件总线的类型化事件表。新增事件先在此登记，避免字符串拼写错误。
 * 动态前缀事件（`updateConfig:`）不在表中，见 updateConfig 说明。
 */
export interface LeekEventMap {
  /** 自选列表更新：(当前列表, 旧列表?)。监听方通常忽略参数。 */
  stockListUpdate: (...args: any[]) => void;
  /** 币安行情更新 */
  binanceListUpdate: (...args: any[]) => void;
  /** 收益状态栏刷新，参数为触发源 StockService */
  'updateBar:stock-profit-refresh': (...args: any[]) => void;
  /** VS Code 配置变化（无参数） */
  onDidChangeConfiguration: (...args: any[]) => void;
  /** 持仓账本变化 */
  portfolioChanged: (...args: any[]) => void;
  /** 复盘档案变化 */
  reviewBookChanged: (...args: any[]) => void;
}

export type LeekEventName = keyof LeekEventMap;

/**
 * 保留与旧版一致的 EventEmitter 行为（测试脚本大量注入 `{ events: bus }`），
 * 同时通过导出方法获得事件名与参数的类型检查。
 */
export class LeekEventBus extends EventEmitter {
  override emit<K extends LeekEventName>(event: K, ...args: Parameters<LeekEventMap[K]>): boolean {
    return super.emit(event, ...args);
  }
  override on<K extends LeekEventName>(event: K, listener: LeekEventMap[K]): this {
    return super.on(event, listener);
  }
  override off<K extends LeekEventName>(event: K, listener: LeekEventMap[K]): this {
    return super.off(event, listener);
  }
  /**
   * `updateConfig:<key>` 动态事件没有静态事件表，保留无类型检查的逃生口。
   * 新代码请优先使用 LeekFundConfig.setConfig + onDidChangeConfiguration。
   */
  emitConfig(key: string, value: unknown): boolean {
    return EventEmitter.prototype.emit.call(this, 'updateConfig:' + key, value);
  }
}

export const events = new LeekEventBus();
