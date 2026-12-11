/**
 * Zod-free 3D scene allowlists, strict performance budgets, legacy migration
 * adapters, and strict runtime normalization helpers.
 *
 * Raw mesh upload URLs, external geometry assets, custom GLSL shaders, and
 * arbitrary scene-graph node arrays are intentionally excluded and rejected
 * via strict object validation at every boundary.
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

type Scene3dVector3Config = {
  x?: number;
  y?: number;
  z?: number;
};

type Scene3dMaterialConfig = {
  metalness?: number;
  roughness?: number;
  envMapIntensity?: number;
};

type Scene3dExtrusionConfig = {
  depth?: number;
  bevelEnabled?: boolean;
  bevelThickness?: number;
  bevelSize?: number;
  bevelSegments?: number;
};

type Scene3dLightingConfig = {
  ambientIntensity?: number;
  directionalIntensity?: number;
};

type Scene3dPhysicsConfig = {
  accessibilityImpulse?: number;
  dragVelocityMultiplier?: number;
  bumpImpulseY?: number;
  bumpImpulseRandomMultiplier?: number;
  breakForceThreshold?: number;
  explosionImpulseLeft?: Scene3dVector3Config;
  explosionImpulseRight?: Scene3dVector3Config;
  explosionTorqueStrength?: number;
  returnForceMultiplier?: number;
  pulseSpeedDragging?: number;
  pulseSpeedIdle?: number;
  pulseScaleMultiplier?: number;
  idleRotationSpeed?: number;
};

export type Scene3dConfig = {
  schemaVersion: 1;
  asset?: Scene3DAssetId;
  animation?: Scene3DAnimationId;
  lightingPreset?: Scene3DLightingId;
  backdrop?: Scene3DBackdropId;
  material?: Scene3dMaterialConfig;
  extrusion?: Scene3dExtrusionConfig;
  lighting?: Scene3dLightingConfig;
  physics?: Scene3dPhysicsConfig;
};

export const DEFAULT_SCENE3D_CONFIG: Scene3dConfig = {
  schemaVersion: 1,
};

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

const ASSET_ID_SET: ReadonlySet<string> = new Set<string>(SCENE3D_ASSET_IDS);
const ANIMATION_ID_SET: ReadonlySet<string> = new Set<string>(SCENE3D_ANIMATION_IDS);
const LIGHTING_ID_SET: ReadonlySet<string> = new Set<string>(SCENE3D_LIGHTING_IDS);
const BACKDROP_ID_SET: ReadonlySet<string> = new Set<string>(SCENE3D_BACKDROP_IDS);

const TOP_LEVEL_KEYS: ReadonlySet<string> = new Set([
  'schemaVersion',
  'asset',
  'animation',
  'lightingPreset',
  'backdrop',
  'material',
  'extrusion',
  'lighting',
  'physics',
]);

const VECTOR3_KEYS: ReadonlySet<string> = new Set(['x', 'y', 'z']);

const MATERIAL_KEYS: ReadonlySet<string> = new Set([
  'metalness',
  'roughness',
  'envMapIntensity',
]);

const EXTRUSION_KEYS: ReadonlySet<string> = new Set([
  'depth',
  'bevelEnabled',
  'bevelThickness',
  'bevelSize',
  'bevelSegments',
]);

const LIGHTING_KEYS: ReadonlySet<string> = new Set([
  'ambientIntensity',
  'directionalIntensity',
]);

const SCALAR_PHYSICS_KEYS = [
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

const PHYSICS_KEYS: ReadonlySet<string> = new Set<string>([
  ...SCALAR_PHYSICS_KEYS,
  'explosionImpulseLeft',
  'explosionImpulseRight',
]);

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

function hasOnlyAllowedKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      return false;
    }
  }
  return true;
}

function isValidFiniteBoundedNumber(value: unknown, range: NumericRange): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return false;
  }
  if (range.integer && !Number.isInteger(value)) {
    return false;
  }
  return value >= range.min && value <= range.max;
}

function parseStrictVector3(value: unknown): Scene3dVector3Config | null {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, VECTOR3_KEYS)) {
    return null;
  }
  const out: Scene3dVector3Config = {};
  for (const axis of ['x', 'y', 'z'] as const) {
    if (Object.prototype.hasOwnProperty.call(value, axis)) {
      const raw = value[axis];
      if (raw === undefined) {
        out[axis] = undefined;
      } else if (isValidFiniteBoundedNumber(raw, SCENE3D_BOUNDS.physics.explosionImpulseAxis)) {
        out[axis] = raw;
      } else {
        return null;
      }
    }
  }
  return out;
}

function parseStrictMaterial(value: unknown): Scene3dMaterialConfig | null {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, MATERIAL_KEYS)) {
    return null;
  }
  const out: Scene3dMaterialConfig = {};
  for (const key of ['metalness', 'roughness', 'envMapIntensity'] as const) {
    if (Object.prototype.hasOwnProperty.call(value, key)) {
      const raw = value[key];
      if (raw === undefined) {
        out[key] = undefined;
      } else if (isValidFiniteBoundedNumber(raw, SCENE3D_BOUNDS.material[key])) {
        out[key] = raw;
      } else {
        return null;
      }
    }
  }
  return out;
}

function parseStrictExtrusion(value: unknown): Scene3dExtrusionConfig | null {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, EXTRUSION_KEYS)) {
    return null;
  }
  const out: Scene3dExtrusionConfig = {};
  for (const key of ['depth', 'bevelThickness', 'bevelSize', 'bevelSegments'] as const) {
    if (Object.prototype.hasOwnProperty.call(value, key)) {
      const raw = value[key];
      if (raw === undefined) {
        out[key] = undefined;
      } else if (isValidFiniteBoundedNumber(raw, SCENE3D_BOUNDS.extrusion[key])) {
        out[key] = raw;
      } else {
        return null;
      }
    }
  }
  if (Object.prototype.hasOwnProperty.call(value, 'bevelEnabled')) {
    const raw = value.bevelEnabled;
    if (raw === undefined) {
      out.bevelEnabled = undefined;
    } else if (typeof raw === 'boolean') {
      out.bevelEnabled = raw;
    } else {
      return null;
    }
  }
  return out;
}

function parseStrictLighting(value: unknown): Scene3dLightingConfig | null {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, LIGHTING_KEYS)) {
    return null;
  }
  const out: Scene3dLightingConfig = {};
  for (const key of ['ambientIntensity', 'directionalIntensity'] as const) {
    if (Object.prototype.hasOwnProperty.call(value, key)) {
      const raw = value[key];
      if (raw === undefined) {
        out[key] = undefined;
      } else if (isValidFiniteBoundedNumber(raw, SCENE3D_BOUNDS.lighting[key])) {
        out[key] = raw;
      } else {
        return null;
      }
    }
  }
  return out;
}

function parseStrictPhysics(value: unknown): Scene3dPhysicsConfig | null {
  if (!isPlainRecord(value) || !hasOnlyAllowedKeys(value, PHYSICS_KEYS)) {
    return null;
  }
  const out: Scene3dPhysicsConfig = {};
  for (const key of SCALAR_PHYSICS_KEYS) {
    if (Object.prototype.hasOwnProperty.call(value, key)) {
      const raw = value[key];
      if (raw === undefined) {
        out[key] = undefined;
      } else if (isValidFiniteBoundedNumber(raw, SCENE3D_BOUNDS.physics[key])) {
        out[key] = raw;
      } else {
        return null;
      }
    }
  }
  for (const vecKey of ['explosionImpulseLeft', 'explosionImpulseRight'] as const) {
    if (Object.prototype.hasOwnProperty.call(value, vecKey)) {
      const raw = value[vecKey];
      if (raw === undefined) {
        out[vecKey] = undefined;
      } else {
        const parsedVec = parseStrictVector3(raw);
        if (!parsedVec) {
          return null;
        }
        out[vecKey] = parsedVec;
      }
    }
  }
  return out;
}

function parseStrictScene3dConfigObject(adapted: Record<string, unknown>): Scene3dConfig | null {
  if (!hasOnlyAllowedKeys(adapted, TOP_LEVEL_KEYS)) {
    return null;
  }

  if (
    Object.prototype.hasOwnProperty.call(adapted, 'schemaVersion') &&
    adapted.schemaVersion !== undefined &&
    adapted.schemaVersion !== 1
  ) {
    return null;
  }

  const out: Scene3dConfig = { schemaVersion: 1 };

  if (Object.prototype.hasOwnProperty.call(adapted, 'asset')) {
    const raw = adapted.asset;
    if (raw === undefined) {
      out.asset = undefined;
    } else if (typeof raw === 'string' && ASSET_ID_SET.has(raw)) {
      out.asset = raw as Scene3DAssetId;
    } else {
      return null;
    }
  }

  if (Object.prototype.hasOwnProperty.call(adapted, 'animation')) {
    const raw = adapted.animation;
    if (raw === undefined) {
      out.animation = undefined;
    } else if (typeof raw === 'string' && ANIMATION_ID_SET.has(raw)) {
      out.animation = raw as Scene3DAnimationId;
    } else {
      return null;
    }
  }

  if (Object.prototype.hasOwnProperty.call(adapted, 'lightingPreset')) {
    const raw = adapted.lightingPreset;
    if (raw === undefined) {
      out.lightingPreset = undefined;
    } else if (typeof raw === 'string' && LIGHTING_ID_SET.has(raw)) {
      out.lightingPreset = raw as Scene3DLightingId;
    } else {
      return null;
    }
  }

  if (Object.prototype.hasOwnProperty.call(adapted, 'backdrop')) {
    const raw = adapted.backdrop;
    if (raw === undefined) {
      out.backdrop = undefined;
    } else if (typeof raw === 'string' && BACKDROP_ID_SET.has(raw)) {
      out.backdrop = raw as Scene3DBackdropId;
    } else {
      return null;
    }
  }

  if (Object.prototype.hasOwnProperty.call(adapted, 'material')) {
    const raw = adapted.material;
    if (raw === undefined) {
      out.material = undefined;
    } else {
      const parsed = parseStrictMaterial(raw);
      if (!parsed) return null;
      out.material = parsed;
    }
  }

  if (Object.prototype.hasOwnProperty.call(adapted, 'extrusion')) {
    const raw = adapted.extrusion;
    if (raw === undefined) {
      out.extrusion = undefined;
    } else {
      const parsed = parseStrictExtrusion(raw);
      if (!parsed) return null;
      out.extrusion = parsed;
    }
  }

  if (Object.prototype.hasOwnProperty.call(adapted, 'lighting')) {
    const raw = adapted.lighting;
    if (raw === undefined) {
      out.lighting = undefined;
    } else {
      const parsed = parseStrictLighting(raw);
      if (!parsed) return null;
      out.lighting = parsed;
    }
  }

  if (Object.prototype.hasOwnProperty.call(adapted, 'physics')) {
    const raw = adapted.physics;
    if (raw === undefined) {
      out.physics = undefined;
    } else {
      const parsed = parseStrictPhysics(raw);
      if (!parsed) return null;
      out.physics = parsed;
    }
  }

  return out;
}

/**
 * Deterministically translates legacy `schemaVersion: 1` preset aliases and
 * legacy-valid wider numeric bounds on a raw `scene3dConfig` object into the
 * canonical shape without stripping unknown/unsafe keys (so strict validation
 * continues to reject raw mesh URLs, shaders, and scene graphs).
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
    for (const key of SCALAR_PHYSICS_KEYS) {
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
  canonicalSet: ReadonlySet<string>,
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

  const material = mergeDefinedObject(p.material as Record<string, unknown> | undefined, f.material as Record<string, unknown> | undefined) as Scene3dMaterialConfig | undefined;
  const extrusion = mergeDefinedObject(p.extrusion as Record<string, unknown> | undefined, f.extrusion as Record<string, unknown> | undefined) as Scene3dExtrusionConfig | undefined;
  const lighting = mergeDefinedObject(p.lighting as Record<string, unknown> | undefined, f.lighting as Record<string, unknown> | undefined) as Scene3dLightingConfig | undefined;

  const mergedLeft = mergeDefinedObject(
    p.physics?.explosionImpulseLeft as Record<string, unknown> | undefined,
    f.physics?.explosionImpulseLeft as Record<string, unknown> | undefined,
  ) as Scene3dVector3Config | undefined;
  const mergedRight = mergeDefinedObject(
    p.physics?.explosionImpulseRight as Record<string, unknown> | undefined,
    f.physics?.explosionImpulseRight as Record<string, unknown> | undefined,
  ) as Scene3dVector3Config | undefined;
  const rawPhysics = mergeDefinedObject(
    p.physics as Record<string, unknown> | undefined,
    f.physics as Record<string, unknown> | undefined,
  ) as Scene3dPhysicsConfig | undefined;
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
  const adapted = adaptLegacyScene3dObject(candidate);
  return parseStrictScene3dConfigObject(adapted) ?? { ...DEFAULT_SCENE3D_CONFIG };
}
