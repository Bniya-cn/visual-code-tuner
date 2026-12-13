<script setup lang="ts">
defineProps<{
  title: string;
  desc: string;
}>();
</script>

<template>
  <div class="feature-card">
    <h3 style="margin: 0 0 8px 0">{{ title }}</h3>
    <p style="margin: 0; color: #475569">{{ desc }}</p>
  </div>
</template>
