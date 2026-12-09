import { z } from 'zod';
import type { Scene3dConfig } from '../scene3d';
import { getPresetTokens, stripPresetDefaultTokens } from './presets';

const SCENE_3D_ASSET_IDS = [
  'extruded-heart',
  'interlocked-rings',
  'floral-crest',
  'monogram-medallion',
  'champagne-flutes',
] as const;

const SCENE_3D_ANIMATION_IDS = [
  'classic-spin',
  'gentle-float',
  'heartbeat-pulse',
  'waltz-orbit',
  'still-monument',
] as const;

const SCENE_3D_LIGHTING_IDS = [
  'candlelight-studio',
  'golden-hour-garden',
  'moonlit-ballroom',
  'minimal-gallery',
] as const;

const SCENE_3D_BACKDROP_IDS = [
  'starlight-noir',
  'blush-velvet',
  'champagne-mist',
  'midnight-petals',
] as const;

export type Scene3DAssetId = (typeof SCENE_3D_ASSET_IDS)[number];
export type Scene3DAnimationId = (typeof SCENE_3D_ANIMATION_IDS)[number];
export type Scene3DLightingId = (typeof SCENE_3D_LIGHTING_IDS)[number];
export type Scene3DBackdropId = (typeof SCENE_3D_BACKDROP_IDS)[number];

const Scene3DAssetSchema = z.enum(SCENE_3D_ASSET_IDS);
const Scene3DAnimationSchema = z.enum(SCENE_3D_ANIMATION_IDS);
const Scene3DLightingSchema = z.enum(SCENE_3D_LIGHTING_IDS);
const Scene3DBackdropSchema = z.enum(SCENE_3D_BACKDROP_IDS);

export const SCENE_3D_TOKEN_KEYS = {
  asset: '--3d-scene-asset',
  animation: '--3d-scene-animation',
  lighting: '--3d-scene-lighting',
  backdrop: '--3d-scene-backdrop',
} as const;

const SCENE_3D_ENUM_VALIDATORS: Record<string, z.ZodType<string>> = {
  [SCENE_3D_TOKEN_KEYS.asset]: Scene3DAssetSchema,
  [SCENE_3D_TOKEN_KEYS.animation]: Scene3DAnimationSchema,
  [SCENE_3D_TOKEN_KEYS.lighting]: Scene3DLightingSchema,
  [SCENE_3D_TOKEN_KEYS.backdrop]: Scene3DBackdropSchema,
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
  schema: z.ZodType<T>,
  raw: unknown,
  fallback: T,
): T {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  const parsed = schema.safeParse(trimmed);
  return parsed.success ? parsed.data : fallback;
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
      Scene3DAssetSchema,
      tokens?.[SCENE_3D_TOKEN_KEYS.asset],
      fallbackDefaults.asset,
    ),
    animation: parseEnumOrFallback(
      Scene3DAnimationSchema,
      tokens?.[SCENE_3D_TOKEN_KEYS.animation],
      fallbackDefaults.animation,
    ),
    lighting: parseEnumOrFallback(
      Scene3DLightingSchema,
      tokens?.[SCENE_3D_TOKEN_KEYS.lighting],
      fallbackDefaults.lighting,
    ),
    backdrop: parseEnumOrFallback(
      Scene3DBackdropSchema,
      tokens?.[SCENE_3D_TOKEN_KEYS.backdrop],
      fallbackDefaults.backdrop,
    ),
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

/**
 * Strict numeric and boolean bounds for all 27 `--3d-*` CSS theme tokens.
 * Enforced in both the Settings UI and server-side Zod validation to protect
 * mobile GPU/physics frame rates and visual cohesion.
 */
