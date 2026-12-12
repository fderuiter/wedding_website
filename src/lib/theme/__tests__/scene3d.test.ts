import { ThemeTokensSchema } from '@/features/content';
import {
  DEFAULT_SCENE3D_CONFIG,
  SCENE3D_BOUNDS,
  normalizeScene3dConfig,
} from '@/lib/scene3d';
import {
  SCENE_3D_CONTROL_GROUPS,
  SCENE_3D_PRESETS,
  SCENE_3D_TOKEN_KEYS,
  applyScene3DPresetToConfig,
  clearScene3dAppearanceConfig,
  clearScene3dPresetsConfig,
  hasCustomScene3dAppearance,
  hasCustomScene3dPresets,
  is3DTokenKey,
  matchScene3DPreset,
  resolveActiveScene3D,
  resolveEffective3DTokens,
  stripPresetDefaultScenePresetsFromConfig,
  updateScene3dConfigFromTokenKey,
  validate3DTokenValue,
} from '../scene3d';
import {
  SCENE_3D_ANIMATION_METADATA,
  SCENE_3D_ASSET_METADATA,
} from '../scene3dPresets';
import { ASSET_CAPABILITY_REGISTRY } from '@/app/heart/registry/assetCapabilities';
import { THEME_PRESET_KEYS, getPresetTokens } from '../presets';

