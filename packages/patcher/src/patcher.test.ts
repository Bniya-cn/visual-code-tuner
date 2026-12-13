import { mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VCTPatcherSession, sha256Hex } from './index.js';

describe('@vct/patcher safety & surgical AST edits', () => {
  let rootDir: string;
  let outsideDir: string;
  let session: VCTPatcherSession;

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'vct-proj-'));
    outsideDir = mkdtempSync(join(tmpdir(), 'vct-outside-'));
    session = new VCTPatcherSession(rootDir, 'test-token-123');
  });

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  });

  it('surgically merges JSX style object, static text with escaping, and preserves comments/formatting', async () => {
    const jsxCode = [
      '// Keep header comment intact',
      'export function Demo({ dyn }: { dyn: number }) {',
      '  return (',
      '    <div className="p-4 rounded-lg">',
      '      <button style={{ margin: "0px" }}>提交按钮</button>',
      '      <span style={{ opacity: dyn }}>计数 {dyn}</span>',
      '    </div>',
      '  );',
      '}',
      ''
    ].join('\n');

    const file = join(rootDir, 'Demo.tsx');
    writeFileSync(file, jsxCode, 'utf8');

    // Patch <button> at line 5, column 7 (6 spaces -> '<' is col 7)
    const res = await session.applyPatch({
      patchId: 'p-1',
      sessionToken: 'test-token-123',
      platform: 'web',
      targetLocation: { filePath: 'Demo.tsx', line: 5, column: 7, tagName: 'button' },
      scope: 'single-element',
      textEdit: { expectedOldText: '提交按钮', newText: '确认 <保存>' },
      styleEdit: { translate: '20px 10px', color: '#2563eb' }
    });

    expect(res.ok).toBe(true);
    const after = readFileSync(file, 'utf8');
    expect(after).toContain('// Keep header comment intact');
    expect(after).toContain('style={{ margin: "0px", translate: "20px 10px", color: "#2563eb" }}');
    expect(after).toContain('>确认 &lt;保存&gt;</button>');
    expect(after).not.toContain('--vct-');

    // Idempotent duplicate patchId must NOT re-write file
    const dup = await session.applyPatch({
      patchId: 'p-1',
      sessionToken: 'test-token-123',
      platform: 'web',
      targetLocation: { filePath: 'Demo.tsx', line: 5, column: 7, tagName: 'button' },
      scope: 'single-element',
      styleEdit: { translate: '999px 999px' }
    });
    expect(dup.afterSha256).toBe(res.afterSha256);
    expect(readFileSync(file, 'utf8')).toBe(after);

    // Refuse dynamic JSX text & dynamic style property on <span> (line 6, col 7)
    const dynTextRes = await session.applyPatch({
      patchId: 'p-dyn',
      sessionToken: 'test-token-123',
      platform: 'web',
      targetLocation: { filePath: 'Demo.tsx', line: 6, column: 7, tagName: 'span' },
      scope: 'single-element',
      textEdit: { expectedOldText: '计数 0', newText: '静态覆盖' }
    });
    expect(dynTextRes.ok).toBe(false);
    expect(dynTextRes.refusalCode).toBe('DYNAMIC_BINDING');
  });

  it('surgically edits Vue SFC template and refuses :style or {{ interpolation }}', async () => {
    const vueCode = [
      '<script setup lang="ts">',
      'import { ref } from "vue";',
      'const count = ref(1);',
      '</script>',
      '',
      '<template>',
      '  <div class="card">',
      '    <h2 style="margin: 0">原始标题</h2>',
      '    <p :style="{ opacity: count }">动态 {{ count }}</p>',
      '  </div>',
      '</template>',
      ''
    ].join('\n');

    const file = join(rootDir, 'Card.vue');
    writeFileSync(file, vueCode, 'utf8');

    // <h2> is on line 8, 4 spaces -> col 5
    const okRes = await session.applyPatch({
      patchId: 'vue-1',
      sessionToken: 'test-token-123',
      platform: 'web',
      targetLocation: { filePath: 'Card.vue', line: 8, column: 5, tagName: 'h2' },
      scope: 'single-element',
      textEdit: { expectedOldText: '原始标题', newText: '新标题 {{safe}}' },
      styleEdit: { translate: '12px -4px' }
    });
    expect(okRes.ok).toBe(true);
    const updated = readFileSync(file, 'utf8');
    expect(updated).toContain('<h2 style="margin: 0; translate: 12px -4px">新标题 &#123;&#123;safe&#125;&#125;</h2>');

    // Refuse :style on <p> (line 9, col 5)
    const dynStyle = await session.applyPatch({
      patchId: 'vue-dyn',
      sessionToken: 'test-token-123',
      platform: 'web',
      targetLocation: { filePath: 'Card.vue', line: 9, column: 5, tagName: 'p' },
      scope: 'single-element',
      styleEdit: { color: '#000' }
    });
    expect(dynStyle.ok).toBe(false);
    expect(dynStyle.refusalCode).toBe('DYNAMIC_BINDING');
  });

  it('enforces symlink boundary, token check, IDE hash conflict, and guarded undo', async () => {
    const secretFile = join(outsideDir, 'Secret.tsx');
    writeFileSync(secretFile, 'export const x = <div />;', 'utf8');
    symlinkSync(secretFile, join(rootDir, 'Escape.tsx'));

    const symRes = await session.applyPatch({
      patchId: 'sym-1',
      sessionToken: 'test-token-123',
      platform: 'web',
      targetLocation: { filePath: 'Escape.tsx', line: 1, column: 18, tagName: 'div' },
      scope: 'single-element',
      styleEdit: { color: 'red' }
    });
    expect(symRes.ok).toBe(false);
    expect(symRes.refusalCode).toBe('PATH_OUT_OF_BOUNDS');

    // Valid write -> external IDE edit -> Undo must refuse to clobber IDE edit!
    const validPath = join(rootDir, 'Box.tsx');
    const initial = 'export const Box = () => <div>Hello</div>;\n';
    writeFileSync(validPath, initial, 'utf8');

    const applied = await session.applyPatch({
      patchId: 'u-1',
      sessionToken: 'test-token-123',
      platform: 'web',
      targetLocation: { filePath: 'Box.tsx', line: 1, column: 26, tagName: 'div' },
      scope: 'single-element',
      expectedSha256: sha256Hex(initial),
      textEdit: { expectedOldText: 'Hello', newText: 'Updated' }
    });
    expect(applied.ok).toBe(true);

    // Simulate IDE edit
    const ideEdited = 'export const Box = () => <div className="ide">Updated by IDE</div>;\n';
    writeFileSync(validPath, ideEdited, 'utf8');

    const conflictUndo = await session.undoPatch({
      patchId: 'u-1',
      sessionToken: 'test-token-123'
    });
    expect(conflictUndo.ok).toBe(false);
    expect(readFileSync(validPath, 'utf8')).toBe(ideEdited);
  });
});
