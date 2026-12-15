import type * as THREE from 'three';
import { THEME_PRESETS, THEME_PRESET_KEYS } from '@/lib/theme/presets';
import {
  DEFAULT_SCENE_3D,
  SCENE_3D_TOKEN_KEYS,
  resolveScene3DConfig,
} from '@/lib/theme/scene3d';
import {
  SCENE_3D_ANIMATION_METADATA,
  SCENE_3D_ASSET_METADATA,
  SCENE_3D_ASSET_METADATA_LIST,
  SCENE_3D_BACKDROP_METADATA,
  SCENE_3D_LIGHTING_METADATA,
} from '@/lib/theme/scene3dPresets';
import { ThemeTokensSchema } from '@/features/content';
import {
  ANIMATION_REGISTRY,
  BACKDROP_REGISTRY,
  LIGHTING_REGISTRY,
  MAX_PARTICLE_COUNT,
} from '../registry';
import {
  ASSET_METADATA_REGISTRY,
  type AssetPresetMetadata,
} from '../registry/assetMetadata';
import {
  ASSET_REGISTRY,
  type BuiltAssetResult,
} from '../registry/assets';

const MAX_ASSET_TRIANGLES = 6000;

function countGeometryVertices(geometry: THREE.BufferGeometry): number {
  const pos = geometry.getAttribute('position');
  return pos ? pos.count : 0;
}

function countAssetVertices(result: BuiltAssetResult): number {
  return result.parts.reduce((total, part) => total + countGeometryVertices(part.geometry), 0);
}

function measureAssetDepthZ(result: BuiltAssetResult): number {
  return result.parts.reduce((maxDepth, part) => {
    part.geometry.computeBoundingBox();
    const box = part.geometry.boundingBox;
    if (!box) return maxDepth;
    return Math.max(maxDepth, box.max.z - box.min.z);
  }, 0);
}

function countGeometryTriangles(geometry: THREE.BufferGeometry): number {
  const index = geometry.getIndex();
  if (index) {
    return Math.floor(index.count / 3);
  }
  const pos = geometry.getAttribute('position');
  if (!pos) return 0;
  return Math.floor(pos.count / 3);
}

function countAssetTriangles(result: BuiltAssetResult): number {
  return result.parts.reduce((total, part) => total + countGeometryTriangles(part.geometry), 0);
}

