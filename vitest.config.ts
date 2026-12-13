import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@vct/core': resolve(__dirname, 'packages/core/src/index.ts'),
      '@vct/inspector': resolve(__dirname, 'packages/inspector/src/index.ts'),
      '@vct/overlay': resolve(__dirname, 'packages/overlay/src/index.ts'),
      '@vct/patcher': resolve(__dirname, 'packages/patcher/src/index.ts'),
      '@vct/vite-plugin': resolve(__dirname, 'packages/vite-plugin/src/index.ts')
    }
  },
  test: {
    include: ['packages/**/*.test.ts', 'tests/**/*.test.ts'],
    environment: 'node'
  }
});
