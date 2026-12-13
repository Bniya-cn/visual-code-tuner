import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { demoAgent } from '../provider';
import { vctPlugin } from '@vct/vite-plugin';

export default defineConfig({
  plugins: [vctPlugin({agent:demoAgent()}), react()]
});
