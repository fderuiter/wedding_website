import {
  DEFAULT_SCENE3D_CONFIG,
  SCENE3D_ANIMATION_IDS,
  SCENE3D_ASSET_IDS,
  SCENE3D_BACKDROP_IDS,
  SCENE3D_BOUNDS,
  SCENE3D_LIGHTING_IDS,
  extractScene3dConfigFromTokens,
  mergeScene3dConfigs,
  normalizeScene3dConfig,
  type NumericRange,
  type Scene3DAnimationId,
  type Scene3DAssetId,
  type Scene3DBackdropId,
  type Scene3DLightingId,
  type Scene3dConfig,
} from '../scene3dRuntime';
import { getPresetTokens } from './presets';

export type {
  Scene3DAssetId,
  Scene3DAnimationId,
  Scene3DLightingId,
  Scene3DBackdropId,
};

const SCENE_3D_ASSET_ALLOWLIST: ReadonlySet<string> = new Set<string>(SCENE3D_ASSET_IDS);
const SCENE_3D_ANIMATION_ALLOWLIST: ReadonlySet<string> = new Set<string>(SCENE3D_ANIMATION_IDS);
const SCENE_3D_LIGHTING_ALLOWLIST: ReadonlySet<string> = new Set<string>(SCENE3D_LIGHTING_IDS);
const SCENE_3D_BACKDROP_ALLOWLIST: ReadonlySet<string> = new Set<string>(SCENE3D_BACKDROP_IDS);

export const SCENE_3D_TOKEN_KEYS = {
  asset: '--3d-scene-asset',
  animation: '--3d-scene-animation',
  lighting: '--3d-scene-lighting',
  backdrop: '--3d-scene-backdrop',
} as const;

const SCENE_3D_ENUM_ALLOWLISTS: Record<string, ReadonlySet<string>> = {
  [SCENE_3D_TOKEN_KEYS.asset]: SCENE_3D_ASSET_ALLOWLIST,
  [SCENE_3D_TOKEN_KEYS.animation]: SCENE_3D_ANIMATION_ALLOWLIST,
  [SCENE_3D_TOKEN_KEYS.lighting]: SCENE_3D_LIGHTING_ALLOWLIST,
  [SCENE_3D_TOKEN_KEYS.backdrop]: SCENE_3D_BACKDROP_ALLOWLIST,
};

export type ThemeScene3D = {
  readonly asset: Scene3DAssetId;
  readonly animation: Scene3DAnimationId;
  readonly lighting: Scene3DLightingId;
  readonly backdrop: Scene3DBackdropId;
};

export const DEFAULT_SCENE_3D: ThemeScene3D = {
  asset: 'extruded-heart',
  animation: 'classic-spin',
  lighting: 'candlelight-studio',
  backdrop: 'starlight-noir',
};

function parseEnumOrFallback<T extends string>(
  allowlist: ReadonlySet<string>,
  raw: unknown,
  fallback: T,
): T {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  return allowlist.has(trimmed) ? (trimmed as T) : fallback;
}

export type Scene3DTokenSource = {
  '--3d-scene-asset'?: unknown;
  '--3d-scene-animation'?: unknown;
  '--3d-scene-lighting'?: unknown;
  '--3d-scene-backdrop'?: unknown;
};

export function resolveScene3DConfig(
  tokens: Scene3DTokenSource | null | undefined,
  fallbackDefaults: ThemeScene3D = DEFAULT_SCENE_3D,
): ThemeScene3D {
  return {
    asset: parseEnumOrFallback(
      SCENE_3D_ASSET_ALLOWLIST,
      tokens?.[SCENE_3D_TOKEN_KEYS.asset],
      fallbackDefaults.asset,
    ),
    animation: parseEnumOrFallback(
      SCENE_3D_ANIMATION_ALLOWLIST,
      tokens?.[SCENE_3D_TOKEN_KEYS.animation],
      fallbackDefaults.animation,
    ),
    lighting: parseEnumOrFallback(
      SCENE_3D_LIGHTING_ALLOWLIST,
      tokens?.[SCENE_3D_TOKEN_KEYS.lighting],
      fallbackDefaults.lighting,
    ),
    backdrop: parseEnumOrFallback(
      SCENE_3D_BACKDROP_ALLOWLIST,
      tokens?.[SCENE_3D_TOKEN_KEYS.backdrop],
      fallbackDefaults.backdrop,
    ),
  };
}

/**
 * Resolves the active `ThemeScene3D` preset selection with canonical
 * `scene3dConfig` taking precedence over legacy `--3d-scene-*` tokens,
 * falling back to the active theme preset and `DEFAULT_SCENE_3D`.
 */
