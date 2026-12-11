import {
  DEFAULT_SCENE3D_CONFIG,
  SCENE3D_BOUNDS,
  Scene3dConfigSchema,
  extractScene3dConfigFromTokens,
  mergeScene3dConfigs,
  normalizeScene3dConfig,
  parseScene3dConfigWithLegacyMigration,
  stripAll3DThemeTokens,
} from '@/lib/scene3d';
import { clampScene3dNumber } from '@/lib/scene3dRuntime';

describe('Scene3dConfigSchema', () => {
  it('accepts an empty object and defaults schemaVersion to 1 for legacy rows', () => {
    const parsed = Scene3dConfigSchema.parse({});
    expect(parsed).toEqual({ schemaVersion: 1 });
  });

  it('accepts valid curated enums and bounded material, extrusion, lighting, and physics fields', () => {
    const valid = {
      schemaVersion: 1 as const,
      asset: 'extruded-heart' as const,
      animation: 'gentle-float' as const,
      lightingPreset: 'golden-hour-garden' as const,
      backdrop: 'blush-velvet' as const,
      material: {
        metalness: 0.85,
        roughness: 0.2,
        envMapIntensity: 1.5,
      },
      extrusion: {
        depth: 1.4,
        bevelEnabled: true,
        bevelThickness: 0.25,
        bevelSize: 0.18,
        bevelSegments: 6,
      },
      lighting: {
        ambientIntensity: 0.9,
        directionalIntensity: 1.8,
      },
      physics: {
        accessibilityImpulse: 22,
        dragVelocityMultiplier: 20,
        bumpImpulseY: 12,
        bumpImpulseRandomMultiplier: 10,
        breakForceThreshold: 220,
        explosionImpulseLeft: { x: 20, y: 15, z: 5 },
        explosionImpulseRight: { x: -20, y: 15, z: -5 },
        explosionTorqueStrength: 40,
        returnForceMultiplier: 15,
        pulseSpeedDragging: 5,
        pulseSpeedIdle: 1,
        pulseScaleMultiplier: 0.05,
        idleRotationSpeed: 0.002,
      },
    };

    expect(Scene3dConfigSchema.parse(valid)).toEqual(valid);
  });

  it('rejects unsupported schemaVersion values', () => {
    for (const badVersion of [0, 2, '1', null]) {
      expect(
        Scene3dConfigSchema.safeParse({ schemaVersion: badVersion }).success,
      ).toBe(false);
    }
  });

  it('rejects NaN, Infinity, and -Infinity in numeric fields', () => {
    for (const badNum of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(
        Scene3dConfigSchema.safeParse({
          schemaVersion: 1,
          material: { metalness: badNum },
        }).success,
      ).toBe(false);
      expect(
        Scene3dConfigSchema.safeParse({
          schemaVersion: 1,
          extrusion: { depth: badNum },
        }).success,
      ).toBe(false);
      expect(
        Scene3dConfigSchema.safeParse({
          schemaVersion: 1,
          lighting: { directionalIntensity: badNum },
        }).success,
      ).toBe(false);
      expect(
        Scene3dConfigSchema.safeParse({
          schemaVersion: 1,
          physics: { breakForceThreshold: badNum },
        }).success,
      ).toBe(false);
    }
  });

  it('rejects out-of-range performance budget values and fractional bevelSegments', () => {
    const outOfRangePayloads = [
      { extrusion: { bevelSegments: 9 } },
      { extrusion: { bevelSegments: 0 } },
      { extrusion: { bevelSegments: -1 } },
      { extrusion: { bevelSegments: 3.5 } },
      { extrusion: { depth: 0 } },
      { extrusion: { depth: 10 } },
      { extrusion: { bevelThickness: 1.5 } },
      { extrusion: { bevelSize: -0.1 } },
      { material: { metalness: 1.1 } },
      { material: { metalness: -0.01 } },
      { material: { roughness: 1.5 } },
      { material: { envMapIntensity: 4 } },
      { lighting: { ambientIntensity: 3.5 } },
      { lighting: { directionalIntensity: 4 } },
      { lighting: { directionalIntensity: -1 } },
      { physics: { breakForceThreshold: 5000 } },
      { physics: { explosionImpulseLeft: { x: 100 } } },
      { physics: { idleRotationSpeed: 1 } },
    ];

    for (const payload of outOfRangePayloads) {
      expect(Scene3dConfigSchema.safeParse(payload).success).toBe(false);
    }
  });

  it('rejects unknown keys, raw mesh URLs, custom GLSL shaders, and arbitrary scene graphs', () => {
    const unsafePayloads = [
      { schemaVersion: 1, meshUrl: 'https://cdn.example.com/custom.glb' },
      { schemaVersion: 1, asset: 'https://cdn.example.com/custom.glb' },
      { schemaVersion: 1, glbData: 'data:model/gltf-binary;base64,AAAA' },
      { schemaVersion: 1, vertexShader: 'void main() { gl_Position = vec4(0.0); }' },
      { schemaVersion: 1, fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }' },
      { schemaVersion: 1, nodes: [{ type: 'Mesh', geometry: 'BoxGeometry' }] },
      { schemaVersion: 1, sceneGraph: [{ id: 'root', children: [] }] },
      { schemaVersion: 1, material: { metalness: 0.5, customShader: 'glsl' } },
      { schemaVersion: 1, extrusion: { depth: 1.2, curveSegments: 999 } },
      { schemaVersion: 1, lighting: { ambientIntensity: 1, shadowMapSize: 8192 } },
      { schemaVersion: 1, physics: { explosionImpulseLeft: { x: 10, w: 5 } } },
    ];

    for (const payload of unsafePayloads) {
      expect(Scene3dConfigSchema.safeParse(payload).success).toBe(false);
    }
  });

  describe('clampScene3dNumber, normalizeScene3dConfig, and legacy adapters', () => {
    it('clamps out-of-range, non-finite, and fractional integer values safely', () => {
      expect(clampScene3dNumber(500, SCENE3D_BOUNDS.extrusion.bevelSegments, 4, { integer: true })).toBe(8);
      expect(clampScene3dNumber(-5, SCENE3D_BOUNDS.extrusion.bevelSegments, 4, { integer: true })).toBe(1);
      expect(clampScene3dNumber(3.7, SCENE3D_BOUNDS.extrusion.bevelSegments, 4, { integer: true })).toBe(4);
      expect(clampScene3dNumber(Number.NaN, SCENE3D_BOUNDS.material.metalness, 0.8)).toBe(0.8);
      expect(clampScene3dNumber(Number.POSITIVE_INFINITY, SCENE3D_BOUNDS.material.roughness, 0.2)).toBe(0.2);
      expect(clampScene3dNumber(Number.NEGATIVE_INFINITY, SCENE3D_BOUNDS.material.roughness, 0.2)).toBe(0.2);
    });

    it('normalizes valid JSON strings, translates legacy aliases, and falls back safely on corrupted rows', () => {
      expect(
        normalizeScene3dConfig(JSON.stringify({ schemaVersion: 1, asset: 'rings', material: { metalness: 0.6 } })),
      ).toEqual({
        schemaVersion: 1,
        asset: 'interlocked-rings',
        material: { metalness: 0.6 },
      });

      expect(normalizeScene3dConfig('{invalid-json')).toEqual(DEFAULT_SCENE3D_CONFIG);
      expect(normalizeScene3dConfig({ meshUrl: 'https://evil.example/a.glb' })).toEqual(DEFAULT_SCENE3D_CONFIG);
      expect(normalizeScene3dConfig([])).toEqual(DEFAULT_SCENE3D_CONFIG);
    });

    it('migrates legacy schemaVersion 1 aliases and wider historical numeric values deterministically while rejecting unsafe keys', () => {
      const migrated = parseScene3dConfigWithLegacyMigration({
        schemaVersion: 1,
        asset: 'rings',
        animation: 'pulse',
        lightingPreset: 'warm-sunset',
        environmentPreset: 'sunset-glow',
        lighting: { directionalIntensity: 4.5 },
        physics: { breakForceThreshold: 800 },
      });
      expect(migrated.success).toBe(true);
      if (migrated.success) {
        expect(migrated.data).toEqual({
          schemaVersion: 1,
          asset: 'interlocked-rings',
          animation: 'heartbeat-pulse',
          lightingPreset: 'golden-hour-garden',
          backdrop: 'blush-velvet',
          lighting: { directionalIntensity: 3 },
          physics: { breakForceThreshold: 500 },
        });
      }

      // Still rejects unsafe keys and absurd values outside historical bounds
      expect(
        parseScene3dConfigWithLegacyMigration({
          schemaVersion: 1,
          meshUrl: 'https://evil.example/a.glb',
        }).success,
      ).toBe(false);
      expect(
        parseScene3dConfigWithLegacyMigration({
          schemaVersion: 1,
          extrusion: { bevelSegments: 99 },
        }).success,
      ).toBe(false);
    });

    it('extracts, merges, and strips legacy --3d-* tokens cleanly', () => {
      const tokens = {
        '--btn-radius': '0.5rem',
        '--3d-scene-asset': 'floral-crest',
        '--3d-scene-backdrop': 'midnight-petals',
        '--3d-metalness': '0.45',
        '--3d-extrusion-bevel-enabled': 'false',
        '--3d-physics-explosion-impulse-left-x': '18',
      };
      const extracted = extractScene3dConfigFromTokens(tokens);
      expect(extracted).toEqual({
        schemaVersion: 1,
        asset: 'floral-crest',
        backdrop: 'midnight-petals',
        material: { metalness: 0.45 },
        extrusion: { bevelEnabled: false },
        physics: { explosionImpulseLeft: { x: 18 } },
      });

      const merged = mergeScene3dConfigs(
        { schemaVersion: 1, material: { metalness: 0.9, roughness: 0.1 } },
        extracted,
      );
      expect(merged.material).toEqual({ metalness: 0.9, roughness: 0.1 });
      expect(merged.asset).toBe('floral-crest');

      expect(stripAll3DThemeTokens(tokens)).toEqual({ '--btn-radius': '0.5rem' });
    });
  });
});
