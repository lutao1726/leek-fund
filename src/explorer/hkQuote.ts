/**
 * 腾讯港股行情（getTencentHKStockData 返回项）的字段格式化与涨跌计算（纯函数）。
 * 格式化/时间函数由调用方注入，避免依赖 vscode / moment。
 */

export interface HkQuoteSource {
  code: string;
  name: string;
  open: string | number;
  yestclose: string | number;
  price: string | number;
  high: string | number;
  low: string | number;
  volume?: string | number;
  amount?: string | number;
  time: string | number;
}

export interface HkFormattedQuote {
  open: string;
  yestclose: string;
  price: string;
  low: string;
  high: string;
  volume: string;
  amount: string;
  time: string;
  updown: string;
  percent: string;
  symbol: string;
}

export interface HkQuoteFormatters {
  fixed: (open: any, yestclose: any, price: any, high: any, low: any) => number;
  formatNumber: (value: number, fixed: number, format?: boolean) => string;
  formatTime: (time: any) => string;
}

/**
 * 字段规则与原 StockService.getHKStockData 一致：
 * - 数值字段按 fixed 精度格式化（volume/amount 缺省按 0）
 * - 竞价阶段开盘与现价同时 <= 0 时，仅涨跌计算改用昨收（展示价保持原格式化值，与旧实现一致）
 * - updown = 现价 - 昨收；percent 带符号、两位小数
 * - symbol 去掉 hk 前缀
 */
export function formatHkQuote(item: HkQuoteSource, fmt: HkQuoteFormatters): HkFormattedQuote {
  const { open, yestclose, price, high, low } = item;
  const fixed = fmt.fixed(open, yestclose, price, high, low);
  const openF = fmt.formatNumber(Number(open), fixed, false);
  const yestcloseF = fmt.formatNumber(Number(yestclose), fixed, false);
  const priceF = fmt.formatNumber(Number(price), fixed, false);
  const lowF = fmt.formatNumber(Number(low), fixed, false);
  const highF = fmt.formatNumber(Number(high), fixed, false);
  const volumeF = fmt.formatNumber(Number(item.volume || 0), 2);
  const amountF = fmt.formatNumber(Number(item.amount || 0), 2);
  // 与旧实现一致：竞价回退只影响 updown/percent，不回写展示价 price。
  const changePrice = Number(openF) <= 0 && Number(priceF) <= 0 ? yestcloseF : priceF;
  const updown = fmt.formatNumber(+changePrice - +yestcloseF, fixed, false);
  const percent = (+updown >= 0 ? '+' : '-') + fmt.formatNumber((Math.abs(+updown) / +yestcloseF) * 100, 2, false);
  return {
    open: openF, yestclose: yestcloseF, price: priceF, low: lowF, high: highF,
    volume: volumeF, amount: amountF, time: fmt.formatTime(item.time),
    updown, percent, symbol: item.code.replace('hk', ''),
  };
}
