import type { Scene3DBackdropId } from '@/lib/theme/scene3d';
import { SCENE_3D_BACKDROP_METADATA } from '@/lib/theme/scene3dPresets';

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
    ...SCENE_3D_BACKDROP_METADATA['starlight-noir'],
    backgroundStyle:
      'radial-gradient(circle at 50% 46%, rgba(212, 175, 55, 0.22) 0%, rgba(141, 29, 32, 0.14) 42%, #0f0e11 100%), #0f0e11',
    particleStyle: 'sparkles',
    particleCount: 200,
    particleSize: 0.1,
  },
  'blush-velvet': {
    ...SCENE_3D_BACKDROP_METADATA['blush-velvet'],
    backgroundStyle:
      'radial-gradient(circle at 50% 45%, rgba(244, 114, 182, 0.28) 0%, rgba(92, 24, 54, 0.58) 48%, #160910 100%), #160910',
    particleStyle: 'falling-petals',
    particleCount: 160,
    particleColor: '#fbcfe8',
    particleSize: 0.13,
  },
  'champagne-mist': {
    ...SCENE_3D_BACKDROP_METADATA['champagne-mist'],
    backgroundStyle:
      'radial-gradient(circle at 50% 44%, rgba(242, 202, 80, 0.24) 0%, rgba(92, 74, 48, 0.45) 46%, #181410 100%), #181410',
    particleStyle: 'rising-embers',
    particleCount: 180,
    particleColor: '#fde68a',
    particleSize: 0.11,
  },
  'midnight-petals': {
    ...SCENE_3D_BACKDROP_METADATA['midnight-petals'],
    backgroundStyle:
      'radial-gradient(circle at 50% 45%, rgba(129, 140, 248, 0.28) 0%, rgba(30, 41, 82, 0.65) 50%, #090d1a 100%), #090d1a',
    particleStyle: 'falling-petals',
    particleCount: 180,
    particleColor: '#c7d2fe',
    particleSize: 0.12,
  },
};
