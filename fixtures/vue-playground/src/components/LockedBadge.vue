<script setup lang="ts">
defineOptions({
  inheritAttrs: false
});

defineProps<{
  label: string;
}>();
</script>

<template>
  <span class="locked-badge">{{ label }}</span>
</template>
