import { z } from 'zod';

/**
 * Curated 3D scene allowlists and strict performance budgets.
 *
 * Raw mesh upload URLs, external geometry assets, custom GLSL shaders, and
 * arbitrary scene-graph node arrays are intentionally excluded and rejected
 * via `.strict()` object validation at every persistence boundary.
 */

export const SCENE3D_ASSET_IDS = [
  'heart',
  'rings',
  'monogram',
  'floral-crest',
] as const;

export const SCENE3D_ANIMATION_PRESETS = [
  'gentle-float',
  'pulse',
  'slow-spin',
  'interactive-physics',
  'static',
] as const;

export const SCENE3D_LIGHTING_PRESETS = [
  'studio',
  'warm-sunset',
  'candlelight',
  'soft-daylight',
  'editorial-contrast',
] as const;

export const SCENE3D_ENVIRONMENT_PRESETS = [
  'warm-studio',
  'sunset-glow',
  'champagne-hall',
  'minimal-softbox',
  'none',
] as const;

export interface NumericRange {
  readonly min: number;
  readonly max: number;
}

export const SCENE3D_BOUNDS = {
  material: {
    metalness: { min: 0, max: 1 },
    roughness: { min: 0, max: 1 },
    envMapIntensity: { min: 0, max: 3 },
  },
  extrusion: {
    depth: { min: 0.1, max: 4 },
    bevelThickness: { min: 0, max: 1 },
    bevelSize: { min: 0, max: 1 },
    bevelSegments: { min: 0, max: 8 },
  },
  lighting: {
    ambientIntensity: { min: 0, max: 3 },
    directionalIntensity: { min: 0, max: 5 },
  },
  physics: {
    accessibilityImpulse: { min: 0, max: 50 },
    dragVelocityMultiplier: { min: 0, max: 50 },
    bumpImpulseY: { min: 0, max: 40 },
    bumpImpulseRandomMultiplier: { min: 0, max: 40 },
    breakForceThreshold: { min: 10, max: 1000 },
    explosionImpulseAxis: { min: -60, max: 60 },
    explosionTorqueStrength: { min: 0, max: 100 },
    returnForceMultiplier: { min: 0, max: 60 },
    pulseSpeedDragging: { min: 0, max: 20 },
    pulseSpeedIdle: { min: 0, max: 10 },
    pulseScaleMultiplier: { min: 0, max: 0.5 },
    idleRotationSpeed: { min: 0, max: 0.1 },
  },
  card: {
    perspective: { min: 200, max: 3000 },
    maxRotation: { min: 0, max: 45 },
    springStiffness: { min: 10, max: 1000 },
    springDamping: { min: 1, max: 200 },
  },
} as const;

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
    animation: z.enum(SCENE3D_ANIMATION_PRESETS).optional(),
    lightingPreset: z.enum(SCENE3D_LIGHTING_PRESETS).optional(),
    environmentPreset: z.enum(SCENE3D_ENVIRONMENT_PRESETS).optional(),
    material: Scene3dMaterialSchema.optional(),
    extrusion: Scene3dExtrusionSchema.optional(),
    lighting: Scene3dLightingSchema.optional(),
    physics: Scene3dPhysicsSchema.optional(),
  })
  .strict();

export type Scene3dConfig = z.infer<typeof Scene3dConfigSchema>;

export const DEFAULT_SCENE3D_CONFIG: Scene3dConfig = {
  schemaVersion: 1,
};

/**
 * Clamps a numeric 3D parameter to a finite bounded range, falling back when
 * the input is missing, NaN, or infinite.
 */
export function clampScene3dNumber(
  value: unknown,
  range: NumericRange,
  fallback: number,
  options?: { integer?: boolean },
): number {
  const safeFallback = Number.isFinite(fallback)
    ? Math.min(range.max, Math.max(range.min, options?.integer ? Math.round(fallback) : fallback))
    : range.min;

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return safeFallback;
  }

  const normalized = options?.integer ? Math.round(value) : value;
  return Math.min(range.max, Math.max(range.min, normalized));
}

/**
 * Safely normalizes persisted JSON/string input into a validated `Scene3dConfig`,
 * falling back to `DEFAULT_SCENE3D_CONFIG` on corrupted legacy rows.
 */
export function normalizeScene3dConfig(input: unknown): Scene3dConfig {
  let candidate: unknown = input;
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return { ...DEFAULT_SCENE3D_CONFIG };
    }
  }
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return { ...DEFAULT_SCENE3D_CONFIG };
  }
  const parsed = Scene3dConfigSchema.safeParse(candidate);
  return parsed.success ? parsed.data : { ...DEFAULT_SCENE3D_CONFIG };
}
