/**
 * @author: giscafer ,https://github.com/giscafer
 * @date: 2020-08-30 00:29:29
 * @description: 雪球用户动态
 */

import Axios from 'axios';
import { timelineText } from '../shared/authorReview';
import { ViewColumn, WebviewPanel } from 'vscode';
import { NewsService } from '../explorer/newsService';
import globalState from '../globalState';
import ReusedWebviewPanel from './ReusedWebviewPanel';
import { formatDateTime } from '../shared/utils';

const sessions = new WeakMap<WebviewPanel, { stop?: () => void }>();

function openNews(
  newsService: NewsService,
  userId: string,
  userName: string,
  hideAvatar = false
) {
  const panel = ReusedWebviewPanel.create('newsWebview', `News(${userName})`, ViewColumn.One, {
    enableScripts: false,
    retainContextWhenHidden: true,
  });

  if (!sessions.has(panel)) {
    sessions.set(panel, {});
    panel.onDidDispose(() => {
      sessions.get(panel)?.stop?.();
      sessions.delete(panel);
    });
  }
  const session = sessions.get(panel)!;
  session.stop?.();
  const source = Axios.CancelToken.source();
  let timer: NodeJS.Timeout | undefined;
  let articles: string[] = [];
  let updated = '';
  let lastError = '';
  let failures = 0;
  session.stop = () => {
    source.cancel();
    if (timer) clearTimeout(timer);
  };
  const refresh = async () => {
    try {
      const rows = await newsService.getNewsDataStrict(userId, source.token);
      if (source.token.reason) return;
      const next = xuqiuArticleTemp(rows, hideAvatar);
      failures = 0;
      if (updated && !lastError && articles.length === next.length && next.every((row, i) => articles[i] === row)) return;
      lastError = '';
      articles = next;
      updated = formatDateTime(new Date());
      panel.webview.html = getWebviewContent(articles, updated, articles.length ? '' : '暂无动态');
    } catch (error) {
      if (source.token.reason) return;
      const message = error instanceof Error ? error.message : '请稍后重试';
      failures++;
      if (lastError === message && failures > 1) return;
      lastError = message;
      panel.webview.html = getWebviewContent(articles, updated, '刷新失败，' + message + (updated ? '。以下为上次刷新结果。' : ''));
    } finally {
      if (!source.token.reason) timer = setTimeout(refresh,
        Math.min(300000, globalState.newsIntervalTime * 2 ** Math.min(failures, 4)));
    }
  };
  panel.webview.html = getWebviewContent([], '', '正在加载动态…');
  void refresh();
}

