import React from 'react';
import { Button, Select, Space, Typography } from 'antd';
import PlanStockSearch from './plan-stock-search';

export interface ResearchStockSelection { code: string; name: string }

export default function ResearchStockSearch({ value, stocks, disabled = false, onChange }: {
  value?: ResearchStockSelection;
  stocks: ResearchStockSelection[];
  disabled?: boolean;
  onChange: (stock?: ResearchStockSelection) => void;
}) {
  const choices = new Map<string, ResearchStockSelection>();
  stocks.forEach(stock => {
    const code = stock.code.toLowerCase();
    if (/^(?:(?:sh|sz|bj)\d{6}|hk\d{5}|usr_[a-z0-9._-]+)$/.test(code) && stock.name.trim()) {
      choices.set(code, { code, name: stock.name.trim() });
    }
  });
  const localCode = value && choices.has(value.code.toLowerCase()) ? value.code.toLowerCase() : undefined;
  return <Space wrap>
    <Select aria-label="选择自选股票" showSearch allowClear disabled={disabled} value={localCode}
      placeholder="选择自选股票" optionFilterProp="label" style={{ minWidth: 240 }}
      options={Array.from(choices.values()).map(stock => ({ value: stock.code, label: `${stock.name} ${stock.code}` }))}
      onChange={code => onChange(code ? choices.get(code) : undefined)} />
    <div style={{ width: 250, maxWidth: '100%' }}>
      <PlanStockSearch value="" disabled={disabled} label="搜索全市场股票" onSelect={onChange} />
    </div>
    {value && <Space>
      <Typography.Text>研究标的：{value.name} {value.code}</Typography.Text>
      <Button type="link" size="small" disabled={disabled} aria-label="清除研究标的" onClick={() => onChange(undefined)}>清除</Button>
    </Space>}
  </Space>;
}
