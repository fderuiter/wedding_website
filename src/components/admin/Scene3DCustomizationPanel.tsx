'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { ASSET_METADATA_REGISTRY, BACKDROP_REGISTRY } from '@/app/heart/registry';
import { type ThemePreset } from '@/lib/theme/presets';
import { stripAll3DThemeTokens, type Scene3dConfig } from '@/lib/scene3d';
import {
  SCENE_3D_CONTROL_GROUPS,
  SCENE_3D_PRESETS,
  type Scene3DPresetId,
  applyScene3DPresetToConfig,
  clamp3DTokenNumber,
  clearScene3dAppearanceConfig,
  formatScene3DAriaValueText,
  formatScene3DSliderValue,
  hasCustomScene3dAppearance,
  matchScene3DPreset,
  resolveActiveScene3D,
  resolveEffective3DTokens,
  updateScene3dConfigFromTokenKey,
} from '@/lib/theme/scene3d';

interface Scene3DCustomizationPanelProps {
  themePreset?: ThemePreset | string;
  themeTokens?: Record<string, string>;
  scene3dConfig?: Scene3dConfig;
  onChange: (updated: {
    scene3dConfig?: Scene3dConfig;
    themeTokens?: Record<string, string>;
  }) => void;
  onPreview3DScene?: () => void;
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

  const hasCustom3DOverrides = useMemo(
    () => hasCustomScene3dAppearance(scene3dConfig, themeTokens),
    [scene3dConfig, themeTokens],
  );

  const activeScene = useMemo(
    () => resolveActiveScene3D(scene3dConfig, themeTokens, themePreset),
    [scene3dConfig, themeTokens, themePreset],
  );

  const activeAssetMeta =
    ASSET_METADATA_REGISTRY[activeScene.asset] ?? ASSET_METADATA_REGISTRY['extruded-heart'];
  const activeBackdropMeta =
    BACKDROP_REGISTRY[activeScene.backdrop] ?? BACKDROP_REGISTRY['starlight-noir'];

  const bevelEnabled =
    (effectiveTokens['--3d-extrusion-bevel-enabled'] ?? 'true').trim().toLowerCase() !== 'false';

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
    if (tokenKey === '--3d-extrusion-depth' && !activeAssetMeta.supportsExtrusionDepth) {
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

  const handleResetDefaults = () => {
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
      <div className="flex flex-wrap items-center justify-between gap-2">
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
              : 'Pick a curated 3D look or fine-tune finish, lighting, shape, and motion.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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
          <button
            type="button"
            onClick={handleResetDefaults}
            disabled={!hasCustom3DOverrides}
            className="inline-flex min-h-[30px] items-center px-2.5 py-1 rounded-md text-xs font-semibold text-primary hover:underline disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Reset Look Defaults
          </button>
        </div>
      </div>

      {mode === 'full' && (
        <div className="space-y-3">
          <p className="text-xs text-gray-600 dark:text-gray-300">
            Resets finish, lighting, shape, and motion only. Saved heart scene presets stay intact.
          </p>
          <div
            data-testid="active-heart-scene-summary"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-200 dark:border-zinc-700 bg-gray-50/90 dark:bg-zinc-900/60 px-3 py-2 text-xs"
          >
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-gray-700 dark:text-gray-300">
              <span className="font-semibold text-gray-900 dark:text-zinc-100">
                Active Heart Scene
              </span>
              <span aria-hidden="true" className="text-muted-text">
                |
              </span>
              <span>
                Centerpiece:{' '}
                <strong className="font-medium text-gray-900 dark:text-zinc-100">
                  {activeAssetMeta.label}
                </strong>
              </span>
              <span aria-hidden="true" className="text-muted-text">
                &bull;
              </span>
              <span>
                Backdrop:{' '}
                <strong className="font-medium text-gray-900 dark:text-zinc-100">
                  {activeBackdropMeta.label}
                </strong>
              </span>
            </div>
            <Link
              href="/heart"
              className="font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
            >
              Edit in 3D Studio
            </Link>
          </div>
        </div>
      )}

      {!interactive3DEnabled && mode === 'full' && (
        <div
          role="note"
          className="rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5"
        >
          <Icon name="AlertTriangle" size={16} className="shrink-0 mt-0.5 text-amber-700 dark:text-amber-300" />
          <p>
            Interactive 3D is currently turned off in <strong>Feature &amp; Module Management</strong>.
            You can still adjust your 3D style here, and re-enable Interactive 3D when you are ready
            to preview or publish <code className="font-mono">/heart</code>.
          </p>
        </div>
      )}

      {/* Curated 3D Look Cards (2x2 grid) */}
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

                  const isSliderDisabled =
                    slider.tokenKey === '--3d-extrusion-depth' &&
                    !activeAssetMeta.supportsExtrusionDepth;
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
                          Not available for {activeAssetMeta.label}. Extrusion depth only applies to
                          extruded 3D shapes.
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