export function resolveActiveScene3D(
  scene3dConfig: Scene3dConfig | null | undefined,
  legacyTokens: Scene3DTokenSource | null | undefined,
  activeThemePreset?: string | null,
): ThemeScene3D {
  const normalized = normalizeScene3dConfig(scene3dConfig);
  const presetDefaults = resolveScene3DConfig(
    getPresetTokens(activeThemePreset),
    DEFAULT_SCENE_3D,
  );
  const tokenFallback = resolveScene3DConfig(legacyTokens, presetDefaults);
  return {
    asset: normalized.asset ?? tokenFallback.asset,
    animation: normalized.animation ?? tokenFallback.animation,
    lighting: normalized.lightingPreset ?? tokenFallback.lighting,
    backdrop: normalized.backdrop ?? tokenFallback.backdrop,
  };
}

export type Scene3DPresetId =
  | 'classic-gold'
  | 'soft-rose'
  | 'crystal-minimal'
  | 'warm-candlelight';

interface Scene3DNumericBound {
  type: 'number';
  min: number;
  max: number;
  step: number;
  integer?: boolean;
}

interface Scene3DBooleanBound {
  type: 'boolean';
}

type Scene3DTokenBound = Scene3DNumericBound | Scene3DBooleanBound;

function numericBound(range: NumericRange): Scene3DNumericBound {
  return {
    type: 'number',
    min: range.min,
    max: range.max,
    step: range.step ?? 1,
    ...(range.integer ? { integer: true } : {}),
  };
}

/**
 * Strict numeric and boolean bounds for all 27 legacy `--3d-*` CSS theme tokens,
 * derived directly from the single canonical `SCENE3D_BOUNDS` table in `src/lib/scene3d.ts`.
 */
const SCENE_3D_TOKEN_BOUNDS: Record<string, Scene3DTokenBound> = {
  // Finish / Material
  '--3d-metalness': numericBound(SCENE3D_BOUNDS.material.metalness),
  '--3d-roughness': numericBound(SCENE3D_BOUNDS.material.roughness),
  '--3d-env-map-intensity': numericBound(SCENE3D_BOUNDS.material.envMapIntensity),

  // Lighting
  '--3d-light-ambient-intensity': numericBound(SCENE3D_BOUNDS.lighting.ambientIntensity),
  '--3d-light-directional-intensity': numericBound(SCENE3D_BOUNDS.lighting.directionalIntensity),

  // Shape / Extrusion
  '--3d-extrusion-depth': numericBound(SCENE3D_BOUNDS.extrusion.depth),
  '--3d-extrusion-bevel-enabled': { type: 'boolean' },
  '--3d-extrusion-bevel-thickness': numericBound(SCENE3D_BOUNDS.extrusion.bevelThickness),
  '--3d-extrusion-bevel-size': numericBound(SCENE3D_BOUNDS.extrusion.bevelSize),
  '--3d-extrusion-bevel-segments': numericBound(SCENE3D_BOUNDS.extrusion.bevelSegments),

  // Motion / Physics
  '--3d-physics-idle-rotation-speed': numericBound(SCENE3D_BOUNDS.physics.idleRotationSpeed),
  '--3d-physics-pulse-speed-idle': numericBound(SCENE3D_BOUNDS.physics.pulseSpeedIdle),
  '--3d-physics-pulse-speed-dragging': numericBound(SCENE3D_BOUNDS.physics.pulseSpeedDragging),
  '--3d-physics-pulse-scale-multiplier': numericBound(SCENE3D_BOUNDS.physics.pulseScaleMultiplier),
  '--3d-physics-break-force-threshold': numericBound(SCENE3D_BOUNDS.physics.breakForceThreshold),
  '--3d-physics-accessibility-impulse': numericBound(SCENE3D_BOUNDS.physics.accessibilityImpulse),
  '--3d-physics-drag-velocity-multiplier': numericBound(SCENE3D_BOUNDS.physics.dragVelocityMultiplier),
  '--3d-physics-bump-impulse-y': numericBound(SCENE3D_BOUNDS.physics.bumpImpulseY),
  '--3d-physics-bump-impulse-random-multiplier': numericBound(
    SCENE3D_BOUNDS.physics.bumpImpulseRandomMultiplier,
  ),
  '--3d-physics-explosion-impulse-left-x': numericBound(SCENE3D_BOUNDS.physics.explosionImpulseAxis),
  '--3d-physics-explosion-impulse-left-y': numericBound(SCENE3D_BOUNDS.physics.explosionImpulseAxis),
  '--3d-physics-explosion-impulse-left-z': numericBound(SCENE3D_BOUNDS.physics.explosionImpulseAxis),
  '--3d-physics-explosion-impulse-right-x': numericBound(SCENE3D_BOUNDS.physics.explosionImpulseAxis),
  '--3d-physics-explosion-impulse-right-y': numericBound(SCENE3D_BOUNDS.physics.explosionImpulseAxis),
  '--3d-physics-explosion-impulse-right-z': numericBound(SCENE3D_BOUNDS.physics.explosionImpulseAxis),
  '--3d-physics-explosion-torque-strength': numericBound(SCENE3D_BOUNDS.physics.explosionTorqueStrength),
  '--3d-physics-return-force-multiplier': numericBound(SCENE3D_BOUNDS.physics.returnForceMultiplier),
};

