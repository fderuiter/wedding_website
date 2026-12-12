import type {
  Scene3DAnimationId,
  Scene3DAssetId,
  Scene3DBackdropId,
  Scene3DLightingId,
} from './scene3d';

export interface Scene3DAssetPresetMeta {
  readonly id: Scene3DAssetId;
  readonly label: string;
  readonly description: string;
  readonly supportsExtrusionDepth: boolean;
  readonly supportsBevel: boolean;
  readonly breakable: boolean;
}

export interface Scene3DAnimationPresetMeta {
  readonly id: Scene3DAnimationId;
  readonly label: string;
  readonly description: string;
  readonly supportsIdleSpin: boolean;
  readonly supportsPulseSpeed: boolean;
}

export interface Scene3DLightingPresetMeta {
  readonly id: Scene3DLightingId;
  readonly label: string;
  readonly description: string;
  readonly swatchColors: readonly [string, string, string];
}

export interface Scene3DBackdropPresetMeta {
  readonly id: Scene3DBackdropId;
  readonly label: string;
  readonly description: string;
  readonly swatchGradient: string;
}

export const SCENE_3D_ASSET_METADATA: Record<Scene3DAssetId, Scene3DAssetPresetMeta> = {
  'extruded-heart': {
    id: 'extruded-heart',
    label: 'Extruded Heart',
    description: 'Sculpted dual-tone heart with break-apart shards.',
    supportsExtrusionDepth: true,
    supportsBevel: true,
    breakable: true,
  },
  'interlocked-rings': {
    id: 'interlocked-rings',
    label: 'Interlocked Rings',
    description: 'Twin metallic bands symbolizing eternal union.',
    supportsExtrusionDepth: false,
    supportsBevel: false,
    breakable: true,
  },
  'floral-crest': {
    id: 'floral-crest',
    label: 'Floral Crest',
    description: 'Scalloped botanical medallion in layered relief.',
    supportsExtrusionDepth: true,
    supportsBevel: true,
    breakable: false,
  },
  'monogram-medallion': {
    id: 'monogram-medallion',
    label: 'Monogram Medallion',
    description: 'Architectural wax-seal disc with framed rim.',
    supportsExtrusionDepth: true,
    supportsBevel: true,
    breakable: false,
  },
  'champagne-flutes': {
    id: 'champagne-flutes',
    label: 'Champagne Flutes',
    description: 'Toasting crystal flutes turned on a procedural lathe.',
    supportsExtrusionDepth: false,
    supportsBevel: false,
    breakable: true,
  },
};

export const SCENE_3D_ASSET_METADATA_LIST: readonly Scene3DAssetPresetMeta[] =
  Object.values(SCENE_3D_ASSET_METADATA);

export const SCENE_3D_ANIMATION_METADATA: Record<Scene3DAnimationId, Scene3DAnimationPresetMeta> = {
  'classic-spin': {
    id: 'classic-spin',
    label: 'Classic Spin',
    description: 'Steady showcase rotation with a gentle rhythmic pulse.',
    supportsIdleSpin: true,
    supportsPulseSpeed: true,
  },
  'gentle-float': {
    id: 'gentle-float',
    label: 'Gentle Float',
    description: 'Weightless vertical hover with slow contemplative drift.',
    supportsIdleSpin: true,
    supportsPulseSpeed: false,
  },
  'heartbeat-pulse': {
    id: 'heartbeat-pulse',
    label: 'Heartbeat Pulse',
    description: 'Double-beat romantic cadence with subtle shimmer tilt.',
    supportsIdleSpin: true,
    supportsPulseSpeed: true,
  },
  'waltz-orbit': {
    id: 'waltz-orbit',
    label: 'Waltz Orbit',
    description: 'Graceful three-axis dance sway with orbital elevation.',
    supportsIdleSpin: true,
    supportsPulseSpeed: false,
  },
  'still-monument': {
    id: 'still-monument',
    label: 'Still Monument',
    description: 'Serene gallery poise that moves only when you interact.',
    supportsIdleSpin: false,
    supportsPulseSpeed: false,
  },
};

export const SCENE_3D_ANIMATION_METADATA_LIST: readonly Scene3DAnimationPresetMeta[] =
  Object.values(SCENE_3D_ANIMATION_METADATA);

export const SCENE_3D_LIGHTING_METADATA: Record<Scene3DLightingId, Scene3DLightingPresetMeta> = {
  'candlelight-studio': {
    id: 'candlelight-studio',
    label: 'Candlelight Studio',
    description: 'Warm amber & champagne reflections for evening receptions.',
    swatchColors: ['#ffd6a5', '#ff9e6d', '#c77dff'],
  },
  'golden-hour-garden': {
    id: 'golden-hour-garden',
    label: 'Golden Hour Garden',
    description: 'Sun-drenched honey gold key light with soft rose fill.',
    swatchColors: ['#f9c74f', '#f4a261', '#f7cad0'],
  },
  'moonlit-ballroom': {
    id: 'moonlit-ballroom',
    label: 'Moonlit Ballroom',
    description: 'Cool silver-indigo specular highlights with violet rim.',
    swatchColors: ['#c8e7ff', '#8ea8ff', '#b388eb'],
  },
  'minimal-gallery': {
    id: 'minimal-gallery',
    label: 'Minimal Gallery',
    description: 'Crisp museum softboxes with neutral alabaster balance.',
    swatchColors: ['#ffffff', '#e5e7eb', '#cbd5e1'],
  },
};

export const SCENE_3D_LIGHTING_METADATA_LIST: readonly Scene3DLightingPresetMeta[] =
  Object.values(SCENE_3D_LIGHTING_METADATA);

export const SCENE_3D_BACKDROP_METADATA: Record<Scene3DBackdropId, Scene3DBackdropPresetMeta> = {
  'starlight-noir': {
    id: 'starlight-noir',
    label: 'Starlight Noir',
    description: 'Deep obsidian stage with warm rose-gold radial glow and starlight.',
    swatchGradient:
      'radial-gradient(circle at 45% 40%, #523d1a 0%, #24151a 52%, #0f0e11 100%)',
  },
  'blush-velvet': {
    id: 'blush-velvet',
    label: 'Blush Velvet',
    description: 'Romantic plum-rose ambiance with drifting soft petals.',
    swatchGradient:
      'radial-gradient(circle at 45% 40%, #9d4edd 0%, #7a284b 50%, #1d0c15 100%)',
  },
  'champagne-mist': {
    id: 'champagne-mist',
    label: 'Champagne Mist',
    description: 'Luminous bronze-ivory halo with rising golden embers.',
    swatchGradient:
      'radial-gradient(circle at 45% 40%, #c8a252 0%, #5a462b 52%, #181410 100%)',
  },
  'midnight-petals': {
    id: 'midnight-petals',
    label: 'Midnight Petals',
    description: 'Velvet indigo evening sky with drifting moonlit petals.',
    swatchGradient:
      'radial-gradient(circle at 45% 40%, #4f46e5 0%, #1e2952 52%, #090d1a 100%)',
  },
};

export const SCENE_3D_BACKDROP_METADATA_LIST: readonly Scene3DBackdropPresetMeta[] =
  Object.values(SCENE_3D_BACKDROP_METADATA);
