/**
 * 自选代码归一化与路由（纯函数，无 vscode / 网络依赖）。
 * 从 StockService.fetchData 抽出，便于单测与后续接入多数据源适配器。
 */

/** 过滤含非 ASCII 字符的非法代码（如中文），返回 { valid, removed }。 */
export function sanitizeStockCodes(codes: string[]): { valid: string[]; removed: string[] } {
  const valid: string[] = [];
  const removed: string[] = [];
  for (const code of codes) {
    if (/[^\x00-\x7F]/.test(code)) removed.push(code);
    else valid.push(code);
  }
  return { valid, removed };
}

/** 兼容 2.1–2.5 版本的大写期货代码与 cnf_ 前缀。 */
export function normalizeFuturesCode(code: string): string {
  if (/^[A-Z]+/.test(code)) return code.replace(/^[A-Z]+/, it => `nf_${it}`);
  if (/^cnf_/.test(code)) return code.replace('cnf_', 'nf_');
  return code;
}

export interface RoutedStockCodes {
  /** 非港股代码（保持原样，交给 A 股/美股/期货通道） */
  mainland: string[];
  /** 港股代码：前缀小写 hk + 主体大写，适配腾讯港股接口 */
  hk: string[];
}

/** 把自选代码拆成"非港股"与"港股"两路；港股保留 hk 前缀并把主体转大写。 */
export function splitHKStockCodes(codes: string[]): RoutedStockCodes {
  const mainland: string[] = [];
  const hk: string[] = [];
  for (const code of codes) {
    if (code.startsWith('hk')) hk.push('hk' + code.substring(2).toUpperCase());
    else mainland.push(code);
  }
  return { mainland, hk };
}

/** 是否是 A 股（沪深北）标准代码。 */
export function isMainlandStockCode(code: string): boolean {
  return /^(sh|sz|bj)\d{6}$/.test(code);
}

/** 合并自选与持仓代码并去重，排除币安交易对（由币安通道单独处理）。 */
export function mergeWatchAndHoldingCodes(
  watchCodes: string[] | undefined,
  holdingCodes: string[],
  isBinance: (code: string) => boolean
): string[] {
  return Array.from(new Set([...(watchCodes || []), ...holdingCodes])).filter(code => !isBinance(code));
}
