import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { demoAgent } from '../provider';
import { vctPlugin } from '@vct/vite-plugin';

export default defineConfig({
  plugins: [vctPlugin({agent:demoAgent()}), vue()]
});
