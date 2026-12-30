import { Webview, workspace, window } from 'vscode';
import OpenAI from 'openai';
import { ResearchData } from '../../service/researchData';
import { completeAiChat, resolveAiConnection } from '../../service/aiClient';
import { validateAiBaseUrl } from '../../shared/aiEndpoint';
import { getAiApiKeys } from '../../shared/aiSecrets';
import { saveAiApiKeys } from '../../service/aiSecretStore';
import { fetchJYGNewsByCode } from '../jiuyangongshe-news';
import { FlashNewsService } from './flash-news-service';
import Log from '../../shared/log';

class AiConfigError extends Error {}

export class AiService {
  private aiStockAnalysisInProgress = false;
  private stockRequest?: AbortController;
  private disposed = false;
  private requests = new Set<AbortController>();
  private chat?: { id?: string; content: string; controller: AbortController; task?: Promise<void> };

  constructor(private webview: Webview | null, private flashNewsService: FlashNewsService,
    private researchData = new ResearchData()) {}

  private post(message: object) {
    if (!this.disposed) this.webview?.postMessage(message);
  }

  async handleMessage(message: any) {
    if (this.disposed) return;
    switch (message?.command) {
      case 'getAiConfig':
        this.getAiConfig();
        break;
      case 'updateAiConfig':
        this.updateAiConfig(message.data);
        break;
      case 'sendAIMessage':
        return this.handleChat(message.data);
      case 'cancelAIMessage':
        if (this.chat?.id === message.data) this.chat?.controller.abort();
        return;
      case 'analyzeStock':
        return this.handleStockAnalysis(message.data);
    }
  }

  private getAiConfig() {
    const config = workspace.getConfiguration();
    const aiConfig: any = config.get('leek-fund.aiConfig') || {
      apiKey: '',
      baseUrl: '',
      model: '',
    };
    this.post({
      command: 'aiConfig',
      // 密钥保存在 SecretStorage，不回传给 Webview。
      data: { ...aiConfig, apiKey: '', hasApiKey: getAiApiKeys(aiConfig.apiKey).length > 0, aiStockHistoryRange: config.get('leek-fund.aiStockHistoryRange', '3m') }
    });
  }

  private updateAiConfig(data: any) {
    if (!data || typeof data !== 'object') return;
    const config = workspace.getConfiguration();
    const { aiStockHistoryRange, ...aiConfig } = data;
    const endpoint = validateAiBaseUrl(aiConfig.baseUrl);
    if (!endpoint.ok) {
      this.post({ command: 'saveAiConfigError', data: endpoint.reason });
      return;
    }
    aiConfig.baseUrl = endpoint.baseUrl;
    const tasks = [
      // apiKey 为空表示保留现有密钥；只有填写了新密钥才写入 SecretStorage。
      ...(String(aiConfig.apiKey || '').trim() ? [saveAiApiKeys(aiConfig.apiKey)] : []),
      ...(aiStockHistoryRange === undefined ? [] : [config.update('leek-fund.aiStockHistoryRange', aiStockHistoryRange, true)]),
    ];
    Promise.all(tasks).then(async () => {
      const rest = { ...aiConfig };
      delete rest.apiKey;
      await config.update('leek-fund.aiConfig', { ...rest, apiKey: '' }, true);
      this.post({ command: 'saveSuccess' });
    }).catch(() => {
      this.post({ command: 'saveAiConfigError', data: 'AI 配置保存失败，请重试' });
    });
  }

  private handleChat(input: unknown) {
    const data = input as { requestId?: unknown; content?: unknown } | undefined;
    const id = typeof data?.requestId === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(data.requestId) ? data.requestId : undefined;
    const content = typeof input === 'string' ? input : data?.content;
    if (typeof input !== 'string' && !id) return;
    if (typeof content !== 'string' || !content.trim() || content.length > 100000) {
      this.post({ command: 'aiResponse', requestId: id, data: '问题内容无效或过长，请缩短后重试。' });
      return;
    }
    if (this.chat && !this.chat.controller.signal.aborted &&
      (id ? this.chat.id === id : !this.chat.id && this.chat.content === content)) return this.chat.task;
    this.chat?.controller.abort();
    const request = { id, content, controller: new AbortController(), task: undefined as Promise<void> | undefined };
    this.chat = request;
    request.task = this.send_ai(content, request.controller.signal).then(result => {
      if (this.chat === request && !request.controller.signal.aborted) {
        this.post({ command: 'aiResponse', data: result, ...(id ? { requestId: id } : {}) });
      }
    }).finally(() => { if (this.chat === request) this.chat = undefined; });
    return request.task;
  }

