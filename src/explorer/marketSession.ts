/**
 * 美股盘前/盘中/盘后时段判断（纯函数，接受 moment-timezone 实例，便于单测）。
 * 区间与原先内联逻辑保持一致：
 *  - 盘前：04:00–09:30（美东）
 *  - 盘中：09:30–16:00
 *  - 盘后：16:00–20:00
 */
export interface MomentLike {
  isBetween(a: any, b: any, granularity?: any, inclusivity?: any): boolean;
  clone(): MomentLike;
  set(unit: { hour: number; minute: number; second: number; millisecond: number }): MomentLike;
}

export interface UsMarketSessions {
  pre: boolean;
  main: boolean;
  after: boolean;
}

export function usMarketSessions(estTime: MomentLike): UsMarketSessions {
  const at = (hour: number, minute: number) => estTime.clone().set({ hour, minute, second: 0, millisecond: 0 });
  return {
    pre: estTime.isBetween(at(4, 0), at(9, 30)),
    main: estTime.isBetween(at(9, 30), at(16, 0)),
    after: estTime.isBetween(at(16, 0), at(20, 0)),
  };
}
