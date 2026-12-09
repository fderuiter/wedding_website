import { z } from 'zod';

/**
 * Canonical 3D scene allowlists, strict performance budgets, and legacy
 * migration adapters.
 *
 * Raw mesh upload URLs, external geometry assets, custom GLSL shaders, and
 * arbitrary scene-graph node arrays are intentionally excluded and rejected
 * via `.strict()` object validation at every persistence boundary.
 */

export const SCENE3D_ASSET_IDS = [
  'extruded-heart',
  'interlocked-rings',
  'floral-crest',
  'monogram-medallion',
  'champagne-flutes',
] as const;

export const SCENE3D_ANIMATION_IDS = [
  'classic-spin',
  'gentle-float',
  'heartbeat-pulse',
  'waltz-orbit',
  'still-monument',
] as const;

export const SCENE3D_LIGHTING_IDS = [
  'candlelight-studio',
  'golden-hour-garden',
  'moonlit-ballroom',
  'minimal-gallery',
] as const;

export const SCENE3D_BACKDROP_IDS = [
  'starlight-noir',
  'blush-velvet',
  'champagne-mist',
  'midnight-petals',
] as const;

export type Scene3DAssetId = (typeof SCENE3D_ASSET_IDS)[number];
export type Scene3DAnimationId = (typeof SCENE3D_ANIMATION_IDS)[number];
export type Scene3DLightingId = (typeof SCENE3D_LIGHTING_IDS)[number];
export type Scene3DBackdropId = (typeof SCENE3D_BACKDROP_IDS)[number];

export interface NumericRange {
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly integer?: boolean;
}

/**
 * Single canonical bounds table governing API validation, backup validation,
 * snapshot restore, settings UI sliders, and runtime clamping to protect
 * mobile GPU/physics frame-rate budgets.
 */
export const SCENE3D_BOUNDS = {
  material: {
    metalness: { min: 0, max: 1, step: 0.05 },
    roughness: { min: 0, max: 1, step: 0.05 },
    envMapIntensity: { min: 0, max: 3, step: 0.1 },
  },
  extrusion: {
    depth: { min: 0.5, max: 2.5, step: 0.1 },
    bevelThickness: { min: 0, max: 0.6, step: 0.05 },
    bevelSize: { min: 0, max: 0.5, step: 0.02 },
    bevelSegments: { min: 1, max: 8, step: 1, integer: true },
  },
  lighting: {
    ambientIntensity: { min: 0, max: 2, step: 0.1 },
    directionalIntensity: { min: 0, max: 3, step: 0.1 },
  },
  physics: {
    accessibilityImpulse: { min: 5, max: 50, step: 1 },
    dragVelocityMultiplier: { min: 5, max: 50, step: 1 },
    bumpImpulseY: { min: 0, max: 30, step: 1 },
    bumpImpulseRandomMultiplier: { min: 0, max: 30, step: 1 },
    breakForceThreshold: { min: 50, max: 500, step: 10 },
    explosionImpulseAxis: { min: -50, max: 50, step: 1 },
    explosionTorqueStrength: { min: 0, max: 100, step: 5 },
    returnForceMultiplier: { min: 1, max: 50, step: 1 },
    pulseSpeedDragging: { min: 0, max: 10, step: 0.5 },
    pulseSpeedIdle: { min: 0, max: 3, step: 0.1 },
    pulseScaleMultiplier: { min: 0, max: 0.2, step: 0.01 },
    idleRotationSpeed: { min: 0, max: 0.02, step: 0.001 },
  },
  card: {
    perspective: { min: 200, max: 3000 },
    maxRotation: { min: 0, max: 45 },
    springStiffness: { min: 10, max: 1000 },
    springDamping: { min: 1, max: 200 },
  },
} as const;

/**
 * Wider pre-unification bounds used exclusively during legacy backup/snapshot
 * migration so values valid under the old schema clamp cleanly to canonical
 * mobile GPU/physics budgets, while genuinely malicious/corrupted values
 * (e.g. bevelSegments: 42, metalness: 2.5) are still rejected.
 */
