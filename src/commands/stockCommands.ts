import { commands, ExtensionContext, window } from 'vscode';
import { LeekFundConfig } from '../shared/leekConfig';
import { LeekTreeItem } from '../shared/leekTreeItem';
import { stockGroups } from '../service/stockGroups';
import { research } from '../service/research';
import leekCenterView from '../webview/leekCenterView';
import fundFlow, { mainFundFlow } from '../webview/fundFlow';
import setStockPrice from '../webview/setStockPrice';
import stockTrend from '../webview/stockTrend';
import stockTrendPic from '../webview/stockTrendPic';
import type StockService from '../explorer/stockService';
import type { StockProvider } from '../explorer/stockProvider';
import type { BinanceProvider } from '../explorer/binanceProvider';

/** 自选股操作命令组（从 registerCommand.ts 拆出），依赖通过参数显式传入。 */
export interface StockCommandDeps {
  stockService: StockService;
  stockProvider: StockProvider;
  binanceProvider: BinanceProvider;
}

export function registerStockCommands(context: ExtensionContext, deps: StockCommandDeps): void {
  const { stockService, stockProvider, binanceProvider } = deps;
  // Stock operation
  context.subscriptions.push(
    commands.registerCommand('leek-fund.refreshStock', () => {
      binanceProvider.refresh();
      // stockProvider.refresh();
      // const handler = window.setStatusBarMessage(`股票数据已刷新`);
      // setTimeout(() => {
      //   handler.dispose();
      // }, 1000);
       LeekFundConfig.cleanStocksCfg(() => {
        stockProvider.refresh();
        const handler = window.setStatusBarMessage(`股票数据已刷新`);
        setTimeout(() => {
          handler.dispose();
        }, 1000);
      });
    })
  );
  context.subscriptions.push(
    commands.registerCommand('leek-fund.deleteStock', (target) => {
      LeekFundConfig.removeStockCfg(target.info.code, () => {
        stockProvider.refresh();
      });
    })
  );
  context.subscriptions.push(
    commands.registerCommand('leek-fund.addStockToBar', (target) => {
      LeekFundConfig.addStockToBarCfg(target.info.code, () => {
        stockProvider.refresh();
      });
    })
  );
  context.subscriptions.push(
    commands.registerCommand('leek-fund.leekCenterView', () => {
      if (stockService.stockList.length === 0) {
        window.showWarningMessage('数据刷新中，请稍候！');
        return;
      }
      leekCenterView(stockService);
    })
  );
  context.subscriptions.push(
    commands.registerCommand('leek-fund.addStock', (target?: LeekTreeItem) => {
      const targetGroup = stockProvider.groupId(target);
      // vscode QuickPick 不支持动态查询，只能用此方式解决
      // https://github.com/microsoft/vscode/issues/23633
      const qp = window.createQuickPick();
      qp.items = [{ label: '请输入关键词查询，如：0000001 或 上证指数; 期货输入大写字母开头' }];
      let code: string | undefined;
      let timer: NodeJS.Timeout | null = null;
      qp.onDidChangeValue((value) => {
        qp.busy = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        timer = setTimeout(async () => {
          const res = await stockService.getStockSuggestList(value);
          qp.items = res;
          qp.busy = false;
        }, 100); // 简单防抖
      });
      qp.onDidChangeSelection((e) => {
        if (e[0].description) {
          code = e[0].label && e[0].label.split(' | ')[0];
        }
      });
      qp.show();
      qp.onDidAccept(() => {
        if (!code) {
          return;
        }
        // 存储到配置的时候是接口的参数格式，接口请求时不需要再转换
        const newCode = code.replace('gb', 'gb_').replace('us', 'usr_');
        LeekFundConfig.updateStockCfg(newCode, async () => {
          if (targetGroup) await stockGroups.move([newCode], targetGroup);
          stockProvider.refresh();
        });
        qp.hide();
        qp.dispose();
      });
    })
  );
  context.subscriptions.push(
    commands.registerCommand('leek-fund.sortStock', () => {
      stockProvider.changeOrder();
      stockProvider.refresh();
    })
  );

  /**
   * WebView
   */
  // 股票点击
  context.subscriptions.push(
    commands.registerCommand('leek-fund.stockItemClick', (code, name, text, stockCode) =>
      stockTrend(code, name, stockCode)
    )
  );
  // 资金流向
  context.subscriptions.push(
    commands.registerCommand('leek-fund.viewFundFlow', () => fundFlow())
  );
  context.subscriptions.push(
    commands.registerCommand('leek-fund.viewMainFundFlow', () => mainFundFlow())
  );
  // 股票置顶
  context.subscriptions.push(
    commands.registerCommand('leek-fund.setStockTop', async (target) => {
      if (await stockProvider.moveManual(target.info.code, 0)) return;
      LeekFundConfig.setStockTopCfg(target.info.code, () => {
        stockProvider.refresh();
      });
    })
  );
  // 板块置顶
  context.subscriptions.push(
    commands.registerCommand('leek-fund.setStockIndustryTop', (target) => {
      const stockList = stockService.stockList;
      const codes = stockList
        .filter((item: LeekTreeItem) => item.info.industry === target.id)
        .map((item: LeekTreeItem) => item.info.code);
      LeekFundConfig.setStockListTopCfg(codes, () => {
        stockProvider.refresh();
      });
    })
  );
  // 股票上移
  context.subscriptions.push(
    commands.registerCommand('leek-fund.setStockUp', async (target) => {
      if (await stockProvider.moveManual(target.info.code, -1)) return;
      LeekFundConfig.setStockUpCfg(target.info.code, () => {
        stockProvider.refresh();
      });
    })
  );
  // 股票下移
  context.subscriptions.push(
    commands.registerCommand('leek-fund.setStockDown', async (target) => {
      if (await stockProvider.moveManual(target.info.code, 1)) return;
      LeekFundConfig.setStockDownCfg(target.info.code, () => {
        stockProvider.refresh();
      });
    })
  );
  // AI分析股票
  context.subscriptions.push(
    commands.registerCommand('leek-fund.aiStockAnalysis', async (target) => {
      try {
        const job = research.startStock(target?.info?.code, target?.info?.name);
        leekCenterView(stockService, `/research?job=${job.id}`);
      } catch (error) { window.showErrorMessage((error as Error).message); }
    })
  );

  // 设置股票成本价
  context.subscriptions.push(
    commands.registerCommand('leek-fund.setStockPrice', () => {
      if (stockService.stockList.length === 0) {
        window.showWarningMessage('数据刷新中，请重试！');
        return;
      }
      setStockPrice(stockService);
    })
  );
  context.subscriptions.push(
    commands.registerCommand('leek-fund.stockTrendPic', (target) => {
      const { code, name, type, symbol } = target.info;
      stockTrendPic(code, name, `${type}${symbol}`);
    })
  );
}
