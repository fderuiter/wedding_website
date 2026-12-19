'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { type ThemePreset } from '@/lib/theme/presets';
import { stripAll3DThemeTokens, type Scene3dConfig } from '@/lib/scene3dRuntime';
import {
  SCENE_3D_CONTROL_GROUPS,
  SCENE_3D_PRESETS,
  SCENE_3D_TOKEN_KEYS,
  type Scene3DAnimationId,
  type Scene3DAssetId,
  type Scene3DBackdropId,
  type Scene3DLightingId,
  type Scene3DPresetId,
  applyScene3DPresetToConfig,
  clamp3DTokenNumber,
  clearScene3dAppearanceConfig,
  clearScene3dPresetsConfig,
  formatScene3DAriaValueText,
  formatScene3DSliderValue,
  hasCustomScene3dAppearance,
  hasCustomScene3dPresets,
  matchScene3DPreset,
  resolveActiveScene3D,
  resolveEffective3DTokens,
  updateScene3dConfigFromTokenKey,
} from '@/lib/theme/scene3d';
import {
  SCENE_3D_ANIMATION_METADATA,
  SCENE_3D_ANIMATION_METADATA_LIST,
  SCENE_3D_ASSET_METADATA,
  SCENE_3D_ASSET_METADATA_LIST,
  SCENE_3D_BACKDROP_METADATA,
  SCENE_3D_BACKDROP_METADATA_LIST,
  SCENE_3D_LIGHTING_METADATA,
  SCENE_3D_LIGHTING_METADATA_LIST,
} from '@/lib/theme/scene3dPresets';

interface Scene3DCustomizationPanelProps {
  themePreset?: ThemePreset | string;
  themeTokens?: Record<string, string>;
  scene3dConfig?: Scene3dConfig;
  onChange: (updated: {
    scene3dConfig?: Scene3dConfig;
    themeTokens?: Record<string, string>;
  }) => void;
  onPreview3DScene?: () => void;
  onStudioLinkClick?: (e: React.MouseEvent<HTMLAnchorElement>) => void;
  interactive3DEnabled?: boolean;
  mode?: 'full' | 'compact';
  className?: string;
}

