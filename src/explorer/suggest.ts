/** 自选搜索建议的纯函数（从 StockService.getStockSuggestList 抽出）。 */

export interface SuggestItem {
  label: string;
  description?: string;
}

/** 大写字母开头或带期货前缀视为期货查询（新浪 suggest 数据源）。 */
export function isFutureQuery(searchText: string): boolean {
  return /^[A-Z]/.test(searchText.charAt(0)) || /nf_/.test(searchText) || /hf_/.test(searchText) || /fx_/.test(searchText);
}

/**
 * 解析新浪期货 suggest 响应：`var suggestvalue="...";`
 * 每条以 `;` 分隔、逗号分列：arr[1] 市场（85/88 国内期货、86 海外期货）、arr[3] 代码、arr[4] 名称、arr[7] 描述。
 */
export function parseFutureSuggest(raw: string): SuggestItem[] {
  const text = String(raw || '').slice(18, -2);
  if (!text) return [];
  const result: SuggestItem[] = [];
  text.split(';').forEach((item: string) => {
    const arr = item.split(',');
    let code = arr[3];
    const market = arr[1];
    code = code.toUpperCase();
    if (market === '85' || market === '88') code = 'nf_' + code;
    else if (market === '86') code = 'hf_' + code;
    result.push({
      label: `${code} | ${arr[4]}`,
      description: arr[7] && arr[7].replace(/"/g, ''),
    });
  });
  return result;
}

/**
 * 把腾讯 smartbox 搜索结果转为 QuickPick 项：
 * A股（sz/sh/bj）、港股（hk）、美股（us，支持 BRK.B 这类多点代码，去掉末尾市场后缀）。
 */
export function buildStockSuggestItems(stocks: Array<{ code: string; name: string; market: string }>): SuggestItem[] {
  const result: SuggestItem[] = [];
  stocks.forEach(({ code, name, market }) => {
    const _code = `${market}${code}`;
    if (['sz', 'sh', 'bj'].includes(market)) {
      result.push({ label: `${_code} | ${name}`, description: 'A股' });
    } else if (market === 'hk') {
      result.push({ label: `${_code} | ${name}`, description: '港股' });
    } else if (market === 'us') {
      const codeSplit = _code.split('.');
      let usCode = codeSplit[0];
      if (codeSplit.length > 2) {
        // 有些美股代码会有多个点，如 BRK.B
        usCode = codeSplit.slice(0, codeSplit.length - 1).join('.');
      }
      result.push({ label: `${usCode} | ${name}`, description: '美股' });
    }
  });
  return result;
}
