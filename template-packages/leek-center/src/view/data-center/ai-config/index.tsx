import React, { useState, useEffect } from 'react';
import { Card, Form, Input, Button, message, Select } from 'antd';
import { postMessage } from '@/utils/common';
import './style.less';

const AIConfig: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [hasApiKey, setHasApiKey] = useState(false);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const msg = event.data;
      if (msg.command === 'aiConfig' && msg.data) {
        form.setFieldsValue({
          apiKey: msg.data.apiKey || '',
          baseUrl: msg.data.baseUrl || '',
          model: msg.data.model || '',
          aiStockHistoryRange: msg.data.aiStockHistoryRange || '3m',
        });
        setHasApiKey(!!msg.data.hasApiKey);
      }
      if (msg.command === 'saveAiConfigError') {
        message.error(msg.data || 'AI 配置保存失败');
        setLoading(false);
      }
      if (msg.command === 'saveSuccess') {
        message.success('保存成功');
        setLoading(false);
      }
    };

    window.addEventListener('message', handleMessage);
    postMessage('getAiConfig');
    return () => window.removeEventListener('message', handleMessage);
  }, [form]);

  const onFinish = (values: any) => {
    setLoading(true);
    postMessage('updateAiConfig', values);
  };

  const onReset = () => {
    form.resetFields();
  };

  return (
    <div className={`ai-config-page${embedded ? ' ai-config-embedded' : ''}`}>
      <Card title="AI 配置管理" className="config-card">
        <div className="desc">配置你的大模型访问参数。API Key 保存在编辑器安全存储（SecretStorage），不会回传到页面；Base URL 仅允许 HTTPS 或本机地址。</div>
        <Form
          form={form}
          layout="vertical"
          onFinish={onFinish}
        >
          <Form.Item
            label="API Key"
            name="apiKey"
            rules={hasApiKey ? [{ pattern: /[^,\s]/, message: '请输入至少一个 API Key' }] : [{ required: true, pattern: /[^,\s]/, message: '请输入至少一个 API Key' }]}
            extra={hasApiKey
              ? '已保存密钥（安全存储）。留空表示保留现有密钥不变；填写新值将替换全部密钥。多个 Key 用英文逗号分隔，例如 key1,key2,key3，每次随机选用一个，失败后最多换 Key 重试 3 次。'
              : '多个 Key 用英文逗号分隔，例如 key1,key2,key3。每次随机选用一个，失败后最多换 Key 重试 3 次。密钥保存在编辑器安全存储中。'}
          >
            <Input.Password placeholder={hasApiKey ? '留空保留现有密钥' : 'key1,key2,key3'} autoComplete="new-password" />
          </Form.Item>

          <Form.Item
            label="Base URL"
            name="baseUrl"
            rules={[{ required: true, message: '请输入 Base URL' }]}
          >
            <Input placeholder="例如：https://api.openai.com/v1 或自建网关地址" />
          </Form.Item>

          <Form.Item
            label="模型"
            name="model"
            rules={[{ required: true, message: '请输入模型名称' }]}
          >
            <Input placeholder="例如：gpt-4o-mini 或 deepseek-chat 等" />
          </Form.Item>

          <Form.Item
            label="A股AI分析历史长度"
            name="aiStockHistoryRange"
            rules={[{ required: true, message: '请选择历史长度' }]}
            extra="选择用于 AI 分析的历史日线区间，复权口径以实际来源标识为准"
          >
            <Select placeholder="请选择历史长度">
              <Select.Option value="1y">1年</Select.Option>
              <Select.Option value="6m">6个月</Select.Option>
              <Select.Option value="3m">3个月</Select.Option>
              <Select.Option value="1m">1个月</Select.Option>
              <Select.Option value="1w">1周</Select.Option>
            </Select>
          </Form.Item>

          <Form.Item className="actions">
            <Button onClick={onReset} style={{ marginRight: 12 }}>
              重置
            </Button>
            <Button type="primary" htmlType="submit" loading={loading}>
              保存
            </Button>
          </Form.Item>
        </Form>
      </Card>
    </div>
  );
};

export default AIConfig;