const LEGACY_WIDER_BOUNDS = {
  material: {
    metalness: { min: 0, max: 1 },
    roughness: { min: 0, max: 1 },
    envMapIntensity: { min: 0, max: 3 },
  },
  extrusion: {
    depth: { min: 0.1, max: 4 },
    bevelThickness: { min: 0, max: 1 },
    bevelSize: { min: 0, max: 1 },
    bevelSegments: { min: 0, max: 8, integer: true },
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
    animation: z.enum(SCENE3D_ANIMATION_IDS).optional(),
    lightingPreset: z.enum(SCENE3D_LIGHTING_IDS).optional(),
    backdrop: z.enum(SCENE3D_BACKDROP_IDS).optional(),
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
 * Legacy `schemaVersion: 1` preset ID aliases translated deterministically
 * into canonical IDs during reads, backup imports, and snapshot restores.
 */
const LEGACY_ASSET_ALIASES: Record<string, Scene3DAssetId> = {
  heart: 'extruded-heart',
  rings: 'interlocked-rings',
  monogram: 'monogram-medallion',
  'floral-crest': 'floral-crest',
};

const LEGACY_ANIMATION_ALIASES: Record<string, Scene3DAnimationId> = {
  'gentle-float': 'gentle-float',
  pulse: 'heartbeat-pulse',
  'slow-spin': 'classic-spin',
  'interactive-physics': 'classic-spin',
  static: 'still-monument',
};

const LEGACY_LIGHTING_ALIASES: Record<string, Scene3DLightingId> = {
  studio: 'candlelight-studio',
  'warm-sunset': 'golden-hour-garden',
  candlelight: 'candlelight-studio',
  'soft-daylight': 'minimal-gallery',
  'editorial-contrast': 'moonlit-ballroom',
};

const LEGACY_ENVIRONMENT_ALIASES: Record<string, Scene3DBackdropId | undefined> = {
  'warm-studio': 'starlight-noir',
  'sunset-glow': 'blush-velvet',
  'champagne-hall': 'champagne-mist',
  'minimal-softbox': 'starlight-noir',
  none: undefined,
};

const ASSET_ID_SET = new Set<string>(SCENE3D_ASSET_IDS);
const ANIMATION_ID_SET = new Set<string>(SCENE3D_ANIMATION_IDS);
const LIGHTING_ID_SET = new Set<string>(SCENE3D_LIGHTING_IDS);
const BACKDROP_ID_SET = new Set<string>(SCENE3D_BACKDROP_IDS);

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
  const isInteger = options?.integer ?? range.integer;
  const safeFallback = Number.isFinite(fallback)
    ? Math.min(range.max, Math.max(range.min, isInteger ? Math.round(fallback) : fallback))
    : range.min;

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return safeFallback;
  }

  const normalized = isInteger ? Math.round(value) : value;
  return Math.min(range.max, Math.max(range.min, normalized));
}

function clampIfLegacyValid(
  val: unknown,
  canonical: NumericRange,
  legacy: NumericRange,
): unknown {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    return val;
  }
  if (legacy.integer && !Number.isInteger(val)) {
    return val;
  }
  if (val >= legacy.min && val <= legacy.max) {
    return Math.min(canonical.max, Math.max(canonical.min, val));
  }
  return val;
}

