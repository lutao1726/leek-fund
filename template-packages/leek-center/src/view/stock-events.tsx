import React from 'react';
import { Card, Empty, Tabs, Typography } from 'antd';
import { useMarketState } from '@/services/market';
import { isMainlandStock } from '../../../../src/shared/stockInformation';
import { InformationList } from '@/components/stock-info-panel/information';

export default function StockEvents() {
  const state = useMarketState();
  const codes = Array.from(new Set(state.watchedCodes.filter(isMainlandStock)));
  return <Card title="自选股事件">
    <Typography.Paragraph type="secondary">汇总自选股的业绩预告、股东增减持、回购、机构调研和股权质押周度统计，也可切换至未来解禁日历集中查看计划安排。按需加载，每批最多5只股票；预告、计划及机构活动不代表已实现业绩或买卖信号。</Typography.Paragraph>
    {codes.length ? <Tabs defaultActiveKey="events" destroyInactiveTabPane>
      <Tabs.TabPane key="events" tab="公司事件"><InformationList key={codes.join(',')} code="watchlist" kind="events" watchlist visible={state.visible} /></Tabs.TabPane>
      <Tabs.TabPane key="lockups" tab="未来解禁日历">
        <Typography.Paragraph type="secondary">汇总未来90天计划解禁，按日期升序排列。每批最多5只、每股仅取窗口第1页；下一批切换股票范围，来源缺失不代表没有安排，解禁不等于减持。</Typography.Paragraph>
        <InformationList key={codes.join(',')} code="watchlist" kind="lockups" watchlist visible={state.visible} />
      </Tabs.TabPane>
    </Tabs> : <Empty description="暂无可查询的沪深北自选股票" />}
  </Card>;
}
