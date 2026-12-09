import type { Scene3DLightingId } from '@/lib/theme/scene3d';
import { SCENE_3D_LIGHTING_METADATA } from '@/lib/theme/scene3dPresets';

interface LightformerSpec {
  form: 'ring' | 'rect' | 'circle';
  intensity: number;
  color: string;
  position: [number, number, number];
  scale: number | [number, number, number];
}

interface LightingPresetDefinition {
  id: Scene3DLightingId;
  label: string;
  description: string;
  swatchColors: readonly [string, string, string];
  ambientColor: string;
  ambientMultiplier: number;
  directionalColor: string;
  directionalMultiplier: number;
  directionalPosition: [number, number, number];
  bloomIntensity: number;
  bloomLuminanceThreshold: number;
  lightformers: LightformerSpec[];
}

export const LIGHTING_REGISTRY: Record<Scene3DLightingId, LightingPresetDefinition> = {
  'candlelight-studio': {
    ...SCENE_3D_LIGHTING_METADATA['candlelight-studio'],
    ambientColor: '#fff4e6',
    ambientMultiplier: 1.0,
    directionalColor: '#ffe4c4',
    directionalMultiplier: 1.0,
    directionalPosition: [5, 8, 5],
    bloomIntensity: 0.5,
    bloomLuminanceThreshold: 0.35,
    lightformers: [
      { form: 'ring', intensity: 2.5, color: '#ffd6a5', position: [0, 4, 8], scale: 6 },
      { form: 'rect', intensity: 2.0, color: '#ff9e6d', position: [8, 3, 4], scale: [10, 6, 1] },
      { form: 'rect', intensity: 1.5, color: '#ff758f', position: [-8, 2, 4], scale: [10, 6, 1] },
      { form: 'rect', intensity: 1.2, color: '#fff1d0', position: [0, 8, -4], scale: [12, 8, 1] },
      { form: 'circle', intensity: 1.0, color: '#c77dff', position: [0, -6, -6], scale: 10 },
    ],
  },
  'golden-hour-garden': {
    ...SCENE_3D_LIGHTING_METADATA['golden-hour-garden'],
    ambientColor: '#fff5dc',
    ambientMultiplier: 1.15,
    directionalColor: '#ffd166',
    directionalMultiplier: 1.15,
    directionalPosition: [7, 6, 6],
    bloomIntensity: 0.58,
    bloomLuminanceThreshold: 0.32,
    lightformers: [
      { form: 'circle', intensity: 2.8, color: '#f9c74f', position: [6, 6, 6], scale: 7 },
      { form: 'rect', intensity: 1.8, color: '#f4a261', position: [-7, 2, 5], scale: [10, 6, 1] },
      { form: 'rect', intensity: 1.4, color: '#f7cad0', position: [0, -5, 6], scale: [12, 6, 1] },
      { form: 'ring', intensity: 1.3, color: '#fff3b0', position: [0, 8, -4], scale: 8 },
    ],
  },
  'moonlit-ballroom': {
    ...SCENE_3D_LIGHTING_METADATA['moonlit-ballroom'],
    ambientColor: '#dce8ff',
    ambientMultiplier: 0.85,
    directionalColor: '#e0eeff',
    directionalMultiplier: 1.1,
    directionalPosition: [-5, 9, 6],
    bloomIntensity: 0.55,
    bloomLuminanceThreshold: 0.38,
    lightformers: [
      { form: 'ring', intensity: 2.4, color: '#c8e7ff', position: [0, 5, 8], scale: 6 },
      { form: 'rect', intensity: 1.9, color: '#8ea8ff', position: [-8, 3, 4], scale: [10, 6, 1] },
      { form: 'rect', intensity: 1.6, color: '#b388eb', position: [8, -1, 4], scale: [10, 6, 1] },
      { form: 'circle', intensity: 1.2, color: '#ffffff', position: [0, 8, -5], scale: 9 },
    ],
  },
  'minimal-gallery': {
    ...SCENE_3D_LIGHTING_METADATA['minimal-gallery'],
    ambientColor: '#ffffff',
    ambientMultiplier: 1.1,
    directionalColor: '#f8fafc',
    directionalMultiplier: 0.95,
    directionalPosition: [4, 10, 7],
    bloomIntensity: 0.28,
    bloomLuminanceThreshold: 0.52,
    lightformers: [
      { form: 'rect', intensity: 2.2, color: '#ffffff', position: [0, 7, 6], scale: [14, 6, 1] },
      { form: 'rect', intensity: 1.5, color: '#e5e7eb', position: [8, 2, 4], scale: [8, 8, 1] },
      { form: 'rect', intensity: 1.5, color: '#e2e8f0', position: [-8, 2, 4], scale: [8, 8, 1] },
    ],
  },
};
