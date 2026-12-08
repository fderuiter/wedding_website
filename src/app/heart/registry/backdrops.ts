import type { Scene3DBackdropId } from '@/lib/theme/scene3d';

export const MAX_PARTICLE_COUNT = 250;

export type ParticleStyle = 'sparkles' | 'falling-petals' | 'rising-embers' | 'none';

interface BackdropPresetDefinition {
  id: Scene3DBackdropId;
  label: string;
  description: string;
  backgroundStyle: string;
  swatchGradient: string;
  particleStyle: ParticleStyle;
  particleCount: number;
  particleColor?: string;
  particleSize: number;
}

export const BACKDROP_REGISTRY: Record<Scene3DBackdropId, BackdropPresetDefinition> = {
  'starlight-noir': {
    id: 'starlight-noir',
    label: 'Starlight Noir',
    description: 'Deep obsidian stage with warm rose-gold radial glow and starlight.',
    backgroundStyle:
      'radial-gradient(circle at 50% 46%, rgba(212, 175, 55, 0.22) 0%, rgba(141, 29, 32, 0.14) 42%, #0f0e11 100%), #0f0e11',
    swatchGradient:
      'radial-gradient(circle at 45% 40%, #523d1a 0%, #24151a 52%, #0f0e11 100%)',
    particleStyle: 'sparkles',
    particleCount: 200,
    particleSize: 0.1,
  },
  'blush-velvet': {
    id: 'blush-velvet',
    label: 'Blush Velvet',
    description: 'Romantic plum-rose ambiance with drifting soft petals.',
    backgroundStyle:
      'radial-gradient(circle at 50% 45%, rgba(244, 114, 182, 0.28) 0%, rgba(92, 24, 54, 0.58) 48%, #160910 100%), #160910',
    swatchGradient:
      'radial-gradient(circle at 45% 40%, #9d4edd 0%, #7a284b 50%, #1d0c15 100%)',
    particleStyle: 'falling-petals',
    particleCount: 160,
    particleColor: '#fbcfe8',
    particleSize: 0.13,
  },
  'champagne-mist': {
    id: 'champagne-mist',
    label: 'Champagne Mist',
    description: 'Luminous bronze-ivory halo with rising golden embers.',
    backgroundStyle:
      'radial-gradient(circle at 50% 44%, rgba(242, 202, 80, 0.24) 0%, rgba(92, 74, 48, 0.45) 46%, #181410 100%), #181410',
    swatchGradient:
      'radial-gradient(circle at 45% 40%, #c8a252 0%, #5a462b 52%, #181410 100%)',
    particleStyle: 'rising-embers',
    particleCount: 180,
    particleColor: '#fde68a',
    particleSize: 0.11,
  },
  'midnight-petals': {
    id: 'midnight-petals',
    label: 'Midnight Petals',
    description: 'Velvet indigo evening sky with drifting moonlit petals.',
    backgroundStyle:
      'radial-gradient(circle at 50% 45%, rgba(129, 140, 248, 0.28) 0%, rgba(30, 41, 82, 0.65) 50%, #090d1a 100%), #090d1a',
    swatchGradient:
      'radial-gradient(circle at 45% 40%, #4f46e5 0%, #1e2952 52%, #090d1a 100%)',
    particleStyle: 'falling-petals',
    particleCount: 180,
    particleColor: '#c7d2fe',
    particleSize: 0.12,
  },
};

export const BACKDROP_PRESET_LIST: BackdropPresetDefinition[] = Object.values(BACKDROP_REGISTRY);
