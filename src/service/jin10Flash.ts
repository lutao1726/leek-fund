import { plainText } from '../shared/presentation';

const MCP_URL = 'https://mcp.jin10.com/mcp';
const PROTOCOL_VERSION = '2025-11-25';
const PAGE_SIZE = 20;
const MAX_EVENT_BYTES = 1024 * 1024;

export interface Jin10Flash {
  id: string;
  title: string;
  content: string;
  time: number;
  important: boolean;
}

type RpcReply = { id: number | string; result?: any; error?: { code?: number } };

function findReply(messages: unknown, id: number): RpcReply | undefined {
  return [messages].flat().find(message => String((message as RpcReply | null)?.id) === String(id)) as RpcReply | undefined;
}

async function readReply(response: Response, id: number): Promise<RpcReply | undefined> {
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    return findReply(await response.json(), id);
  }
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const decoder = new TextDecoder();
  let buffer = '';
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return undefined;
      bytes += value.byteLength;
      if (bytes > MAX_EVENT_BYTES) throw new Error('MCP response exceeded limit');
      buffer += decoder.decode(value, { stream: true });
      let separator: RegExpExecArray | null;
      while ((separator = /\r?\n\r?\n/.exec(buffer))) {
        const event = buffer.slice(0, separator.index);
        buffer = buffer.slice(separator.index + separator[0].length);
        const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        const reply = data ? findReply(JSON.parse(data), id) : undefined;
        if (reply) return reply;
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function parseToolText(text: unknown) {
  if (typeof text !== 'string') return undefined;
  try { return JSON.parse(text); }
  catch { return undefined; }
}

export async function listJin10Flash(token: string, signal?: AbortSignal): Promise<Jin10Flash[]> {
  const deadline = AbortSignal.timeout(15_000);
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let status: number | undefined;
  let rpcCode: number | undefined;
  let stage = '建立连接';
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json',
  };
  const post = async (method: string, params?: object, id?: number) => {
    const response = await fetch(MCP_URL, {
      method: 'POST', headers, redirect: 'error', signal: requestSignal,
      body: JSON.stringify({ jsonrpc: '2.0', method, params, id }),
    });
    if (!response.ok) {
      status = response.status;
      void response.body?.cancel().catch(() => {});
      throw new Error('MCP request failed');
    }
    return response;
  };
  const readResult = async (response: Response, id: number) => {
    const reply = await readReply(response, id);
    if (Number.isInteger(reply?.error?.code)) rpcCode = reply?.error?.code;
    if (!reply?.result || reply.error) throw new Error('Invalid MCP reply');
    return reply.result;
  };
  try {
    const init = await post('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'LeekFund', version: '1.0.0' },
    }, 1);
    stage = '解析握手响应';
    const { protocolVersion } = await readResult(init, 1);
    if (typeof protocolVersion !== 'string') throw new Error('Missing MCP protocol version');
    headers['MCP-Protocol-Version'] = protocolVersion;
    const session = init.headers.get('mcp-session-id');
    if (session) headers['Mcp-Session-Id'] = session;
    stage = '初始化会话';
    const initialized = await post('notifications/initialized');
    await initialized.body?.cancel();

    stage = '调用 list_flash';
    const result = await readResult(await post('tools/call', { name: 'list_flash', arguments: {} }, 2), 2);
    stage = '解析快讯响应';
    const text = result.content?.find((part: any) => part?.type === 'text')?.text;
    const structured = result.structuredContent?.result ?? result.structuredContent;
    const payload = structured?.data?.items || structured?.items ? structured : parseToolText(text) ?? structured;
    status = payload?.status === undefined ? undefined : Number(payload.status);
    const items = payload?.data?.items ?? payload?.items;
    if (result.isError) stage = '执行 list_flash';
    if (result.isError || (status !== undefined && status !== 200) || !Array.isArray(items)) throw new Error('Invalid flash list');

    const entries = items.slice(0, PAGE_SIZE).flatMap((row: any) => {
      const id = typeof row?.id === 'string' ? row.id : Number.isSafeInteger(row?.id) ? String(row.id) : '';
      const title = typeof row?.title === 'string' ? plainText(row.title) : '';
      const content = typeof row?.content === 'string' ? plainText(row.content) : '';
      const time = typeof row?.time === 'string' ? Date.parse(row.time.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/, '$1T$2+08:00')) : NaN;
      if (!/^\d+$/.test(id) || !Number.isFinite(time) || (!title && !content)) return [];
      return [{ id, title, content, time, important: Number(row.important) === 1 }];
    });
    if (items.length && !entries.length) throw new Error('Invalid flash entries');
    return entries;
  } catch {
    if (status === 401 || status === 403) throw new Error('金十 MCP Token 无效或没有快讯权限');
    if (status === 429) throw new Error('金十快讯请求已达限额，请稍后重试');
    if (deadline.aborted) throw new Error(`金十${stage}超时，请重试`);
    if (rpcCode !== undefined) throw new Error(`金十${stage}失败（MCP ${rpcCode}）`);
    if (Number.isInteger(status) && status !== 200) throw new Error(`金十${stage}失败（状态码 ${status}）`);
    if (stage === '建立连接' && status === undefined) throw new Error('无法建立金十 MCP 连接，请检查网络后重试');
    throw new Error(`金十${stage}失败，请稍后重试`);
  } finally {
    if (headers['Mcp-Session-Id']) {
      void fetch(MCP_URL, { method: 'DELETE', headers, redirect: 'error', signal: AbortSignal.timeout(2000) })
        .then(response => response.body?.cancel()).catch(() => {});
    }
  }
}
