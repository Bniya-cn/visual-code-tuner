import { describe, expect, it } from 'vitest';
import {
  formatSourceAttr,
  parseSourceAttr,
  formatLogicalUnit,
  resolveModificationScopes,
  tryMatchTailwindClassReplacement,
  verifyAppliedTruth
} from './index.js';

describe('@vct/core', () => {
  it('parses and formats source location attributes accurately', () => {
    const loc = {
      filePath: 'src/pages/HomePage.tsx',
      line: 28,
      column: 11,
      tagName: 'button'
    };
    const encoded = formatSourceAttr(loc);
    expect(encoded).toBe('src/pages/HomePage.tsx:28:11:button');
    expect(parseSourceAttr(encoded)).toEqual(loc);
    expect(parseSourceAttr('invalid')).toBeNull();
  });

  it('converts physical pixels across web and mobile/desktop logical units', () => {
    expect(formatLogicalUnit(60, 'pt', { scaleFactor: 3 })).toBe('20pt');
    expect(formatLogicalUnit(48, 'dp', { scaleFactor: 2 })).toBe('24dp');
    expect(formatLogicalUnit(187.5, 'rpx', { viewportWidth: 375 })).toBe('375rpx');
  });

  it('disables call-site scope when shared inside a v-for/map loop or non-passthrough component', () => {
    const loopRes = resolveModificationScopes({
      leafSource: { filePath: 'src/Card.tsx', line: 10, column: 5, tagName: 'div' },
      callSiteSource: { filePath: 'src/Home.tsx', line: 42, column: 9, tagName: 'Card' },
      reuseStats: {
        isReusableComponent: true,
        sameDefinitionCountOnPage: 3,
        sameCallSiteCountOnPage: 3,
        instanceIndex: 1,
        supportsCallSitePassthrough: true
      }
    });
    expect(loopRes.options.find((o) => o.scope === 'call-site')?.enabled).toBe(false);
    expect(loopRes.defaultScope).toBe('component-global');

    const passthroughRes = resolveModificationScopes({
      leafSource: { filePath: 'src/Card.tsx', line: 10, column: 5, tagName: 'div' },
      callSiteSource: { filePath: 'src/Home.tsx', line: 30, column: 9, tagName: 'Card' },
      reuseStats: {
        isReusableComponent: true,
        sameDefinitionCountOnPage: 2,
        sameCallSiteCountOnPage: 1,
        instanceIndex: 0,
        supportsCallSitePassthrough: true
      }
    });
    expect(passthroughRes.defaultScope).toBe('call-site');
    expect(passthroughRes.options.find((o) => o.scope === 'call-site')?.enabled).toBe(true);
  });

  it('replaces conflicting Tailwind utility tokens cleanly', () => {
    expect(
      tryMatchTailwindClassReplacement('p-4 rounded-lg text-sm', 'borderRadius', '16px')
    ).toEqual({ oldToken: 'rounded-lg', newToken: 'rounded-2xl' });
  });

  it('detects !important override mismatch and sibling collateral changes in post-apply verification', () => {
    const overridden = verifyAppliedTruth({
      targetFound: true,
      expectedStyles: { color: '#2563eb' },
      actualStyles: { color: 'rgb(220, 38, 38)' },
      checkSiblingIsolation: true
    });
    expect(overridden.status).toBe('style-overridden');
    expect(overridden.mismatchedKeys).toEqual(['color']);

    const verified = verifyAppliedTruth({
      targetFound: true,
      expectedStyles: { color: '#2563eb', translate: '20px 10px' },
      actualStyles: { color: 'rgb(37, 99, 235)', translate: '20px 10px' },
      checkSiblingIsolation: true,
      baselineSiblings: [{ rect: { width: 300, height: 120 }, styles: { color: 'rgb(15, 23, 42)' } }],
      currentSiblings: [{ rect: { width: 300, height: 120 }, styles: { color: 'rgb(15, 23, 42)' } }]
    });
    expect(verified.status).toBe('verified');
  });
});
