import { describe, expect, it } from 'vitest';
import { VCT_VERSION } from '@vct/core';

describe('VCT workspace smoke check', () => {
  it('resolves @vct/core workspace package', () => {
    expect(VCT_VERSION).toBe('0.1.0');
  });
});
