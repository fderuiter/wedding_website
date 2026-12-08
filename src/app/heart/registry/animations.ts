import type { Scene3DAnimationId } from '@/lib/theme/scene3d';

interface AnimationFrameContext {
  elapsedTime: number;
  pulseSpeed: number;
  pulseScaleMultiplier: number;
  idleRotationSpeed: number;
}

interface AnimationFrameOutput {
  deltaEulerX: number;
  deltaEulerY: number;
  deltaEulerZ: number;
  offsetY: number;
  scale: number;
}

interface AnimationPresetDefinition {
  id: Scene3DAnimationId;
  label: string;
  description: string;
  supportsBreakInteraction: boolean;
  computeFrame: (ctx: AnimationFrameContext) => AnimationFrameOutput;
}

export const ANIMATION_REGISTRY: Record<Scene3DAnimationId, AnimationPresetDefinition> = {
  'classic-spin': {
    id: 'classic-spin',
    label: 'Classic Spin',
    description: 'Steady showcase rotation with a gentle rhythmic pulse.',
    supportsBreakInteraction: true,
    computeFrame: ({ elapsedTime, pulseSpeed, pulseScaleMultiplier, idleRotationSpeed }) => ({
      deltaEulerX: 0,
      deltaEulerY: idleRotationSpeed,
      deltaEulerZ: 0,
      offsetY: 0,
      scale: 1 + Math.sin(elapsedTime * pulseSpeed) * pulseScaleMultiplier,
    }),
  },
  'gentle-float': {
    id: 'gentle-float',
    label: 'Gentle Float',
    description: 'Weightless vertical hover with slow contemplative drift.',
    supportsBreakInteraction: true,
    computeFrame: ({ elapsedTime, pulseScaleMultiplier, idleRotationSpeed }) => ({
      deltaEulerX: 0,
      deltaEulerY: idleRotationSpeed * 0.45,
      deltaEulerZ: 0,
      offsetY: Math.sin(elapsedTime * 1.35) * 0.28,
      scale: 1 + Math.sin(elapsedTime * 0.9) * (pulseScaleMultiplier * 0.45),
    }),
  },
  'heartbeat-pulse': {
    id: 'heartbeat-pulse',
    label: 'Heartbeat Pulse',
    description: 'Double-beat romantic cadence with subtle shimmer tilt.',
    supportsBreakInteraction: true,
    computeFrame: ({ elapsedTime, pulseSpeed, pulseScaleMultiplier, idleRotationSpeed }) => {
      const phase = (elapsedTime * Math.max(pulseSpeed, 1) * 0.85) % (Math.PI * 2);
      const primaryBeat = Math.pow(Math.max(0, Math.sin(phase)), 6);
      const secondaryBeat = Math.pow(Math.max(0, Math.sin(phase - 0.65)), 8) * 0.6;
      const beatAmplitude = Math.min(pulseScaleMultiplier * 2.2, 0.14);
      return {
        deltaEulerX: 0,
        deltaEulerY: idleRotationSpeed * 0.35,
        deltaEulerZ: 0,
        offsetY: Math.sin(elapsedTime * 1.1) * 0.08,
        scale: 1 + (primaryBeat + secondaryBeat) * beatAmplitude,
      };
    },
  },
  'waltz-orbit': {
    id: 'waltz-orbit',
    label: 'Waltz Orbit',
    description: 'Graceful three-axis dance sway with orbital elevation.',
    supportsBreakInteraction: true,
    computeFrame: ({ elapsedTime, pulseScaleMultiplier, idleRotationSpeed }) => ({
      deltaEulerX: Math.cos(elapsedTime * 0.85) * 0.0018,
      deltaEulerY: idleRotationSpeed * 1.35,
      deltaEulerZ: Math.sin(elapsedTime * 0.85) * 0.0014,
      offsetY: Math.sin(elapsedTime * 1.7) * 0.22,
      scale: 1 + Math.sin(elapsedTime * 1.2) * (pulseScaleMultiplier * 0.6),
    }),
  },
  'still-monument': {
    id: 'still-monument',
    label: 'Still Monument',
    description: 'Serene gallery poise that moves only when you interact.',
    supportsBreakInteraction: true,
    computeFrame: () => ({
      deltaEulerX: 0,
      deltaEulerY: 0,
      deltaEulerZ: 0,
      offsetY: 0,
      scale: 1,
    }),
  },
};

export const ANIMATION_PRESET_LIST: AnimationPresetDefinition[] = Object.values(ANIMATION_REGISTRY);
