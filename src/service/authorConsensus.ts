import { ExtensionContext, Uri, workspace } from 'vscode';
import { completeAiChat, resolveAiConnection } from './aiClient';
import { consensusInstruction } from '../shared/authorConsensus';
import { AuthorConsensusStore } from './authorConsensusStore';
export let authorConsensus: AuthorConsensusStore;
export async function initializeAuthorConsensus(context: ExtensionContext) {
  const file = Uri.joinPath(context.globalStorageUri, 'author-consensus-v1.json');
  authorConsensus = new AuthorConsensusStore(async () => {
    const bytes = await workspace.fs.readFile(file); if (bytes.length > 12 * 1024 * 1024) throw new Error('观点报告文件过大');
    return JSON.parse(Buffer.from(bytes).toString('utf8'));
  }, async data => {
    await workspace.fs.createDirectory(context.globalStorageUri);
    const temp = Uri.joinPath(context.globalStorageUri, 'author-consensus-v1.json.tmp');
    await workspace.fs.writeFile(temp, Buffer.from(JSON.stringify(data), 'utf8')); await workspace.fs.rename(temp, file, { overwrite: true });
  }, () => {
    const config = workspace.getConfiguration('leek-fund').get<{ apiKey?: string; baseUrl?: string; model?: string }>('aiConfig');
    const connection = resolveAiConnection(config);
    return { model: connection.model, run: async (input, signal) => {
      let result;
      try {
        result = await completeAiChat(connection, { temperature: 0.2, maxTokens: 6000, timeoutMs: 120000, signal,
          messages: [{ role: 'system', content: consensusInstruction }, { role: 'user', content: input }] });
      } catch (error) { const status = (error as { status?: number }).status; throw new Error(status ? `观点整理请求失败（HTTP ${status}）` : '观点整理请求失败或超时，请检查模型配置'); }
      const choice = result.choices?.[0], text = choice?.message?.content;
      if (typeof text !== 'string') throw new Error('模型未返回有效文本，请检查接口兼容性');
      const tokens = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
      const inputTokens = tokens(result.usage?.prompt_tokens), outputTokens = tokens(result.usage?.completion_tokens);
      return { text, truncated: choice?.finish_reason === 'length', usage: {
        ...(inputTokens === undefined ? { estimatedInput: Math.ceil((input.length + consensusInstruction.length) / 2) } : { input: inputTokens }),
        ...(outputTokens === undefined ? { estimatedOutput: Math.ceil(text.length / 2) } : { output: outputTokens }),
      } };
    } };
  });
  await authorConsensus.initialize(); context.subscriptions.push(authorConsensus);
}