  private async handleStockAnalysis(target: any) {
    try {
      const result = await this.send_ai_stock_analysis(target);
      if (result) {
        this.post({
          command: 'aiResponse',
          data: result
        });
      }
    } catch (error) {
      this.post({
        command: 'aiResponse',
        data: "股票分析失败，请稍后再试"
      });
    }
  }

  // --- Core AI Methods ---

  async send_ai(userMessage: string, signal?: AbortSignal): Promise<string> {
    try {
      return await this.complete(userMessage, signal);
    } catch (error) {
      if (this.disposed || signal?.aborted) return '';
      if (error instanceof AiConfigError) return 'AI配置不完整,请检查配置';
      Log.error('AI请求失败', error instanceof OpenAI.APIError ? error.status : undefined);
      return '抱歉，AI服务暂时不可用，请稍后再试';
    }
  }

  private async complete(userMessage: string, signal?: AbortSignal): Promise<string> {
    if (this.disposed || signal?.aborted) throw new Error('任务已取消');
    const aiConfig: any = workspace.getConfiguration().get('leek-fund.aiConfig');
    if (!getAiApiKeys(aiConfig?.apiKey).length || !aiConfig?.baseUrl || !aiConfig?.model) throw new AiConfigError();
    let connection;
    try { connection = resolveAiConnection(aiConfig); } catch { throw new AiConfigError(); }
    const controller = new AbortController();
    this.requests.add(controller);
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, 120000);
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      controller.signal.removeEventListener('abort', cleanup);
      this.requests.delete(controller);
    };
    controller.signal.addEventListener('abort', cleanup, { once: true });
    try {
      const completion = await completeAiChat(connection, {
        messages: [
          { 
            role: "system", 
            content: "你是一个拥有多年投资经验的投资专家，擅长分析股票市场、解读财经新闻、提供投资建议。请用中文回答，保持专业且友好的态度。" 
          },
          { role: "user", content: userMessage }
        ],
        maxTokens: 4000,
        temperature: 0.7,
        timeoutMs: 120000,
        signal: controller.signal,
      });
      controller.signal.throwIfAborted();
      const content = completion.choices[0]?.message?.content;
      if (!content?.trim()) throw new Error('Empty AI response');
      return content;
    } finally { cleanup(); }
  }

  async send_ai_stock_analysis(target: any): Promise<string> {
    if (this.disposed) return '';
    const code = typeof target?.info?.code === 'string' ? target.info.code.toLowerCase() : '';
    if (!/^(?:(?:sh|sz|bj)\d{6}|hk\d{5}|usr_[a-z0-9._-]{1,32})$/.test(code)) {
      window.showErrorMessage('未获取到股票信息');
      return '';
    }
    
    if (this.aiStockAnalysisInProgress) {
      window.showWarningMessage('AI 分析正在进行中，请稍候完成后再试');
      return '';
    }
    this.aiStockAnalysisInProgress = true;
    const request = new AbortController();
    this.stockRequest = request;
    const stock = { info: { code, name: typeof target.info.name === 'string' ? target.info.name : code } };
    try { return await this.analyzeStock(stock, request.signal); }
    finally { this.aiStockAnalysisInProgress = false; if (this.stockRequest === request) this.stockRequest = undefined; }
  }

  private async analyzeStock(target: any, signal: AbortSignal): Promise<string> {
    const cfg = workspace.getConfiguration();
    const range: string = cfg.get('leek-fund.aiStockHistoryRange', '3m');
    const rangeLabel: Record<string, string> = {
      '1y': '近1年',
      '6m': '近6个月',
      '3m': '近3个月',
      '1m': '近1个月',
      '1w': '近1周',
    };
    const label = rangeLabel[range] || '近3个月';

    window.showWarningMessage(`开始分析：${target.info.name} 股票 ${label}的历史日线数据，股票代码：${target.info.code}`);
    const baseMessage = `请根据历史数据和今日热点快讯分析以下股票：${target.info.name}，股票代码：${target.info.code}`;
    
    // Reuse the research collector's validated rows and source metadata.
    let tradeDataAppendix = '';
    let newsAppendix = '';
    try {
      const history = await this.researchData.history(target.info.code, range, signal);
      if (this.disposed || signal.aborted) return '';
      tradeDataAppendix = history.status === 'available' && history.content ?
        `\n\n以下为${label}的已获取历史日线（${history.title}）：\n日线记录日期：${history.asOf || '未提供'}；采集时间：${history.fetchedAt}\n${(history.notes || []).join('\n')}\n${history.content}` :
        '\n\n历史日线未取得有效内容，不可补造价格、成交量或据此判断趋势。';
      const todayNews = await this.fetchTodayAllNewsText();
      if (this.disposed || signal.aborted) return '';
      if (todayNews) {
        newsAppendix = `\n\n以下为今日已获取快讯（来自选股宝，最多100条）：\n${todayNews}`;
      }
      // 拼接韭研公社相关文章（按股票代码关键词）
      try {
        const stockName = (target?.info?.name || '').toString();
        if (stockName) {
          const jygItems = await fetchJYGNewsByCode(stockName, 10, 0);
          if (this.disposed || signal.aborted) return '';
          if (Array.isArray(jygItems) && jygItems.length) {
            const lines: string[] = [];
            for (const item of jygItems) {
              const title = item.title || '';
              const warns = item.warn_words ? `warn_words: ${item.warn_words}` : '';
              const snippet = item.content ? (item.content.length > 300 ? item.content.slice(0, 300) + '…' : item.content) : '';
              const ts = item.create_time ? `[${item.create_time}] ` : '';
              lines.push(`- ${ts}${title}`);
              if (warns) lines.push(`  - ${warns}`);
              if (snippet) lines.push(`  - content: ${snippet}`);
            }
            newsAppendix += `\n\n以下为韭研公社相关文章（关键词：${stockName}）：\n${lines.join('\n')}`;
          }
        }
      } catch (e) {
        Log.error('拼接韭研公社新闻失败:', e);
      }
    } catch (e) {
      if (this.disposed || signal.aborted) return '';
      tradeDataAppendix = '\n\n历史日线未取得有效内容，不可补造价格、成交量或据此判断趋势。';
      Log.error('获取研究日线失败');
    }
    const message = baseMessage + tradeDataAppendix + newsAppendix;
    
    try {
      return await this.complete(message, signal);
    } catch (err) {
      if (this.disposed || signal.aborted) return '';
      if (err instanceof AiConfigError) {
        window.showWarningMessage('AI 配置不完整，请在设置中完善 API Key / Base URL / 模型');
        return '';
      }
      window.showErrorMessage('调用 AI 分析失败，请稍后再试');
      return '';
    }
  }

  // --- Helpers ---

  private async fetchTodayAllNewsText(): Promise<string> {
    try {
      const data = await this.flashNewsService.fetchNewsData();
      const items = data.allDayMessages || [];
      if (!items.length) return '';
      const lines: string[] = [];
      for (const n of items) {
        const ts = n.created_at ? new Date(n.created_at * 1000).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '';
        const title = n.title || '';
        const summary = n.summary || '';
        lines.push(`- [${ts}] ${title} ${summary ? ' - ' + summary : ''}`);
      }
      return lines.join('\n');
    } catch (e) {
      Log.error('fetchTodayAllNewsText error:', e);
      return '';
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stockRequest?.abort();
    this.chat?.controller.abort();
    this.chat = undefined;
    for (const request of this.requests) request.abort();
    this.webview = null;
  }
}
