import { ViewColumn, WebviewPanel, window } from 'vscode';
import ReusedWebviewPanel from './ReusedWebviewPanel';
import { getTemplateFileContent, injectWebviewInlineScript } from '../shared/utils';
import { FlashNewsService } from './leek-center/flash-news-service';
import { AiService } from './leek-center/ai-service';

export class XuanGuBaoNewsView {
  private static instance: XuanGuBaoNewsView;
  private panel: WebviewPanel | null = null;
  private newsService?: FlashNewsService;
  private aiService?: AiService;

  private constructor() {}

  public static getInstance(): XuanGuBaoNewsView {
    if (!XuanGuBaoNewsView.instance) XuanGuBaoNewsView.instance = new XuanGuBaoNewsView();
    return XuanGuBaoNewsView.instance;
  }

  private getAiService() {
    if (!this.newsService) this.newsService = new FlashNewsService(this.panel?.webview ?? null);
    if (!this.aiService) this.aiService = new AiService(this.panel?.webview ?? null, this.newsService);
    return this.aiService;
  }

  send_ai(userMessage: string, signal?: AbortSignal): Promise<string> {
    return this.getAiService().send_ai(userMessage, signal);
  }

  send_ai_stock_analysis(target: any): Promise<string> {
    return this.getAiService().send_ai_stock_analysis(target);
  }

  public show() {
    if (this.panel) { this.panel.reveal(); return; }
    const panel = ReusedWebviewPanel.create('xuangubaoNewsWebview', '选股宝快讯', ViewColumn.One, {
      enableScripts: true, retainContextWhenHidden: true,
    });
    this.panel = panel;
    this.aiService?.dispose();
    this.newsService?.dispose();
    const newsService = new FlashNewsService(panel.webview);
    const aiService = new AiService(panel.webview, newsService);
    this.newsService = newsService;
    this.aiService = aiService;

    panel.webview.onDidReceiveMessage(message => {
      switch (message?.command) {
        case 'refreshNews':
        case 'getNewsData':
          return newsService.getNewsData();
        case 'sendAIMessage':
        case 'cancelAIMessage':
        case 'getAiConfig':
        case 'updateAiConfig':
          return aiService.handleMessage(message);
        case 'openAiConfig':
          try {
            const { AiConfigView } = require('./ai-config');
            AiConfigView.getInstance().show();
          } catch { window.showErrorMessage('打开 AI 配置页面失败，请重试'); }
          return;
      }
    });
    panel.onDidDispose(() => {
      aiService.dispose();
      newsService.dispose();
      if (this.panel === panel) {
        this.panel = null;
        this.aiService = undefined;
        this.newsService = undefined;
      }
    });
    const html = getTemplateFileContent(['leek-center', 'build', 'index.html'], panel.webview);
    panel.webview.html = injectWebviewInlineScript(html, "window.initialRoute = '/data-center/xuangubao-news';");
  }
}
