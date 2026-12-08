'use client';

import { useId } from 'react';
import type { ThemeLighting } from '@/components/ThemeProvider';
import { DEFAULT_THEME_PRESET, type ThemePreset } from '@/lib/theme/presets';

export interface Heart2DSceneTokens {
  themePreset?: ThemePreset | string;
  primaryColor?: string;
  secondaryColor?: string;
  accentColor?: string;
  lighting?: Partial<ThemeLighting>;
  metalness?: number;
  roughness?: number;
  glowFilter?: string;
}

interface PresetVisualPalette {
  preset: ThemePreset;
  deepBase: string;
  midTone: string;
  rimHighlight: string;
  sparklePrimary: string;
  sparkleSecondary: string;
  ringColor: string;
  backdropAngle: string;
}

const PRESET_PALETTES: Record<ThemePreset, PresetVisualPalette> = {
  classic: {
    preset: 'classic',
    deepBase: '#40000c',
    midTone: '#8b1e2f',
    rimHighlight: '#ffe088',
    sparklePrimary: '#ffe088',
    sparkleSecondary: '#e9c349',
    ringColor: 'rgba(255, 224, 136, 0.24)',
    backdropAngle: 'circle at 38% 32%',
  },
  modern: {
    preset: 'modern',
    deepBase: '#0f172a',
    midTone: '#1e293b',
    rimHighlight: '#93c5fd',
    sparklePrimary: '#93c5fd',
    sparkleSecondary: '#38bdf8',
    ringColor: 'rgba(147, 197, 253, 0.24)',
    backdropAngle: 'circle at 32% 28%',
  },
  romantic: {
    preset: 'romantic',
    deepBase: '#4a1026',
    midTone: '#9d174d',
    rimHighlight: '#fbcfe8',
    sparklePrimary: '#fbcfe8',
    sparkleSecondary: '#f9a8d4',
    ringColor: 'rgba(251, 207, 232, 0.26)',
    backdropAngle: 'circle at 42% 30%',
  },
  minimal: {
    preset: 'minimal',
    deepBase: '#18181b',
    midTone: '#3f3f46',
    rimHighlight: '#e4e4e7',
    sparklePrimary: '#e4e4e7',
    sparkleSecondary: '#a1a1aa',
    ringColor: 'rgba(228, 228, 231, 0.2)',
    backdropAngle: 'circle at 50% 36%',
  },
  editorial: {
    preset: 'editorial',
    deepBase: '#1c1917',
    midTone: '#57534e',
    rimHighlight: '#fde68a',
    sparklePrimary: '#fde68a',
    sparkleSecondary: '#d6d3d1',
    ringColor: 'rgba(253, 230, 138, 0.24)',
    backdropAngle: 'circle at 35% 30%',
  },
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function resolvePresetKey(preset?: ThemePreset | string): ThemePreset {
  if (preset && preset in PRESET_PALETTES) {
    return preset as ThemePreset;
  }
  return DEFAULT_THEME_PRESET;
}

export interface ResolvedHeart2DSceneStyle {
  preset: ThemePreset;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  ambientIntensity: number;
  directionalIntensity: number;
  metalness: number;
  roughness: number;
  backdropBackground: string;
  ambientGlowOpacity: number;
  specularOpacity: number;
  rimHighlight: string;
  deepBase: string;
  midTone: string;
  sparklePrimary: string;
  sparkleSecondary: string;
  ringColor: string;
  svgFilter: string;
}

export function resolveHeart2DSceneStyle(tokens: Heart2DSceneTokens = {}): ResolvedHeart2DSceneStyle {
  const preset = resolvePresetKey(tokens.themePreset);
  const palette = PRESET_PALETTES[preset];

  const primaryColor = tokens.primaryColor?.trim() || '#B91C1C';
  const secondaryColor = tokens.secondaryColor?.trim() || '#B45309';
  const accentColor = tokens.accentColor?.trim() || palette.sparkleSecondary;

  const ambientIntensity =
    typeof tokens.lighting?.ambientIntensity === 'number' && !Number.isNaN(tokens.lighting.ambientIntensity)
      ? clamp(tokens.lighting.ambientIntensity, 0.1, 2.5)
      : 0.8;
  const directionalIntensity =
    typeof tokens.lighting?.directionalIntensity === 'number' && !Number.isNaN(tokens.lighting.directionalIntensity)
      ? clamp(tokens.lighting.directionalIntensity, 0.1, 3.0)
      : 1.6;
  const metalness =
    typeof tokens.metalness === 'number' && !Number.isNaN(tokens.metalness)
      ? clamp(tokens.metalness, 0, 1)
      : 1;
  const roughness =
    typeof tokens.roughness === 'number' && !Number.isNaN(tokens.roughness)
      ? clamp(tokens.roughness, 0, 1)
      : 0.2;

  const ambientGlowOpacity = Number(clamp(0.18 + ambientIntensity * 0.28, 0.2, 0.85).toFixed(2));
  const specularOpacity = Number(
    clamp(0.18 + (1 - roughness) * 0.32 + metalness * 0.14 + directionalIntensity * 0.08, 0.2, 0.78).toFixed(2),
  );

  const backdropBackground = `radial-gradient(${palette.backdropAngle}, color-mix(in srgb, ${accentColor} ${Math.round(
    clamp(28 + ambientIntensity * 22, 24, 68),
  )}%, ${palette.midTone}) 0%, color-mix(in srgb, ${primaryColor} 68%, ${palette.deepBase}) 44%, ${palette.deepBase} 100%)`;

  const svgFilter =
    tokens.glowFilter?.trim() ||
    `drop-shadow(0 16px 28px rgba(15, 0, 4, 0.55)) drop-shadow(0 0 22px ${accentColor})`;

  return {
    preset,
    primaryColor,
    secondaryColor,
    accentColor,
    ambientIntensity,
    directionalIntensity,
    metalness,
    roughness,
    backdropBackground,
    ambientGlowOpacity,
    specularOpacity,
    rimHighlight: palette.rimHighlight,
    deepBase: palette.deepBase,
    midTone: palette.midTone,
    sparklePrimary: palette.sparklePrimary,
    sparkleSecondary: palette.sparkleSecondary,
    ringColor: palette.ringColor,
    svgFilter,
  };
}

interface ThemedHeartBackdropProps {
  sceneStyle: ResolvedHeart2DSceneStyle;
  isPaused?: boolean;
  variant?: 'fullscreen' | 'card';
}

export function ThemedHeartBackdrop({
  sceneStyle,
  isPaused = false,
  variant = 'fullscreen',
}: ThemedHeartBackdropProps) {
  const sparkle1Class = isPaused ? 'animate-none' : 'heart-sparkle-float-1 motion-reduce:animate-none';
  const sparkle2Class = isPaused ? 'animate-none' : 'heart-sparkle-float-2 motion-reduce:animate-none';
  const sparkle3Class = isPaused ? 'animate-none' : 'heart-sparkle-float-3 motion-reduce:animate-none';
  const isCard = variant === 'card';

  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      <div
        className="absolute inset-0"
        style={{
          background: `radial-gradient(circle at 38% 32%, ${sceneStyle.accentColor} 0%, transparent 56%)`,
          opacity: sceneStyle.ambientGlowOpacity,
        }}
      />
      <div
        className={
          isCard
            ? 'absolute inset-6 rounded-full border'
            : 'absolute left-1/2 top-1/2 h-[min(76vw,440px)] w-[min(76vw,440px)] -translate-x-1/2 -translate-y-1/2 rounded-full border'
        }
        style={{ borderColor: sceneStyle.ringColor }}
      />
      <span
        data-testid="heart-ambient-sparkle"
        className={`absolute ${isCard ? 'top-7 left-8 w-2 h-2' : 'top-[18%] left-[22%] w-2.5 h-2.5'} rounded-full ${sparkle1Class}`}
        style={{
          backgroundColor: sceneStyle.sparklePrimary,
          boxShadow: `0 0 12px ${sceneStyle.sparklePrimary}`,
        }}
      />
      <span
        data-testid="heart-ambient-sparkle"
        className={`absolute ${isCard ? 'top-14 right-9 w-1.5 h-1.5' : 'top-[24%] right-[20%] w-2 h-2'} rounded-full ${sparkle2Class}`}
        style={{
          backgroundColor: sceneStyle.sparkleSecondary,
          boxShadow: `0 0 10px ${sceneStyle.sparkleSecondary}`,
        }}
      />
      <span
        data-testid="heart-ambient-sparkle"
        className={`absolute ${isCard ? 'bottom-10 left-12 w-1.5 h-1.5' : 'bottom-[24%] left-[26%] w-2 h-2'} rounded-full ${sparkle3Class}`}
        style={{
          backgroundColor: sceneStyle.sparklePrimary,
          boxShadow: `0 0 10px ${sceneStyle.sparklePrimary}`,
        }}
      />
      <span
        data-testid="heart-ambient-sparkle"
        className={`absolute ${isCard ? 'bottom-8 right-12 w-2 h-2' : 'bottom-[20%] right-[24%] w-2.5 h-2.5'} rounded-full ${sparkle1Class}`}
        style={{
          backgroundColor: sceneStyle.sparkleSecondary,
          boxShadow: `0 0 14px ${sceneStyle.sparkleSecondary}`,
        }}
      />
    </div>
  );
}