const SCENE_3D_TOKEN_BOUNDS: Record<string, Scene3DTokenBound> = {
  // Finish / Material
  '--3d-metalness': { type: 'number', min: 0, max: 1, step: 0.05 },
  '--3d-roughness': { type: 'number', min: 0, max: 1, step: 0.05 },
  '--3d-env-map-intensity': { type: 'number', min: 0, max: 3, step: 0.1 },

  // Lighting
  '--3d-light-ambient-intensity': { type: 'number', min: 0, max: 2, step: 0.1 },
  '--3d-light-directional-intensity': { type: 'number', min: 0, max: 3, step: 0.1 },

  // Shape / Extrusion
  '--3d-extrusion-depth': { type: 'number', min: 0.5, max: 2.5, step: 0.1 },
  '--3d-extrusion-bevel-enabled': { type: 'boolean' },
  '--3d-extrusion-bevel-thickness': { type: 'number', min: 0, max: 0.6, step: 0.05 },
  '--3d-extrusion-bevel-size': { type: 'number', min: 0, max: 0.5, step: 0.02 },
  '--3d-extrusion-bevel-segments': { type: 'number', min: 1, max: 8, step: 1, integer: true },

  // Motion / Physics
  '--3d-physics-idle-rotation-speed': { type: 'number', min: 0, max: 0.02, step: 0.001 },
  '--3d-physics-pulse-speed-idle': { type: 'number', min: 0, max: 3, step: 0.1 },
  '--3d-physics-pulse-speed-dragging': { type: 'number', min: 0, max: 10, step: 0.5 },
  '--3d-physics-pulse-scale-multiplier': { type: 'number', min: 0, max: 0.2, step: 0.01 },
  '--3d-physics-break-force-threshold': { type: 'number', min: 50, max: 500, step: 10 },
  '--3d-physics-accessibility-impulse': { type: 'number', min: 5, max: 50, step: 1 },
  '--3d-physics-drag-velocity-multiplier': { type: 'number', min: 5, max: 50, step: 1 },
  '--3d-physics-bump-impulse-y': { type: 'number', min: 0, max: 30, step: 1 },
  '--3d-physics-bump-impulse-random-multiplier': { type: 'number', min: 0, max: 30, step: 1 },
  '--3d-physics-explosion-impulse-left-x': { type: 'number', min: -50, max: 50, step: 1 },
  '--3d-physics-explosion-impulse-left-y': { type: 'number', min: -50, max: 50, step: 1 },
  '--3d-physics-explosion-impulse-left-z': { type: 'number', min: -50, max: 50, step: 1 },
  '--3d-physics-explosion-impulse-right-x': { type: 'number', min: -50, max: 50, step: 1 },
  '--3d-physics-explosion-impulse-right-y': { type: 'number', min: -50, max: 50, step: 1 },
  '--3d-physics-explosion-impulse-right-z': { type: 'number', min: -50, max: 50, step: 1 },
  '--3d-physics-explosion-torque-strength': { type: 'number', min: 0, max: 100, step: 5 },
  '--3d-physics-return-force-multiplier': { type: 'number', min: 1, max: 50, step: 1 },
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
        min: 0,
        max: 1,
        step: 0.05,
        format: 'percent',
        unitLabel: 'percent',
      },
      {
        tokenKey: '--3d-roughness',
        id: 'scene3d-roughness',
        label: 'Roughness',
        min: 0,
        max: 1,
        step: 0.05,
        format: 'percent',
        unitLabel: 'percent',
      },
      {
        tokenKey: '--3d-env-map-intensity',
        id: 'scene3d-env-reflection',
        label: 'Environment Reflection',
        min: 0,
        max: 3,
        step: 0.1,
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
        min: 0,
        max: 2,
        step: 0.1,
        format: 'decimal1',
        unitLabel: 'ambient intensity',
      },
      {
        tokenKey: '--3d-light-directional-intensity',
        id: 'scene3d-spotlight',
        label: 'Directional Spotlight',
        min: 0,
        max: 3,
        step: 0.1,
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
        min: 0.5,
        max: 2.5,
        step: 0.1,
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
        min: 0,
        max: 0.02,
        step: 0.001,
        format: 'decimal3',
        unitLabel: 'radians per frame',
      },
      {
        tokenKey: '--3d-physics-pulse-speed-idle',
        id: 'scene3d-pulse-speed',
        label: 'Pulse Speed',
        min: 0,
        max: 3,
        step: 0.1,
        format: 'decimal1',
        unitLabel: 'pulse speed',
      },
      {
        tokenKey: '--3d-physics-break-force-threshold',
        id: 'scene3d-break-sensitivity',
        label: 'Break Sensitivity',
        min: 50,
        max: 500,
        step: 10,
        format: 'integer',
        unitLabel: 'break force threshold',
      },
    ],
  },
];

const SCENE_3D_PRESET_TOKEN_KEY_SET = new Set<string>(Object.values(SCENE_3D_TOKEN_KEYS));

const LEGACY_ASSET_MAP: Record<NonNullable<Scene3dConfig['asset']>, Scene3DAssetId> = {
  heart: 'extruded-heart',
  rings: 'interlocked-rings',
  monogram: 'monogram-medallion',
  'floral-crest': 'floral-crest',
};

const LEGACY_ANIMATION_MAP: Record<NonNullable<Scene3dConfig['animation']>, Scene3DAnimationId> = {
  'gentle-float': 'gentle-float',
  pulse: 'heartbeat-pulse',
  'slow-spin': 'classic-spin',
  'interactive-physics': 'classic-spin',
  static: 'still-monument',
};

const LEGACY_LIGHTING_MAP: Record<
  NonNullable<Scene3dConfig['lightingPreset']>,
  Scene3DLightingId
> = {
  studio: 'candlelight-studio',
  'warm-sunset': 'golden-hour-garden',
  candlelight: 'candlelight-studio',
  'soft-daylight': 'minimal-gallery',
  'editorial-contrast': 'moonlit-ballroom',
};

const LEGACY_ENVIRONMENT_MAP: Partial<
  Record<NonNullable<Scene3dConfig['environmentPreset']>, Scene3DBackdropId>
> = {
  'warm-studio': 'starlight-noir',
  'sunset-glow': 'blush-velvet',
  'champagne-hall': 'champagne-mist',
  'minimal-softbox': 'starlight-noir',
};

