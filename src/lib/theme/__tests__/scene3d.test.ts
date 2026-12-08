import { ThemeTokensSchema } from '@/features/content';
import {
  SCENE_3D_PRESETS,
  applyScene3DPresetTokens,
  clearScene3DTokens,
  is3DTokenKey,
  matchScene3DPreset,
  resolveEffective3DTokens,
  validate3DTokenValue,
} from '../scene3d';
import { THEME_PRESET_KEYS, getPresetTokens } from '../presets';

describe('scene3d token bounds, presets, and validation', () => {
  it('validates all 5 built-in theme presets stay within strict 3D token bounds', () => {
    for (const presetKey of THEME_PRESET_KEYS) {
      const tokens = getPresetTokens(presetKey, 'light') as unknown as Record<string, string>;
      for (const [key, val] of Object.entries(tokens)) {
        if (is3DTokenKey(key)) {
          expect(validate3DTokenValue(key, val)).toBeNull();
        }
      }
    }
  });

  it('validates all curated 3D look presets stay within strict 3D token bounds', () => {
    for (const preset of SCENE_3D_PRESETS) {
      for (const [key, val] of Object.entries(preset.tokens)) {
        expect(validate3DTokenValue(key, val)).toBeNull();
      }
    }
  });

  it('rejects out-of-bounds, non-numeric, invalid boolean, and unknown --3d-* tokens in Zod', () => {
    expect(validate3DTokenValue('--3d-metalness', '1.5')).toMatch(/out of bounds/i);
    expect(validate3DTokenValue('--3d-metalness', '-0.1')).toMatch(/out of bounds/i);
    expect(validate3DTokenValue('--3d-extrusion-depth', '4.0')).toMatch(/out of bounds/i);
    expect(validate3DTokenValue('--3d-extrusion-bevel-segments', '3.5')).toMatch(/whole number/i);
    expect(validate3DTokenValue('--3d-extrusion-bevel-enabled', 'maybe')).toMatch(/true.*false/i);
    expect(validate3DTokenValue('--3d-unknown-token', '1')).toMatch(/Unsupported 3D theme token/i);

    const badParse = ThemeTokensSchema.safeParse({
      '--3d-metalness': '2.5',
      '--3d-light-directional-intensity': '99',
    });
    expect(badParse.success).toBe(false);

    const goodParse = ThemeTokensSchema.safeParse({
      '--3d-metalness': '0.85',
      '--3d-roughness': '0.2',
      '--3d-extrusion-bevel-enabled': 'false',
      '--btn-radius': '0.5rem',
    });
    expect(goodParse.success).toBe(true);
  });

  it('resolves all 27 bounded --3d-* tokens for the classic preset', () => {
    expect(Object.keys(resolveEffective3DTokens('classic', undefined))).toHaveLength(27);
  });

  it('applies curated 3D preset tokens sparsely and matches active preset', () => {
    const existing = { '--btn-radius': '0.5rem', '--print-bg': '#ffffff' };
    const updated = applyScene3DPresetTokens(existing, 'soft-rose', 'classic');

    expect(updated['--btn-radius']).toBe('0.5rem');
    expect(updated['--3d-metalness']).toBe('0.35');
    expect(updated['--3d-roughness']).toBe('0.45');
    // Preset default matching classic should be stripped
    expect(updated['--3d-extrusion-bevel-enabled']).toBeUndefined();

    const effective = resolveEffective3DTokens('classic', updated);
    expect(matchScene3DPreset(effective)).toBe('soft-rose');

    const cleared = clearScene3DTokens(updated);
    expect(cleared['--btn-radius']).toBe('0.5rem');
    expect(Object.keys(cleared).some((k) => is3DTokenKey(k))).toBe(false);
  });
});
