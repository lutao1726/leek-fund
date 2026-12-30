import { commands, ExtensionContext, window } from 'vscode';
import { LeekFundConfig } from '../shared/leekConfig';
import { normalizeXueQiuUserId } from '../explorer/newsService';
import type { NewsService } from '../explorer/newsService';
import type { NewsProvider } from '../explorer/newsProvider';
import { saveXueqiuCookie } from '../service/aiSecretStore';
import openNews from '../webview/news';

/** 雪球动态与关注用户命令组（从 registerCommand.ts 拆出），依赖通过参数显式传入。 */
export interface NewsCommandDeps {
  newsService: NewsService;
  newsProvider: NewsProvider;
}

export function registerNewsCommands(context: ExtensionContext, deps: NewsCommandDeps): void {
  const { newsService, newsProvider } = deps;
  /**
   * News command
   */
  context.subscriptions.push(
    commands.registerCommand('leek-fund.newItemClick', (userName, userId) => {
      openNews(newsService, userId, userName);
    })
  );
  context.subscriptions.push(
    commands.registerCommand('leek-fund.viewUserTimeline', (target) => {
      const userName = target.label;
      const userId = target.id;
      openNews(newsService, userId, userName, true);
    })
  );

  context.subscriptions.push(
    commands.registerCommand('leek-fund.addNews', () => {
      window
        .showInputBox({ placeHolder: '请输入雪球用户ID或用户主页链接', validateInput: value => normalizeXueQiuUserId(value) ? undefined : '请输入数字用户ID或雪球用户主页链接' })
        .then(async (input) => {
          if (!input) {
            return;
          }
          const id = normalizeXueQiuUserId(input);
          if (!id) return;
          const newsUserIds = LeekFundConfig.getConfig('leek-fund.newsUserIds') || [];
          if (newsUserIds.includes(id)) {
            window.showInformationMessage(`ID为 ${id} 的用户已存在，无需添加`);
            return;
          }
          try {
            await LeekFundConfig.setConfig('leek-fund.newsUserIds', [...newsUserIds, id]);
            newsProvider.refresh();
          } catch (e) {
            window.showErrorMessage(`保存雪球用户（${id}）失败，请检查编辑器设置`);
          }
        });
    })
  );

  context.subscriptions.push(
    commands.registerCommand('leek-fund.deleteUser', (target) => {
      const newsUserIds = LeekFundConfig.getConfig('leek-fund.newsUserIds') || [];
      const newIds = newsUserIds.filter((id: string) => id !== target.id);
      LeekFundConfig.setConfig('leek-fund.newsUserIds', newIds).then(() => {
        newsProvider.refresh();
      });
    })
  );

  context.subscriptions.push(
    commands.registerCommand('leek-fund.setXueqiuCookie', () => {
      window
        .showInputBox({
          password: true,
          ignoreFocusOut: true,
          placeHolder:
            '由于防爬虫机制，需要用户设置雪球网站 Cookie（进入雪球网站按F12——>NetWork 复制请求头的 Cookie 值）',
        })
        .then(async (cookieString = '') => {
          const cookie = cookieString.trim();
          if (!cookie) {
            return;
          }
          saveXueqiuCookie(cookie).then(() => {
            newsProvider.refresh();
          }, () => {
            window.showErrorMessage('雪球 Cookie 保存失败，请检查编辑器安全存储后重试');
          });
        });
    })
  );
}