export interface Scene3DPreset {
  id: Scene3DPresetId;
  name: string;
  subtitle: string;
  description: string;
  swatchBgClass: string;
  swatchBorderClass: string;
  swatchIconClass: string;
  tokens: Record<string, string>;
}

export const SCENE_3D_PRESETS: Scene3DPreset[] = [
  {
    id: 'classic-gold',
    name: 'Classic Gold',
    subtitle: 'Warm metallic',
    description: 'Polished heirloom gold with crisp specular highlights and balanced studio light.',
    swatchBgClass: 'bg-amber-100 dark:bg-amber-950/60',
    swatchBorderClass: 'border-amber-300 dark:border-amber-700',
    swatchIconClass: 'text-amber-700 dark:text-amber-300',
    tokens: {
      '--3d-metalness': '0.85',
      '--3d-roughness': '0.2',
      '--3d-env-map-intensity': '1.3',
      '--3d-light-ambient-intensity': '0.8',
      '--3d-light-directional-intensity': '1.6',
      '--3d-extrusion-depth': '1.3',
      '--3d-extrusion-bevel-enabled': 'true',
      '--3d-extrusion-bevel-thickness': '0.25',
      '--3d-extrusion-bevel-size': '0.18',
      '--3d-extrusion-bevel-segments': '4',
      '--3d-physics-idle-rotation-speed': '0.002',
      '--3d-physics-pulse-speed-idle': '1',
      '--3d-physics-break-force-threshold': '200',
    },
  },
  {
    id: 'soft-rose',
    name: 'Soft Rose',
    subtitle: 'Blush satin',
    description: 'Velvety satin finish with soft ambient fill and gentle, unhurried motion.',
    swatchBgClass: 'bg-rose-100 dark:bg-rose-950/60',
    swatchBorderClass: 'border-rose-300 dark:border-rose-700',
    swatchIconClass: 'text-rose-700 dark:text-rose-300',
    tokens: {
      '--3d-metalness': '0.35',
      '--3d-roughness': '0.45',
      '--3d-env-map-intensity': '1',
      '--3d-light-ambient-intensity': '1',
      '--3d-light-directional-intensity': '1.3',
      '--3d-extrusion-depth': '1.4',
      '--3d-extrusion-bevel-enabled': 'true',
      '--3d-extrusion-bevel-thickness': '0.3',
      '--3d-extrusion-bevel-size': '0.22',
      '--3d-extrusion-bevel-segments': '5',
      '--3d-physics-idle-rotation-speed': '0.0015',
      '--3d-physics-pulse-speed-idle': '0.8',
      '--3d-physics-break-force-threshold': '240',
    },
  },
  {
    id: 'crystal-minimal',
    name: 'Crystal Minimal',
    subtitle: 'Clear glass',
    description: 'Sleek, high-reflection silhouette with slender extrusion and subtle movement.',
    swatchBgClass: 'bg-sky-100 dark:bg-sky-950/60',
    swatchBorderClass: 'border-sky-300 dark:border-sky-700',
    swatchIconClass: 'text-sky-700 dark:text-sky-300',
    tokens: {
      '--3d-metalness': '0.15',
      '--3d-roughness': '0.1',
      '--3d-env-map-intensity': '2',
      '--3d-light-ambient-intensity': '1.1',
      '--3d-light-directional-intensity': '1.8',
      '--3d-extrusion-depth': '1',
      '--3d-extrusion-bevel-enabled': 'true',
      '--3d-extrusion-bevel-thickness': '0.15',
      '--3d-extrusion-bevel-size': '0.12',
      '--3d-extrusion-bevel-segments': '4',
      '--3d-physics-idle-rotation-speed': '0.001',
      '--3d-physics-pulse-speed-idle': '0.6',
      '--3d-physics-break-force-threshold': '180',
    },
  },
  {
    id: 'warm-candlelight',
    name: 'Warm Candlelight',
    subtitle: 'Amber glow',
    description: 'Dramatic spotlight contrast with sculptural depth and lively celebratory pulse.',
    swatchBgClass: 'bg-orange-100 dark:bg-orange-950/60',
    swatchBorderClass: 'border-orange-300 dark:border-orange-700',
    swatchIconClass: 'text-orange-700 dark:text-orange-300',
    tokens: {
      '--3d-metalness': '0.7',
      '--3d-roughness': '0.3',
      '--3d-env-map-intensity': '1.4',
      '--3d-light-ambient-intensity': '0.6',
      '--3d-light-directional-intensity': '2.1',
      '--3d-extrusion-depth': '1.5',
      '--3d-extrusion-bevel-enabled': 'true',
      '--3d-extrusion-bevel-thickness': '0.28',
      '--3d-extrusion-bevel-size': '0.2',
      '--3d-extrusion-bevel-segments': '4',
      '--3d-physics-idle-rotation-speed': '0.0025',
      '--3d-physics-pulse-speed-idle': '1.2',
      '--3d-physics-break-force-threshold': '220',
    },
  },
];

