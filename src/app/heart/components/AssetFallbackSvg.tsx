'use client';

import { type CSSProperties, useId } from 'react';
import type { Scene3DAssetId } from '@/lib/theme/scene3d';

interface AssetFallbackSvgProps {
  assetPreset: Scene3DAssetId;
  primaryColor: string;
  secondaryColor: string;
  className?: string;
  style?: CSSProperties;
  width?: number;
  height?: number;
}

export function AssetFallbackSvg({
  assetPreset,
  primaryColor,
  secondaryColor,
  className,
  style,
  width = 240,
  height = 220,
}: AssetFallbackSvgProps) {
  const gradientPrefix = useId().replace(/:/g, '');
  const primaryGradId = `${gradientPrefix}-primary`;
  const secondaryGradId = `${gradientPrefix}-secondary`;
  const highlightGradId = `${gradientPrefix}-highlight`;
  const fillPrimary = primaryColor || '#f43f5e';
  const strokeSecondary = secondaryColor || 'rgba(255, 255, 255, 0.85)';

  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      role="img"
      data-asset-preset={assetPreset}
      className={className}
      style={style}
    >
      <defs>
        <linearGradient id={primaryGradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={fillPrimary} stopOpacity="1" />
          <stop offset="100%" stopColor={fillPrimary} stopOpacity="0.78" />
        </linearGradient>
        <linearGradient id={secondaryGradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={strokeSecondary} stopOpacity="1" />
          <stop offset="100%" stopColor={strokeSecondary} stopOpacity="0.8" />
        </linearGradient>
        <linearGradient id={highlightGradId} x1="20%" y1="0%" x2="80%" y2="100%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>
      </defs>
      {assetPreset === 'extruded-heart' && (
        <path
          d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"
          fill={`url(#${primaryGradId})`}
          stroke={`url(#${secondaryGradId})`}
          strokeWidth="0.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {assetPreset === 'interlocked-rings' && (
        <>
          <circle
            cx="9.2"
            cy="12"
            r="5.6"
            stroke={`url(#${primaryGradId})`}
            strokeWidth="1.9"
            fill="none"
          />
          <circle
            cx="14.8"
            cy="12"
            r="5.6"
            stroke={`url(#${secondaryGradId})`}
            strokeWidth="1.9"
            fill="none"
          />
        </>
      )}
      {assetPreset === 'floral-crest' && (
        <>
          <path
            d="M12 2.4c1.7 0 2.5 1.8 3.8 2.4 1.3.6 3.2.1 4.2 1.2 1 1.1.5 2.9 1.1 4.2.6 1.3 2.3 2.1 2.3 3.8s-1.7 2.5-2.3 3.8c-.6 1.3-.1 3.1-1.1 4.2-1 1.1-2.9.6-4.2 1.2-1.3.6-2.1 2.4-3.8 2.4s-2.5-1.8-3.8-2.4c-1.3-.6-3.2-.1-4.2-1.2-1-1.1-.5-2.9-1.1-4.2C2.3 16.5.6 15.7.6 14s1.7-2.5 2.3-3.8c.6-1.3.1-3.1 1.1-4.2 1-1.1 2.9-.6 4.2-1.2C9.5 4.2 10.3 2.4 12 2.4z"
            transform="scale(0.84) translate(2.3 0.2)"
            fill={`url(#${primaryGradId})`}
            stroke={`url(#${secondaryGradId})`}
            strokeWidth="0.8"
          />
          <circle
            cx="12"
            cy="12"
            r="5.2"
            fill={`url(#${highlightGradId})`}
            stroke={`url(#${secondaryGradId})`}
            strokeWidth="0.85"
          />
        </>
      )}
      {assetPreset === 'monogram-medallion' && (
        <>
          <circle
            cx="12"
            cy="12"
            r="9.2"
            fill={fillPrimary}
            stroke={strokeSecondary}
            strokeWidth="1.1"
          />
          <circle
            cx="12"
            cy="12"
            r="7.4"
            fill="none"
            stroke={strokeSecondary}
            strokeWidth="0.65"
            strokeDasharray="1.6 1.1"
          />
        </>
      )}
      {assetPreset === 'champagne-flutes' && (
        <>
          <path
            d="M7.5 3.5h3.8l-.6 6.2c-.1 1.4-1 2.4-1.6 2.6v6.2h2.2v1.2H6.7v-1.2h2.2v-6.2c-.6-.2-1.5-1.2-1.6-2.6L6.7 3.5h.8z"
            transform="rotate(-9 9 12)"
            fill={fillPrimary}
            stroke={strokeSecondary}
            strokeWidth="0.7"
            strokeLinejoin="round"
          />
          <path
            d="M12.7 3.5h3.8l-.6 6.2c-.1 1.4-1 2.4-1.6 2.6v6.2h2.2v1.2h-4.6v-1.2h2.2v-6.2c-.6-.2-1.5-1.2-1.6-2.6l-.6-6.2h.8z"
            transform="rotate(9 15 12)"
            fill={strokeSecondary}
            stroke={fillPrimary}
            strokeWidth="0.7"
            strokeLinejoin="round"
          />
        </>
      )}
    </svg>
  );
}
