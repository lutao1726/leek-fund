/**
 * 金十快讯公开网页数据源。
 *
 * 金十官网（www.jin10.com）自己使用的快讯接口：
 *   GET https://flash-api.jin10.com/get_flash_list?channel=-8200&vip=1
 * 带浏览器 app 请求头即可匿名访问，无需账号或 MCP Token。
 * 官网的 wss://wss-flash-2.jin10.com/ 已改为加密协议，旧的明文二进制解析不再可用，
 * 因此这里沿用官网同款 HTTP 快讯接口做轮询（与 leek-fund 4.3.4 的数据来源一致）。
 */

export interface Jin10FeedItem {
  id: string | number;
  time: string;
  type: number;
  important?: number;
  channel?: number[];
  data?: Record<string, any>;
  extras?: { ad?: boolean } & Record<string, any>;
}

export const JIN10_FLASH_API_URL = 'https://flash-api.jin10.com/get_flash_list';
export const JIN10_FLASH_DETAIL_URL = 'https://flash.jin10.com/detail/';
export const JIN10_POLL_INTERVAL_MS = 30_000;
export const JIN10_MAX_BACKOFF_MS = 60_000;
export const JIN10_REQUEST_TIMEOUT_MS = 15_000;
export const JIN10_RECENT_WINDOW_MS = 10 * 60 * 1000;
export const JIN10_BOOTSTRAP_MIN_COUNT = 20;

const JIN10_APP_ID = 'bVBF4FyRTn5NJF5n';
const JIN10_APP_VERSION = '1.0.0';
const JIN10_HEADERS: Record<string, string> = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept': 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9',
  'Origin': 'https://www.jin10.com',
  'Referer': 'https://www.jin10.com/',
  'x-app-id': JIN10_APP_ID,
  'x-version': JIN10_APP_VERSION,
};

const AD_HTML_RE = /^<a[^>]*>\s*<img[^>]*\/>\s*<\/a>$/i;
const AD_TEXT_PATTERNS = [
  /VIP.{0,12}会员/i,
  /限时.{0,8}折.{0,16}VIP/i,
  /解锁.{0,12}盯盘神器/i,
  /VIP\/精英会员/i,
  /开通.{0,8}VIP/i,
  /金十.{0,8}VIP/i,
  /jin10\.com\/vip\//i,
  /svip\.jin10\.com/i,
];
const TOOL_PUSH_PATTERNS = [
  /主力资金流向.{0,16}(前十大|前十|TOP10|top10)/i,
  /主力.{0,8}净流入.{0,16}(前十大|前十)/,
  /北向资金.{0,16}(前十大|前十|净买)/,
  /(?:扫货|抢筹|净买|净流入).{0,12}(前十大|前十|榜单|排行)/,
  /板块.{0,16}(资金|主力).{0,16}(前十大|前十|排行)/,
  /个股.{0,12}(资金|主力).{0,16}(前十大|前十)/,
  /涨跌家数.{0,8}一览/,
  /盯盘神器/,
];

export function stripJin10Html(value: unknown): string {
  return String(value === null || value === undefined ? '' : value)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .trim();
}

/** 解析金十快讯时间（北京时间 "YYYY-MM-DD HH:mm:ss"）为毫秒时间戳。 */
export function parseJin10FeedTime(time: unknown): number {
  if (typeof time !== 'string') return NaN;
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/.exec(time.trim());
  if (match) return Date.parse(`${match[1]}T${match[2]}+08:00`);
  return Date.parse(time);
}

function isAdItem(item: Jin10FeedItem): boolean {
  if (item.extras?.ad) return true;
  const content = String(item.data?.content ?? '');
  if (AD_HTML_RE.test(content.trim())) return true;
  const plain = stripJin10Html(content);
  return AD_TEXT_PATTERNS.some(pattern => pattern.test(plain) || pattern.test(content));
}

function isToolPushItem(item: Jin10FeedItem): boolean {
  const text = `${stripJin10Html(item.data?.content)} ${stripJin10Html(item.data?.title)}`.trim();
  if (!text) return false;
  return TOOL_PUSH_PATTERNS.some(pattern => pattern.test(text));
}

/** 是否是可在快讯面板/输出中展示的普通快讯（频道 1/5、非广告、非工具推送）。 */
export function isJin10FeedDisplayable(item: unknown): item is Jin10FeedItem {
  if (!item || typeof item !== 'object') return false;
  const candidate = item as Jin10FeedItem;
  if (!candidate.data || typeof candidate.data !== 'object') return false;
  if (!Array.isArray(candidate.channel) || !(candidate.channel.includes(1) || candidate.channel.includes(5))) return false;
  const idOk = (typeof candidate.id === 'string' && candidate.id.trim().length > 0) ||
    (typeof candidate.id === 'number' && Number.isSafeInteger(candidate.id));
  if (!idOk) return false;
  if (!Number.isFinite(parseJin10FeedTime(candidate.time))) return false;
  if (candidate.type !== 0 && candidate.type !== 1) return false;
  if (isAdItem(candidate) || isToolPushItem(candidate)) return false;
  if (candidate.type === 0) {
    const content = candidate.data.content;
    if (typeof content !== 'string' || !stripJin10Html(content)) return false;
    return true;
  }
  const data = candidate.data;
  const text = `${data.country ?? ''}${data.time_period ?? ''}${data.name ?? ''}${data.actual ?? ''}${data.unit ?? ''}`;
  return stripJin10Html(text).replace(/\s+/g, '').length > 0;
}

/**
 * 首次拉取时的初始化条目：优先取最近 10 分钟内的快讯，
 * 不足 20 条时用之前的最新条目补足；返回值按时间从旧到新排列。
 */
export function selectJin10Bootstrap(items: Jin10FeedItem[], now: number = Date.now()): Jin10FeedItem[] {
  const valid = items.filter(isJin10FeedDisplayable);
  const byTimeAsc = (left: Jin10FeedItem, right: Jin10FeedItem) =>
    parseJin10FeedTime(left.time) - parseJin10FeedTime(right.time);
  const cutoff = now - JIN10_RECENT_WINDOW_MS;
  const recent = valid.filter(item => parseJin10FeedTime(item.time) >= cutoff);
  if (recent.length >= JIN10_BOOTSTRAP_MIN_COUNT) return [...recent].sort(byTimeAsc);
  const recentIds = new Set(recent.map(item => String(item.id)));
  const older = valid
    .filter(item => !recentIds.has(String(item.id)))
    .sort((left, right) => parseJin10FeedTime(right.time) - parseJin10FeedTime(left.time))
    .slice(0, JIN10_BOOTSTRAP_MIN_COUNT - recent.length);
  return [...recent, ...older].sort(byTimeAsc);
}

/** 拉取金十官网公开快讯列表（最新在前）。 */
export async function fetchJin10FlashList(signal?: AbortSignal): Promise<Jin10FeedItem[]> {
  const url = new URL(JIN10_FLASH_API_URL);
  url.searchParams.set('channel', '-8200');
  url.searchParams.set('vip', '1');
  const deadline = AbortSignal.timeout(JIN10_REQUEST_TIMEOUT_MS);
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const response = await fetch(url.toString(), { headers: JIN10_HEADERS, signal: requestSignal });
  if (!response.ok) throw new Error(`金十快讯请求失败（HTTP ${response.status}）`);
  const payload = await response.json();
  if (!payload || payload.status !== 200 || !Array.isArray(payload.data)) {
    throw new Error(typeof payload?.message === 'string' && payload.message ? payload.message : '金十快讯响应格式异常');
  }
  return payload.data as Jin10FeedItem[];
}