export type Scene3DSliderFormat = 'percent' | 'decimal1' | 'decimal3' | 'integer';

interface Scene3DSliderControl {
  tokenKey: string;
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  format: Scene3DSliderFormat;
  unitLabel: string;
}

export interface Scene3DControlGroup {
  id: 'finish' | 'lighting' | 'shape' | 'motion';
  title: string;
  sliders: Scene3DSliderControl[];
}

export const SCENE_3D_CONTROL_GROUPS: Scene3DControlGroup[] = [
  {
    id: 'finish',
    title: 'Finish',
    sliders: [
      {
        tokenKey: '--3d-metalness',
        id: 'scene3d-metalness',
        label: 'Metalness',
        min: SCENE3D_BOUNDS.material.metalness.min,
        max: SCENE3D_BOUNDS.material.metalness.max,
        step: SCENE3D_BOUNDS.material.metalness.step,
        format: 'percent',
        unitLabel: 'percent',
      },
      {
        tokenKey: '--3d-roughness',
        id: 'scene3d-roughness',
        label: 'Roughness',
        min: SCENE3D_BOUNDS.material.roughness.min,
        max: SCENE3D_BOUNDS.material.roughness.max,
        step: SCENE3D_BOUNDS.material.roughness.step,
        format: 'percent',
        unitLabel: 'percent',
      },
      {
        tokenKey: '--3d-env-map-intensity',
        id: 'scene3d-env-reflection',
        label: 'Environment Reflection',
        min: SCENE3D_BOUNDS.material.envMapIntensity.min,
        max: SCENE3D_BOUNDS.material.envMapIntensity.max,
        step: SCENE3D_BOUNDS.material.envMapIntensity.step,
        format: 'decimal1',
        unitLabel: 'reflection intensity',
      },
    ],
  },
  {
    id: 'lighting',
    title: 'Lighting',
    sliders: [
      {
        tokenKey: '--3d-light-ambient-intensity',
        id: 'scene3d-ambient-light',
        label: 'Ambient Light',
        min: SCENE3D_BOUNDS.lighting.ambientIntensity.min,
        max: SCENE3D_BOUNDS.lighting.ambientIntensity.max,
        step: SCENE3D_BOUNDS.lighting.ambientIntensity.step,
        format: 'decimal1',
        unitLabel: 'ambient intensity',
      },
      {
        tokenKey: '--3d-light-directional-intensity',
        id: 'scene3d-spotlight',
        label: 'Directional Spotlight',
        min: SCENE3D_BOUNDS.lighting.directionalIntensity.min,
        max: SCENE3D_BOUNDS.lighting.directionalIntensity.max,
        step: SCENE3D_BOUNDS.lighting.directionalIntensity.step,
        format: 'decimal1',
        unitLabel: 'spotlight intensity',
      },
    ],
  },
  {
    id: 'shape',
    title: 'Shape',
    sliders: [
      {
        tokenKey: '--3d-extrusion-depth',
        id: 'scene3d-extrusion-depth',
        label: 'Extrusion Depth',
        min: SCENE3D_BOUNDS.extrusion.depth.min,
        max: SCENE3D_BOUNDS.extrusion.depth.max,
        step: SCENE3D_BOUNDS.extrusion.depth.step,
        format: 'decimal1',
        unitLabel: 'depth units',
      },
    ],
  },
  {
    id: 'motion',
    title: 'Motion',
    sliders: [
      {
        tokenKey: '--3d-physics-idle-rotation-speed',
        id: 'scene3d-idle-spin',
        label: 'Idle Spin',
        min: SCENE3D_BOUNDS.physics.idleRotationSpeed.min,
        max: SCENE3D_BOUNDS.physics.idleRotationSpeed.max,
        step: SCENE3D_BOUNDS.physics.idleRotationSpeed.step,
        format: 'decimal3',
        unitLabel: 'radians per frame',
      },
      {
        tokenKey: '--3d-physics-pulse-speed-idle',
        id: 'scene3d-pulse-speed',
        label: 'Pulse Speed',
        min: SCENE3D_BOUNDS.physics.pulseSpeedIdle.min,
        max: SCENE3D_BOUNDS.physics.pulseSpeedIdle.max,
        step: SCENE3D_BOUNDS.physics.pulseSpeedIdle.step,
        format: 'decimal1',
        unitLabel: 'pulse speed',
      },
      {
        tokenKey: '--3d-physics-break-force-threshold',
        id: 'scene3d-break-sensitivity',
        label: 'Break Sensitivity',
        min: SCENE3D_BOUNDS.physics.breakForceThreshold.min,
        max: SCENE3D_BOUNDS.physics.breakForceThreshold.max,
        step: SCENE3D_BOUNDS.physics.breakForceThreshold.step,
        format: 'integer',
        unitLabel: 'break force threshold',
      },
    ],
  },
];

