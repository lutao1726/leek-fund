import Axios from 'axios';
import { decode } from 'iconv-lite';
import { ExtensionContext, QuickPickItem, window } from 'vscode';
import globalState from '../globalState';
import { LeekFundConfig } from '../shared/leekConfig';
import { LeekTreeItem } from '../shared/leekTreeItem';
import { executeStocksRemind } from '../shared/remindNotification';
import { HeldData } from '../shared/typed';
import { calcFixedPriceNumber, formatNumber, randHeader, sortData } from '../shared/utils';
import { events } from '../shared/events';
import { getXueQiuToken } from '../shared/xueqiu-helper';
import { LeekService } from './leekService';
import moment = require('moment');
import momentTz = require('moment-timezone');
import Log from '../shared/log';
import { getTencentHKStockData, searchStockList } from '../shared/tencentStock';
import { binanceCode } from '../shared/binance';
import { readPositions } from '../shared/portfolio';
import { IndustryCache, refreshIndustryCache } from './industry';
import { isMainlandStockCode, mergeWatchAndHoldingCodes, normalizeFuturesCode, sanitizeStockCodes, splitHKStockCodes } from './stockCodes';
import { usMarketSessions } from './marketSession';
import { buildStockSuggestItems, isFutureQuery, parseFutureSuggest } from './suggest';
import { parseDomesticFutures, parseOverseasFutures } from './futuresQuote';
import { parseGbIndexRow, parseMainlandRow, parseUsRow } from './sinaQuote';
import { formatHkQuote } from './hkQuote';
import { computeQuoteChange } from './quoteChange';
import { LatestRequestQueue } from './requestQueue';

export default class StockService extends LeekService {
  public stockList: Array<LeekTreeItem> = [];
  fallback?: (codes: string[]) => Promise<LeekTreeItem[]>;
  private nextFallback = 0;
  private context: ExtensionContext;
  private token: string = '';
  private industry = new IndustryCache();
  private requests = new LatestRequestQueue<Array<LeekTreeItem>>();
  constructor(context: ExtensionContext) {
    super();
    this.context = context;
  }
  /**
   * 获取自选,去掉大盘数据
   * @returns
   */
  getSelfSelected() {
    const s =
      'sh000001,sh000300,sh000016,sh000688,usr_ixic,usr_dji,usr_inx,nf_IF0,nf_IH0,nf_IC0,nf_IM0,hf_OIL,hf_CHA50CFD';
    const maps = s.split(',');
    return this.stockList.filter((item) => !maps.includes(item.info.code));
  }

  async getToken(): Promise<string> {
    if (this.token !== '') return this.token;
    const res = await getXueQiuToken();
    this.token = res;
    return this.token;
  }

  getData(codes: Array<string>, order: number): Promise<Array<LeekTreeItem>> {
    const requestCodes = [...(codes || [])];
    const holdings = readPositions(globalState.stockPrice).map(position => position.code);
    const key = JSON.stringify([requestCodes, holdings, order]);
    // 串行队列、请求合并与版本丢弃见 requestQueue.ts。
    return this.requests.submit(key, version => this.fetchData(requestCodes, order, version));
  }

