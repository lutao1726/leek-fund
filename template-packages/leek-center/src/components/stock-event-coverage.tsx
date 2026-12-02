import React from 'react';
import { Collapse, List, Space, Tag, Typography } from 'antd';
import { eventCoverageText, StockInformationPage } from '../../../../src/shared/stockInformation';

const states = { available: ['已取得', 'green'], empty: ['本页无记录', 'default'], unavailable: ['获取失败', 'red'], unsupported: ['不覆盖', 'orange'], unknown: ['覆盖未知', 'orange'] };
export default function StockEventCoverage({ snapshot, watchlist = false }: { snapshot: StockInformationPage; watchlist?: boolean }) {
  if (!snapshot.eventCoverage?.length) return <Typography.Paragraph type="secondary">此快照未保存分类来源覆盖明细；不能根据列表反推其他类别是否有记录。</Typography.Paragraph>;
  return <Collapse defaultActiveKey={watchlist ? [] : ['coverage']} style={{ marginBottom: 12 }}>
    <Collapse.Panel key="coverage" header={`来源覆盖（${snapshot.eventCoverage.length}项）`}>
      <Typography.Paragraph type="secondary">条数是筛选和 AI 取样前的本页采集数，零条仅表示本页无记录。翻页按各来源自己的页码查询；每股的采集时间独立。</Typography.Paragraph>
      <List size="small" dataSource={snapshot.eventCoverage} renderItem={entry => <List.Item key={`${entry.stockCode}:${entry.category}:${entry.page}`}>
        <Space direction="vertical" size={0}>
          <Space wrap><Tag color={states[entry.status][1]}>{states[entry.status][0]}</Tag><span>{eventCoverageText(entry)}</span>
            {(entry.stale ?? snapshot.stale) && <Tag color="orange">过期缓存</Tag>}</Space>
          <Typography.Text type="secondary">采集于 {new Date(entry.fetchedAt || snapshot.fetchedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}</Typography.Text>
        </Space>
      </List.Item>} />
    </Collapse.Panel>
  </Collapse>;
}
