/**
 * 新浪行情行字段解析（纯函数，从 StockService.getStockData 抽出）。
 * 返回原始字符串字段，格式化与树节点构造仍由调用方完成。
 */

export interface MainlandQuote {
  /** 无有效行情数据（价格/最高/最低/昨收全为 0） */
  nodata: boolean;
  /** 名称（nodata 时调用方使用 params[0] 拼接提示文案） */
  name: string;
  open: string;
  high: string;
  low: string;
  price: string;
  yestclose: string;
  volume: string;
  amount: string;
  time: string;
}

/** A 股（sh/sz/bj）：现价缺失时用买一价，再回退昨收；全零视为接口不支持。 */
export function parseMainlandRow(code: string, params: string[]): MainlandQuote {
  const name = params[0];
  let open = params[1];
  let yestclose = params[2];
  let price = params[3];
  const high = params[4];
  const low = params[5];
  if (Number(price) === 0) {
    const buy1 = params[6];
    price = Number(buy1) !== 0 ? buy1 : yestclose;
  }
  const nodata = Number(price) === 0 && Number(high) === 0 && Number(low) === 0 && Number(yestclose) === 0;
  return { nodata, name, open, high, low, price, yestclose, volume: params[8], amount: params[9], time: `${params[30]} ${params[31]}` };
}

export interface GbIndexQuote {
  name: string;
  open: string;
  yestclose: string;
  price: string;
  high: string;
  low: string;
  volume: string;
}

/**
 * 美股指数（gb_）：params[0] 名称、[1] 现价、[5] 今开、[6] 最高、[7] 最低、[10] 成交量、[26] 昨收。
 * 该分支在调用方按"接口无数据"口径计入 noDataStockCount。
 */
export function parseGbIndexRow(params: string[]): GbIndexQuote {
  return { name: params[0], open: params[5], yestclose: params[26], price: params[1], high: params[6], low: params[7], volume: params[10] };
}

export interface UsRow {
  name: string;
  open: string;
  high: string;
  low: string;
  price: string;
  yestclose: string;
  volume: string;
  time: string;
  /** 盘后/夜盘补充字段（仅非盘中时段使用） */
  afterPrice: string;
  afterPercent: string;
}

/**
 * 美股（usr_）：盘中用盘中价与昨收；盘前/盘后用 params[21] 盘前/盘后价；
 * 其余时段记录 params[21]/[22] 为盘后价与盘后涨跌幅。
 * sessions 由 usMarketSessions 计算（pre/main/after）。
 */
export function parseUsRow(code: string, params: string[], sessions: { pre: boolean; main: boolean; after: boolean }): UsRow {
  let price = params[1];
  let yestclose = params[26];
  if (sessions.main) {
    price = params[1];
    yestclose = params[26];
  } else if (sessions.pre) {
    if (Number(params[21]) !== 0) price = params[21];
    if (Number(params[35]) !== 0) yestclose = params[35];
  } else if (sessions.after) {
    if (Number(params[21]) !== 0) price = params[21];
    if (Number(params[1]) !== 0) yestclose = params[1];
  }
  let afterPrice = '';
  let afterPercent = '';
  if (!sessions.pre && !sessions.main && !sessions.after && Number(params[21]) !== 0) {
    afterPrice = params[21];
    afterPercent = params[22];
  }
  return { name: params[0], open: params[5], high: params[6], low: params[7], price, yestclose, volume: params[10], time: params[3], afterPrice, afterPercent };
}
