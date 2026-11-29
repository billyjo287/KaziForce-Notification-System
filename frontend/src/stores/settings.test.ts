import { describe, expect, it } from 'vitest';
import { isSlowConnection } from './settings';

describe('low network', () => {
  it('counts data saver and 2G as slow, not 3G or 4G', () => {
    expect(isSlowConnection({ connection: { saveData: true, effectiveType: '4g' } })).toBe(true);
    expect(isSlowConnection({ connection: { effectiveType: '2g' } })).toBe(true);
    expect(isSlowConnection({ connection: { effectiveType: 'slow-2g' } })).toBe(true);
    expect(isSlowConnection({ connection: { effectiveType: '3g' } })).toBe(false);
    expect(isSlowConnection({ connection: { effectiveType: '4g' } })).toBe(false);
    // Browsers that do not say (Safari, Firefox): not slow.
    expect(isSlowConnection({})).toBe(false);
  });
});
