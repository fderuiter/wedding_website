import { z } from 'zod';

export const SCENE_3D_ASSET_IDS = [
  'extruded-heart',
  'interlocked-rings',
  'floral-crest',
  'monogram-medallion',
  'champagne-flutes',
] as const;

export const SCENE_3D_ANIMATION_IDS = [
  'classic-spin',
  'gentle-float',
  'heartbeat-pulse',
  'waltz-orbit',
  'still-monument',
] as const;

export const SCENE_3D_LIGHTING_IDS = [
  'candlelight-studio',
  'golden-hour-garden',
  'moonlit-ballroom',
  'minimal-gallery',
] as const;

export const SCENE_3D_BACKDROP_IDS = [
  'starlight-noir',
  'blush-velvet',
  'champagne-mist',
  'midnight-petals',
] as const;

export type Scene3DAssetId = (typeof SCENE_3D_ASSET_IDS)[number];
export type Scene3DAnimationId = (typeof SCENE_3D_ANIMATION_IDS)[number];
export type Scene3DLightingId = (typeof SCENE_3D_LIGHTING_IDS)[number];
export type Scene3DBackdropId = (typeof SCENE_3D_BACKDROP_IDS)[number];

export const Scene3DAssetSchema = z.enum(SCENE_3D_ASSET_IDS);
export const Scene3DAnimationSchema = z.enum(SCENE_3D_ANIMATION_IDS);
export const Scene3DLightingSchema = z.enum(SCENE_3D_LIGHTING_IDS);
export const Scene3DBackdropSchema = z.enum(SCENE_3D_BACKDROP_IDS);

export const SCENE_3D_TOKEN_KEYS = {
  asset: '--3d-scene-asset',
  animation: '--3d-scene-animation',
  lighting: '--3d-scene-lighting',
  backdrop: '--3d-scene-backdrop',
} as const;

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
