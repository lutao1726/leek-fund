import type { ExtensionContext } from 'vscode';
import { DEFAULT_LABEL_FORMAT } from './shared/constant';
import type { ForexData } from './shared/typed';

export interface XuanGuBaoNewsState {
  messages: Array<any>;
  next_cursor: string;
  lastUpdate: number;
  /** 全量当天新闻 */
  allDayMessages: Array<any>;
}

/**
 * 插件运行期共享状态（显式字段 + 默认值）。
 * 仍以默认导出的单例供既有 `globalState.xxx` 读写；新代码请优先通过服务/参数传递状态，
 * 不要继续往这里堆字段。测试可用 `new AppState()` 获得隔离实例或调用 `reset()`。
 */
export class AppState {
  context!: ExtensionContext;
  iconType = 'arrow';
  /** 仅用于匿名设备标识（已不再上报遥测，保留以兼容旧调用） */
  readonly deviceId = Math.random().toString(16).substr(2) + Math.random().toString(32).substr(2);
  stocksRemind: Record<string, any> = {};
  /** 是否展示盈亏 */
  showEarnings = 1;
  /** 是否打开提醒 */
  remindSwitch = 1;
  /** K 线图类型：1 筹码分布 K 线图，0 常规 K 线图 */
  kLineChartSwitch = 0;
  /** 新闻刷新频率（毫秒） */
  newsIntervalTime = 20000;
  labelFormat = DEFAULT_LABEL_FORMAT;
  /** 是否开启股票持仓提示 */
  stockHeldTipShow = true;
  aStockCount = 0;
  usStockCount = 0;
  hkStockCount = 0;
  /** 期货数量 */
  cnfStockCount = 0;
  /** 海外期货数量 */
  hfStockCount = 0;
  noDataStockCount = 0;
  /** 当天是否中国节假日（插件启动时异步获取；默认 false，接口异常时按非节假日继续运行） */
  isHolidayChina = false;
  /** 控制只显示一次错误弹窗 */
  showStockErrorInfo = true;
  /** 图表是否沉浸式背景 */
  immersiveBackground = true;
  isDevelopment = false;
  /** 缓存的持仓/成本配置 */
  stockPrice: Record<string, any> = {};
  stockPriceCacheDate = '2020-10-30';
  /** 外汇信息 */
  forexList: Array<ForexData> = [];
  xuanGuBaoNews: XuanGuBaoNewsState = {
    messages: [],
    next_cursor: '',
    lastUpdate: 0,
    allDayMessages: [],
  };

  /** 恢复默认值（保留 context 与 deviceId）。 */
  reset(): void {
    const context = this.context;
    const fresh = new AppState();
    Object.assign(this, fresh);
    this.context = context;
  }
}

const globalState = new AppState();

export default globalState;