export function is3DTokenKey(key: string): boolean {
  return key.startsWith('--3d-');
}

export function is3DAppearanceTokenKey(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(SCENE_3D_TOKEN_BOUNDS, key);
}

function is3DScenePresetTokenKey(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(SCENE_3D_ENUM_ALLOWLISTS, key);
}

export function validate3DTokenValue(key: string, value: string): string | null {
  if (!is3DTokenKey(key)) return null;

  const enumAllowlist = SCENE_3D_ENUM_ALLOWLISTS[key];
  if (enumAllowlist) {
    if (!enumAllowlist.has(value.trim())) {
      return `Invalid 3D scene preset value for ${key}.`;
    }
    return null;
  }

  const bound = SCENE_3D_TOKEN_BOUNDS[key];
  if (!bound) {
    return `Unsupported 3D theme token "${key}".`;
  }

  const trimmed = value.trim();
  if (bound.type === 'boolean') {
    const lower = trimmed.toLowerCase();
    if (lower !== 'true' && lower !== 'false') {
      return `Invalid value for ${key}. Expected "true" or "false".`;
    }
    return null;
  }

  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return `Invalid numeric value for ${key}. Must be between ${bound.min} and ${bound.max}.`;
  }

  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return `Invalid numeric value for ${key}. Must be between ${bound.min} and ${bound.max}.`;
  }

  if (bound.integer && !Number.isInteger(parsed)) {
    return `Invalid integer value for ${key}. Must be a whole number between ${bound.min} and ${bound.max}.`;
  }

  if (parsed < bound.min || parsed > bound.max) {
    return `Value for ${key} (${parsed}) is out of bounds. Must be between ${bound.min} and ${bound.max}.`;
  }

  return null;
}

export function clamp3DTokenNumber(key: string, value: number): number {
  const bound = SCENE_3D_TOKEN_BOUNDS[key];
  if (!bound || bound.type !== 'number' || !Number.isFinite(value)) {
    return value;
  }
  const clamped = Math.min(bound.max, Math.max(bound.min, value));
  return bound.integer ? Math.round(clamped) : clamped;
}

export function formatScene3DSliderValue(value: number, format: Scene3DSliderFormat): string {
  switch (format) {
    case 'percent':
      return `${Math.round(value * 100)}%`;
    case 'decimal1':
      return value.toFixed(1);
    case 'decimal3':
      return value.toFixed(3);
    case 'integer':
      return String(Math.round(value));
  }
}

export function formatScene3DAriaValueText(
  value: number,
  format: Scene3DSliderFormat,
  unitLabel: string,
): string {
  switch (format) {
    case 'percent':
      return `${Math.round(value * 100)} ${unitLabel}`;
    case 'decimal1':
      return `${value.toFixed(1)} ${unitLabel}`;
    case 'decimal3':
      return `${value.toFixed(3)} ${unitLabel}`;
    case 'integer':
      return `${Math.round(value)} ${unitLabel}`;
  }
}

function serializeScene3DNumericToken(value: number, step: number): string {
  const decimals = step < 1 ? Math.max(0, String(step).split('.')[1]?.length ?? 0) : 0;
  const fixed = decimals > 0 ? value.toFixed(decimals) : String(Math.round(value));
  return decimals > 0 ? fixed.replace(/\.?0+$/, '') || '0' : fixed;
}

