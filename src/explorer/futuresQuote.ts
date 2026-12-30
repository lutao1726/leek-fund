/**
 * 新浪期货行情字段解析（纯函数，从 StockService.getStockData 抽出）。
 * 仅负责按新浪字段位取值与容错，格式化与涨跌幅计算仍由调用方完成。
 */

export interface DomesticFuturesQuote {
  name: string;
  open: string;
  high: string;
  low: string;
  price: string;
  /** 昨收盘（商品期货使用结算价，见下方注释） */
  yestclose: string;
  /** 昨结算价 */
  yestcallprice: string;
  volume: string;
}

export interface OverseasFuturesQuote {
  name: string;
  open: string;
  high: string;
  low: string;
  price: string;
  yestclose: string;
  yestcallprice: string;
  volume: string | number;
  time: string;
  date: string;
}

/** 股指/国债期货（中金所）：字段布局与商品期货不同。 */
export function isStockIndexFuture(code: any): boolean {
  return (
    /nf_IC/.test(code) || // 中证500
    /nf_IF/.test(code) || // 沪深300
    /nf_IH/.test(code) || // 上证50
    /nf_IM/.test(code) || // 中证 1000
    /nf_TF/.test(code) || // 五债
    /nf_TS/.test(code) || // 二债
    /nf_T\d+/.test(code) || // 十债
    /nf_TL/.test(code) // 三十年国债
  );
}

/**
 * 国内期货（nf_）。
 * 商品期货：params[0] 名称、[2] 开、[3] 高、[4] 低、[8] 现价、[10] 昨结算、[14] 成交量。
 * 项目用【昨结算】充当股票口径的 yestclose：新浪商品期货的昨收盘返回 0，无法计算昨收盘涨跌幅。
 * 股指/国债期货：params[49] 名称（去掉末尾引号）、[0..4] 开/高/低/收/量、[13] 昨收、[14] 昨结。
 */
export function parseDomesticFutures(code: any, params: any[]): DomesticFuturesQuote {
  let name = params[0];
  let open = params[2];
  let high = params[3];
  let low = params[4];
  let price = params[8];
  let yestCallPrice = params[8 + 2];
  let yestclose = params[8 + 2];
  let volume = params[8 + 6];
  if (isStockIndexFuture(code)) {
    name = params[49].slice(0, -1); // 最后一位去掉 "
    open = params[0];
    high = params[1];
    low = params[2];
    price = params[3];
    volume = params[4];
    yestclose = params[13];
    yestCallPrice = params[14];
  }
  return { name, open, high, low, price, yestclose, yestcallprice: yestCallPrice, volume };
}

/**
 * 海外期货（hf_）：params[0] 当前价、[2] 买一、[3] 卖一、[4] 高、[5] 低、[6] 时间、[7] 昨结算、[8] 开、
 * [12] 日期、[13] 名称、[14] 成交量（可能缺省）。
 * 当前价超出 [买一, 卖一] 时回退为买一价；名称可能带末尾引号；字段不足 15 个时成交量为 0。
 */
export function parseOverseasFutures(params: any[]): OverseasFuturesQuote {
  let price = params[0];
  if (Number(price) > Number(params[3]) || Number(price) < Number(params[2])) {
    price = params[2];
  }
  let name = params[13];
  if (name.endsWith('"')) {
    name = name.slice(0, -1);
  }
  const time = params[6];
  const date = params[12];
  const open = params[8];
  const high = params[4];
  const low = params[5];
  const yestclose = params[7];
  const yestCallPrice = params[7];
  let volume: string | number = 0;
  if (params.length >= 15) {
    volume = params[14].slice(0, -1); // 去掉末尾的 "
  }
  return { name, open, high, low, price, yestclose, yestcallprice: yestCallPrice, volume, time, date };
}
