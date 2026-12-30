import { commands, ExtensionContext, window } from 'vscode';
import globalState from '../globalState';
import { LeekFundConfig } from '../shared/leekConfig';
import { LeekTreeItem } from '../shared/leekTreeItem';
import { colorOptionList, randomColor } from '../shared/utils';
import { binanceQuotes } from '../explorer/binanceQuotes';
import stockWindVane from '../webview/stockWindVane';
import donate from '../webview/donate';
import type StockService from '../explorer/stockService';
import type { StockProvider } from '../explorer/stockProvider';

/** 显示设置与入口类命令组（从 registerCommand.ts 拆出），依赖通过参数显式传入。 */
export interface SettingEntryCommandDeps {
  stockService: StockService;
  stockProvider: StockProvider;
}

export function registerSettingEntryCommands(context: ExtensionContext, deps: SettingEntryCommandDeps): void {
  const { stockService, stockProvider } = deps;
  /**
   * Settings command
   */
  context.subscriptions.push(
    commands.registerCommand('leek-fund.hideText', () => {
      stockService.toggleLabel();
      stockProvider.refresh();
    })
  );

  context.subscriptions.push(
    commands.registerCommand('leek-fund.setStockStatusBar', () => {
      const stockList = [...stockService.stockList, ...binanceQuotes.items];
      const stockNameList = stockList.map((item: LeekTreeItem) => {
        return {
          label: `${item.info.name}`,
          description: `${item.info.code}`,
        };
      });
      window
        .showQuickPick(stockNameList, {
          placeHolder: '输入过滤选择，支持多选（限8个）',
          canPickMany: true,
        })
        .then((res) => {
          if (!res) {
            res = [];
          }
          let codes = res.map((item) => item.description);
          if (codes.length > 8) {
            codes = codes.slice(0, 8);
          }
          LeekFundConfig.updateStatusBarStockCfg(codes, () => {
            const handler = window.setStatusBarMessage(`下次数据刷新见效`);
            setTimeout(() => {
              handler.dispose();
            }, 1500);
          });
        });
    })
  );

  context.subscriptions.push(
    commands.registerCommand('leek-fund.customSetting', () => {
      const colorList = colorOptionList();

      window
        .showQuickPick(
          [
            { label: '📌 状态栏股票设置', description: 'statusbar-stock' },
            {
              label: `🟦 状态栏显示或隐藏 ${
                process.platform === 'darwin' ? '(Cmd+Opt+T)' : '(Ctrl+Alt+T)'
              }`,
              description: 'toggle-status-bar',
            },
            { label: '🟥 股票状态栏显示或隐藏', description: 'toggle-stock-bar' },
            {
              label: '🧩 状态栏图标显示或隐藏',
              description: 'toggle-status-bar-icon',
            },
            { label: '📈 状态栏股票涨时文字颜色', description: 'statusbar-rise' },
            { label: '📉 状态栏股票跌时文字颜色', description: 'statusbar-fall' },
            { label: '🍖 涨跌图标更换', description: 'icontype' },
            { label: '👀 显示/隐藏文本', description: 'hideText' },
            {
              label: globalState.showEarnings ? '隐藏盈亏' : '💰 显示盈亏',
              description: 'earnings',
            },
            {
              label: globalState.remindSwitch ? '⏱️ 关闭提醒' : '⏰ 打开提醒',
              description: 'remindSwitch',
            },
            {
              label: globalState.kLineChartSwitch ? '🔛 切换为常规k线图' : '📴 切换为筹码分布K线图',
              description: 'kLineChartSwitch',
            },
            {
              label: globalState.stockHeldTipShow ? '关闭持仓高亮' : '开启持仓高亮',
              description: 'stockHeldTipShow',
            },
            {
              label: '🏭 自选股显示股票行业',
              description: 'showStockIndustry',
            },
            {
              label: '🗂️ A股按行业分组',
              description: 'groupStockByIndustry',
            },
            {
              label: '📤 导出设置',
              description: 'exportSettings',
            },
            {
              label: '📥 导入设置',
              description: 'importSettings',
            },
          ],
          {
            placeHolder: '第一步：选择设置项',
          }
        )
        .then((item: any) => {
          if (!item) {
            return;
          }
          const type = item.description;
          // 状态栏颜色设置
          if (type === 'statusbar-rise' || type === 'statusbar-fall') {
            window
              .showQuickPick(colorList, {
                placeHolder: `第二步：设置颜色（${item.label}）`,
              })
              .then((colorItem: any) => {
                if (!colorItem) {
                  return;
                }
                let color = colorItem.description;
                if (color === 'random') {
                  color = randomColor();
                }
                LeekFundConfig.setConfig(
                  type === 'statusbar-rise' ? 'leek-fund.riseColor' : 'leek-fund.fallColor',
                  color
                );
              });
          } else if (type === 'statusbar-stock') {
            // 状态栏股票设置
            commands.executeCommand('leek-fund.setStockStatusBar');
          } else if (type === 'toggle-status-bar') {
            commands.executeCommand('leek-fund.toggleStatusBarVisibility');
          } else if (type === 'toggle-stock-bar') {
            commands.executeCommand('leek-fund.toggleStockBarVisibility');
          } else if (type === 'toggle-status-bar-icon') {
            commands.executeCommand('leek-fund.toggleStatusBarIconVisibility');
          } else if (type === 'icontype') {
            // 股票涨跌图标
            window
              .showQuickPick(
                [
                  {
                    label: '箭头图标（红涨绿跌）',
                    description: 'arrow',
                  },
                  {
                    label: '箭头图标（绿涨红跌）',
                    description: 'arrow1',
                  },
                  {
                    label: '食物图标1（吃面、吃鸡腿）',
                    description: 'food1',
                  },
                  {
                    label: '食物图标2（烤韭菜、烤肉）',
                    description: 'food2',
                  },
                  {
                    label: '食物图标3（吃面、喝酒）',
                    description: 'food3',
                  },
                  {
                    label: '食物字体图标（吃面、吃鸡腿）',
                    description: 'iconfood',
                  },
                  {
                    label: '无图标',
                    description: 'none',
                  },
                ],
                {
                  placeHolder: `第二步：选择股票涨跌图标`,
                }
              )
              .then((iconItem: any) => {
                if (!iconItem) {
                  return;
                }
                if (globalState.iconType !== iconItem.description) {
                  LeekFundConfig.setConfig('leek-fund.iconType', iconItem.description);
                  globalState.iconType = iconItem.description;
                }
              });
          } else if (type === 'earnings') {
            const newValue = globalState.showEarnings === 1 ? 0 : 1;
            LeekFundConfig.setConfig('leek-fund.showEarnings', newValue);
            globalState.showEarnings = newValue;
          } else if (type === 'hideText') {
            commands.executeCommand('leek-fund.hideText');
          } else if (type === 'remindSwitch') {
            commands.executeCommand('leek-fund.toggleRemindSwitch');
          } else if (type === 'kLineChartSwitch') {
            commands.executeCommand('leek-fund.toggleKLineChartSwitch');
          } else if (type === 'stockHeldTipShow') {
            commands.executeCommand('leek-fund.toggleStockHeldTipShow');
          } else if (type === 'showStockIndustry') {
            const val = LeekFundConfig.getConfig('leek-fund.showStockIndustry');
            LeekFundConfig.setConfig('leek-fund.showStockIndustry', !val);
            window.showInformationMessage(`已${!val ? '开启' : '关闭'}自选股显示股票行业`);
            stockProvider.refresh();
          } else if (type === 'groupStockByIndustry') {
            const val = LeekFundConfig.getConfig('leek-fund.groupStockByIndustry');
            LeekFundConfig.setConfig('leek-fund.groupStockByIndustry', !val);
            window.showInformationMessage(`已${!val ? '开启' : '关闭'}A股按行业分组`);
            stockProvider.refresh();
          }else if (type === 'exportSettings') {
            commands.executeCommand('leek-fund.exportSettings');
          } else if (type === 'importSettings') {
            commands.executeCommand('leek-fund.importSettings');
          }
        });
    })
  );

  context.subscriptions.push(
    commands.registerCommand('leek-fund.openConfigPage', () => {
      commands.executeCommand('workbench.action.openSettings', '@ext:giscafer.leek-fund');
    })
  );

  context.subscriptions.push(commands.registerCommand('leek-fund.donate', () => donate(context)));

  // 选股风向标
  context.subscriptions.push(
    commands.registerCommand('leek-fund.stockWindVane', () => stockWindVane())
  );
}