  private async fetchData(codes: Array<string>, order: number, version: number): Promise<Array<LeekTreeItem>> {
    // Skip superseded queued work before it can issue HTTP requests.
    if (!this.requests.isCurrent(version)) return this.stockList;
    // Holdings keep receiving quotes even when removed from the watchlist.
    codes = mergeWatchAndHoldingCodes(codes, readPositions(globalState.stockPrice).map(position => position.code), code => binanceCode.test(code));
    // Log.info('fetching stock data…');
    if ((codes && codes.length === 0) || !codes) {
      if (!this.requests.isCurrent(version)) return this.stockList;
      this.stockList = [];
      events.emit('updateBar:stock-profit-refresh', this);
      events.emit('stockListUpdate', []);
      return [];
    }
    // 过滤非法字符（如中文），修复置顶行业分组导致的 Bug
    const { valid: validCodes } = sanitizeStockCodes(codes);
    if (validCodes.length !== codes.length) {
      LeekFundConfig.setConfig('leek-fund.stocks', validCodes);
      codes = validCodes;
    }
    // 兼容2.1-2.5版本中以大写开头及cnf_开头的期货代码
    let stockCodes = codes.map(normalizeFuturesCode);
    void this.updateIndustry(stockCodes);
    // 港股单独请求腾讯港股数据源
    const routed = splitHKStockCodes(stockCodes);
    stockCodes = routed.mainland;
    const hkCodes: Array<string> = routed.hk;

    let stockList: Array<LeekTreeItem> = [];
    globalState.noDataStockCount = 0; // 重置无数据股票计数
    const result = await Promise.allSettled([
      this.getStockData(stockCodes),
      this.getHKStockData(hkCodes),
    ]);
    if (result[0].status === 'rejected' && this.fallback && this.requests.isCurrent(version) && Date.now() >= this.nextFallback) {
      const mainland = stockCodes.filter(code => isMainlandStockCode(code));
      if (mainland.length) {
        this.nextFallback = Date.now() + 30000;
        const alternate = await this.fallback(mainland).catch((): LeekTreeItem[] => []);
        const replaced = new Set(alternate.map(item => item.info.code));
        if (alternate.length) result[0] = { status: 'fulfilled', value: alternate.concat(this.stockList.filter(item =>
          stockCodes.includes(item.info.code) && !replaced.has(item.info.code))) };
      }
    }
    result.forEach((item, index) => {
      if (item.status === 'fulfilled') {
        stockList = stockList.concat(item.value);
      } else {
        const sourceCodes = new Set(index === 0 ? stockCodes : hkCodes.map(code => code.toLowerCase()));
        stockList = stockList.concat(this.stockList.filter(item => sourceCodes.has(item.info.code.toLowerCase())));
      }
    });
    if (!this.requests.isCurrent(version)) return this.stockList;

    const res = sortData(stockList, order);
    executeStocksRemind(res, this.stockList);
    const oldStockList = this.stockList;
    this.stockList = res;
    events.emit('updateBar:stock-profit-refresh', this);
    events.emit('stockListUpdate', this.stockList, oldStockList);
    return res;
  }

