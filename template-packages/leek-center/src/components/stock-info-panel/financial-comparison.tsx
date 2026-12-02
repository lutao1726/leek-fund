import React from 'react';
import { Alert, Button, Empty, Space, Table, Tag, Typography } from 'antd';
import type { StockInformationItem } from '../../../../../src/shared/stockInformation';
import { stockInformationUrl } from '../../../../../src/shared/stockInformation';
import { buildFinancialComparison } from '@/utils/financialComparison';
import { postMessage } from '@/utils/common';

export default function FinancialComparison({ items }: { items: StockInformationItem[] }) {
  const { groups, skipped } = buildFinancialComparison(items);
  return <div>
    <Alert showIcon type="info" message="对比仅覆盖当前页已加载报告期，按币种和合并口径分表。利润、现金流为年初累计数，资产负债为期末余额；相邻列不能直接当作单季度变化或同比。" style={{ marginBottom: 12 }} />
    {skipped > 0 && <Alert showIcon type="warning" message={`${skipped}条记录缺少有效报表类型、报告期或口径，未进入对比。请切回逐期列表核对，或刷新资料。`} />}
    {!groups.length && <Empty description="本页暂无可按口径对比的财报" image={Empty.PRESENTED_IMAGE_SIMPLE} />}
    {groups.map(group => <section key={group.key} aria-label={`${group.title} ${group.currency} ${group.basis}`} style={{ marginTop: 12 }}>
      <Typography.Title level={5}>{group.title}</Typography.Title>
      <Space wrap style={{ marginBottom: 8 }}><Tag>{group.currency} 元</Tag><Tag>{group.basis}</Tag><Typography.Text type="secondary">{group.source} {group.stockCode} · {group.statement === 'fzb' ? '报告期末余额' : '年初至报告期末累计数'}</Typography.Text></Space>
      <Table rowKey="label" size="small" pagination={false} dataSource={group.rows} scroll={{ x: 220 + group.periods.length * 190 }} columns={[
        { title: '来源指标', dataIndex: 'label', key: 'label', width: 220 },
        ...group.periods.map((period, index) => ({ key: period.period, width: 190,
          title: <div>{period.period}<div style={{ fontWeight: 'normal', fontSize: 12 }}>{period.dateLabel}：{period.publishedAt || '未提供'}</div>
            {period.conflict && <Tag color="red">同报告期记录冲突</Tag>}
            {stockInformationUrl(period.url) && <Button type="link" size="small" onClick={() => postMessage('openStockInformation', { url: period.url })}>查看来源</Button>}
          </div>, render: (_: unknown, row: { values: string[] }) => row.values[index] }))
      ]} />
    </section>)}
  </div>;
}