interface SculptedHeartSvgProps {
  sceneStyle: ResolvedHeart2DSceneStyle;
  isPaused?: boolean;
  animated?: boolean;
  className?: string;
  width?: number;
  height?: number;
}

export function SculptedHeartSvg({
  sceneStyle,
  isPaused = false,
  animated = true,
  className = '',
  width = 240,
  height = 228,
}: SculptedHeartSvgProps) {
  const uniqueId = useId().replace(/:/g, '');
  const outerGradId = `heart-outer-${uniqueId}`;
  const innerGradId = `heart-inner-${uniqueId}`;
  const sheenGradId = `heart-sheen-${uniqueId}`;

  const motionClass = !animated || isPaused ? 'animate-none' : 'animate-pulse motion-reduce:animate-none';

  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 200 190"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      role="img"
      className={`${motionClass} ${className}`.trim()}
      style={{
        filter: sceneStyle.svgFilter,
      }}
    >
      <defs>
        <linearGradient id={outerGradId} x1="0%" x2="100%" y1="0%" y2="100%">
          <stop offset="0%" stopColor={sceneStyle.rimHighlight} />
          <stop offset="32%" stopColor={sceneStyle.accentColor} />
          <stop offset="68%" stopColor={sceneStyle.primaryColor} />
          <stop offset="100%" stopColor={sceneStyle.deepBase} />
        </linearGradient>
        <linearGradient id={innerGradId} x1="15%" x2="85%" y1="10%" y2="90%">
          <stop offset="0%" stopColor={sceneStyle.primaryColor} />
          <stop offset="52%" stopColor={sceneStyle.midTone} />
          <stop offset="100%" stopColor={sceneStyle.deepBase} />
        </linearGradient>
        <linearGradient id={sheenGradId} x1="0%" x2="72%" y1="0%" y2="72%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity={sceneStyle.specularOpacity} />
          <stop
            offset="45%"
            stopColor={sceneStyle.rimHighlight}
            stopOpacity={Number((sceneStyle.specularOpacity * 0.28).toFixed(2))}
          />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>
      </defs>
      {/* Outer Metallic Rim */}
      <path
        d="M100 176 C100 176 16 122 16 62 C16 31 40 12 66 12 C83 12 95 22 100 32 C105 22 117 12 134 12 C160 12 184 31 184 62 C184 122 100 176 100 176 Z"
        fill={`url(#${outerGradId})`}
      />
      {/* Inner Sculpted Face */}
      <path
        d="M100 164 C100 164 26 115 26 63 C26 37 46 22 67 22 C82 22 93 31 100 41 C107 31 118 22 133 22 C154 22 174 37 174 63 C174 115 100 164 100 164 Z"
        fill={`url(#${innerGradId})`}
      />
      {/* Specular Metallic Sheen */}
      <path
        d="M100 164 C100 164 26 115 26 63 C26 37 46 22 67 22 C82 22 93 31 100 41 C107 31 118 22 133 22 C154 22 174 37 174 63 C174 115 100 164 100 164 Z"
        fill={`url(#${sheenGradId})`}
      />
    </svg>
  );
}
