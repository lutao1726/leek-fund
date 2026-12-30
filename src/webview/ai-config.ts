import { ViewColumn, WebviewPanel, workspace, window } from 'vscode';
import ReusedWebviewPanel from './ReusedWebviewPanel';
import { getTemplateFileContent, injectWebviewInlineScript } from '../shared/utils';
import { saveAiApiKeys } from '../service/aiSecretStore';
import { getAiApiKeys } from '../shared/aiSecrets';
import { validateAiBaseUrl } from '../shared/aiEndpoint';
import Log from '../shared/log';

type AiConfig = {
  apiKey: string;
  baseUrl: string;
  model: string;
  aiStockHistoryRange: string;
  hasApiKey?: boolean;
};

export class AiConfigView {
  private static instance: AiConfigView;
  private panel: WebviewPanel | null = null;

  private constructor() {}

  public static getInstance(): AiConfigView {
    if (!AiConfigView.instance) {
      AiConfigView.instance = new AiConfigView();
    }
    return AiConfigView.instance;
  }

  private getAiConfig(): AiConfig {
    const config = workspace.getConfiguration();
    const aiConfig = config.get('leek-fund.aiConfig', {
      apiKey: '',
      baseUrl: '',
      model: '',
    });
    const aiStockHistoryRange = config.get('leek-fund.aiStockHistoryRange', '3m');
    
    return {
      // 密钥保存在 SecretStorage，不回传给 Webview；hasApiKey 供界面提示。
      ...aiConfig, apiKey: '', hasApiKey: getAiApiKeys(aiConfig.apiKey).length > 0,
      aiStockHistoryRange,
    };
  }

  private updateAiConfig(aiConfig: AiConfig) {
    const config = workspace.getConfiguration();
    const { aiStockHistoryRange, ...restConfig } = aiConfig;
    const endpoint = validateAiBaseUrl(restConfig.baseUrl);
    if (!endpoint.ok) {
      window.showErrorMessage(endpoint.reason);
      if (this.panel) this.panel.webview.postMessage({ command: 'saveAiConfigError', data: endpoint.reason });
      return;
    }
    Promise.all([
      // apiKey 为空表示保留现有密钥；填写了新密钥才写入 SecretStorage。
      ...(String(restConfig.apiKey || '').trim() ? [saveAiApiKeys(restConfig.apiKey)] : []),
      config.update('leek-fund.aiConfig', { ...restConfig, apiKey: '', baseUrl: endpoint.baseUrl }, true),
      config.update('leek-fund.aiStockHistoryRange', aiStockHistoryRange, true),
    ]).then(
      () => {
        window.showInformationMessage('AI 配置已更新');
        if (this.panel) {
          this.panel.webview.postMessage({ command: 'saveSuccess' });
        }
      },
      (err) => {
        Log.error('AI配置更新失败:', err);
        window.showErrorMessage('AI 配置更新失败');
      }
    );
  }

  public show() {
    if (this.panel) {
      this.panel.reveal();
      return;
    }

    this.panel = ReusedWebviewPanel.create(
      'aiConfigWebview',
      'AI 配置管理',
      ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
      }
    );

    this.panel.webview.onDidReceiveMessage((message) => {
      switch (message.command) {
        case 'getAiConfig':
          if (this.panel) {
            this.panel.webview.postMessage({ command: 'aiConfig', data: this.getAiConfig() });
          }
          return;
        case 'updateAiConfig':
          this.updateAiConfig(message.data);
          return;
      }
    });

    this.panel.onDidDispose(() => {
      this.panel = null;
    });

    this.refresh();
  }

  private refresh() {
    if (!this.panel) return;
    
    const initialRoute = '/data-center/ai-config';
    const html = getTemplateFileContent(['leek-center', 'build', 'index.html'], this.panel.webview);
    this.panel.webview.html = injectWebviewInlineScript(html, `window.initialRoute = '${initialRoute}';`);

    setTimeout(() => {
      if (!this.panel) return;
      this.panel.webview.postMessage({ command: 'aiConfig', data: this.getAiConfig() });
    }, 300);
  }
}
