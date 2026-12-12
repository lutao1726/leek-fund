/*
 * @Author: John Trump
 * @Date: 2020-12-04 13:37:38
 * @LastEditors: John Trump
 * @LastEditTime: 2021-01-26 23:14:24
 */

import { requestLimit, sharePending, resilientRead } from '../shared/requestLimit';
import Axios from 'axios';
import { ExtensionContext } from 'vscode';
import globalState from '../globalState';
import { LeekTreeItem } from '../shared/leekTreeItem';
import { FundInfo, SortType, TreeItemType } from '../shared/typed';
import { LeekFundConfig } from '../shared/leekConfig';
import { binanceCode } from '../shared/binance';
import { binanceQuotes } from './binanceQuotes';
import { readPositions } from '../shared/portfolio';
import { events, randHeader, sortData } from '../shared/utils';
import { LeekService } from './leekService';

type PairQuote = { data: any; symbol: string };

export default class BinanceService extends LeekService {
  private context: ExtensionContext;
  private readonly pendingPairs = sharePending<PairQuote[]>();
  private readonly fetchTicker = requestLimit(4);
  private readonly readTicker = resilientRead('Binance');
  private wanted?: Set<string>;
  private requestVersion = 0;
  private parisUrl = 'https://data-api.binance.vision/api/v3/exchangeInfo';
  private ticker24hrUrl = 'https://data-api.binance.vision/api/v3/ticker/24hr';
  constructor(context: ExtensionContext) {
    super();
    this.context = context;
  }

  /** 获取支持的交易对 */
  async getParis(): Promise<string[]> {
    const res: any = await Axios.get(this.parisUrl, {
      headers: randHeader(),
      timeout: 10000,
    }).catch((err) => {
      globalState.telemetry.sendEvent('error: binanceService', {
        url: this.parisUrl,
        status: Number(err?.response?.status) || 0,
      });
    });
    if (res && res.data) {
      return res.data.symbols?.map((i: any) => `${i.baseAsset}_${i.quoteAsset}`);
    }
    return [''];
  }

  private fetchPairs(pairs: string[]): Promise<PairQuote[]> {
    return this.pendingPairs(JSON.stringify(pairs), () => this.loadPairs(pairs));
  }

  private async loadPairs(pairs: string[]): Promise<PairQuote[]> {
    const symbols = JSON.stringify(pairs.map(pair => pair.replace('_', '')));
    try {
      const response = await this.fetchTicker(() => this.readTicker(() => Axios.get<any[]>(this.ticker24hrUrl, {
        params: { symbols },
        headers: randHeader(),
        timeout: 10000,
      }), () => !this.wanted || pairs.some(pair => this.wanted!.has(pair))));
      if (!response) return [];
      const quotes = new Map(response.data.filter(row => row?.symbol).map(row => [row.symbol, row]));
      return pairs.map(symbol => ({ data: quotes.get(symbol.replace('_', '')), symbol }));
    } catch (error: any) {
      // Split only invalid-symbol responses, after releasing the HTTP slot.
      if (pairs.length > 1 && error.response?.data?.code === -1121) {
        const middle = Math.floor(pairs.length / 2);
        const [left, right] = await Promise.all([
          this.fetchPairs(pairs.slice(0, middle)),
          this.fetchPairs(pairs.slice(middle)),
        ]);
        return left.concat(right);
      }
      globalState.telemetry?.sendEvent('error: binanceService', { url: this.ticker24hrUrl, status: Number(error?.response?.status) || 0 });
      return pairs.map(symbol => ({ data: null, symbol }));
    }
  }

  private symbols(codes: string[]) {
    return Array.from(new Set<string>([...codes, ...readPositions(LeekFundConfig.getConfig('leek-fund.stockPrice', {})).map(row => row.code), ...LeekFundConfig.getConfig('leek-fund.statusBarStock', [])])).filter(code => binanceCode.test(code));
  }

  hasBackgroundDemand() {
    return this.symbols([]).length > 0;
  }

  refreshData(codes: string[], order: SortType) {
    this.wanted = new Set(this.symbols(codes));
    return this.getData(codes, order);
  }

  async getData(codes: string[], order: SortType): Promise<LeekTreeItem[]> {
    const version = ++this.requestVersion;
    codes = this.symbols(codes);
    const pairList: LeekTreeItem[] = [];
    const previous = new Map(binanceQuotes.items.map(item => [item.info.code, item.info]));
    if (!codes.length) { binanceQuotes.items = []; events.emit('binanceListUpdate'); return []; }

    const batches: Promise<PairQuote[]>[] = [];
    for (let start = 0; start < codes.length; start += 20) {
      batches.push(this.fetchPairs(codes.slice(start, start + 20)));
    }
    const results = await Promise.all(batches);
    for (const batch of results) {
      for (const item of batch) {
        const prior = previous.get(item.symbol);
        const lastKnown = prior?.price && prior.time ? { price: prior.price, time: prior.time } : prior?.lastKnown;
        const tick = item.data;
        const numeric = (value: unknown) => (typeof value === 'number' || typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value)) && Number.isFinite(Number(value));
        const now = Date.now();
        if (tick && numeric(tick.lastPrice) && Number(tick.lastPrice) > 0 &&
          numeric(tick.openPrice) && Number(tick.openPrice) > 0 && numeric(tick.priceChangePercent) &&
          Number.isSafeInteger(tick.closeTime) && tick.closeTime <= now + 30000 && tick.closeTime >= now - 600000 &&
          (!lastKnown || tick.closeTime >= Date.parse(lastKnown.time))) {
          const {
            data,
            symbol,
          } = item;
          const obj: FundInfo = {
            id: symbol,
            code: symbol,
            name: symbol,
            price: String(data.lastPrice), // 现价
            open: data.openPrice, // 今开
            yestclose: data.openPrice, // 滚动24小时起始价格
            time: Number.isFinite(data.closeTime) ? new Date(data.closeTime).toISOString() : undefined,
            volume: data.volume, // 24h成交量
            amount: data.quoteVolume, // 24h成交额
            percent: String(data.priceChangePercent), // 百分比
            updown: data.priceChange, // 涨跌
            high: data.highPrice, // 最高
            low: data.lowPrice, // 最低
            showLabel: this.showLabel,
            _itemType: TreeItemType.BINANCE,
          };
          pairList.push(new LeekTreeItem(obj, this.context));
        } else {
          const { symbol } = item;
          const obj: FundInfo = {
            id: symbol,
            code: symbol,
            percent: '--',
            name: symbol,
            lastKnown,
            unavailableQuote: lastKnown ? '已过期 · 上次报价 ' + lastKnown.price + '（' + new Date(lastKnown.time).toLocaleString() + '）' : '暂无有效报价',
            showLabel: this.showLabel,
            _itemType: TreeItemType.BINANCE,
          };
          pairList.push(new LeekTreeItem(obj, this.context));
        }
      }

    }
    if (version === this.requestVersion) {
      binanceQuotes.items = pairList;
      events.emit('binanceListUpdate');
    }
    return sortData(pairList, order);
  }
}