function readScene3dConfigValueAsToken(
  config: Scene3dConfig,
  tokenKey: string,
): string | undefined {
  const bound = SCENE_3D_TOKEN_BOUNDS[tokenKey];
  if (!bound) return undefined;

  const formatNum = (val: number | undefined): string | undefined => {
    if (val === undefined || !Number.isFinite(val)) return undefined;
    return bound.type === 'number' ? serializeScene3DNumericToken(val, bound.step) : undefined;
  };

  switch (tokenKey) {
    case '--3d-metalness':
      return formatNum(config.material?.metalness);
    case '--3d-roughness':
      return formatNum(config.material?.roughness);
    case '--3d-env-map-intensity':
      return formatNum(config.material?.envMapIntensity);
    case '--3d-light-ambient-intensity':
      return formatNum(config.lighting?.ambientIntensity);
    case '--3d-light-directional-intensity':
      return formatNum(config.lighting?.directionalIntensity);
    case '--3d-extrusion-depth':
      return formatNum(config.extrusion?.depth);
    case '--3d-extrusion-bevel-enabled':
      return config.extrusion?.bevelEnabled !== undefined
        ? String(config.extrusion.bevelEnabled)
        : undefined;
    case '--3d-extrusion-bevel-thickness':
      return formatNum(config.extrusion?.bevelThickness);
    case '--3d-extrusion-bevel-size':
      return formatNum(config.extrusion?.bevelSize);
    case '--3d-extrusion-bevel-segments':
      return formatNum(config.extrusion?.bevelSegments);
    case '--3d-physics-idle-rotation-speed':
      return formatNum(config.physics?.idleRotationSpeed);
    case '--3d-physics-pulse-speed-idle':
      return formatNum(config.physics?.pulseSpeedIdle);
    case '--3d-physics-pulse-speed-dragging':
      return formatNum(config.physics?.pulseSpeedDragging);
    case '--3d-physics-pulse-scale-multiplier':
      return formatNum(config.physics?.pulseScaleMultiplier);
    case '--3d-physics-break-force-threshold':
      return formatNum(config.physics?.breakForceThreshold);
    case '--3d-physics-accessibility-impulse':
      return formatNum(config.physics?.accessibilityImpulse);
    case '--3d-physics-drag-velocity-multiplier':
      return formatNum(config.physics?.dragVelocityMultiplier);
    case '--3d-physics-bump-impulse-y':
      return formatNum(config.physics?.bumpImpulseY);
    case '--3d-physics-bump-impulse-random-multiplier':
      return formatNum(config.physics?.bumpImpulseRandomMultiplier);
    case '--3d-physics-explosion-impulse-left-x':
      return formatNum(config.physics?.explosionImpulseLeft?.x);
    case '--3d-physics-explosion-impulse-left-y':
      return formatNum(config.physics?.explosionImpulseLeft?.y);
    case '--3d-physics-explosion-impulse-left-z':
      return formatNum(config.physics?.explosionImpulseLeft?.z);
    case '--3d-physics-explosion-impulse-right-x':
      return formatNum(config.physics?.explosionImpulseRight?.x);
    case '--3d-physics-explosion-impulse-right-y':
      return formatNum(config.physics?.explosionImpulseRight?.y);
    case '--3d-physics-explosion-impulse-right-z':
      return formatNum(config.physics?.explosionImpulseRight?.z);
    case '--3d-physics-explosion-torque-strength':
      return formatNum(config.physics?.explosionTorqueStrength);
    case '--3d-physics-return-force-multiplier':
      return formatNum(config.physics?.returnForceMultiplier);
    default:
      return undefined;
  }
}

export function matchScene3DPreset(
  effectiveTokens: Record<string, string | undefined>,
): Scene3DPresetId | null {
  for (const preset of SCENE_3D_PRESETS) {
    let allMatch = true;
    for (const [tokenKey, presetVal] of Object.entries(preset.tokens)) {
      const currentVal = effectiveTokens[tokenKey];
      const bound = SCENE_3D_TOKEN_BOUNDS[tokenKey];
      if (bound?.type === 'boolean') {
        if ((currentVal ?? '').trim().toLowerCase() !== presetVal.toLowerCase()) {
          allMatch = false;
          break;
        }
      } else {
        const currentNum = Number(currentVal);
        const presetNum = Number(presetVal);
        if (!Number.isFinite(currentNum) || Math.abs(currentNum - presetNum) > 0.0005) {
          allMatch = false;
          break;
        }
      }
    }
    if (allMatch) {
      return preset.id;
    }
  }
  return null;
}

