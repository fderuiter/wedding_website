import { z } from 'zod';
import {
  DEFAULT_SCENE3D_CONFIG,
  SCENE3D_ANIMATION_IDS,
  SCENE3D_ASSET_IDS,
  SCENE3D_BACKDROP_IDS,
  SCENE3D_BOUNDS,
  SCENE3D_LIGHTING_IDS,
  adaptLegacyScene3dObject,
  clampScene3dNumber,
  extractScene3dConfigFromTokens,
  mergeScene3dConfigs,
  normalizeScene3dConfig,
  stripAll3DThemeTokens,
  type NumericRange,
  type Scene3dConfig,
} from './scene3dRuntime';

export {
  DEFAULT_SCENE3D_CONFIG,
  SCENE3D_ANIMATION_IDS,
  SCENE3D_ASSET_IDS,
  SCENE3D_BACKDROP_IDS,
  SCENE3D_BOUNDS,
  SCENE3D_LIGHTING_IDS,
  adaptLegacyScene3dObject,
  clampScene3dNumber,
  extractScene3dConfigFromTokens,
  mergeScene3dConfigs,
  normalizeScene3dConfig,
  stripAll3DThemeTokens,
  type Scene3dConfig,
};

function finiteBoundedNumber(range: NumericRange, label: string) {
  return z
    .number({ message: `${label} must be a finite number between ${range.min} and ${range.max}.` })
    .refine((val) => Number.isFinite(val), {
      message: `${label} must be a finite number between ${range.min} and ${range.max}.`,
    })
    .min(range.min, `${label} must be at least ${range.min}.`)
    .max(range.max, `${label} cannot exceed ${range.max}.`);
}

function finiteBoundedInt(range: NumericRange, label: string) {
  return finiteBoundedNumber(range, label).int(
    `${label} must be an integer between ${range.min} and ${range.max}.`,
  );
}

const Scene3dVector3Schema = z
  .object({
    x: finiteBoundedNumber(SCENE3D_BOUNDS.physics.explosionImpulseAxis, 'explosion impulse x').optional(),
    y: finiteBoundedNumber(SCENE3D_BOUNDS.physics.explosionImpulseAxis, 'explosion impulse y').optional(),
    z: finiteBoundedNumber(SCENE3D_BOUNDS.physics.explosionImpulseAxis, 'explosion impulse z').optional(),
  })
  .strict();

const Scene3dMaterialSchema = z
  .object({
    metalness: finiteBoundedNumber(SCENE3D_BOUNDS.material.metalness, 'material.metalness').optional(),
    roughness: finiteBoundedNumber(SCENE3D_BOUNDS.material.roughness, 'material.roughness').optional(),
    envMapIntensity: finiteBoundedNumber(
      SCENE3D_BOUNDS.material.envMapIntensity,
      'material.envMapIntensity',
    ).optional(),
  })
  .strict();

const Scene3dExtrusionSchema = z
  .object({
    depth: finiteBoundedNumber(SCENE3D_BOUNDS.extrusion.depth, 'extrusion.depth').optional(),
    bevelEnabled: z.boolean().optional(),
    bevelThickness: finiteBoundedNumber(
      SCENE3D_BOUNDS.extrusion.bevelThickness,
      'extrusion.bevelThickness',
    ).optional(),
    bevelSize: finiteBoundedNumber(SCENE3D_BOUNDS.extrusion.bevelSize, 'extrusion.bevelSize').optional(),
    bevelSegments: finiteBoundedInt(
      SCENE3D_BOUNDS.extrusion.bevelSegments,
      'extrusion.bevelSegments',
    ).optional(),
  })
  .strict();

const Scene3dLightingSchema = z
  .object({
    ambientIntensity: finiteBoundedNumber(
      SCENE3D_BOUNDS.lighting.ambientIntensity,
      'lighting.ambientIntensity',
    ).optional(),
    directionalIntensity: finiteBoundedNumber(
      SCENE3D_BOUNDS.lighting.directionalIntensity,
      'lighting.directionalIntensity',
    ).optional(),
  })
  .strict();