function clampVector3IfLegacyValid(vec: unknown): unknown {
  if (!vec || typeof vec !== 'object' || Array.isArray(vec)) {
    return vec;
  }
  const src = vec as Record<string, unknown>;
  const out: Record<string, unknown> = { ...src };
  for (const axis of ['x', 'y', 'z'] as const) {
    if (axis in out && out[axis] !== undefined) {
      out[axis] = clampIfLegacyValid(
        out[axis],
        SCENE3D_BOUNDS.physics.explosionImpulseAxis,
        LEGACY_WIDER_BOUNDS.physics.explosionImpulseAxis,
      );
    }
  }
  return out;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Deterministically translates legacy `schemaVersion: 1` preset aliases and
 * legacy-valid wider numeric bounds on a raw `scene3dConfig` object into the
 * canonical shape without stripping unknown/unsafe keys (so `.strict()` Zod
 * validation continues to reject raw mesh URLs, shaders, and scene graphs).
 */
export function adaptLegacyScene3dObject(candidate: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...candidate };

  if (typeof next.asset === 'string' && !ASSET_ID_SET.has(next.asset) && next.asset in LEGACY_ASSET_ALIASES) {
    next.asset = LEGACY_ASSET_ALIASES[next.asset];
  }
  if (
    typeof next.animation === 'string' &&
    !ANIMATION_ID_SET.has(next.animation) &&
    next.animation in LEGACY_ANIMATION_ALIASES
  ) {
    next.animation = LEGACY_ANIMATION_ALIASES[next.animation];
  }
  if (
    typeof next.lightingPreset === 'string' &&
    !LIGHTING_ID_SET.has(next.lightingPreset) &&
    next.lightingPreset in LEGACY_LIGHTING_ALIASES
  ) {
    next.lightingPreset = LEGACY_LIGHTING_ALIASES[next.lightingPreset];
  }
  if ('environmentPreset' in next) {
    const rawEnv = next.environmentPreset;
    if (typeof rawEnv === 'string' && rawEnv in LEGACY_ENVIRONMENT_ALIASES) {
      const mappedBackdrop = LEGACY_ENVIRONMENT_ALIASES[rawEnv];
      delete next.environmentPreset;
      if (next.backdrop === undefined && mappedBackdrop !== undefined) {
        next.backdrop = mappedBackdrop;
      }
    }
  }

  if (isPlainRecord(next.material)) {
    const mat: Record<string, unknown> = { ...next.material };
    if (mat.metalness !== undefined) {
      mat.metalness = clampIfLegacyValid(
        mat.metalness,
        SCENE3D_BOUNDS.material.metalness,
        LEGACY_WIDER_BOUNDS.material.metalness,
      );
    }
    if (mat.roughness !== undefined) {
      mat.roughness = clampIfLegacyValid(
        mat.roughness,
        SCENE3D_BOUNDS.material.roughness,
        LEGACY_WIDER_BOUNDS.material.roughness,
      );
    }
    if (mat.envMapIntensity !== undefined) {
      mat.envMapIntensity = clampIfLegacyValid(
        mat.envMapIntensity,
        SCENE3D_BOUNDS.material.envMapIntensity,
        LEGACY_WIDER_BOUNDS.material.envMapIntensity,
      );
    }
    next.material = mat;
  }

  if (isPlainRecord(next.extrusion)) {
    const ext: Record<string, unknown> = { ...next.extrusion };
    if (ext.depth !== undefined) {
      ext.depth = clampIfLegacyValid(
        ext.depth,
        SCENE3D_BOUNDS.extrusion.depth,
        LEGACY_WIDER_BOUNDS.extrusion.depth,
      );
    }
    if (ext.bevelThickness !== undefined) {
      ext.bevelThickness = clampIfLegacyValid(
        ext.bevelThickness,
        SCENE3D_BOUNDS.extrusion.bevelThickness,
        LEGACY_WIDER_BOUNDS.extrusion.bevelThickness,
      );
    }
    if (ext.bevelSize !== undefined) {
      ext.bevelSize = clampIfLegacyValid(
        ext.bevelSize,
        SCENE3D_BOUNDS.extrusion.bevelSize,
        LEGACY_WIDER_BOUNDS.extrusion.bevelSize,
      );
    }
    if (ext.bevelSegments !== undefined) {
      ext.bevelSegments = clampIfLegacyValid(
        ext.bevelSegments,
        SCENE3D_BOUNDS.extrusion.bevelSegments,
        LEGACY_WIDER_BOUNDS.extrusion.bevelSegments,
      );
    }
    next.extrusion = ext;
  }

  if (isPlainRecord(next.lighting)) {
    const light: Record<string, unknown> = { ...next.lighting };
    if (light.ambientIntensity !== undefined) {
      light.ambientIntensity = clampIfLegacyValid(
        light.ambientIntensity,
        SCENE3D_BOUNDS.lighting.ambientIntensity,
        LEGACY_WIDER_BOUNDS.lighting.ambientIntensity,
      );
    }
    if (light.directionalIntensity !== undefined) {
      light.directionalIntensity = clampIfLegacyValid(
        light.directionalIntensity,
        SCENE3D_BOUNDS.lighting.directionalIntensity,
        LEGACY_WIDER_BOUNDS.lighting.directionalIntensity,
      );
    }
    next.lighting = light;
  }

  if (isPlainRecord(next.physics)) {
    const phys: Record<string, unknown> = { ...next.physics };
    const scalarPhysicsKeys = [
      'accessibilityImpulse',
      'dragVelocityMultiplier',
      'bumpImpulseY',
      'bumpImpulseRandomMultiplier',
      'breakForceThreshold',
      'explosionTorqueStrength',
      'returnForceMultiplier',
      'pulseSpeedDragging',
      'pulseSpeedIdle',
      'pulseScaleMultiplier',
      'idleRotationSpeed',
    ] as const;
    for (const key of scalarPhysicsKeys) {
      if (phys[key] !== undefined) {
        phys[key] = clampIfLegacyValid(
          phys[key],
          SCENE3D_BOUNDS.physics[key],
          LEGACY_WIDER_BOUNDS.physics[key],
        );
      }
    }
    if (phys.explosionImpulseLeft !== undefined) {
      phys.explosionImpulseLeft = clampVector3IfLegacyValid(phys.explosionImpulseLeft);
    }
    if (phys.explosionImpulseRight !== undefined) {
      phys.explosionImpulseRight = clampVector3IfLegacyValid(phys.explosionImpulseRight);
    }
    next.physics = phys;
  }

  return next;
}

