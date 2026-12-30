import { httpGet } from './httpClient';


export const defaultXueQiuHeaders = {
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.9',
  // 保持 gzip/deflate 以贴近真实浏览器请求头；Axios 1.x 已原生支持 br，但雪球无需为此改变指纹。
  'Accept-Encoding': 'gzip, deflate',
  'Accept-Language': 'en-US,en;q=0.9',
  'Cache-Control': 'max-age=0',
  Connection: 'keep-alive',
  Host: 'xueqiu.com', // 股票的话这里写 stock.xueqiu.com
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-User': '?1',
  'Upgrade-Insecure-Requests': 1,
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
};

export async function getXueQiuToken() {
  let cookies = '';
  // 匿名引导 Cookie 获取：单次尝试即可，失败由调用方提示更新 Cookie。
  const response = await httpGet(`https://xueqiu.com/`, {
    provider: 'xueqiu',
    timeout: 15000,
    headers: defaultXueQiuHeaders,
    retry: false,
  });
  const rawCookies = response.headers['set-cookie'];
  const cookiesHeader = Array.isArray(rawCookies) ? rawCookies : typeof rawCookies === 'string' ? [rawCookies] : [];
  cookies +=
    cookiesHeader
      .map((h: string) => {
        let content = h.split(';')[0];
        return content.endsWith('=') ? '' : content;
      })
      .filter((h: string) => h !== '')
      .join(';') + ';';


  return cookies;
}
