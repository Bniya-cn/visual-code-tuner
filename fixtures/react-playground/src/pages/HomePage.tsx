import React, { useState } from 'react';
import { FeatureCard } from '../components/FeatureCard';
import { LockedBadge } from '../components/LockedBadge';

const PLANS = [
  { id: 'starter', name: '基础版', price: '¥0' },
  { id: 'pro', name: '专业版', price: '¥49' },
  { id: 'team', name: '团队版', price: '¥199' }
];

export function HomePage() {
  const [clicks, setClicks] = useState(0);
  const dynamicAlpha = clicks % 2 === 0 ? 1 : 0.75;

  return (
    <div className="page-shell">
      <section className="hero-box">
        <h1 id="hero-title" style={{ margin: '0 0 12px 0', fontSize: '28px' }}>
          视觉代码调优工作台
        </h1>
        <p id="hero-subtitle" className="p-4 rounded-lg text-sm" style={{ background: '#f1f5f9' }}>
          直接点选任意真实元素，看清影响范围并安全回写本地源码。
        </p>
        <div style={{ display: 'flex', gap: '12px', alignItems: 'center', marginTop: '16px' }}>
          <button
            id="cta-btn"
            className="primary-btn"
            onClick={() => setClicks((c) => c + 1)}
          >
            立即体验
          </button>
          <span id="dynamic-counter" style={{ opacity: dynamicAlpha }}>
            已点击 {clicks} 次
          </span>
          <LockedBadge label="只读徽章 A" />
          <LockedBadge label="只读徽章 B" />
        </div>
      </section>

      <section className="card-grid">
        <FeatureCard
          title="首页复用卡片一"
          desc="支持 className 与 style 透传，可单独修改当前调用处。"
        />
        <FeatureCard
          title="首页复用卡片二"
          desc="同组件第二个实例，用于观察同页复用高亮与零误伤核验。"
        />
      </section>

      <div id="tilted-target" className="tilted-card">
        带旋转缩放的徽章卡片（验证独立 translate 保留原有 rotate/scale）
      </div>

      <p id="override-target" className="override-lock">
        高优先级 !important 锁死红色文本（验证源码已改但未生效告警）
      </p>

      <section className="loop-list">
        {PLANS.map((plan) => (
          <div key={plan.id} className="loop-item">
            <strong>{plan.name}</strong>
            <div>{plan.price}</div>
          </div>
        ))}
      </section>

      <section id="nested-scroll" className="nested-scroll-box">
        <div className="scroll-row" id="scroll-item-1">嵌套滚动条目 1（测试滚动跟随与裁剪）</div>
        <div className="scroll-row" id="scroll-item-2">嵌套滚动条目 2</div>
        <div className="scroll-row" id="scroll-item-3">嵌套滚动条目 3</div>
        <div className="scroll-row" id="scroll-item-4">嵌套滚动条目 4</div>
        <div className="scroll-row" id="scroll-item-5">嵌套滚动条目 5</div>
      </section>
    </div>
  );
}