function parseFiniteTokenNumber(raw: unknown, range: NumericRange): number | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return undefined;
  const clamped = Math.min(range.max, Math.max(range.min, parsed));
  return range.integer ? Math.round(clamped) : clamped;
}

function parseTokenBoolean(raw: unknown): boolean | undefined {
  if (typeof raw !== 'string') return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  return undefined;
}

function parseCanonicalOrLegacyEnum<T extends string>(
  raw: unknown,
  canonicalSet: Set<string>,
  legacyAliases: Record<string, T | undefined>,
): T | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (canonicalSet.has(trimmed)) {
    return trimmed as T;
  }
  if (trimmed in legacyAliases) {
    return legacyAliases[trimmed];
  }
  return undefined;
}

/**
 * Extracts a canonical `Scene3dConfig` from legacy `--3d-*` CSS theme tokens,
 * clamping all valid numeric values to `SCENE3D_BOUNDS`.
 */
export function extractScene3dConfigFromTokens(
  tokens: Record<string, unknown> | null | undefined,
): Scene3dConfig {
  if (!isPlainRecord(tokens)) {
    return { ...DEFAULT_SCENE3D_CONFIG };
  }

  const asset = parseCanonicalOrLegacyEnum<Scene3DAssetId>(
    tokens['--3d-scene-asset'],
    ASSET_ID_SET,
    LEGACY_ASSET_ALIASES,
  );
  const animation = parseCanonicalOrLegacyEnum<Scene3DAnimationId>(
    tokens['--3d-scene-animation'],
    ANIMATION_ID_SET,
    LEGACY_ANIMATION_ALIASES,
  );
  const lightingPreset = parseCanonicalOrLegacyEnum<Scene3DLightingId>(
    tokens['--3d-scene-lighting'],
    LIGHTING_ID_SET,
    LEGACY_LIGHTING_ALIASES,
  );
  const backdrop = parseCanonicalOrLegacyEnum<Scene3DBackdropId>(
    tokens['--3d-scene-backdrop'],
    BACKDROP_ID_SET,
    LEGACY_ENVIRONMENT_ALIASES,
  );

  const material: NonNullable<Scene3dConfig['material']> = {};
  const metalness = parseFiniteTokenNumber(tokens['--3d-metalness'], SCENE3D_BOUNDS.material.metalness);
  if (metalness !== undefined) material.metalness = metalness;
  const roughness = parseFiniteTokenNumber(tokens['--3d-roughness'], SCENE3D_BOUNDS.material.roughness);
  if (roughness !== undefined) material.roughness = roughness;
  const envMapIntensity = parseFiniteTokenNumber(
    tokens['--3d-env-map-intensity'],
    SCENE3D_BOUNDS.material.envMapIntensity,
  );
  if (envMapIntensity !== undefined) material.envMapIntensity = envMapIntensity;

  const extrusion: NonNullable<Scene3dConfig['extrusion']> = {};
  const depth = parseFiniteTokenNumber(tokens['--3d-extrusion-depth'], SCENE3D_BOUNDS.extrusion.depth);
  if (depth !== undefined) extrusion.depth = depth;
  const bevelEnabled = parseTokenBoolean(tokens['--3d-extrusion-bevel-enabled']);
  if (bevelEnabled !== undefined) extrusion.bevelEnabled = bevelEnabled;
  const bevelThickness = parseFiniteTokenNumber(
    tokens['--3d-extrusion-bevel-thickness'],
    SCENE3D_BOUNDS.extrusion.bevelThickness,
  );
  if (bevelThickness !== undefined) extrusion.bevelThickness = bevelThickness;
  const bevelSize = parseFiniteTokenNumber(
    tokens['--3d-extrusion-bevel-size'],
    SCENE3D_BOUNDS.extrusion.bevelSize,
  );
  if (bevelSize !== undefined) extrusion.bevelSize = bevelSize;
  const bevelSegments = parseFiniteTokenNumber(
    tokens['--3d-extrusion-bevel-segments'],
    SCENE3D_BOUNDS.extrusion.bevelSegments,
  );
  if (bevelSegments !== undefined) extrusion.bevelSegments = bevelSegments;

  const lighting: NonNullable<Scene3dConfig['lighting']> = {};
  const ambientIntensity = parseFiniteTokenNumber(
    tokens['--3d-light-ambient-intensity'],
    SCENE3D_BOUNDS.lighting.ambientIntensity,
  );
  if (ambientIntensity !== undefined) lighting.ambientIntensity = ambientIntensity;
  const directionalIntensity = parseFiniteTokenNumber(
    tokens['--3d-light-directional-intensity'],
    SCENE3D_BOUNDS.lighting.directionalIntensity,
  );
  if (directionalIntensity !== undefined) lighting.directionalIntensity = directionalIntensity;

  const physics: NonNullable<Scene3dConfig['physics']> = {};
  const physicsTokenMap: Array<[string, keyof Omit<NonNullable<Scene3dConfig['physics']>, 'explosionImpulseLeft' | 'explosionImpulseRight'>]> = [
    ['--3d-physics-accessibility-impulse', 'accessibilityImpulse'],
    ['--3d-physics-drag-velocity-multiplier', 'dragVelocityMultiplier'],
    ['--3d-physics-bump-impulse-y', 'bumpImpulseY'],
    ['--3d-physics-bump-impulse-random-multiplier', 'bumpImpulseRandomMultiplier'],
    ['--3d-physics-break-force-threshold', 'breakForceThreshold'],
    ['--3d-physics-explosion-torque-strength', 'explosionTorqueStrength'],
    ['--3d-physics-return-force-multiplier', 'returnForceMultiplier'],
    ['--3d-physics-pulse-speed-dragging', 'pulseSpeedDragging'],
    ['--3d-physics-pulse-speed-idle', 'pulseSpeedIdle'],
    ['--3d-physics-pulse-scale-multiplier', 'pulseScaleMultiplier'],
    ['--3d-physics-idle-rotation-speed', 'idleRotationSpeed'],
  ];
  for (const [tokenKey, field] of physicsTokenMap) {
    const parsed = parseFiniteTokenNumber(tokens[tokenKey], SCENE3D_BOUNDS.physics[field]);
    if (parsed !== undefined) {
      physics[field] = parsed;
    }
  }

  const leftVec: { x?: number; y?: number; z?: number } = {};
  const lx = parseFiniteTokenNumber(tokens['--3d-physics-explosion-impulse-left-x'], SCENE3D_BOUNDS.physics.explosionImpulseAxis);
  if (lx !== undefined) leftVec.x = lx;
  const ly = parseFiniteTokenNumber(tokens['--3d-physics-explosion-impulse-left-y'], SCENE3D_BOUNDS.physics.explosionImpulseAxis);
  if (ly !== undefined) leftVec.y = ly;
  const lz = parseFiniteTokenNumber(tokens['--3d-physics-explosion-impulse-left-z'], SCENE3D_BOUNDS.physics.explosionImpulseAxis);
  if (lz !== undefined) leftVec.z = lz;
  if (Object.keys(leftVec).length > 0) physics.explosionImpulseLeft = leftVec;

  const rightVec: { x?: number; y?: number; z?: number } = {};
  const rx = parseFiniteTokenNumber(tokens['--3d-physics-explosion-impulse-right-x'], SCENE3D_BOUNDS.physics.explosionImpulseAxis);
  if (rx !== undefined) rightVec.x = rx;
  const ry = parseFiniteTokenNumber(tokens['--3d-physics-explosion-impulse-right-y'], SCENE3D_BOUNDS.physics.explosionImpulseAxis);
  if (ry !== undefined) rightVec.y = ry;
  const rz = parseFiniteTokenNumber(tokens['--3d-physics-explosion-impulse-right-z'], SCENE3D_BOUNDS.physics.explosionImpulseAxis);
  if (rz !== undefined) rightVec.z = rz;
  if (Object.keys(rightVec).length > 0) physics.explosionImpulseRight = rightVec;

  return {
    schemaVersion: 1,
    ...(asset !== undefined ? { asset } : {}),
    ...(animation !== undefined ? { animation } : {}),
    ...(lightingPreset !== undefined ? { lightingPreset } : {}),
    ...(backdrop !== undefined ? { backdrop } : {}),
    ...(Object.keys(material).length > 0 ? { material } : {}),
    ...(Object.keys(extrusion).length > 0 ? { extrusion } : {}),
    ...(Object.keys(lighting).length > 0 ? { lighting } : {}),
    ...(Object.keys(physics).length > 0 ? { physics } : {}),
  };
}

