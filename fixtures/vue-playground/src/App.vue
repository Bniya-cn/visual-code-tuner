<script setup lang="ts">
import { RouterLink, RouterView } from 'vue-router';
</script>

<template>
  <div>
    <header class="sticky-nav">
      <strong>VCT Vue Playground</strong>
      <nav class="nav-links">
        <RouterLink to="/" class="nav-link">首页实验台</RouterLink>
        <RouterLink to="/pricing" class="nav-link">定价页</RouterLink>
      </nav>
    </header>
    <RouterView />
  </div>
</template>
