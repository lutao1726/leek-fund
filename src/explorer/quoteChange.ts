/**
 * 新浪行情（A股/美股/期货）构造完 stockItem 后的统一涨跌计算（纯函数）。
 * 从 StockService.getStockData 的 `if (stockItem)` 段抽出：
 *  - 竞价阶段 open 与 price 同时 <= 0 时，用昨收参与涨跌计算（不修改展示价）
 *  - updown = price - yestclose
 *  - percent 带正负号、两位小数
 */

export interface QuoteChangeInput {
  open: string | number;
  yestclose: string | number;
  price: string | number;
}

export interface QuoteChange {
  updown: string;
  percent: string;
}

export interface QuoteChangeFormatters {
  formatNumber: (value: number, fixed: number, format?: boolean) => string;
}

export function computeQuoteChange(quote: QuoteChangeInput, fixedNumber: number, fmt: QuoteChangeFormatters): QuoteChange {
  let price: string | number = quote.price;
  // 竞价阶段部分开盘和价格为 0.00，直接用昨收计算涨跌以避免 -100%。
  if (Number(quote.open) <= 0 && Number(price) <= 0) price = quote.yestclose;
  const updown = fmt.formatNumber(+price - +quote.yestclose, fixedNumber, false);
  const percent = (+updown >= 0 ? '+' : '-') + fmt.formatNumber((Math.abs(+updown) / +quote.yestclose) * 100, 2, false);
  return { updown, percent };
}