export const Scene3DCustomizationPanel = React.memo(function Scene3DCustomizationPanel({
  themePreset = 'classic',
  themeTokens,
  scene3dConfig,
  onChange,
  onPreview3DScene,
  onStudioLinkClick,
  interactive3DEnabled = true,
  mode = 'full',
  className = '',
}: Scene3DCustomizationPanelProps) {
  const presetBtnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setPrefersReducedMotion(Boolean(mq.matches));
    const handleChange = (e: MediaQueryListEvent) => setPrefersReducedMotion(e.matches);
    mq.addEventListener?.('change', handleChange);
    return () => mq.removeEventListener?.('change', handleChange);
  }, []);

  const effectiveTokens = useMemo(
    () => resolveEffective3DTokens(themePreset, themeTokens, scene3dConfig),
    [themePreset, themeTokens, scene3dConfig],
  );

  const active3DPresetId = useMemo(
    () => matchScene3DPreset(effectiveTokens),
    [effectiveTokens],
  );

  const hasCustomStyleOverrides = useMemo(
    () => hasCustomScene3dAppearance(scene3dConfig, themeTokens),
    [scene3dConfig, themeTokens],
  );

  const hasCustomScenePresetOverrides = useMemo(
    () => hasCustomScene3dPresets(scene3dConfig, themeTokens),
    [scene3dConfig, themeTokens],
  );

  const activeScene = useMemo(
    () => resolveActiveScene3D(scene3dConfig, themeTokens, themePreset),
    [scene3dConfig, themeTokens, themePreset],
  );

  const activeAssetMeta =
    SCENE_3D_ASSET_METADATA[activeScene.asset] ??
    SCENE_3D_ASSET_METADATA['extruded-heart'];
  const activeAnimationMeta =
    SCENE_3D_ANIMATION_METADATA[activeScene.animation] ??
    SCENE_3D_ANIMATION_METADATA['classic-spin'];
  const activeLightingMeta =
    SCENE_3D_LIGHTING_METADATA[activeScene.lighting] ??
    SCENE_3D_LIGHTING_METADATA['candlelight-studio'];
  const activeBackdropMeta =
    SCENE_3D_BACKDROP_METADATA[activeScene.backdrop] ??
    SCENE_3D_BACKDROP_METADATA['starlight-noir'];

  const getSliderUnsupportedReason = (tokenKey: string): string | null => {
    if (tokenKey === '--3d-extrusion-depth' && !activeAssetMeta.supportsExtrusionDepth) {
      return `Not available for ${activeAssetMeta.label}. Extrusion depth only applies to extruded 3D shapes.`;
    }
    if (tokenKey === '--3d-physics-break-force-threshold' && !activeAssetMeta.breakable) {
      return `Not available for ${activeAssetMeta.label}. Break sensitivity applies only to breakable 3D shapes.`;
    }
    if (tokenKey === '--3d-physics-idle-rotation-speed' && !activeAnimationMeta.supportsIdleSpin) {
      return `Not available for ${activeAnimationMeta.label}. Idle spin applies only to animated motion presets.`;
    }
    if (tokenKey === '--3d-physics-pulse-speed-idle' && !activeAnimationMeta.supportsPulseSpeed) {
      return `Not available for ${activeAnimationMeta.label}. Pulse speed applies to Classic Spin and Heartbeat Pulse.`;
    }
    return null;
  };

  const bevelEnabled =
    (effectiveTokens['--3d-extrusion-bevel-enabled'] ?? 'true').trim().toLowerCase() !== 'false';

  const handleSelectScenePreset = (
    tokenKey: (typeof SCENE_3D_TOKEN_KEYS)[keyof typeof SCENE_3D_TOKEN_KEYS],
    value: Scene3DAssetId | Scene3DAnimationId | Scene3DLightingId | Scene3DBackdropId,
  ) => {
    const nextScene3dConfig = updateScene3dConfigFromTokenKey(
      scene3dConfig,
      tokenKey,
      value,
      themePreset,
      themeTokens,
    );
    onChange({
      scene3dConfig: nextScene3dConfig,
      themeTokens: stripAll3DThemeTokens(themeTokens),
    });
  };

  const handleSelectPreset = (presetId: Scene3DPresetId) => {
    const nextScene3dConfig = applyScene3DPresetToConfig(
      scene3dConfig,
      presetId,
      themePreset,
      themeTokens,
    );
    onChange({
      scene3dConfig: nextScene3dConfig,
      themeTokens: stripAll3DThemeTokens(themeTokens),
    });
  };

  const handlePresetKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const count = SCENE_3D_PRESETS.length;
    let nextIndex = index;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIndex = (index + 1) % count;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIndex = (index - 1 + count) % count;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = count - 1;
    } else {
      return;
    }
    e.preventDefault();
    const nextPreset = SCENE_3D_PRESETS[nextIndex];
    handleSelectPreset(nextPreset.id);
    presetBtnRefs.current[nextIndex]?.focus();
  };

  const handleSliderChange = (tokenKey: string, rawValue: string) => {
    if (getSliderUnsupportedReason(tokenKey)) {
      return;
    }
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) return;
    const clamped = clamp3DTokenNumber(tokenKey, parsed);
    const nextScene3dConfig = updateScene3dConfigFromTokenKey(
      scene3dConfig,
      tokenKey,
      String(clamped),
      themePreset,
      themeTokens,
    );
    onChange({
      scene3dConfig: nextScene3dConfig,
      themeTokens: stripAll3DThemeTokens(themeTokens),
    });
  };

  const handleToggleBevel = () => {
    if (!activeAssetMeta.supportsBevel) {
      return;
    }
    const nextVal = bevelEnabled ? 'false' : 'true';
    const nextScene3dConfig = updateScene3dConfigFromTokenKey(
      scene3dConfig,
      '--3d-extrusion-bevel-enabled',
      nextVal,
      themePreset,
      themeTokens,
    );
    onChange({
      scene3dConfig: nextScene3dConfig,
      themeTokens: stripAll3DThemeTokens(themeTokens),
    });
  };

  const handleResetScenePresets = () => {
    const nextScene3dConfig = clearScene3dPresetsConfig(scene3dConfig, themeTokens);
    onChange({
      scene3dConfig: nextScene3dConfig,
      themeTokens: stripAll3DThemeTokens(themeTokens),
    });
  };

  const handleResetStyle = () => {
    const nextScene3dConfig = clearScene3dAppearanceConfig(scene3dConfig, themeTokens);
    onChange({
      scene3dConfig: nextScene3dConfig,
      themeTokens: stripAll3DThemeTokens(themeTokens),
    });
  };

  const headingId = mode === 'compact' ? 'scene3d-compact-heading' : 'scene3d-full-heading';

  return (
    <div
      className={`space-y-5 pt-4 border-t border-gray-200 dark:border-zinc-700 ${className}`}
      role="region"
      aria-labelledby={headingId}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3
            id={headingId}
            className="text-base font-semibold text-gray-900 dark:text-zinc-100"
          >
            Interactive 3D Scene
          </h3>
          <p className="text-xs text-gray-600 dark:text-gray-300 mt-0.5">
            {mode === 'compact'
              ? 'Choose a curated 3D look for your interactive wedding heart.'
              : 'Choose your 3D centerpiece presets, curated look, and material tuning.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          {mode === 'full' && onPreview3DScene && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={onPreview3DScene}
              className="min-h-[32px]"
            >
              <Icon name="Heart" size={14} className="mr-1.5" />
              Preview 3D Scene
            </Button>
          )}
          {mode === 'full' && (
            <button
              type="button"
              onClick={handleResetScenePresets}
              disabled={!hasCustomScenePresetOverrides}
              className="inline-flex min-h-[30px] items-center px-2 py-1 rounded-md text-xs font-semibold text-primary hover:underline disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              Reset Scene Presets
            </button>
          )}
          <button
            type="button"
            onClick={handleResetStyle}
            disabled={!hasCustomStyleOverrides}
            className="inline-flex min-h-[30px] items-center px-2 py-1 rounded-md text-xs font-semibold text-primary hover:underline disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Reset Style
          </button>
        </div>
      </div>

      {mode === 'full' && (
        <div
          data-testid="scene-presets-section"
          className="@container rounded-xl border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-900/50 p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-gray-600 dark:text-gray-300">
              Scene Presets
            </span>
            <Link
              href={interactive3DEnabled ? '/heart' : '/heart?preview=true'}
              onClick={onStudioLinkClick}
              className="text-xs font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
            >
              {interactive3DEnabled ? 'Edit in 3D Studio' : 'Preview in 3D Studio'}
            </Link>
          </div>

          <div
            role="group"
            aria-label="3D scene presets"
            className="grid grid-cols-1 sm:grid-cols-2 @[740px]:grid-cols-4 gap-3"
          >
            {/* Asset selector */}
            <div className="relative flex items-center gap-2.5 rounded-lg border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-900/70 px-3 py-2.5 transition-colors focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/30 hover:border-gray-400 dark:hover:border-zinc-500">
              <span
                aria-hidden="true"
                className="w-8 h-8 rounded-lg bg-gray-100 dark:bg-zinc-800 flex items-center justify-center text-gray-700 dark:text-zinc-300 shrink-0"
              >
                <Icon name="Heart" size={16} />
              </span>
              <div className="min-w-0 flex-1">
                <label
                  htmlFor="scene3d-preset-asset"
                  className="block text-[11px] font-medium text-gray-600 dark:text-gray-300 leading-tight"
                >
                  Asset
                </label>
                <select
                  id="scene3d-preset-asset"
                  value={activeScene.asset}
                  onChange={(e) =>
                    handleSelectScenePreset(
                      SCENE_3D_TOKEN_KEYS.asset,
                      e.target.value as Scene3DAssetId
                    )
                  }
                  className="w-full appearance-none bg-transparent pr-5 text-sm font-semibold text-gray-900 dark:text-zinc-100 focus:outline-none cursor-pointer truncate"
                >
                  {SCENE_3D_ASSET_METADATA_LIST.map((preset) => (
                    <option
                      key={preset.id}
                      value={preset.id}
                      className="bg-white text-gray-900 dark:bg-zinc-900 dark:text-zinc-100"
                    >
                      {preset.label}
                    </option>
                  ))}
                </select>
              </div>
              <Icon
                name="ChevronDown"
                size={15}
                className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-600 dark:text-gray-300"
              />
            </div>

            {/* Motion selector */}
            <div className="relative flex items-center gap-2.5 rounded-lg border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-900/70 px-3 py-2.5 transition-colors focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/30 hover:border-gray-400 dark:hover:border-zinc-500">
              <span
                aria-hidden="true"
                className="w-8 h-8 rounded-lg bg-gray-100 dark:bg-zinc-800 flex items-center justify-center text-gray-700 dark:text-zinc-300 shrink-0"
              >
                <Icon name="RotateCw" size={16} />
              </span>
              <div className="min-w-0 flex-1">
                <label
                  htmlFor="scene3d-preset-motion"
                  className="block text-[11px] font-medium text-gray-600 dark:text-gray-300 leading-tight"
                >
                  Motion
                </label>
                <select
                  id="scene3d-preset-motion"
                  value={activeScene.animation}
                  onChange={(e) =>
                    handleSelectScenePreset(
                      SCENE_3D_TOKEN_KEYS.animation,
                      e.target.value as Scene3DAnimationId
                    )
                  }
                  className="w-full appearance-none bg-transparent pr-5 text-sm font-semibold text-gray-900 dark:text-zinc-100 focus:outline-none cursor-pointer truncate"
                >
                  {SCENE_3D_ANIMATION_METADATA_LIST.map((preset) => (
                    <option
                      key={preset.id}
                      value={preset.id}
                      className="bg-white text-gray-900 dark:bg-zinc-900 dark:text-zinc-100"
                    >
                      {preset.label}
                    </option>
                  ))}
                </select>
              </div>
              <Icon
                name="ChevronDown"
                size={15}
                className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-600 dark:text-gray-300"
              />
            </div>

            {/* Lighting selector */}
            <div className="relative flex items-center gap-2.5 rounded-lg border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-900/70 px-3 py-2.5 transition-colors focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/30 hover:border-gray-400 dark:hover:border-zinc-500">
              <span
                aria-hidden="true"
                className="w-8 h-8 rounded-lg bg-gray-100 dark:bg-zinc-800 border border-gray-200/80 dark:border-zinc-700 flex items-center justify-center gap-0.5 shrink-0 px-1"
              >
                {activeLightingMeta.swatchColors.map((swatch, idx) => (
                  <span
                    key={`${activeLightingMeta.id}-swatch-${idx}`}
                    className="w-2 h-2 rounded-full border border-black/15"
                    style={{ backgroundColor: swatch }}
                  />
                ))}
              </span>
              <div className="min-w-0 flex-1">
                <label
                  htmlFor="scene3d-preset-lighting"
                  className="block text-[11px] font-medium text-gray-600 dark:text-gray-300 leading-tight"
                >
                  Lighting
                </label>
                <select
                  id="scene3d-preset-lighting"
                  value={activeScene.lighting}
                  onChange={(e) =>
                    handleSelectScenePreset(
                      SCENE_3D_TOKEN_KEYS.lighting,
                      e.target.value as Scene3DLightingId
                    )
                  }
                  className="w-full appearance-none bg-transparent pr-5 text-sm font-semibold text-gray-900 dark:text-zinc-100 focus:outline-none cursor-pointer truncate"
                >
                  {SCENE_3D_LIGHTING_METADATA_LIST.map((preset) => (
                    <option
                      key={preset.id}
                      value={preset.id}
                      className="bg-white text-gray-900 dark:bg-zinc-900 dark:text-zinc-100"
                    >
                      {preset.label}
                    </option>
                  ))}
                </select>
              </div>
              <Icon
                name="ChevronDown"
                size={15}
                className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-600 dark:text-gray-300"
              />
            </div>

            {/* Backdrop selector */}
            <div className="relative flex items-center gap-2.5 rounded-lg border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-900/70 px-3 py-2.5 transition-colors focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/30 hover:border-gray-400 dark:hover:border-zinc-500">
              <span
                aria-hidden="true"
                className="w-8 h-8 rounded-lg border border-gray-200 dark:border-zinc-700 shrink-0"
                style={{ background: activeBackdropMeta.swatchGradient }}
              />
              <div className="min-w-0 flex-1">
                <label
                  htmlFor="scene3d-preset-backdrop"
                  className="block text-[11px] font-medium text-gray-600 dark:text-gray-300 leading-tight"
                >
                  Backdrop
                </label>
                <select
                  id="scene3d-preset-backdrop"
                  value={activeScene.backdrop}
                  onChange={(e) =>
                    handleSelectScenePreset(
                      SCENE_3D_TOKEN_KEYS.backdrop,
                      e.target.value as Scene3DBackdropId
                    )
                  }
                  className="w-full appearance-none bg-transparent pr-5 text-sm font-semibold text-gray-900 dark:text-zinc-100 focus:outline-none cursor-pointer truncate"
                >
                  {SCENE_3D_BACKDROP_METADATA_LIST.map((preset) => (
                    <option
                      key={preset.id}
                      value={preset.id}
                      className="bg-white text-gray-900 dark:bg-zinc-900 dark:text-zinc-100"
                    >
                      {preset.label}
                    </option>
                  ))}
                </select>
              </div>
              <Icon
                name="ChevronDown"
                size={15}
                className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-600 dark:text-gray-300"
              />
            </div>
          </div>

          {prefersReducedMotion && (
            <p
              role="status"
              className="text-xs text-gray-600 dark:text-gray-300 bg-gray-50 dark:bg-zinc-800/80 border border-gray-200 dark:border-zinc-700 rounded-md px-3 py-2"
            >
              Reduced motion is active in your browser. Selected motion presets stay paused for
              you while applying normally for guests without reduced motion enabled.
            </p>
          )}
        </div>
      )}

      {!interactive3DEnabled && mode === 'full' && (
        <div
          role="note"
          className="rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5"
        >
          <Icon name="AlertTriangle" size={16} className="shrink-0 mt-0.5 text-amber-700 dark:text-amber-300" />
          <p>
            Interactive 3D is currently turned off for guests in{' '}
            <strong>Feature &amp; Module Management</strong>. Guests cannot open{' '}
            <code className="font-mono">/heart</code>, but you can still adjust styles here or open{' '}
            <strong>Preview in 3D Studio</strong> as an admin.
          </p>
        </div>
      )}

      {/* Curated 3D Look Cards (2x2 grid) */}
      <div className="space-y-2.5">
        {mode === 'full' && (
          <h4 className="text-sm font-semibold text-gray-900 dark:text-zinc-100">
            Curated 3D Looks
          </h4>
        )}
        <div
          role="group"
          aria-label="Curated 3D scene styles"
          className="grid grid-cols-1 sm:grid-cols-2 gap-3"
        >
          {SCENE_3D_PRESETS.map((preset, index) => {
            const isSelected = active3DPresetId === preset.id;
            return (
              <button
                key={preset.id}
                ref={(el) => {
                  presetBtnRefs.current[index] = el;
                }}
                type="button"
                aria-pressed={isSelected}
                data-3d-preset={preset.id}
                onClick={() => handleSelectPreset(preset.id)}
                onKeyDown={(e) => handlePresetKeyDown(e, index)}
                className={`flex items-center gap-3 min-h-[56px] p-3 rounded-lg border text-left transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 ${
                  isSelected
                    ? 'border-primary ring-2 ring-primary/30 bg-rose-50/40 dark:bg-zinc-800 shadow-sm'
                    : 'border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-900/70 hover:border-gray-400 dark:hover:border-zinc-500'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 ${preset.swatchBgClass} ${preset.swatchBorderClass}`}
                >
                  <Icon name="Heart" size={18} className={preset.swatchIconClass} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-gray-900 dark:text-zinc-100">
                    {preset.name}
                  </span>
                  <span className="block text-xs text-gray-600 dark:text-gray-300">
                    {preset.subtitle}
                  </span>
                </span>
                {isSelected && (
                  <span
                    aria-hidden="true"
                    className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-primary text-white shrink-0"
                  >
                    <Icon name="Check" size={12} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Detailed Visual Sliders & Toggles (full mode only) */}
      {mode === 'full' && (
        <div className="space-y-5">
          {SCENE_3D_CONTROL_GROUPS.map((group) => (
            <fieldset
              key={group.id}
              className="space-y-3 rounded-lg border border-gray-200/80 dark:border-zinc-700/80 bg-gray-50/50 dark:bg-zinc-900/40 p-4"
            >
              <legend className="px-1.5 text-xs font-semibold uppercase tracking-wider text-gray-700 dark:text-zinc-300">
                {group.title}
              </legend>

              {group.id === 'motion' && prefersReducedMotion && (
                <p
                  role="status"
                  className="text-xs text-gray-600 dark:text-gray-300 bg-white/80 dark:bg-zinc-800/80 border border-gray-200 dark:border-zinc-700 rounded-md px-3 py-2"
                >
                  Reduced motion is active in your browser. Motion previews stay paused to respect
                  your preference, while your saved settings still apply for guests without reduced
                  motion enabled.
                </p>
              )}

              <div className="space-y-3.5">
                {group.sliders.map((slider) => {
                  const rawNum = Number(effectiveTokens[slider.tokenKey]);
                  const currentValue = Number.isFinite(rawNum)
                    ? clamp3DTokenNumber(slider.tokenKey, rawNum)
                    : slider.min;
                  const displayVal = formatScene3DSliderValue(currentValue, slider.format);
                  const ariaValueText = formatScene3DAriaValueText(
                    currentValue,
                    slider.format,
                    slider.unitLabel
                  );

                  const unsupportedReason = getSliderUnsupportedReason(slider.tokenKey);
                  const isSliderDisabled = unsupportedReason !== null;
                  const sliderUnsupportedNoteId = `${slider.id}-unsupported-note`;

                  return (
                    <div key={slider.tokenKey} className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor={slider.id}
                          className="text-sm font-medium text-gray-900 dark:text-zinc-100"
                        >
                          {slider.label}
                        </label>
                        <span
                          data-testid={`${slider.id}-value`}
                          className="text-xs font-medium text-gray-600 dark:text-zinc-300 tabular-nums"
                        >
                          {displayVal}
                        </span>
                      </div>
                      <input
                        id={slider.id}
                        type="range"
                        min={slider.min}
                        max={slider.max}
                        step={slider.step}
                        value={currentValue}
                        disabled={isSliderDisabled}
                        aria-valuetext={ariaValueText}
                        aria-describedby={isSliderDisabled ? sliderUnsupportedNoteId : undefined}
                        onChange={(e) =>
                          handleSliderChange(slider.tokenKey, e.target.value)
                        }
                        className="w-full min-h-[24px] accent-primary cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
                      />
                      {isSliderDisabled && (
                        <p
                          id={sliderUnsupportedNoteId}
                          className="text-xs text-gray-600 dark:text-gray-300"
                        >
                          {unsupportedReason}
                        </p>
                      )}
                    </div>
                  );
                })}

                {group.id === 'shape' && (
                  <div className="flex items-center justify-between gap-4 pt-2 border-t border-gray-200 dark:border-zinc-700">
                    <div>
                      <label
                        htmlFor="scene3d-bevel-toggle"
                        className={`block text-sm font-medium text-gray-900 dark:text-zinc-100 ${
                          activeAssetMeta.supportsBevel ? 'cursor-pointer' : 'cursor-not-allowed'
                        }`}
                      >
                        Bevel Edges
                      </label>
                      <p
                        id="scene3d-bevel-desc"
                        className="text-xs text-gray-600 dark:text-gray-300"
                      >
                        Smooth chamfered highlights on 3D geometry
                      </p>
                      {!activeAssetMeta.supportsBevel && (
                        <p
                          id="scene3d-bevel-unsupported-note"
                          className="text-xs text-gray-600 dark:text-gray-300 mt-0.5"
                        >
                          Not available for {activeAssetMeta.label}. Beveled edges only apply to
                          extruded 3D shapes.
                        </p>
                      )}
                    </div>
                    <button
                      id="scene3d-bevel-toggle"
                      type="button"
                      role="switch"
                      disabled={!activeAssetMeta.supportsBevel}
                      aria-checked={bevelEnabled}
                      aria-describedby={
                        activeAssetMeta.supportsBevel
                          ? 'scene3d-bevel-desc'
                          : 'scene3d-bevel-desc scene3d-bevel-unsupported-note'
                      }
                      onClick={handleToggleBevel}
                      className={`relative inline-flex h-6 w-11 min-h-[24px] min-w-[44px] shrink-0 items-center rounded-full border-2 border-transparent transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 ${
                        activeAssetMeta.supportsBevel ? 'cursor-pointer' : ''
                      } ${
                        bevelEnabled
                          ? 'bg-primary'
                          : 'bg-gray-300 dark:bg-zinc-600'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                          bevelEnabled ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>
                )}
              </div>
            </fieldset>
          ))}
        </div>
      )}
    </div>
  );
});