  async getStockData(codes: Array<string>): Promise<Array<LeekTreeItem>> {
    if ((codes && codes.length === 0) || !codes) {
      return [];
    }
    const showStockIndustry = LeekFundConfig.getConfig('leek-fund.showStockIndustry');
    let aStockCount = 0;
    let usStockCount = 0;
    let cnfStockCount = 0;
    let hfStockCount = 0;
    let noDataStockCount = 0;
    let stockList: Array<LeekTreeItem> = [];

    const url = `https://hq.sinajs.cn/list=${codes
      .map((code) => code.replace('.', '$')) // 新浪接口中点号替换为$
      .join(',')}`;
    try {
      const resp = await Axios.get(url, {
        // axios 乱码解决
        timeout: 8000,
        responseType: 'arraybuffer',
        transformResponse: [
          (data) => {
            const body = decode(data, 'GB18030');
            return body;
          },
        ],
        headers: {
          ...randHeader(),
          Referer: 'http://finance.sina.com.cn/',
        },
      });
      if (/FAILED/.test(resp.data)) {
        if (codes.length === 1) {
          window.showErrorMessage(
            `fail: error Stock code in ${codes}, please delete error Stock code.`
          );
          return [];
        }
        for (const code of codes) {
          stockList = stockList.concat(await this.getStockData(new Array(code)));
        }
      } else {
        const splitData = resp.data.split('";\n');
        const stockPrice: {
          [key: string]: {
            amount: number;
            earnings: number;
            name: string;
            price: string;
            unitPrice: number;
            todayUnitPrice: number;
            isSellOut: boolean;
          };
        } = globalState.stockPrice;

    const estTime = momentTz().tz('America/New_York');
    const { pre: isUsrPreMarket, main: isUsrMainMarket, after: isUsrAfterMarket } = usMarketSessions(estTime);
        for (let i = 0; i < splitData.length - 1; i++) {
          let code = splitData[i].split('="')[0].split('var hq_str_')[1];
          if (code.includes('$')) {
            code = code.replace('$', '.'); // 新浪接口中$替换回点号,否则会造成无法匹配删除的结果
          }
          const params = splitData[i].split('="')[1].split(',');
          let type = code.substr(0, 2) || 'sh';
          let symbol = code.substr(2);
          let stockItem: any;
          let fixedNumber = 2;
          if (params.length > 1) {
            if (/^(sh|sz|bj)/.test(code)) {
              // A股：现价/买一/昨收回退与全零无数据判断见 sinaQuote.ts。
              const mainlandQuote = parseMainlandRow(code, params);
              const { open, yestclose, price, high, low } = mainlandQuote;
              fixedNumber = calcFixedPriceNumber(open, yestclose, price, high, low);
              const profitData = stockPrice[code] || {};
              const heldData: HeldData = {};
              if (profitData.amount) {
                // 表示是持仓股
                heldData.heldAmount = profitData.amount;
                heldData.heldPrice = profitData.unitPrice;
                heldData.todayHeldPrice = profitData.todayUnitPrice;
                heldData.isSellOut = profitData.isSellOut;
              }

              if (mainlandQuote.nodata) {
                noDataStockCount += 1;
                const stockItemTemp = {
                  code: code,
                  name: `接口不支持该股票 ${params[0] ? params[0] : code}`,
                  showLabel: this.showLabel,
                  isStock: true,
                  percent: '',
                  type: 'nodata',
                  contextValue: 'nodata',
                };
                const treeItem = new LeekTreeItem(stockItemTemp, this.context);
                stockList.push(treeItem);
              } else {
                let name = mainlandQuote.name;
                if (this.industry.get(code)) {
                  if (showStockIndustry) {
                    name += `-${this.industry.get(code)}`;
                  }
                }
                stockItem = {
                  code,
                  // name: params[0],
                  name,
                  open: formatNumber(Number(open), fixedNumber, false),
                  yestclose: formatNumber(Number(yestclose), fixedNumber, false),
                  price: formatNumber(Number(price), fixedNumber, false),
                  low: formatNumber(Number(low), fixedNumber, false),
                  high: formatNumber(Number(high), fixedNumber, false),
                  volume: formatNumber(Number(mainlandQuote.volume), 2),
                  amount: formatNumber(Number(mainlandQuote.amount), 2),
                  time: mainlandQuote.time,
                  percent: '',
                  industry: this.industry.get(code) || '其他',
                  contextValue: 'aStock',
                ...heldData,
                };
                aStockCount += 1;
              }
            } else if (/^gb_/.test(code)) {
              symbol = code.substr(3);
              // 美股指数字段布局见 sinaQuote.ts。
              const { name, open, yestclose, price, high, low, volume } = parseGbIndexRow(params);
              fixedNumber = calcFixedPriceNumber(open, yestclose, price, high, low);
              stockItem = {
                code,
                name,
                open: formatNumber(Number(open), fixedNumber, false),
                yestclose: formatNumber(Number(yestclose), fixedNumber, false),
                price: formatNumber(Number(price), fixedNumber, false),
                low: formatNumber(Number(low), fixedNumber, false),
                high: formatNumber(Number(high), fixedNumber, false),
                volume: formatNumber(Number(volume), 2),
                amount: '接口无数据',
                percent: '',
              };
              type = code.substr(0, 3);
              noDataStockCount += 1;
            } else if (/^usr_/.test(code)) {
              // 0 名称，1 最新价 2 涨跌百分比
              // var hq_str_usr_nvda="英伟达,198.6900,-3.96,
              // 3 更新时间 4 涨跌数字 5 今开 6 最高 7 最低
              // 2025-11-05 17:27:07,-8.1900,203.0000,203.9699,197.9300,
              // 8 9 10 成交量 11
              // 212.1900,86.6000,188919320,189303100,4837505430000,
              // 13 14 15 16 17 18 19 20
              // 3.54,56.130000,0.00,0.00,0.01,0.00,24347000000,69,
              // 21 盘前最新价 22 盘前涨跌幅 23 盘前涨跌 24 美东时间 25 昨日美东收盘时间 26 昨日收盘价
              // 197.6300,-0.53,-1.06,Nov 05 04:27AM EST,Nov 04 04:00PM EST,206.8800,
              // 27 28 29 30 31 32 33 34 35 新一天盘前时昨日收盘价
              // 388870,1,2025,37901854538.6275,198.4000,196.5900,76916423.7300,197.1100,198.6900";

              symbol = code.substr(4);
              // 盘前/盘中/盘后/夜盘取值规则见 sinaQuote.ts。
              const usQuote = parseUsRow(code, params, { pre: isUsrPreMarket, main: isUsrMainMarket, after: isUsrAfterMarket });
              const { open, yestclose, price, high, low, afterPrice, afterPercent } = usQuote;
              fixedNumber = calcFixedPriceNumber(open, yestclose, price, high, low);
              const profitData = stockPrice[code] || {};
              const heldData: HeldData = {};
              if (profitData.amount) {
                // 表示是持仓股
                heldData.heldAmount = profitData.amount;
                heldData.heldPrice = profitData.unitPrice;
              }
              stockItem = {
                code,
                name: usQuote.name,
                open: formatNumber(Number(open), fixedNumber, false),
                yestclose: formatNumber(Number(yestclose), fixedNumber, false),
                price: formatNumber(Number(price), fixedNumber, false),
                low: formatNumber(Number(low), fixedNumber, false),
                high: formatNumber(Number(high), fixedNumber, false),
                volume: formatNumber(Number(usQuote.volume), 2),
                amount: '接口无数据',
                time: usQuote.time,
                percent: '',
                afterPrice: afterPrice ? formatNumber(Number(afterPrice), fixedNumber, false) : '',
                afterPercent: afterPercent,
                ...heldData,
                contextValue: 'usStock',
              };
              type = code.substr(0, 4);
              usStockCount += 1;
            } else if (/nf_/.test(code)) {
              /* 解析格式，与股票略有不同
              var hq_str_V2201="PVC2201,230000,
              8585.00, 8692.00, 8467.00, 8641.00, // params[2,3,4,5] 开，高，低，昨收
              8673.00, 8674.00, // params[6, 7] 买一、卖一价
              8675.00, // 现价 params[8]
              8630.00, // 均价
              8821.00, // 昨日结算价【一般软件的行情涨跌幅按这个价格显示涨跌幅】（后续考虑配置项，设置按收盘价还是结算价显示涨跌幅）
              109, // 买一量
              2, // 卖一量
              289274, // 持仓量
              230643, //总量
              连, // params[8 + 7] 交易所名称 ["连","沪", "郑"]
              PVC,2021-11-26,1,9243.000,8611.000,9243.000,8251.000,9435.000,8108.000,13380.000,8108.000,445.541";
              */
              // 字段取值与股指/商品期货差异见 futuresQuote.ts（含"昨结算充当昨收"的口径说明）。
              const { name, open, high, low, price, yestclose, yestcallprice: yestCallPrice, volume } = parseDomesticFutures(code, params);
              fixedNumber = calcFixedPriceNumber(open, yestclose, price, high, low);
              stockItem = {
                code: code,
                name: name,
                open: formatNumber(Number(open), fixedNumber, false),
                yestclose: formatNumber(Number(yestclose), fixedNumber, false),
                yestcallprice: formatNumber(Number(yestCallPrice), fixedNumber, false),
                price: formatNumber(Number(price), fixedNumber, false),
                low: formatNumber(Number(low), fixedNumber, false),
                high: formatNumber(Number(high), fixedNumber, false),
                volume: formatNumber(Number(volume), 2),
                amount: '接口无数据',
                percent: '',
              };
              type = 'nf_';
              cnfStockCount += 1;
            } else if (/hf_/.test(code)) {
              // 海外期货字段布局与缺省容错见 futuresQuote.ts。
              const { name, open, high, low, price, yestclose, yestcallprice: yestCallPrice, volume, time, date } = parseOverseasFutures(params);
              fixedNumber = calcFixedPriceNumber(open, yestclose, price, high, low);

              stockItem = {
                code: code,
                name: name,
                open: formatNumber(Number(open), fixedNumber, false),
                yestclose: formatNumber(Number(yestclose), fixedNumber, false),
                yestcallprice: formatNumber(Number(yestCallPrice), fixedNumber, false),
                price: formatNumber(Number(price), fixedNumber, false),
                low: formatNumber(Number(low), fixedNumber, false),
                high: formatNumber(Number(high), fixedNumber, false),
                volume: formatNumber(Number(volume), 2),
                amount: '接口无数据',
                time: `${date} ${time}`,
                percent: '',
              };
              type = 'hf_';
              hfStockCount += 1;
            }
            if (stockItem) {
              stockItem.showLabel = this.showLabel;
              stockItem.isStock = true;
              stockItem.type = type;
              stockItem.symbol = symbol;
              // 竞价回退与涨跌计算见 quoteChange.ts。
              const change = computeQuoteChange(stockItem, fixedNumber, { formatNumber });
              stockItem.updown = change.updown;
              stockItem.percent = change.percent;

              const treeItem = new LeekTreeItem(stockItem, this.context);
              stockList.push(treeItem);
            }
          } else {
            // 接口不支持的
            noDataStockCount += 1;
            stockItem = {
              code: code,
              name: `接口不支持该股票 ${code}`,
              showLabel: this.showLabel,
              isStock: true,
              percent: '',
              type: 'nodata',
              contextValue: 'nodata',
            };
            const treeItem = new LeekTreeItem(stockItem, this.context);
            stockList.push(treeItem);
          }
        }
      }
    } catch (err) {
      Log.info(url);
      Log.error(err);
      if (globalState.showStockErrorInfo) {
        window.showErrorMessage(`fail: Stock error ` + url);
        globalState.showStockErrorInfo = false;
      }
      throw err;
    }

    globalState.aStockCount = aStockCount;
    globalState.usStockCount = usStockCount;
    globalState.cnfStockCount = cnfStockCount;
    globalState.hfStockCount = hfStockCount;
    globalState.noDataStockCount += noDataStockCount;
    return stockList;
  }
  async updateIndustry(codes: string[]) {
    // 过滤 A 股
    const aStockCodes = codes.filter((code) => /^(sh|sz|bj)/.test(code));
    if (aStockCodes.length === 0) return;
    const missingCodes = this.industry.missing(aStockCodes);
    if (missingCodes.length === 0) return;
    // 失败后 60 秒再允许重试；成功路径的过期时间由 IndustryCache 维护。
    await refreshIndustryCache(this.industry, missingCodes, async (url) => (await Axios.get(url, { timeout: 8000 })).data, Date.now() + 60 * 1000);
  }
  async getHKStockData(codes: Array<string>): Promise<Array<LeekTreeItem>> {
    if ((codes && codes.length === 0) || !codes) {
      return [];
    }

    let hkStockCount = 0;
    let noDataStockCount = 0;
    let stockList: Array<LeekTreeItem> = [];

    try {
      const stockData = await getTencentHKStockData(codes);
      if (!stockData) {
        return [];
      } else {
        const stocks = stockData;
        const stockPrice: {
          [key: string]: {
            amount: number;
            earnings: number;
            name: string;
            price: string;
            unitPrice: number;
          };
        } = globalState.stockPrice;
        stocks.forEach((item: any) => {
          if (item.name === 'NODATA') {
            noDataStockCount += 1;
            const stockItem = {
              code: item.code,
              name: `接口不支持该股票 ${item.code}`,
              showLabel: this.showLabel,
              isStock: true,
              percent: '',
              type: 'nodata',
              contextValue: 'nodata',
            };
            const treeItem = new LeekTreeItem(stockItem, this.context);
            stockList.push(treeItem);
            return;
          }
          const { code } = item;
          const profitData = stockPrice[code] || {};
          const heldData: HeldData = {};
          if (profitData.amount) {
            // 表示是持仓股
            heldData.heldAmount = profitData.amount;
            heldData.heldPrice = profitData.unitPrice;
          }
          const stockItem: any = {
            ...item,
            // 字段格式化与涨跌计算规则见 hkQuote.ts（注入格式化函数，保持纯函数）。
            ...formatHkQuote(item, {
              fixed: calcFixedPriceNumber,
              formatNumber,
              formatTime: t => `${moment(t).format('YYYY-MM-DD HH:mm:ss')}`,
            }),
            ...heldData,
            contextValue: 'hkStock',
          };
          hkStockCount += 1;
          if (stockItem) {
            stockItem.showLabel = this.showLabel;
            stockItem.isStock = true;
            stockItem.type = 'hk';

            const treeItem = new LeekTreeItem(stockItem, this.context);
            stockList.push(treeItem);
          }
        });
      }
    } catch (err) {
      Log.info(codes);
      Log.error(err);
      if (globalState.showStockErrorInfo) {
        window.showErrorMessage(`fail: HK Stock error ` + codes);
        globalState.showStockErrorInfo = false;
      }
      throw err;
    }

    globalState.hkStockCount = hkStockCount;
    globalState.noDataStockCount += noDataStockCount;
    return stockList;
  }