/**
 * One-way adapter translating legacy `Scene3dConfig` preset IDs into canonical
 * `ThemeScene3D` IDs. Used strictly as a fallback when no corresponding
 * `--3d-scene-*` token exists in `themeTokens`.
 */
export function mapLegacyScene3dConfigToScene3D(
  legacy: Scene3dConfig | null | undefined,
): Partial<ThemeScene3D> {
  if (!legacy || typeof legacy !== 'object') {
    return {};
  }
  const asset =
    legacy.asset && legacy.asset in LEGACY_ASSET_MAP
      ? LEGACY_ASSET_MAP[legacy.asset]
      : undefined;
  const animation =
    legacy.animation && legacy.animation in LEGACY_ANIMATION_MAP
      ? LEGACY_ANIMATION_MAP[legacy.animation]
      : undefined;
  const lighting =
    legacy.lightingPreset && legacy.lightingPreset in LEGACY_LIGHTING_MAP
      ? LEGACY_LIGHTING_MAP[legacy.lightingPreset]
      : undefined;
  const backdrop = legacy.environmentPreset
    ? LEGACY_ENVIRONMENT_MAP[legacy.environmentPreset]
    : undefined;

  return {
    ...(asset ? { asset } : {}),
    ...(animation ? { animation } : {}),
    ...(lighting ? { lighting } : {}),
    ...(backdrop ? { backdrop } : {}),
  };
}

export function is3DTokenKey(key: string): boolean {
  return key.startsWith('--3d-');
}

export function is3DAppearanceTokenKey(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(SCENE_3D_TOKEN_BOUNDS, key);
}

export function is3DScenePresetTokenKey(key: string): boolean {
  return SCENE_3D_PRESET_TOKEN_KEY_SET.has(key);
}

export function validate3DTokenValue(key: string, value: string): string | null {
  if (!is3DTokenKey(key)) return null;

  const enumValidator = SCENE_3D_ENUM_VALIDATORS[key];
  if (enumValidator) {
    const result = enumValidator.safeParse(value.trim());
    if (!result.success) {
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
  unitLabel: string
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

export function serializeScene3DNumericToken(value: number, step: number): string {
  const decimals = step < 1 ? Math.max(0, String(step).split('.')[1]?.length ?? 0) : 0;
  const fixed = decimals > 0 ? value.toFixed(decimals) : String(Math.round(value));
  return decimals > 0 ? fixed.replace(/\.?0+$/, '') || '0' : fixed;
}

export function matchScene3DPreset(
  effectiveTokens: Record<string, string | undefined>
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

export function applyScene3DPresetTokens(
  currentTokens: Record<string, string> | undefined,
  presetId: Scene3DPresetId,
  activeThemePreset?: string | null
): Record<string, string> {
  const preset = SCENE_3D_PRESETS.find((p) => p.id === presetId);
  if (!preset) {
    return currentTokens ? { ...currentTokens } : {};
  }
  const merged: Record<string, string> = {
    ...(currentTokens || {}),
    ...preset.tokens,
  };
  return stripPresetDefaultTokens(merged, activeThemePreset);
}

export function clearScene3DStyleTokens(
  currentTokens: Record<string, string> | undefined
): Record<string, string> {
  const next: Record<string, string> = {};
  if (!currentTokens) return next;
  for (const [k, v] of Object.entries(currentTokens)) {
    if (!is3DAppearanceTokenKey(k)) {
      next[k] = v;
    }
  }
  return next;
}

export function clearScene3DPresetTokens(
  currentTokens: Record<string, string> | undefined
): Record<string, string> {
  const next: Record<string, string> = {};
  if (!currentTokens) return next;
  for (const [k, v] of Object.entries(currentTokens)) {
    if (!is3DScenePresetTokenKey(k)) {
      next[k] = v;
    }
  }
  return next;
}

export function resolveEffective3DTokens(
  activeThemePreset: string | null | undefined,
  customTokens: Record<string, string> | undefined
): Record<string, string> {
  const presetDefaults = getPresetTokens(activeThemePreset, 'light') as unknown as Record<
    string,
    unknown
  >;
  const resolved: Record<string, string> = {};
  for (const key of Object.keys(SCENE_3D_TOKEN_BOUNDS)) {
    const customVal = customTokens?.[key];
    if (typeof customVal === 'string' && customVal.trim() !== '') {
      resolved[key] = customVal;
    } else if (typeof presetDefaults[key] === 'string') {
      resolved[key] = presetDefaults[key] as string;
    }
  }
  const sceneDefaults = resolveScene3DConfig(presetDefaults, DEFAULT_SCENE_3D);
  const effectiveScene = resolveScene3DConfig(customTokens, sceneDefaults);
  resolved[SCENE_3D_TOKEN_KEYS.asset] = effectiveScene.asset;
  resolved[SCENE_3D_TOKEN_KEYS.animation] = effectiveScene.animation;
  resolved[SCENE_3D_TOKEN_KEYS.lighting] = effectiveScene.lighting;
  resolved[SCENE_3D_TOKEN_KEYS.backdrop] = effectiveScene.backdrop;
  return resolved;
}
