import { StatusBarAlignment, StatusBarItem, window } from 'vscode';
import { binanceCode } from '../shared/binance';
import { binanceQuotes } from '../explorer/binanceQuotes';
import StockService from '../explorer/stockService';
import globalState from '../globalState';
import { DEFAULT_LABEL_FORMAT } from '../shared/constant';
import { LeekFundConfig } from '../shared/leekConfig';
import { LeekTreeItem } from '../shared/leekTreeItem';
import { events } from '../shared/events';
import { formatLabelString } from '../shared/utils';

export class StatusBar {
  private stockService: StockService;
  private statusBarList: StatusBarItem[] = [];
  private statusBarItemLabelFormat: string = '';
  private onQuotes = () => this.refreshStockStatusBar();
  constructor(stockService: StockService) {
    this.stockService = stockService;
    this.statusBarList = [];
    this.refreshStockStatusBar();
    this.bindEvents();
    /* events.on('updateConfig:leek-fund.statusBarStock',()=>{

    }) */
  }

  get riseColor(): string {
    return LeekFundConfig.getConfig('leek-fund.riseColor');
  }

  get fallColor(): string {
    return LeekFundConfig.getConfig('leek-fund.fallColor');
  }

  /** 隐藏股市状态栏 */
  get hideStatusBarStock(): boolean {
    return LeekFundConfig.getConfig('leek-fund.hideStatusBarStock');
  }

  /** 隐藏状态栏 */
  get hideStatusBar(): boolean {
    return LeekFundConfig.getConfig('leek-fund.hideStatusBar');
  }

  /** 隐藏图标 */
  get hideStatusBarIcon(): boolean {
    return LeekFundConfig.getConfig('leek-fund.hideStatusBarIcon');
  }

  bindEvents() {
    events.on('stockListUpdate', this.onQuotes);
    events.on('binanceListUpdate', this.onQuotes);
  }

  refresh() {
    this.refreshStockStatusBar();
  }

  /** 切换状态栏显示 */
  toggleVisibility() {
    LeekFundConfig.setConfig('leek-fund.hideStatusBar', !this.hideStatusBar);
    this.refresh();
  }

  /** 切换股票状态栏显示 */
  toggleStockBarVisibility() {
    LeekFundConfig.setConfig('leek-fund.hideStatusBarStock', !this.hideStatusBarStock);
    this.refreshStockStatusBar();
  }

  /** 切换图标显示 */
  toggleStatusBarIconVisibility() {
    LeekFundConfig.setConfig('leek-fund.hideStatusBarIcon', !this.hideStatusBarIcon);
    this.refresh();
  }

  refreshStockStatusBar() {
    if (this.hideStatusBar || this.hideStatusBarStock) {
      if (this.statusBarList.length) {
        this.statusBarList.forEach((bar) => bar.dispose());
        this.statusBarList = [];
      }
      return;
    }

    const statusBarStocks: string[] = Array.from(new Set<string>(LeekFundConfig.getConfig('leek-fund.statusBarStock', []))).slice(0, 8);
    const quotes = new Map([...this.stockService.stockList, ...binanceQuotes.items].map(item => [item.info.code, item]));
    const barStockList = statusBarStocks.map(code => quotes.get(code)).filter((item): item is LeekTreeItem => !!item);

    this.statusBarItemLabelFormat =
      globalState.labelFormat?.['statusBarLabelFormat'] ??
      DEFAULT_LABEL_FORMAT.statusBarLabelFormat;

    let count = barStockList.length - this.statusBarList.length;
    if (count > 0) {
      while (--count >= 0) {
        const stockBarItem = window.createStatusBarItem(StatusBarAlignment.Left, 3);
        this.statusBarList.push(stockBarItem);
      }
    } else if (count < 0) {
      let num = Math.abs(count);
      while (--num >= 0) {
        const bar = this.statusBarList.pop();
        bar?.hide();
        bar?.dispose();
      }
    }
    barStockList.forEach((stock, index) => {
      this.updateBarInfo(this.statusBarList[index], stock);
    });
  }

  updateBarInfo(stockBarItem: StatusBarItem, item: LeekTreeItem | null) {
    if (!item) return;
    const {
      code,
      percent,
      open,
      yestclose,
      high,
      low,
      updown,
      amount,
      afterPrice,
      afterPercent,
      heldAmount,
      heldPrice,
    } = item.info;
    const deLow = Number(percent) >= 0;
    // Respect hideStatusBarIcon config
    const icon = this.hideStatusBarIcon ? '' : (deLow ? '📈' : '📉');
    stockBarItem.text = formatLabelString(this.statusBarItemLabelFormat, {
      ...item.info,
      percent: `${percent}%`,
      icon,
    });
    let heldText = '';
    if (heldAmount && heldPrice) {
      heldText = `成本：${heldPrice}   持仓：${heldAmount}\n`;
    }
    let afterText = '';
    if (afterPrice) {
      afterText = `盘后：${afterPrice}   涨跌幅：${afterPercent}%\n`;
    }
    stockBarItem.tooltip = `「今日行情」 ${
      item.info?.name ?? '今日行情'
    }（${code}）\n涨跌：${updown}   百分：${percent}%\n最高：${high}   最低：${low}\n今开：${open}   昨收：${yestclose}\n${afterText}${heldText}成交额：${amount}\n更新时间：${
      item.info?.time
    }`;
    if (binanceCode.test(code)) stockBarItem.tooltip = String(stockBarItem.tooltip).replace('今日行情', '滚动24小时行情').replace('今开', '24h开盘').replace('昨收', '24h基准');
    stockBarItem.color = deLow ? this.riseColor : this.fallColor;
    stockBarItem.command = {
      title: 'Change stock',
      command: 'leek-fund.changeStatusBarItem',
      arguments: [item.info.code],
    };

    if (item.info.unavailableQuote) {
      stockBarItem.text = code + (item.info.lastKnown ? ' 过期 ' + item.info.lastKnown.price : ' 暂无报价');
      stockBarItem.tooltip = item.info.unavailableQuote;
      stockBarItem.color = undefined;
    }
    stockBarItem.show();
    return stockBarItem;
  }

  dispose() { events.off('stockListUpdate', this.onQuotes); events.off('binanceListUpdate', this.onQuotes); this.statusBarList.splice(0).forEach(item => item.dispose()); }

}
