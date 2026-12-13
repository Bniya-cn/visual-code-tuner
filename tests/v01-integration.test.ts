import { describe, expect, it } from 'vitest';
import { instrumentJsxCode, instrumentVueSfcCode } from '@vct/vite-plugin';
import { parseSourceAttr } from '@vct/core';

describe('V0.1 compiler instrumentation invariants', () => {
  it('instruments native JSX tags with data-vct-source and custom components with __vctCallsite', () => {
    const src = [
      'import { FeatureCard } from "./FeatureCard";',
      'export function Page() {',
      '  return (',
      '    <section className="wrap">',
      '      <FeatureCard title="A" />',
      '    </section>',
      '  );',
      '}'
    ].join('\n');

    const res = instrumentJsxCode(src, 'src/Page.tsx');
    expect(res).not.toBeNull();
    expect(res!.code).toContain('data-vct-source="src/Page.tsx:4:5:section"');
    expect(res!.code).toContain('__vctCallsite="src/Page.tsx:5:7:FeatureCard"');

    const parsed = parseSourceAttr('src/Page.tsx:5:7:FeatureCard');
    expect(parsed).toEqual({
      filePath: 'src/Page.tsx',
      line: 5,
      column: 7,
      tagName: 'FeatureCard'
    });
  });

  it('instruments Vue SFC native elements and PascalCase component call-sites accurately', () => {
    const vueSrc = [
      '<script setup lang="ts">',
      'import FeatureCard from "./FeatureCard.vue";',
      '</script>',
      '',
      '<template>',
      '  <main class="page">',
      '    <FeatureCard title="Hello" />',
      '  </main>',
      '</template>'
    ].join('\n');

    const res = instrumentVueSfcCode(vueSrc, 'src/HomeView.vue');
    expect(res).not.toBeNull();
    expect(res!.code).toContain('<main data-vct-source="src/HomeView.vue:6:3:main" class="page">');
    expect(res!.code).toContain('<FeatureCard data-vct-callsite="src/HomeView.vue:7:5:FeatureCard" title="Hello" />');
  });
});