function mergeDefinedObject<T extends Record<string, unknown>>(
  primary: T | undefined,
  fallback: T | undefined,
): T | undefined {
  if (!primary && !fallback) return undefined;
  const merged: Record<string, unknown> = { ...(fallback ?? {}) };
  if (primary) {
    for (const [k, v] of Object.entries(primary)) {
      if (v !== undefined) {
        merged[k] = v;
      }
    }
  }
  return Object.keys(merged).length > 0 ? (merged as T) : undefined;
}

/**
 * Deep-merges two `Scene3dConfig` objects with `primary` taking precedence over
 * `fallback` on every leaf field.
 */
export function mergeScene3dConfigs(
  primary: Scene3dConfig | null | undefined,
  fallback: Scene3dConfig | null | undefined,
): Scene3dConfig {
  const p = primary ?? DEFAULT_SCENE3D_CONFIG;
  const f = fallback ?? DEFAULT_SCENE3D_CONFIG;

  const material = mergeDefinedObject(p.material, f.material);
  const extrusion = mergeDefinedObject(p.extrusion, f.extrusion);
  const lighting = mergeDefinedObject(p.lighting, f.lighting);

  const mergedLeft = mergeDefinedObject(
    p.physics?.explosionImpulseLeft,
    f.physics?.explosionImpulseLeft,
  );
  const mergedRight = mergeDefinedObject(
    p.physics?.explosionImpulseRight,
    f.physics?.explosionImpulseRight,
  );
  const rawPhysics = mergeDefinedObject(p.physics, f.physics);
  const physics: Scene3dConfig['physics'] = rawPhysics
    ? {
      ...rawPhysics,
      ...(mergedLeft ? { explosionImpulseLeft: mergedLeft } : {}),
      ...(mergedRight ? { explosionImpulseRight: mergedRight } : {}),
    }
    : undefined;

  return {
    schemaVersion: 1,
    ...(p.asset ?? f.asset ? { asset: p.asset ?? f.asset } : {}),
    ...(p.animation ?? f.animation ? { animation: p.animation ?? f.animation } : {}),
    ...(p.lightingPreset ?? f.lightingPreset
      ? { lightingPreset: p.lightingPreset ?? f.lightingPreset }
      : {}),
    ...(p.backdrop ?? f.backdrop ? { backdrop: p.backdrop ?? f.backdrop } : {}),
    ...(material ? { material } : {}),
    ...(extrusion ? { extrusion } : {}),
    ...(lighting ? { lighting } : {}),
    ...(physics ? { physics } : {}),
  };
}

/**
 * Returns a copy of `themeTokens` with all legacy `--3d-*` keys removed.
 */
export function stripAll3DThemeTokens<T extends Record<string, unknown>>(
  tokens: T | null | undefined,
): Record<string, string> {
  if (!isPlainRecord(tokens)) return {};
  const next: Record<string, string> = {};
  for (const [key, val] of Object.entries(tokens)) {
    if (!key.startsWith('--3d-') && typeof val === 'string') {
      next[key] = val;
    }
  }
  return next;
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

/**
 * Safely normalizes persisted JSON/string input into a validated canonical
 * `Scene3dConfig`, migrating legacy `schemaVersion: 1` aliases and falling back
 * to `DEFAULT_SCENE3D_CONFIG` on corrupted or unsafe rows.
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
  if (!isPlainRecord(candidate)) {
    return { ...DEFAULT_SCENE3D_CONFIG };
  }
  const parsed = Scene3dConfigSchema.safeParse(adaptLegacyScene3dObject(candidate));
  return parsed.success ? parsed.data : { ...DEFAULT_SCENE3D_CONFIG };
}
