import { ThemeTokensSchema } from '@/features/content';
import {
  SCENE_3D_PRESETS,
  SCENE_3D_TOKEN_KEYS,
  applyScene3DPresetTokens,
  clearScene3DPresetTokens,
  clearScene3DStyleTokens,
  is3DAppearanceTokenKey,
  is3DScenePresetTokenKey,
  is3DTokenKey,
  mapLegacyScene3dConfigToScene3D,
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

  it('resolves all 27 bounded style tokens plus 4 --3d-scene-* preset tokens', () => {
    const classicEffective = resolveEffective3DTokens('classic', undefined);
    expect(Object.keys(classicEffective)).toHaveLength(31);
    expect(classicEffective[SCENE_3D_TOKEN_KEYS.asset]).toBe('extruded-heart');
    expect(classicEffective[SCENE_3D_TOKEN_KEYS.animation]).toBe('classic-spin');
    expect(classicEffective[SCENE_3D_TOKEN_KEYS.lighting]).toBe('candlelight-studio');
    expect(classicEffective[SCENE_3D_TOKEN_KEYS.backdrop]).toBe('starlight-noir');

    const romanticEffective = resolveEffective3DTokens('romantic', {
      [SCENE_3D_TOKEN_KEYS.asset]: 'interlocked-rings',
    });
    expect(romanticEffective[SCENE_3D_TOKEN_KEYS.asset]).toBe('interlocked-rings');
    expect(romanticEffective[SCENE_3D_TOKEN_KEYS.animation]).toBe('heartbeat-pulse');
    expect(romanticEffective[SCENE_3D_TOKEN_KEYS.backdrop]).toBe('blush-velvet');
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

    const withScenePresets = {
      ...updated,
      [SCENE_3D_TOKEN_KEYS.asset]: 'interlocked-rings',
      [SCENE_3D_TOKEN_KEYS.backdrop]: 'blush-velvet',
    };

    const clearedStyle = clearScene3DStyleTokens(withScenePresets);
    expect(clearedStyle['--btn-radius']).toBe('0.5rem');
    expect(clearedStyle[SCENE_3D_TOKEN_KEYS.asset]).toBe('interlocked-rings');
    expect(clearedStyle[SCENE_3D_TOKEN_KEYS.backdrop]).toBe('blush-velvet');
    expect(Object.keys(clearedStyle).some((k) => is3DAppearanceTokenKey(k))).toBe(false);

    const clearedScenePresets = clearScene3DPresetTokens(withScenePresets);
    expect(clearedScenePresets['--btn-radius']).toBe('0.5rem');
    expect(clearedScenePresets['--3d-metalness']).toBe('0.35');
    expect(Object.keys(clearedScenePresets).some((k) => is3DScenePresetTokenKey(k))).toBe(false);
  });

  it('translates legacy scene3dConfig preset IDs into canonical ThemeScene3D IDs', () => {
    expect(
      mapLegacyScene3dConfigToScene3D({
        schemaVersion: 1,
        asset: 'rings',
        animation: 'pulse',
        lightingPreset: 'warm-sunset',
        environmentPreset: 'sunset-glow',
      }),
    ).toEqual({
      asset: 'interlocked-rings',
      animation: 'heartbeat-pulse',
      lighting: 'golden-hour-garden',
      backdrop: 'blush-velvet',
    });

    expect(
      mapLegacyScene3dConfigToScene3D({
        schemaVersion: 1,
        asset: 'monogram',
        animation: 'static',
        lightingPreset: 'soft-daylight',
        environmentPreset: 'none',
      }),
    ).toEqual({
      asset: 'monogram-medallion',
      animation: 'still-monument',
      lighting: 'minimal-gallery',
    });

    expect(mapLegacyScene3dConfigToScene3D(undefined)).toEqual({});
  });
});