const Scene3dPhysicsSchema = z
  .object({
    accessibilityImpulse: finiteBoundedNumber(
      SCENE3D_BOUNDS.physics.accessibilityImpulse,
      'physics.accessibilityImpulse',
    ).optional(),
    dragVelocityMultiplier: finiteBoundedNumber(
      SCENE3D_BOUNDS.physics.dragVelocityMultiplier,
      'physics.dragVelocityMultiplier',
    ).optional(),
    bumpImpulseY: finiteBoundedNumber(
      SCENE3D_BOUNDS.physics.bumpImpulseY,
      'physics.bumpImpulseY',
    ).optional(),
    bumpImpulseRandomMultiplier: finiteBoundedNumber(
      SCENE3D_BOUNDS.physics.bumpImpulseRandomMultiplier,
      'physics.bumpImpulseRandomMultiplier',
    ).optional(),
    breakForceThreshold: finiteBoundedNumber(
      SCENE3D_BOUNDS.physics.breakForceThreshold,
      'physics.breakForceThreshold',
    ).optional(),
    explosionImpulseLeft: Scene3dVector3Schema.optional(),
    explosionImpulseRight: Scene3dVector3Schema.optional(),
    explosionTorqueStrength: finiteBoundedNumber(
      SCENE3D_BOUNDS.physics.explosionTorqueStrength,
      'physics.explosionTorqueStrength',
    ).optional(),
    returnForceMultiplier: finiteBoundedNumber(
      SCENE3D_BOUNDS.physics.returnForceMultiplier,
      'physics.returnForceMultiplier',
    ).optional(),
    pulseSpeedDragging: finiteBoundedNumber(
      SCENE3D_BOUNDS.physics.pulseSpeedDragging,
      'physics.pulseSpeedDragging',
    ).optional(),
    pulseSpeedIdle: finiteBoundedNumber(
      SCENE3D_BOUNDS.physics.pulseSpeedIdle,
      'physics.pulseSpeedIdle',
    ).optional(),
    pulseScaleMultiplier: finiteBoundedNumber(
      SCENE3D_BOUNDS.physics.pulseScaleMultiplier,
      'physics.pulseScaleMultiplier',
    ).optional(),
    idleRotationSpeed: finiteBoundedNumber(
      SCENE3D_BOUNDS.physics.idleRotationSpeed,
      'physics.idleRotationSpeed',
    ).optional(),
  })
  .strict();

export const Scene3dConfigSchema = z
  .object({
    schemaVersion: z.literal(1).default(1),
    asset: z.enum(SCENE3D_ASSET_IDS).optional(),
    animation: z.enum(SCENE3D_ANIMATION_IDS).optional(),
    lightingPreset: z.enum(SCENE3D_LIGHTING_IDS).optional(),
    backdrop: z.enum(SCENE3D_BACKDROP_IDS).optional(),
    material: Scene3dMaterialSchema.optional(),
    extrusion: Scene3dExtrusionSchema.optional(),
    lighting: Scene3dLightingSchema.optional(),
    physics: Scene3dPhysicsSchema.optional(),
  })
  .strict();

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Validates and migrates a raw `scene3dConfig` payload (supporting JSON strings
 * and legacy `schemaVersion: 1` preset aliases / legacy wider numeric bounds),
 * returning a Zod safeParse result against the canonical strict schema.
 */
export function parseScene3dConfigWithLegacyMigration(input: unknown) {
  let candidate: unknown = input;
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return Scene3dConfigSchema.safeParse(candidate);
    }
  }
  if (!isPlainRecord(candidate)) {
    return Scene3dConfigSchema.safeParse(candidate);
  }
  const adapted = adaptLegacyScene3dObject(candidate);
  return Scene3dConfigSchema.safeParse(adapted);
}
