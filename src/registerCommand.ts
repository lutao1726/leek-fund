import { commands, ExtensionContext, window } from 'vscode';
import { binanceQuotes } from './explorer/binanceQuotes';
import { registerSettingsTransferCommands } from './commands/settingsTransfer';
import { registerDisplayCommands } from './commands/displayCommands';
import { registerMarketCommands } from './commands/marketCommands';
import { registerNewsCommands } from './commands/newsCommands';
import { registerStockCommands } from './commands/stockCommands';
import { registerSettingEntryCommands } from './commands/settingEntryCommands';

import { BinanceProvider } from './explorer/binanceProvider';
import BinanceService from './explorer/binanceService';
import { ForexProvider } from './explorer/forexProvider';
import { NewsProvider } from './explorer/newsProvider';
import { NewsService } from './explorer/newsService';
import { StockProvider } from './explorer/stockProvider';
import StockService from './explorer/stockService';
import FlashNewsOutputServer from './output/flash-news/FlashNewsOutputServer';
import { LeekFundConfig } from './shared/leekConfig';
import leekCenterView from './webview/leekCenterView';

import { StatusBar } from './statusbar/statusBar';

export function registerViewEvent(
  context: ExtensionContext,
  stockService: StockService,
  stockProvider: StockProvider,
  newsProvider: NewsProvider,
  flashNewsOutputServer: FlashNewsOutputServer,
  binanceProvider: BinanceProvider,
  forexProvider: ForexProvider
) {
  const newsService = new NewsService();
  const binanceService = new BinanceService(context);

  context.subscriptions.push(
    commands.registerCommand('leek-fund.toggleFlashNews', () => {
      const isEnable = LeekFundConfig.getConfig('leek-fund.flash-news');
      LeekFundConfig.setConfig('leek-fund.flash-news', !isEnable).then(() => {
        window.showInformationMessage(`已${isEnable ? '关闭' : '启用'}兼容 OUTPUT 快讯；底部 LeekFund News 可单独开启。`);
      });
    })
  );

  context.subscriptions.push(
    commands.registerCommand('leek-fund.refreshFollow', () => {
      newsProvider.refresh();
      window.showInformationMessage(`刷新成功`);
    })
  );

  context.subscriptions.push(
    commands.registerCommand('leek-fund.flash-news-show', () => {
      flashNewsOutputServer.markRead();
      commands.executeCommand('leekFundView.flashNews.focus');
    })
  );

  registerStockCommands(context, { stockService, stockProvider, binanceProvider });

  registerNewsCommands(context, { newsService, newsProvider });

  registerMarketCommands(context, { binanceProvider, binanceService, forexProvider });

  registerSettingEntryCommands(context, { stockService, stockProvider });

  registerDisplayCommands(context, { stockService, binanceQuotes });

  registerSettingsTransferCommands(context);


  // 选股宝快讯命令
  context.subscriptions.push(
    commands.registerCommand('leek-fund.xuangubaoNews', () => {
      const { XuanGuBaoNewsView } = require('./webview/xuangubao-news');
      XuanGuBaoNewsView.getInstance().show();
    })
  );
  // 设置 A股 AI 分析历史长度
  context.subscriptions.push(
    commands.registerCommand('leek-fund.setAiStockHistoryRange', async () => {
      const QuickPickItems = [
        { label: '1年', description: '1y', picked: false },
        { label: '6个月', description: '6m', picked: false },
        { label: '3个月', description: '3m', picked: false },
        { label: '1个月', description: '1m', picked: false },
        { label: '1周', description: '1w', picked: false },
      ];
      const current = LeekFundConfig.getConfig('leek-fund.aiStockHistoryRange', '3m');
      QuickPickItems.forEach(it => it.picked = it.description === current);
      const sel = await window.showQuickPick(QuickPickItems, { placeHolder: '选择A股AI分析历史长度' });
      if (sel && sel.description) {
        await LeekFundConfig.setConfig('leek-fund.aiStockHistoryRange', sel.description);
        window.showInformationMessage(`已设置A股AI分析近${sel.label}复权日线数据`);
      }
    })
  );
  // AI 配置管理
  context.subscriptions.push(
    commands.registerCommand('leek-fund.openAiConfig', () => {
      leekCenterView(stockService, '/settings?tab=ai');
    })
  );
}

export function registerCommandPaletteEvent(context: ExtensionContext, statusbar: StatusBar) {
  context.subscriptions.push(
    commands.registerCommand('leek-fund.toggleStatusBarIconVisibility', () => {
      statusbar.toggleStatusBarIconVisibility();
    })
  );
  context.subscriptions.push(
    commands.registerCommand('leek-fund.toggleStatusBarVisibility', () => {
      statusbar.toggleVisibility();
    })
  );
  context.subscriptions.push(
    commands.registerCommand('leek-fund.toggleStockBarVisibility', () => {
      statusbar.toggleStockBarVisibility();
    })
  );
}