describe('Curated 3D Scene Registries & Token Guardrails', () => {
  describe('Procedural Asset Registry', () => {
    it('keeps ASSET_METADATA_REGISTRY keys and metadata in parity with ASSET_REGISTRY', () => {
      const metadataKeys = Object.keys(ASSET_METADATA_REGISTRY).sort();
      const builderKeys = Object.keys(ASSET_REGISTRY).sort();
      expect(metadataKeys).toEqual(builderKeys);
      expect(SCENE_3D_ASSET_METADATA_LIST).toEqual(Object.values(SCENE_3D_ASSET_METADATA));
      expect(Object.keys(SCENE_3D_ANIMATION_METADATA).sort()).toEqual(
        Object.keys(ANIMATION_REGISTRY).sort(),
      );
      expect(Object.keys(SCENE_3D_LIGHTING_METADATA).sort()).toEqual(
        Object.keys(LIGHTING_REGISTRY).sort(),
      );
      expect(Object.keys(SCENE_3D_BACKDROP_METADATA).sort()).toEqual(
        Object.keys(BACKDROP_REGISTRY).sort(),
      );

      for (const assetId of Object.keys(ASSET_METADATA_REGISTRY) as Array<
        keyof typeof ASSET_METADATA_REGISTRY
      >) {
        const meta: AssetPresetMetadata = ASSET_METADATA_REGISTRY[assetId];
        const builder = ASSET_REGISTRY[assetId];
        expect(meta).toBeDefined();
        expect(meta).toMatchObject(SCENE_3D_ASSET_METADATA[assetId]);
        expect(builder).toMatchObject(meta);
      }
    });

    it('declares extrusion depth and bevel capabilities matching each asset geometry type', () => {
      expect(ASSET_METADATA_REGISTRY['extruded-heart']).toMatchObject({
        supportsExtrusionDepth: true,
        supportsBevel: true,
      });
      expect(ASSET_METADATA_REGISTRY['floral-crest']).toMatchObject({
        supportsExtrusionDepth: true,
        supportsBevel: true,
      });
      expect(ASSET_METADATA_REGISTRY['monogram-medallion']).toMatchObject({
        supportsExtrusionDepth: true,
        supportsBevel: true,
      });
      expect(ASSET_METADATA_REGISTRY['interlocked-rings']).toMatchObject({
        supportsExtrusionDepth: false,
        supportsBevel: false,
      });
      expect(ASSET_METADATA_REGISTRY['champagne-flutes']).toMatchObject({
        supportsExtrusionDepth: false,
        supportsBevel: false,
      });
    });

    it('builds all 5 curated assets within the strict 6,000-triangle budget', () => {
      const assets = Object.values(ASSET_REGISTRY);
      expect(assets).toHaveLength(5);

      for (const preset of assets) {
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

    it('outputs strictly fewer vertices on medium and low tiers than on high tier for all 5 builders', () => {
      for (const preset of Object.values(ASSET_REGISTRY)) {
        const high = preset.build({ performanceTier: 'high' });
        const medium = preset.build({ performanceTier: 'medium' });
        const low = preset.build({ performanceTier: 'low' });

        try {
          const highVertices = countAssetVertices(high);
          const mediumVertices = countAssetVertices(medium);
          const lowVertices = countAssetVertices(low);

          expect(mediumVertices).toBeGreaterThan(0);
          expect(lowVertices).toBeGreaterThan(0);
          expect(mediumVertices).toBeLessThan(highVertices);
          expect(lowVertices).toBeLessThan(mediumVertices);
          expect(lowVertices).toBeLessThan(highVertices);

          expect(countAssetTriangles(high)).toBeLessThanOrEqual(MAX_ASSET_TRIANGLES);
          expect(countAssetTriangles(medium)).toBeLessThanOrEqual(MAX_ASSET_TRIANGLES);
          expect(countAssetTriangles(low)).toBeLessThanOrEqual(MAX_ASSET_TRIANGLES);
        } finally {
          high.disposables.forEach((g) => g.dispose());
          medium.disposables.forEach((g) => g.dispose());
          low.disposables.forEach((g) => g.dispose());
        }
      }
    });

    it('changes geometry output when depth or bevelEnabled changes on extruded assets', () => {
      const extrudedAssetIds = ['extruded-heart', 'floral-crest', 'monogram-medallion'] as const;

      for (const assetId of extrudedAssetIds) {
        const preset = ASSET_REGISTRY[assetId];
        const shallow = preset.build({ depth: 0.6, bevelEnabled: true, performanceTier: 'high' });
        const deep = preset.build({ depth: 2.2, bevelEnabled: true, performanceTier: 'high' });
        const flat = preset.build({ depth: 1.3, bevelEnabled: false, performanceTier: 'high' });
        const beveled = preset.build({ depth: 1.3, bevelEnabled: true, performanceTier: 'high' });

        try {
          expect(measureAssetDepthZ(deep)).toBeGreaterThan(measureAssetDepthZ(shallow));
          expect(countAssetVertices(flat)).not.toBe(countAssetVertices(beveled));
          expect(countAssetVertices(flat)).toBeLessThan(countAssetVertices(beveled));
        } finally {
          shallow.disposables.forEach((g) => g.dispose());
          deep.disposables.forEach((g) => g.dispose());
          flat.disposables.forEach((g) => g.dispose());
          beveled.disposables.forEach((g) => g.dispose());
        }
      }
    });

    it('splits extruded-heart into capped left (x <= 0) and right (x >= 0) halves within the 6,000-triangle budget', () => {
      const configurations = [
        { performanceTier: 'high' as const, bevelEnabled: true },
        { performanceTier: 'medium' as const, bevelEnabled: true },
        { performanceTier: 'low' as const, bevelEnabled: true },
        { performanceTier: 'high' as const, bevelEnabled: false },
      ];

      for (const options of configurations) {
        const built = ASSET_REGISTRY['extruded-heart'].build(options);
        try {
          expect(built.parts).toHaveLength(2);
          expect(built.disposables).toHaveLength(2);

          const leftPart = built.parts.find((part) => part.id === 'left');
          const rightPart = built.parts.find((part) => part.id === 'right');
          expect(leftPart).toBeDefined();
          expect(rightPart).toBeDefined();
          expect(leftPart!.materialSlot).toBe('primary');
          expect(rightPart!.materialSlot).toBe('secondary');
          expect(leftPart!.geometry).not.toBe(rightPart!.geometry);
          expect(built.disposables).toEqual([leftPart!.geometry, rightPart!.geometry]);

          const leftPos = leftPart!.geometry.getAttribute('position');
          const leftNorm = leftPart!.geometry.getAttribute('normal');
          const leftUv = leftPart!.geometry.getAttribute('uv');
          const rightPos = rightPart!.geometry.getAttribute('position');
          const rightNorm = rightPart!.geometry.getAttribute('normal');
          const rightUv = rightPart!.geometry.getAttribute('uv');

          expect(leftPos.count).toBeGreaterThan(0);
          expect(rightPos.count).toBeGreaterThan(0);
          expect(leftNorm.count).toBe(leftPos.count);
          expect(leftUv.count).toBe(leftPos.count);
          expect(rightNorm.count).toBe(rightPos.count);
          expect(rightUv.count).toBe(rightPos.count);

          let leftCapVertices = 0;
          for (let i = 0; i < leftPos.count; i++) {
            const x = leftPos.getX(i);
            expect(x).toBeLessThanOrEqual(0);
            if (x === 0 && leftNorm.getX(i) === 1 && leftNorm.getY(i) === 0 && leftNorm.getZ(i) === 0) {
              leftCapVertices += 1;
            }
          }

          let rightCapVertices = 0;
          for (let i = 0; i < rightPos.count; i++) {
            const x = rightPos.getX(i);
            expect(x).toBeGreaterThanOrEqual(0);
            if (x === 0 && rightNorm.getX(i) === -1 && rightNorm.getY(i) === 0 && rightNorm.getZ(i) === 0) {
              rightCapVertices += 1;
            }
          }

          expect(leftCapVertices).toBeGreaterThanOrEqual(9);
          expect(rightCapVertices).toBeGreaterThanOrEqual(9);

          leftPart!.geometry.computeBoundingBox();
          rightPart!.geometry.computeBoundingBox();
          expect(leftPart!.geometry.boundingBox!.min.x).toBeLessThan(0);
          expect(leftPart!.geometry.boundingBox!.max.x).toBe(0);
          expect(rightPart!.geometry.boundingBox!.min.x).toBe(0);
          expect(rightPart!.geometry.boundingBox!.max.x).toBeGreaterThan(0);

          const totalTriangles = countAssetTriangles(built);
          expect(totalTriangles).toBeGreaterThan(0);
          expect(totalTriangles).toBeLessThanOrEqual(MAX_ASSET_TRIANGLES);
        } finally {
          built.disposables.forEach((g) => g.dispose());
        }
      }
    });

    it('positions labels in front of the frontmost extruded mesh surface across depth and bevel configurations', () => {
      const extrudedAssetIds = ['extruded-heart', 'floral-crest', 'monogram-medallion'] as const;
      const configurations = [
        { name: 'default', options: undefined },
        { name: 'max depth', options: { depth: 2.5 } },
        { name: 'max bevel', options: { bevelThickness: 0.6 } },
        { name: 'max depth and max bevel', options: { depth: 2.5, bevelThickness: 0.6 } },
        { name: 'bevel disabled', options: { bevelEnabled: false } },
        {
          name: 'max depth with bevel disabled',
          options: { depth: 2.5, bevelEnabled: false, bevelThickness: 0.6 },
        },
      ] as const;

      const measureFrontSurfaceZ = (result: BuiltAssetResult): number =>
        result.parts.reduce((maxFrontZ, part) => {
          part.geometry.computeBoundingBox();
          const box = part.geometry.boundingBox;
          if (!box) return maxFrontZ;
          const offsetZ = part.position?.[2] ?? 0;
          return Math.max(maxFrontZ, box.max.z + offsetZ);
        }, -Infinity);

      for (const assetId of extrudedAssetIds) {
        const preset = ASSET_REGISTRY[assetId];

        for (const { options } of configurations) {
          const built = preset.build(options);
          try {
            const frontSurfaceZ = measureFrontSurfaceZ(built);
            for (const label of built.labels) {
              expect(label.position[2]).toBeGreaterThan(frontSurfaceZ);
            }
          } finally {
            built.disposables.forEach((g) => g.dispose());
          }
        }

        const flat = preset.build({ depth: 1.3, bevelEnabled: false, bevelThickness: 0.6 });
        const beveled = preset.build({ depth: 1.3, bevelEnabled: true, bevelThickness: 0.6 });
        try {
          expect(flat.labels[0].position[2]).toBeLessThan(beveled.labels[0].position[2]);
          expect(flat.labels[1].position[2]).toBeLessThan(beveled.labels[1].position[2]);
        } finally {
          flat.disposables.forEach((g) => g.dispose());
          beveled.disposables.forEach((g) => g.dispose());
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

      const animations = Object.values(ANIMATION_REGISTRY);
      expect(animations).toHaveLength(5);

      for (const preset of animations) {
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
      const lightingRigs = Object.values(LIGHTING_REGISTRY);
      expect(lightingRigs).toHaveLength(4);

      for (const rig of lightingRigs) {
        expect(rig).toBeDefined();
        expect(rig.lightformers.length).toBeGreaterThan(0);
        expect(rig.swatchColors).toHaveLength(3);
      }
    });

    it('defines 4 backdrops capped at 250 particles', () => {
      const backdrops = Object.values(BACKDROP_REGISTRY);
      expect(backdrops).toHaveLength(4);

      for (const backdrop of backdrops) {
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

        expect(Object.keys(ASSET_REGISTRY)).toContain(resolved.asset);
        expect(Object.keys(ANIMATION_REGISTRY)).toContain(resolved.animation);
        expect(Object.keys(LIGHTING_REGISTRY)).toContain(resolved.lighting);
        expect(Object.keys(BACKDROP_REGISTRY)).toContain(resolved.backdrop);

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
