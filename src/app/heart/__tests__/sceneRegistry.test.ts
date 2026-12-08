import { THEME_PRESETS, THEME_PRESET_KEYS } from '@/lib/theme/presets';
import {
  DEFAULT_SCENE_3D,
  SCENE_3D_ANIMATION_IDS,
  SCENE_3D_ASSET_IDS,
  SCENE_3D_BACKDROP_IDS,
  SCENE_3D_LIGHTING_IDS,
  SCENE_3D_TOKEN_KEYS,
  resolveScene3DConfig,
} from '@/lib/theme/scene3d';
import { ThemeTokensSchema } from '@/features/content';
import {
  ANIMATION_REGISTRY,
  ASSET_METADATA_LIST,
  ASSET_METADATA_REGISTRY,
  BACKDROP_REGISTRY,
  LIGHTING_REGISTRY,
  MAX_PARTICLE_COUNT,
  type AssetPresetMetadata,
} from '../registry';
import {
  ASSET_REGISTRY,
  MAX_ASSET_TRIANGLES,
  countAssetTriangles,
} from '../registry/assets';

describe('Curated 3D Scene Registries & Token Guardrails', () => {
  describe('Procedural Asset Registry', () => {
    it('keeps ASSET_METADATA_REGISTRY keys and metadata in parity with ASSET_REGISTRY', () => {
      const metadataKeys = Object.keys(ASSET_METADATA_REGISTRY).sort();
      const builderKeys = Object.keys(ASSET_REGISTRY).sort();
      expect(metadataKeys).toEqual(builderKeys);
      expect(ASSET_METADATA_LIST).toEqual(Object.values(ASSET_METADATA_REGISTRY));

      for (const assetId of SCENE_3D_ASSET_IDS) {
        const meta: AssetPresetMetadata = ASSET_METADATA_REGISTRY[assetId];
        const builder = ASSET_REGISTRY[assetId];
        expect(meta).toBeDefined();
        expect(builder).toMatchObject(meta);
      }
    });

    it('builds all 5 curated assets within the strict 6,000-triangle budget', () => {
      for (const assetId of SCENE_3D_ASSET_IDS) {
        const preset = ASSET_REGISTRY[assetId];
        expect(preset).toBeDefined();
        const built = preset.build();
        try {
          const triangles = countAssetTriangles(built);
          expect(triangles).toBeGreaterThan(0);
          expect(triangles).toBeLessThanOrEqual(MAX_ASSET_TRIANGLES);
          expect(built.parts.length).toBeGreaterThan(0);
          expect(built.labels).toHaveLength(2);
        } finally {
          built.disposables.forEach((g) => g.dispose());
        }
      }
    });
  });

  describe('Animation Preset Registry', () => {
    it('defines all 5 motion presets with still-monument remaining stationary', () => {
      const ctx = {
        elapsedTime: 1.25,
        pulseSpeed: 1.5,
        pulseScaleMultiplier: 0.05,
        idleRotationSpeed: 0.002,
      };

      for (const animId of SCENE_3D_ANIMATION_IDS) {
        const preset = ANIMATION_REGISTRY[animId];
        expect(preset).toBeDefined();
        const out = preset.computeFrame(ctx);
        expect(Number.isFinite(out.scale)).toBe(true);
        expect(Number.isFinite(out.offsetY)).toBe(true);
      }

      const still = ANIMATION_REGISTRY['still-monument'].computeFrame(ctx);
      expect(still).toEqual({
        deltaEulerX: 0,
        deltaEulerY: 0,
        deltaEulerZ: 0,
        offsetY: 0,
        scale: 1,
      });

      const classic = ANIMATION_REGISTRY['classic-spin'].computeFrame(ctx);
      expect(classic.deltaEulerY).toBe(0.002);
      expect(classic.offsetY).toBe(0);

      const floatOut = ANIMATION_REGISTRY['gentle-float'].computeFrame(ctx);
      expect(floatOut.offsetY).not.toBe(0);
    });
  });

  describe('Lighting Rig & Backdrop Registries', () => {
    it('defines 4 procedural lighting rigs with Lightformer panels', () => {
      for (const lightingId of SCENE_3D_LIGHTING_IDS) {
        const rig = LIGHTING_REGISTRY[lightingId];
        expect(rig).toBeDefined();
        expect(rig.lightformers.length).toBeGreaterThan(0);
        expect(rig.swatchColors).toHaveLength(3);
      }
    });

    it('defines 4 backdrops capped at 250 particles', () => {
      for (const backdropId of SCENE_3D_BACKDROP_IDS) {
        const backdrop = BACKDROP_REGISTRY[backdropId];
        expect(backdrop).toBeDefined();
        expect(backdrop.particleCount).toBeLessThanOrEqual(MAX_PARTICLE_COUNT);
        expect(backdrop.particleCount).toBeGreaterThanOrEqual(0);
        expect(backdrop.backgroundStyle).toContain('gradient');
      }
    });
  });

  describe('Theme Preset Defaults & Zod Guardrails', () => {
    it('assigns distinct, valid 3D scene defaults across all 5 wedding theme presets', () => {
      const seenCombinations = new Set<string>();

      for (const presetKey of THEME_PRESET_KEYS) {
        const tokens = THEME_PRESETS[presetKey];
        const resolved = resolveScene3DConfig(tokens, DEFAULT_SCENE_3D);

        expect(SCENE_3D_ASSET_IDS).toContain(resolved.asset);
        expect(SCENE_3D_ANIMATION_IDS).toContain(resolved.animation);
        expect(SCENE_3D_LIGHTING_IDS).toContain(resolved.lighting);
        expect(SCENE_3D_BACKDROP_IDS).toContain(resolved.backdrop);

        const signature = `${resolved.asset}|${resolved.animation}|${resolved.lighting}|${resolved.backdrop}`;
        seenCombinations.add(signature);
      }

      expect(seenCombinations.size).toBe(THEME_PRESET_KEYS.length);
    });

    it('validates --3d-scene-* tokens against closed Zod enums and rejects tampered values', () => {
      const validResult = ThemeTokensSchema.safeParse({
        [SCENE_3D_TOKEN_KEYS.asset]: 'interlocked-rings',
        [SCENE_3D_TOKEN_KEYS.animation]: 'gentle-float',
        [SCENE_3D_TOKEN_KEYS.lighting]: 'moonlit-ballroom',
        [SCENE_3D_TOKEN_KEYS.backdrop]: 'midnight-petals',
      });
      expect(validResult.success).toBe(true);

      const tamperedValues = [
        { [SCENE_3D_TOKEN_KEYS.asset]: 'https://evil.example/mesh.glb' },
        { [SCENE_3D_TOKEN_KEYS.animation]: 'custom-glsl-shader' },
        { [SCENE_3D_TOKEN_KEYS.lighting]: 'external-hdri' },
        { [SCENE_3D_TOKEN_KEYS.backdrop]: 'unknown-backdrop' },
      ];

      for (const invalidTokens of tamperedValues) {
        const parsed = ThemeTokensSchema.safeParse(invalidTokens);
        expect(parsed.success).toBe(false);
      }
    });

    it('safely falls back to active preset defaults when tokens are tampered or missing', () => {
      const romanticDefaults = resolveScene3DConfig(THEME_PRESETS.romantic, DEFAULT_SCENE_3D);
      const resolved = resolveScene3DConfig(
        {
          [SCENE_3D_TOKEN_KEYS.asset]: 'raw-mesh.glb',
          [SCENE_3D_TOKEN_KEYS.animation]: 'evil-script',
          [SCENE_3D_TOKEN_KEYS.lighting]: 'moonlit-ballroom',
          [SCENE_3D_TOKEN_KEYS.backdrop]: 12345,
        },
        romanticDefaults,
      );

      expect(resolved).toEqual({
        asset: 'floral-crest',
        animation: 'heartbeat-pulse',
        lighting: 'moonlit-ballroom',
        backdrop: 'blush-velvet',
      });
    });
  });
});
