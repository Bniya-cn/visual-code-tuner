<script setup lang="ts">
import { ref, computed } from 'vue';
import FeatureCard from '../components/FeatureCard.vue';
import LockedBadge from '../components/LockedBadge.vue';

const clicks = ref(0);
const dynamicStyle = computed(() => ({
  opacity: clicks.value % 2 === 0 ? 1 : 0.75
}));

const plans = [
  { id: 'starter', name: '基础版', price: '¥0' },
  { id: 'pro', name: '专业版', price: '¥49' },
  { id: 'team', name: '团队版', price: '¥199' }
];
</script>

<template>
  <div class="page-shell">
    <section class="hero-box">
      <h1 id="hero-title" style="margin: 0 0 12px 0; font-size: 28px">
        Vue 视觉代码调优工作台
      </h1>
      <p id="hero-subtitle" class="p-4 rounded-lg text-sm" style="background: #f1f5f9">
        直接点选任意真实元素，看清影响范围并安全回写本地源码。
      </p>
      <div style="display: flex; gap: 12px; align-items: center; margin-top: 16px">
        <button id="cta-btn" class="primary-btn" @click="clicks++">
          立即体验
        </button>
        <span id="dynamic-counter" :style="dynamicStyle">
          已点击 {{ clicks }} 次
        </span>
        <LockedBadge label="禁透传徽章 A" />
        <LockedBadge label="禁透传徽章 B" />
      </div>
    </section>

    <section class="card-grid">
      <FeatureCard
        title="首页复用卡片一"
        desc="Vue 单根默认透传 class 与 style，支持仅修改当前调用处。"
      />
      <FeatureCard
        title="首页复用卡片二"
        desc="同组件第二个实例，用于观察同页复用高亮与零误伤核验。"
      />
    </section>

    <div id="tilted-target" class="tilted-card">
      带旋转缩放的徽章卡片（验证独立 translate 保留原有 rotate/scale）
    </div>

    <p id="override-target" class="override-lock">
      高优先级 !important 锁死红色文本（验证源码已改但未生效告警）
    </p>

    <section class="loop-list">
      <div v-for="plan in plans" :key="plan.id" class="loop-item">
        <strong>{{ plan.name }}</strong>
        <div>{{ plan.price }}</div>
      </div>
    </section>

    <section id="nested-scroll" class="nested-scroll-box">
      <div id="scroll-item-1" class="scroll-row">嵌套滚动条目 1（测试滚动跟随与裁剪）</div>
      <div id="scroll-item-2" class="scroll-row">嵌套滚动条目 2</div>
      <div id="scroll-item-3" class="scroll-row">嵌套滚动条目 3</div>
      <div id="scroll-item-4" class="scroll-row">嵌套滚动条目 4</div>
      <div id="scroll-item-5" class="scroll-row">嵌套滚动条目 5</div>
    </section>
  </div>
</template>
