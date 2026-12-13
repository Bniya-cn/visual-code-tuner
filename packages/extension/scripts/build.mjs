import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as viteBuild } from 'vite';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const outDir = resolve(root, 'dist');
mkdirSync(outDir, { recursive: true });

const entries = [
  { name: 'background', entry: resolve(root, 'src/background.ts'), format: 'es' },
  { name: 'content-relay', entry: resolve(root, 'src/content-relay.ts'), format: 'iife' },
  { name: 'content', entry: resolve(root, 'src/content.ts'), format: 'iife' }
];

for (const item of entries) {
  await viteBuild({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: {
        '@vct/core': resolve(root, '../core/src/index.ts'),
        '@vct/inspector': resolve(root, '../inspector/src/index.ts'),
        '@vct/overlay': resolve(root, '../overlay/src/index.ts')
      }
    },
    build: {
      outDir,
      emptyOutDir: false,
      minify: false,
      lib: {
        entry: item.entry,
        name: 'VCTBundle',
        formats: [item.format],
        fileName: () => `${item.name}.js`
      }
    }
  });
}

copyFileSync(resolve(root, 'src/manifest.json'), resolve(outDir, 'manifest.json'));
