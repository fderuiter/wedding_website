/** @jest-environment node */

import { safeComparePasscode } from '../guestPasscode';

describe('safeComparePasscode', () => {
  it('returns true for identical strings', () => {
    expect(safeComparePasscode('wedding2026', 'wedding2026')).toBe(true);
    expect(safeComparePasscode('', '')).toBe(true);
    expect(safeComparePasscode('café-💍-2026', 'café-💍-2026')).toBe(true);
  });

  it('returns false for unequal strings of the same length or different case', () => {
    expect(safeComparePasscode('wedding2026', 'wedding2027')).toBe(false);
    expect(safeComparePasscode('Wedding2026', 'wedding2026')).toBe(false);
  });

  it('returns false for strings with mismatched lengths', () => {
    expect(safeComparePasscode('short', 'much-longer-passcode')).toBe(false);
    expect(safeComparePasscode('wedding2026', 'wedding2026 ')).toBe(false);
    expect(safeComparePasscode('', 'non-empty')).toBe(false);
  });

  it('returns false for non-string inputs', () => {
    expect(safeComparePasscode(null as unknown as string, 'wedding2026')).toBe(false);
    expect(safeComparePasscode('wedding2026', undefined as unknown as string)).toBe(false);
    expect(safeComparePasscode(12345 as unknown as string, '12345')).toBe(false);
    expect(safeComparePasscode({} as unknown as string, {} as unknown as string)).toBe(false);
  });
});