function stripPresetDefaultAppearanceFromConfig(
  config: Scene3dConfig,
  activeThemePreset?: string | null,
): Scene3dConfig {
  const presetTokens = getPresetTokens(activeThemePreset, 'light') as unknown as Record<
    string,
    unknown
  >;
  const presetConfig = extractScene3dConfigFromTokens(presetTokens);

  const filterSection = <T extends Record<string, unknown>>(
    section: T | undefined,
    presetSection: T | undefined,
  ): T | undefined => {
    if (!section) return undefined;
    const next: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(section)) {
      if (val === undefined) continue;
      const defaultVal = presetSection?.[key];
      if (typeof val === 'number' && typeof defaultVal === 'number') {
        if (Math.abs(val - defaultVal) > 0.00001) {
          next[key] = val;
        }
      } else if (val !== defaultVal) {
        next[key] = val;
      }
    }
    return Object.keys(next).length > 0 ? (next as T) : undefined;
  };

  const material = filterSection(config.material, presetConfig.material);
  const extrusion = filterSection(config.extrusion, presetConfig.extrusion);
  const lighting = filterSection(config.lighting, presetConfig.lighting);

  let physics: Scene3dConfig['physics'];
  if (config.physics) {
    const { explosionImpulseLeft, explosionImpulseRight, ...scalarPhysics } = config.physics;
    const {
      explosionImpulseLeft: presetLeft,
      explosionImpulseRight: presetRight,
      ...presetScalarPhysics
    } = presetConfig.physics ?? {};
    const filteredScalar = filterSection(scalarPhysics, presetScalarPhysics);
    const filteredLeft = filterSection(explosionImpulseLeft, presetLeft);
    const filteredRight = filterSection(explosionImpulseRight, presetRight);
    const combined = {
      ...(filteredScalar ?? {}),
      ...(filteredLeft ? { explosionImpulseLeft: filteredLeft } : {}),
      ...(filteredRight ? { explosionImpulseRight: filteredRight } : {}),
    };
    if (Object.keys(combined).length > 0) {
      physics = combined;
    }
  }

  return {
    schemaVersion: 1,
    ...(config.asset !== undefined ? { asset: config.asset } : {}),
    ...(config.animation !== undefined ? { animation: config.animation } : {}),
    ...(config.lightingPreset !== undefined ? { lightingPreset: config.lightingPreset } : {}),
    ...(config.backdrop !== undefined ? { backdrop: config.backdrop } : {}),
    ...(material ? { material } : {}),
    ...(extrusion ? { extrusion } : {}),
    ...(lighting ? { lighting } : {}),
    ...(physics ? { physics } : {}),
  };
}

export function hasCustomScene3dAppearance(
  scene3dConfig: Scene3dConfig | null | undefined,
  legacyTokens?: Record<string, string>,
): boolean {
  const normalized = normalizeScene3dConfig(scene3dConfig);
  const hasConfigAppearance = Boolean(
    (normalized.material && Object.keys(normalized.material).length > 0) ||
      (normalized.extrusion && Object.keys(normalized.extrusion).length > 0) ||
      (normalized.lighting && Object.keys(normalized.lighting).length > 0) ||
      (normalized.physics && Object.keys(normalized.physics).length > 0),
  );
  if (hasConfigAppearance) return true;
  if (!legacyTokens) return false;
  return Object.keys(legacyTokens).some((key) => is3DAppearanceTokenKey(key));
}

export function hasCustomScene3dPresets(
  scene3dConfig: Scene3dConfig | null | undefined,
  legacyTokens?: Record<string, string>,
): boolean {
  const normalized = normalizeScene3dConfig(scene3dConfig);
  const hasConfigPresets = Boolean(
    normalized.asset !== undefined ||
      normalized.animation !== undefined ||
      normalized.lightingPreset !== undefined ||
      normalized.backdrop !== undefined,
  );
  if (hasConfigPresets) return true;
  if (!legacyTokens) return false;
  return Object.keys(legacyTokens).some((key) => is3DScenePresetTokenKey(key));
}

export function applyScene3DPresetToConfig(
  currentConfig: Scene3dConfig | null | undefined,
  presetId: Scene3DPresetId,
  activeThemePreset?: string | null,
  legacyTokens?: Record<string, string>,
): Scene3dConfig {
  const baseConfig = mergeScene3dConfigs(
    normalizeScene3dConfig(currentConfig),
    extractScene3dConfigFromTokens(legacyTokens),
  );
  const preset = SCENE_3D_PRESETS.find((p) => p.id === presetId);
  if (!preset) {
    return baseConfig;
  }
  const presetPatch = extractScene3dConfigFromTokens(preset.tokens);
  const merged = mergeScene3dConfigs(presetPatch, baseConfig);
  return stripPresetDefaultAppearanceFromConfig(merged, activeThemePreset);
}

