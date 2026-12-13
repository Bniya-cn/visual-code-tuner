import React from 'react';
import { FeatureCard } from '../components/FeatureCard';

export function PricingPage() {
  return (
    <div className="page-shell">
      <h2 id="pricing-heading">方案对比页</h2>
      <p>用于测试路由切换自动清理瞬时编辑态，以及跨路由公共组件复用隔离。</p>
      <FeatureCard
        title="定价页复用卡片"
        desc="当首页仅修改调用处时，本页同名组件样式必须保持原样。"
      />
    </div>
  );
}