  // https://github.com/LeekHub/leek-fund/issues/266
  async getStockSuggestList(searchText = ''): Promise<QuickPickItem[]> {
    if (!searchText) {
      return [{ label: '请输入关键词查询，如：0000001 或 上证指数; 期货输入大写字母开头' }];
    }

    const result: QuickPickItem[] = [];

    // 期货大写字母开头
    const isFuture = isFutureQuery(searchText);
    if (isFuture) {
      //期货使用新浪数据源
      const type = '85,86,88';
      const futureUrl = `http://suggest3.sinajs.cn/suggest/type=${type}&key=${encodeURIComponent(
        searchText
      )}`;
      try {
        Log.info('getFutureSuggestList: getting...');
        const futureResponse = await Axios.get(futureUrl, {
          responseType: 'arraybuffer',
          transformResponse: [
            (data) => {
              const body = decode(data, 'GB18030');
              return body;
            },
          ],
          headers: randHeader(),
        });
        result.push(...parseFutureSuggest(futureResponse.data));
        return result;
      } catch (err) {
        Log.info(futureUrl);
        Log.error(err);
        return [{ label: '期货查询失败，请重试' }];
      }
    } else {
      // 改为腾讯数据源
      try {
        const stocks = await searchStockList(searchText);
        result.push(...buildStockSuggestItems(stocks));
        return result;
      } catch (err) {
        Log.info('searchStockList error: ', searchText);
        Log.error(err);
        return [{ label: '股票查询失败，请重试' }];
      }
    }
  }
}