export function stripPresetDefaultScenePresetsFromConfig(
  config: Scene3dConfig,
  activeThemePreset?: string | null,
): Scene3dConfig {
  const presetSceneDefaults = resolveScene3DConfig(
    getPresetTokens(activeThemePreset, 'light'),
    DEFAULT_SCENE_3D,
  );
  const {
    asset,
    animation,
    lightingPreset,
    backdrop,
    ...rest
  } = config;
  return {
    ...rest,
    schemaVersion: 1,
    ...(asset !== undefined && asset !== presetSceneDefaults.asset ? { asset } : {}),
    ...(animation !== undefined && animation !== presetSceneDefaults.animation
      ? { animation }
      : {}),
    ...(lightingPreset !== undefined && lightingPreset !== presetSceneDefaults.lighting
      ? { lightingPreset }
      : {}),
    ...(backdrop !== undefined && backdrop !== presetSceneDefaults.backdrop ? { backdrop } : {}),
  };
}

export function updateScene3dConfigFromTokenKey(
  currentConfig: Scene3dConfig | null | undefined,
  tokenKey: string,
  tokenValue: string,
  activeThemePreset?: string | null,
  legacyTokens?: Record<string, string>,
): Scene3dConfig {
  const baseConfig = mergeScene3dConfigs(
    normalizeScene3dConfig(currentConfig),
    extractScene3dConfigFromTokens(legacyTokens),
  );
  const patch = extractScene3dConfigFromTokens({ [tokenKey]: tokenValue });
  const merged = mergeScene3dConfigs(patch, baseConfig);
  const stripped = stripPresetDefaultAppearanceFromConfig(merged, activeThemePreset);

  if (!is3DScenePresetTokenKey(tokenKey)) {
    return stripped;
  }

  return stripPresetDefaultScenePresetsFromConfig(stripped, activeThemePreset);
}

export function clearScene3dAppearanceConfig(
  currentConfig: Scene3dConfig | null | undefined,
  legacyTokens?: Record<string, string>,
): Scene3dConfig {
  const baseConfig = mergeScene3dConfigs(
    normalizeScene3dConfig(currentConfig),
    extractScene3dConfigFromTokens(legacyTokens),
  );
  return {
    ...DEFAULT_SCENE3D_CONFIG,
    ...(baseConfig.asset !== undefined ? { asset: baseConfig.asset } : {}),
    ...(baseConfig.animation !== undefined ? { animation: baseConfig.animation } : {}),
    ...(baseConfig.lightingPreset !== undefined
      ? { lightingPreset: baseConfig.lightingPreset }
      : {}),
    ...(baseConfig.backdrop !== undefined ? { backdrop: baseConfig.backdrop } : {}),
  };
}

export function clearScene3dPresetsConfig(
  currentConfig: Scene3dConfig | null | undefined,
  legacyTokens?: Record<string, string>,
): Scene3dConfig {
  const baseConfig = mergeScene3dConfigs(
    normalizeScene3dConfig(currentConfig),
    extractScene3dConfigFromTokens(legacyTokens),
  );
  return {
    ...DEFAULT_SCENE3D_CONFIG,
    ...(baseConfig.material ? { material: baseConfig.material } : {}),
    ...(baseConfig.extrusion ? { extrusion: baseConfig.extrusion } : {}),
    ...(baseConfig.lighting ? { lighting: baseConfig.lighting } : {}),
    ...(baseConfig.physics ? { physics: baseConfig.physics } : {}),
  };
}

export function resolveEffective3DTokens(
  activeThemePreset: string | null | undefined,
  customTokens: Record<string, string> | undefined,
  scene3dConfig?: Scene3dConfig | null,
): Record<string, string> {
  const normalizedConfig = normalizeScene3dConfig(scene3dConfig);
  const presetDefaults = getPresetTokens(activeThemePreset, 'light') as unknown as Record<
    string,
    unknown
  >;
  const resolved: Record<string, string> = {};
  for (const key of Object.keys(SCENE_3D_TOKEN_BOUNDS)) {
    const configVal = readScene3dConfigValueAsToken(normalizedConfig, key);
    const customVal = customTokens?.[key];
    if (configVal !== undefined) {
      resolved[key] = configVal;
    } else if (typeof customVal === 'string' && customVal.trim() !== '') {
      resolved[key] = customVal;
    } else if (typeof presetDefaults[key] === 'string') {
      resolved[key] = presetDefaults[key] as string;
    }
  }
  const effectiveScene = resolveActiveScene3D(scene3dConfig, customTokens, activeThemePreset);
  resolved[SCENE_3D_TOKEN_KEYS.asset] = effectiveScene.asset;
  resolved[SCENE_3D_TOKEN_KEYS.animation] = effectiveScene.animation;
  resolved[SCENE_3D_TOKEN_KEYS.lighting] = effectiveScene.lighting;
  resolved[SCENE_3D_TOKEN_KEYS.backdrop] = effectiveScene.backdrop;
  return resolved;
}
