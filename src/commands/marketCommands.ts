import { commands, ExtensionContext, window } from 'vscode';
import { LeekFundConfig } from '../shared/leekConfig';
import binanceTrend from '../webview/binanceTrend';
import type BinanceService from '../explorer/binanceService';
import type { BinanceProvider } from '../explorer/binanceProvider';
import type { ForexProvider } from '../explorer/forexProvider';

/** 币安交易对与外汇命令组（从 registerCommand.ts 拆出），依赖通过参数显式传入。 */
export interface MarketCommandDeps {
  binanceProvider: BinanceProvider;
  binanceService: BinanceService;
  forexProvider: ForexProvider;
}

export function registerMarketCommands(context: ExtensionContext, deps: MarketCommandDeps): void {
  const { binanceProvider, binanceService, forexProvider } = deps;
  /**
   * Binance command
   */
  context.subscriptions.push(
    commands.registerCommand('leek-fund.refreshBinance', () => {
      binanceProvider?.refresh();
    })
  );

  /* 添加交易对 */
  context.subscriptions.push(
    commands.registerCommand('leek-fund.addBinancePair', async () => {
      const pairsList = await binanceService.getParis();
      window.showQuickPick(pairsList, { placeHolder: '请输入交易对' }).then((pair) => {
        if (!pair) return;
        LeekFundConfig.updateBinanceCfg(pair, () => binanceProvider?.refresh());
      });
    })
  );

  /* 删除交易对 */
  context.subscriptions.push(
    commands.registerCommand('leek-fund.deletePair', (target) => {
      LeekFundConfig.removeBinanceCfg(target.id, () => {
        binanceProvider?.refresh();
      });
    })
  );

  /* 交易对置顶 */
  context.subscriptions.push(
    commands.registerCommand('leek-fund.setPairTop', (target) => {
      LeekFundConfig.setBinanceTopCfg(target.id, () => {
        binanceProvider?.refresh();
      });
    })
  );

  /* 排序 */
  context.subscriptions.push(
    commands.registerCommand('leek-fund.binanceSort', () => {
      binanceProvider.changeOrder();
    })
  );

  /* 点击交易对 */
  context.subscriptions.push(
    commands.registerCommand('leek-fund.binanceItemClick', (code, name) => binanceTrend(name))
  );

  /**
   * Forex command
   */
  context.subscriptions.push(
    commands.registerCommand('leek-fund.refreshForex', () => {
      forexProvider.refresh();
    })
  );
}
