import React from 'react';
import { InputNumber, Select, Space, Typography } from 'antd';
import type { ResearchContext } from '../../../../src/shared/researchContext';

const purposes = { observe: '观察', entry: '准备新开仓', holding: '已有持仓' };
const horizons = { short: '超短', swing: '波段', medium: '中期' };
export function contextLabel(context?: ResearchContext) {
  return context ? `${purposes[context.purpose] || '未知目的'} · ${horizons[context.horizon] || '未知周期'}${context.cost === undefined ? '' : ` · 参考成本 ${context.cost}（报价币种）`}` : '未记录（历史报告）';
}

export default function ResearchContextForm({ value, disabled, onChange }: {
  value: ResearchContext; disabled: boolean; onChange: (context: ResearchContext) => void;
}) {
  return <Space wrap>
    <Select aria-label="研究目的" value={value.purpose} disabled={disabled} style={{ width: 150 }}
      options={Object.entries(purposes).map(([key, label]) => ({ value: key, label }))}
      onChange={purpose => onChange({ purpose, horizon: value.horizon, ...(purpose === 'holding' && value.cost !== undefined ? { cost: value.cost } : {}) })} />
    <Select aria-label="研究周期" value={value.horizon} disabled={disabled} style={{ width: 100 }}
      options={Object.entries(horizons).map(([key, label]) => ({ value: key, label }))}
      onChange={horizon => onChange({ ...value, horizon })} />
    {value.purpose === 'holding' && <>
      <InputNumber aria-label="参考持仓成本" placeholder="参考成本（可选）" disabled={disabled} min={0} value={value.cost}
        onChange={cost => onChange({ purpose: value.purpose, horizon: value.horizon, ...(cost === null ? {} : { cost: Number(cost) }) })} />
      <Typography.Text type="secondary">成本按标的报价币种填写，仅用于本次研究，不写入资产账本。</Typography.Text>
      {value.cost !== undefined && (!Number.isFinite(value.cost) || value.cost <= 0) && <Typography.Text type="danger">参考成本须大于零</Typography.Text>}
    </>}
  </Space>;
}