function escapeText(value: unknown) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function getWebviewContent(newsListHTML: string[], updated: string, message: string) {
  return `
  <!DOCTYPE html>
<html lang="en">
  <head>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https://*.xueqiu.com; style-src 'unsafe-inline'">
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>News</title>
    <style>
      html {
        font-family: sans-serif;
        line-height: 1.15;
        -ms-text-size-adjust: 100%;
        -webkit-text-size-adjust: 100%;
      }
      body {
        margin: 0;
      }
      .profiles__timeline__container {
        margin-bottom: 50px;
      }

      .timeline__item {
        border-bottom: 1px solid #424344;
        padding: 15px 0 5px;
        position: relative;
        -webkit-animation: fadeIn 0.5s linear;
        animation: fadeIn 0.5s linear;
      }

      .timeline__item:after {
        content: '';
        display: table;
        clear: both;
      }

      .timeline__item > .avatar {
        float: left;
      }

      .timeline__item:last-child {
        border: 0;
      }

      .timeline__item .fake-anchor {
        display: none;
      }

      .timeline__item:hover .timeline__item__stock__unlike {
        display: block;
      }

      .timeline__item__main {
        position: relative;
        margin-left: 58px;
      }

      .comment__wrap {
        margin-bottom: 5px;
      }

      .timeline__item__info {
        margin-bottom: 6px;
      }

      .timeline__item__info .user-name {
        font-size: 15px;
        font-weight: 700;
      }

      .timeline__item__info .date-and-source {
        font-size: 13px;
        color: #666c72;
      }

      .timeline__item__info .date-and-source:hover {
        color: #a5a2a2;
      }

      .timeline__item__info .user-auth {
        margin-left: 4px;
        width: 15px;
        height: 15px;
        vertical-align: middle;
        vertical-align: -2px;
      }

      .timeline__item__content .ke_img,
      .timeline__item__forward .ke_img {
        display: block;
        max-width: 100%;
        margin: 24px auto;
      }

      .timeline__item__content .content,
      .timeline__item__forward .content {
        line-height: 1.6;
        word-break: break-all;
        color: #a5a2a2;
        font-size: 15px;
      }

      .timeline__item__content .content a,
      .timeline__item__forward .content a {
        color: #06c;
        margin: 0 2px;
      }

      .timeline__item__content .content a:hover,
      .timeline__item__forward .content a:hover {
        color: #07d;
      }

      .timeline__item__content .content--description > div,
      .timeline__item__forward .content--description > div {
        display: inline;
        word-break: break-word;
      }

      .timeline__item__content .content--detail .ke_img,
      .timeline__item__forward .content--detail .ke_img {
        cursor: -webkit-zoom-out;
        cursor: zoom-out;
      }
      .timeline__item__comment .lite-editor--comment {
        margin-top: 5px;
      }

      .timeline__item__comment
        position: relative;
        margin-left: 58px;
      }

      .timeline__item__content .content--detail > div,
      .timeline__item__forward .content--detail > div {
        display: inline-block;
      }

      .timeline__item__content .fund-visible-tag,
      .timeline__item__forward .fund-visible-tag {
        color: #d6b785;
        margin-left: 4px;
      }

      .timeline__item__bd .content__addition {
        margin-top: 10px;
        margin-bottom: 10px;
      }

      .timeline__item__content + .timeline__item__forward,
      .timeline__item__content + .timeline__item__quote {
        margin-top: 10px;
      }

      .timeline__item__ft {
        margin-top: 10px;
        color: #666c72;
        font-size: 13px;
      }
      .timeline__item > .avatar {
        float: left;
      }
      a.avatar {
        display: inline-block;
        overflow: hidden;
        width: 48px;
        height: 48px;
        border-radius: 50%;
        line-height: 1;
      }
      a.avatar img {
        width: 100%;
        height: 100%;
        vertical-align: middle;
      }
      .avatar.avatar-md {
        width: 48px;
        height: 48px;
      }
      .timer{
        position: fixed;
        top:10px;
        right:10px;
        font-size:12px;
        color:#888;
      }
    </style>
  </head>
  <body>
    <div class="profiles__timeline__bd">
      <span class="timer">${updated ? '内容更新时间：' + updated : ''}</span>
      <p role="status">${escapeText(message)}</p>
      ${newsListHTML.join('\n')}
    </div>
    <div style="width: 230px; margin: 10px auto">
        <p style="color:#888">正常每 ${globalState.newsIntervalTime / 1000} 秒刷新，失败后延长重试间隔</p>
      </div>
  </body>
</html>
`;
}

function xuqiuArticleTemp(newsList: any[], hideAvatar: boolean) {
  const htmlArr: string[] = [];
  for (const info of newsList) {
    const userId = String(info?.user?.id ?? '');
    const postId = String(info?.id_str ?? info?.id ?? '');
    if (!/^\d+$/.test(userId) || !/^\d+$/.test(postId)) continue;
    const image = String(info.user.profile_image_url || '').split(',').pop() || '';
    const url = /^https?:|^\/\//.test(image) ? image : String(info.user.photo_domain || '') + image;
    const img = escapeText(url.replace(/^(?:http:)?\/\//, 'https://'));
    const description = escapeText(timelineText(info) || '暂无文字内容，点击时间查看原文').replace(/\n/g, '<br>');
    const timestamp = Number(info.created_at);
    const posted = Number.isFinite(timestamp) && timestamp > 0 && timestamp <= Date.now() + 300000
      ? formatDateTime(new Date(timestamp)) : '查看原文';

    const articleStr = `
    <article class="timeline__item">
        ${
          hideAvatar || !/^https:\/\/[a-z0-9.-]+\.xueqiu\.com\//i.test(img)
            ? ''
            : `<a
        href="https://xueqiu.com/${userId}"
        target="_blank"
        data-tooltip="${userId}"
        class="avatar avatar-md"
        ><img
          src="${img}"
      /></a>`
        }
        <div class="timeline__item__top__right"></div>
        <div class="timeline__item__main" ${hideAvatar ? 'style="margin-left:0;"' : ''}>
          <div class="timeline__item__info">
            <div>
              <a
                href="https://xueqiu.com/${userId}"
                target="_blank"
                data-tooltip="${userId}"
                class="user-name"
                >${escapeText(info.user.screen_name)}</a
              >
            </div>
            <a
              href="https://xueqiu.com/${userId}/${postId}"
              target="_blank"
              data-id="157971116"
              class="date-and-source"
              >${escapeText(posted)} · 来自${escapeText(info.source)}</a
            >
          </div>
          <div class="timeline__item__bd">
            <div class="timeline__item__content">
              <!---->
              <div class="content content--description">
                <!---->
                <div class="">
                  ${description}
                </div>
              </div>
            </div>
          </div>
        </div>
      </article>
      `;
    htmlArr.push(articleStr);
  }
  if (newsList.length && !htmlArr.length) throw new Error('动态格式异常');
  return htmlArr;
}

export default openNews;
