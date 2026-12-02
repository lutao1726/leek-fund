import Axios from 'axios';
import { TreeItem, Uri, window, commands } from 'vscode';
import { LeekFundConfig } from '../shared/leekConfig';
import { defaultXueQiuHeaders, getXueQiuToken } from '../shared/xueqiu-helper';

export class NewsTreeItem extends TreeItem { }

class XueQiuResponseError extends Error {}

export function normalizeXueQiuUserId(value: unknown): string | undefined {
  const text = String(value ?? '').trim();
  const match = text.match(/^(?:https?:\/\/(?:www\.)?xueqiu\.com\/(?:u\/)?)?(\d+)(?:\/?(?:[?#].*)?)?$/);
  return match?.[1];
}

export class NewsService {
  private cookies = '';
  private initializedAt = 0;
  private initializing: Promise<void> | undefined;
  private warned = false;

  get headers() {
    const configured = String(LeekFundConfig.getConfig('leek-fund.xueqiuCookie', '') || '').trim();
    return { ...defaultXueQiuHeaders, Accept: 'application/json, text/plain, */*',
      Referer: 'https://xueqiu.com/', 'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Site': 'same-origin', Cookie: configured || this.cookies };
  }

  async init() {
    if (LeekFundConfig.getConfig('leek-fund.xueqiuCookie', '') || Date.now() - this.initializedAt < 60000) return;
    if (!this.initializing) {
      this.initializing = (async () => {
        try { this.cookies = await getXueQiuToken(); }
        catch { /* Profile requests report a visible, sanitized error instead. */ }
        finally { this.initializedAt = Date.now(); this.initializing = undefined; }
      })();
    }
    await this.initializing;
  }

  private failure(error: any): string {
    if (error instanceof XueQiuResponseError) return error.message;
    const status = error?.response?.status;
    if (status === 401 || status === 403) return `雪球接口返回 HTTP ${status}，登录状态失效或访问受限，请更新雪球 Cookie 后重试`;
    if (status === 429) return '雪球请求过于频繁（HTTP 429），请稍后再试';
    if (error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT') return '雪球请求超时，请检查网络或代理后重试';
    if (error?.code === 'ENOTFOUND' || error?.code === 'EAI_AGAIN') return '无法解析雪球域名，请检查网络或代理设置';
    return status ? `雪球接口返回 HTTP ${status}，请设置或更新雪球 Cookie 后刷新` : '雪球请求失败，请检查网络及雪球 Cookie 后刷新';
  }

  private validateResponse(response: any) {
    if (response.status !== 200) throw { response: { status: response.status } };
    if (!response.data || typeof response.data !== 'object') {
      throw new XueQiuResponseError('雪球未返回 JSON 数据，可能进入登录或验证页面，请在浏览器确认登录后更新 Cookie');
    }
    const code = response.data.error_code;
    if (code !== undefined && code !== null && String(code) !== '0') {
      const label = /^-?\d{1,12}$/.test(String(code)) ? `（错误码 ${code}）` : '';
      throw new XueQiuResponseError(`雪球接口返回业务错误${label}，请在浏览器确认登录和访问权限后更新 Cookie`);
    }
  }

  private async timeline(id: string): Promise<any[]> {
    await this.init();
    const response = await Axios.get('https://xueqiu.com/v4/statuses/user_timeline.json', {
      params: { page: 1, user_id: id }, headers: this.headers, timeout: 15000,
    });
    this.validateResponse(response);
    if (!Array.isArray(response.data.statuses) || response.data.statuses.length > 200) {
      throw new XueQiuResponseError('雪球时间线返回格式异常，未找到有效文章列表，请稍后重试');
    }
    return response.data.statuses;
  }

  async getNewsUserList(userIds: string[]): Promise<NewsTreeItem[]> {
    const ids = [...new Set((userIds || []).map(normalizeXueQiuUserId).filter((id): id is string => !!id))];
    if (!ids.length) return [];
    await this.init();
    return Promise.all(ids.map(async userId => {
      const treeItem = new NewsTreeItem(`雪球用户 ${userId}`);
      treeItem.id = userId;
      try {
        const response = await Axios.get('https://xueqiu.com/statuses/original/show.json', {
          params: { user_id: userId }, headers: this.headers, timeout: 15000,
        });
        this.validateResponse(response);
        const user = response.data?.user;
        if (response.status !== 200 || !user || !user.screen_name) throw new Error('Invalid user response');
        treeItem.label = user.screen_name;
        treeItem.tooltip = user.description || user.screen_name;
        const image = String(user.profile_image_url || '').split(',').pop();
        if (image) {
          const imageUrl = /^https?:\/\//.test(image) ? image : `${user.photo_domain || ''}${image}`;
          if (/^(?:https?:)?\/\//.test(imageUrl)) treeItem.iconPath = Uri.parse(imageUrl.startsWith('//') ? 'https:' + imageUrl : imageUrl);
        }
        treeItem.command = { title: user.screen_name, command: 'leek-fund.newItemClick', arguments: [user.screen_name, userId] };
      } catch (error) {
        treeItem.description = '获取失败，点击打开主页';
        treeItem.tooltip = this.failure(error);
        treeItem.command = { title: '打开雪球用户主页', command: 'vscode.open', arguments: [Uri.parse(`https://xueqiu.com/u/${userId}`)] };
      }
      return treeItem;
    }));
  }

  async getNewsData(userId: string): Promise<any[]> {
    const id = normalizeXueQiuUserId(userId);
    if (!id) return [];
    try {
      const statuses = await this.timeline(id);
      this.warned = false;
      return statuses;
    } catch (error) {
      if (!this.warned) {
        this.warned = true;
        void window.showWarningMessage(this.failure(error), '配置雪球 Cookie', '打开用户主页').then(action => {
          if (action === '配置雪球 Cookie') return commands.executeCommand('leek-fund.setXueqiuCookie');
          if (action === '打开用户主页') return commands.executeCommand('vscode.open', Uri.parse(`https://xueqiu.com/u/${id}`));
        });
      }
      return [];
    }
  }

  /** Archive callers must distinguish an empty timeline from an upstream failure. */
  async getNewsDataStrict(userId: string): Promise<any[]> {
    const id = normalizeXueQiuUserId(userId);
    if (!id) throw new Error('雪球作者编号无效');
    try {
      return await this.timeline(id);
    } catch (error) { throw new Error(this.failure(error)); }
  }
}
