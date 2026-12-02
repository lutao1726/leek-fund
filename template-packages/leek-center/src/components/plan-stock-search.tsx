import React, { useEffect, useState } from 'react';
import { Select } from 'antd';
import fetch from '@/utils/fetch';

export default function PlanStockSearch({ value, disabled, label, onSelect, excludedCodes = [] }: {
  value: string; disabled: boolean; label: string; excludedCodes?: string[]; onSelect: (stock: { code: string; name: string }) => void;
}) {
  const [query, setQuery] = useState('');
  const [stocks, setStocks] = useState<{ code: string; name: string }[]>([]);
  const [loading, setLoading] = useState(false); const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setStocks([]); setError(''); setLoading(false);
    if (!query.trim() || disabled) return () => controller.abort();
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const keyword = query.trim().slice(0, 80).replace(/^(?:sh|sz|bj|hk)(?=\d+$)/i, '').replace(/^usr_/i, '');
        const response = await fetch({ url: 'https://proxy.finance.qq.com/ifzqgtimg/appstock/smartbox/search/get', params: { q: keyword }, signal: controller.signal });
        const rows = response.data?.data?.stock;
        if (!Array.isArray(rows)) throw new Error('搜索返回异常');
        const found = new Map<string, { code: string; name: string }>();
        for (const row of rows) {
          if (!Array.isArray(row) || typeof row[1] !== 'string' || typeof row[2] !== 'string') continue;
          const market = String(row[0]).toLowerCase(), symbol = row[1].toLowerCase();
          const usSymbol = symbol.includes('.') ? symbol.slice(0, symbol.lastIndexOf('.')) : symbol;
          const code = market === 'us' ? 'usr_' + usSymbol : market + symbol;
          if (!/^(?:(?:sh|sz|bj)\d{6}|hk\d{5}|usr_[a-z0-9._-]+)$/.test(code) || !row[2].trim()) continue;
          found.set(code, { code, name: row[2].trim() });
        }
        if (!controller.signal.aborted) setStocks(Array.from(found.values()).slice(0, 30));
      } catch { if (!controller.signal.aborted) setError('搜索失败，请重新输入重试'); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, disabled]);
  return <Select aria-label={label} showSearch filterOption={false} disabled={disabled} value={value || undefined}
    placeholder="搜索名称或代码" style={{ width: '100%', minWidth: 190 }} loading={loading} onSearch={setQuery}
    notFoundContent={loading ? '搜索中…' : error || (query ? '未找到匹配股票' : '输入名称或代码搜索')}
    options={stocks.map(stock => { const duplicate = excludedCodes.some(code => code.toLowerCase() === stock.code); return { value: stock.code, label: `${stock.name} ${stock.code}${duplicate ? '（已添加）' : ''}`, disabled: duplicate }; })}
    onSelect={code => { const stock = stocks.find(item => item.code === code); if (stock && !excludedCodes.some(item => item.toLowerCase() === stock.code)) { onSelect(stock); setQuery(''); } }} />;
}