describe('scene3d token bounds, presets, and validation', () => {
  it('derives SCENE_3D_CONTROL_GROUPS slider bounds directly from canonical SCENE3D_BOUNDS', () => {
    const allSliders = SCENE_3D_CONTROL_GROUPS.flatMap((g) => g.sliders);
    const byKey = new Map(allSliders.map((s) => [s.tokenKey, s]));
    expect(byKey.get('--3d-metalness')).toMatchObject({
      min: SCENE3D_BOUNDS.material.metalness.min,
      max: SCENE3D_BOUNDS.material.metalness.max,
    });
    expect(byKey.get('--3d-extrusion-depth')).toMatchObject({
      min: SCENE3D_BOUNDS.extrusion.depth.min,
      max: SCENE3D_BOUNDS.extrusion.depth.max,
    });
    expect(byKey.get('--3d-light-directional-intensity')).toMatchObject({
      min: SCENE3D_BOUNDS.lighting.directionalIntensity.min,
      max: SCENE3D_BOUNDS.lighting.directionalIntensity.max,
    });
    expect(byKey.get('--3d-physics-idle-rotation-speed')).toMatchObject({
      min: SCENE3D_BOUNDS.physics.idleRotationSpeed.min,
      max: SCENE3D_BOUNDS.physics.idleRotationSpeed.max,
    });
  });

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

    // Canonical scene3dConfig takes precedence over legacy customTokens in resolveEffective3DTokens
    const canonicalEffective = resolveEffective3DTokens(
      'romantic',
      { [SCENE_3D_TOKEN_KEYS.asset]: 'interlocked-rings' },
      { schemaVersion: 1, asset: 'floral-crest', backdrop: 'midnight-petals' },
    );
    expect(canonicalEffective[SCENE_3D_TOKEN_KEYS.asset]).toBe('floral-crest');
    expect(canonicalEffective[SCENE_3D_TOKEN_KEYS.backdrop]).toBe('midnight-petals');
  });

  it('applies curated 3D preset onto canonical scene3dConfig sparsely and matches active preset', () => {
    const existingConfig = {
      ...DEFAULT_SCENE3D_CONFIG,
      asset: 'interlocked-rings' as const,
      backdrop: 'blush-velvet' as const,
    };
    const updated = applyScene3DPresetToConfig(existingConfig, 'soft-rose', 'classic');

    expect(updated.asset).toBe('interlocked-rings');
    expect(updated.backdrop).toBe('blush-velvet');
    expect(updated.material?.metalness).toBe(0.35);
    expect(updated.material?.roughness).toBe(0.45);
    // Preset default matching classic should be omitted
    expect(updated.extrusion?.bevelEnabled).toBeUndefined();

    const effective = resolveEffective3DTokens('classic', undefined, updated);
    expect(matchScene3DPreset(effective)).toBe('soft-rose');

    const clearedStyle = clearScene3dAppearanceConfig(updated);
    expect(clearedStyle).toEqual({
      schemaVersion: 1,
      asset: 'interlocked-rings',
      backdrop: 'blush-velvet',
    });
    expect(hasCustomScene3dAppearance(clearedStyle)).toBe(false);
    expect(hasCustomScene3dPresets(clearedStyle)).toBe(true);

    const clearedScenePresets = clearScene3dPresetsConfig(updated);
    expect(clearedScenePresets.asset).toBeUndefined();
    expect(clearedScenePresets.backdrop).toBeUndefined();
    expect(clearedScenePresets.material?.metalness).toBe(0.35);
    expect(hasCustomScene3dAppearance(clearedScenePresets)).toBe(true);
    expect(hasCustomScene3dPresets(clearedScenePresets)).toBe(false);

    // Updating a scene preset to match the active theme preset default omits it sparsely
    const updatedMotion = updateScene3dConfigFromTokenKey(
      clearedStyle,
      SCENE_3D_TOKEN_KEYS.animation,
      'gentle-float',
      'classic',
    );
    expect(updatedMotion.animation).toBe('gentle-float');
    const resetMotionToDefault = updateScene3dConfigFromTokenKey(
      updatedMotion,
      SCENE_3D_TOKEN_KEYS.animation,
      'classic-spin',
      'classic',
    );
    expect(resetMotionToDefault.animation).toBeUndefined();
    expect('animation' in resetMotionToDefault).toBe(false);
  });

  it('translates legacy scene3dConfig preset IDs into canonical IDs via normalizeScene3dConfig and resolveActiveScene3D', () => {
    expect(
      normalizeScene3dConfig({
        schemaVersion: 1,
        asset: 'rings',
        animation: 'pulse',
        lightingPreset: 'warm-sunset',
        environmentPreset: 'sunset-glow',
      }),
    ).toEqual({
      schemaVersion: 1,
      asset: 'interlocked-rings',
      animation: 'heartbeat-pulse',
      lightingPreset: 'golden-hour-garden',
      backdrop: 'blush-velvet',
    });

    expect(
      normalizeScene3dConfig({
        schemaVersion: 1,
        asset: 'monogram',
        animation: 'static',
        lightingPreset: 'soft-daylight',
        environmentPreset: 'none',
      }),
    ).toEqual({
      schemaVersion: 1,
      asset: 'monogram-medallion',
      animation: 'still-monument',
      lightingPreset: 'minimal-gallery',
    });

    expect(
      resolveActiveScene3D(
        { schemaVersion: 1, asset: 'floral-crest' },
        { [SCENE_3D_TOKEN_KEYS.asset]: 'interlocked-rings', [SCENE_3D_TOKEN_KEYS.backdrop]: 'midnight-petals' },
        'classic',
      ),
    ).toEqual({
      asset: 'floral-crest',
      animation: 'classic-spin',
      lighting: 'candlelight-studio',
      backdrop: 'midnight-petals',
    });
  });

  it('strips preset-default scene presets while preserving custom overrides and appearance fields', () => {
    const stripped = stripPresetDefaultScenePresetsFromConfig(
      {
        schemaVersion: 1,
        asset: 'extruded-heart',
        animation: 'classic-spin',
        lightingPreset: 'candlelight-studio',
        backdrop: 'blush-velvet',
        material: { metalness: 0.45 },
      },
      'classic',
    );

    expect(stripped).toEqual({
      schemaVersion: 1,
      backdrop: 'blush-velvet',
      material: { metalness: 0.45 },
    });

    // Switching Theme Preset later updates the three omitted presets automatically
    expect(resolveActiveScene3D(stripped, undefined, 'romantic')).toEqual({
      asset: 'floral-crest',
      animation: 'heartbeat-pulse',
      lighting: 'golden-hour-garden',
      backdrop: 'blush-velvet',
    });
  });

  it('exposes unified breakable and motion capability flags matching runtime registries', () => {
    expect(SCENE_3D_ASSET_METADATA['extruded-heart'].breakable).toBe(true);
    expect(SCENE_3D_ASSET_METADATA['interlocked-rings'].breakable).toBe(true);
    expect(SCENE_3D_ASSET_METADATA['champagne-flutes'].breakable).toBe(true);
    expect(SCENE_3D_ASSET_METADATA['floral-crest'].breakable).toBe(false);
    expect(SCENE_3D_ASSET_METADATA['monogram-medallion'].breakable).toBe(false);

    for (const assetId of Object.keys(SCENE_3D_ASSET_METADATA) as Array<keyof typeof SCENE_3D_ASSET_METADATA>) {
      expect(ASSET_CAPABILITY_REGISTRY[assetId].breakable).toBe(
        SCENE_3D_ASSET_METADATA[assetId].breakable,
      );
    }

    expect(SCENE_3D_ANIMATION_METADATA['classic-spin']).toMatchObject({
      supportsIdleSpin: true,
      supportsPulseSpeed: true,
    });
    expect(SCENE_3D_ANIMATION_METADATA['heartbeat-pulse']).toMatchObject({
      supportsIdleSpin: true,
      supportsPulseSpeed: true,
    });
    expect(SCENE_3D_ANIMATION_METADATA['gentle-float']).toMatchObject({
      supportsIdleSpin: true,
      supportsPulseSpeed: false,
    });
    expect(SCENE_3D_ANIMATION_METADATA['waltz-orbit']).toMatchObject({
      supportsIdleSpin: true,
      supportsPulseSpeed: false,
    });
    expect(SCENE_3D_ANIMATION_METADATA['still-monument']).toMatchObject({
      supportsIdleSpin: false,
      supportsPulseSpeed: false,
    });
  });
});
