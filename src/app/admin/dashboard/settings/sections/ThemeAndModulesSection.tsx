'use client';

import React, { useId, useMemo } from 'react';
import { FormGroup, Label, Input } from '@/components/ui/forms';
import { Button } from '@/components/ui/Button';
import { ThemeConfigurationPanel } from '@/components/admin/ThemeConfigurationPanel';
import { Scene3DCustomizationPanel } from '@/components/admin/Scene3DCustomizationPanel';
import { FEATURE_METADATA, FeatureId, resolveModuleConfig } from '@/lib/modulesRuntime';
import type { Scene3dConfig } from '@/lib/scene3d';
import type { ThemePreset } from '@/lib/theme/presets';
import { validateThemeOverrideRow, type ThemeOverrideRow } from './types';

interface ThemeCustomizationSectionProps {
  colorPrimary?: string;
  colorSecondary?: string;
  themePreset?: ThemePreset | string;
  layoutContainerMaxWidth?: string;
  layoutGridGap?: string;
  layoutCardPadding?: string;
  layoutBorderRadius?: string;
  themeTokens?: Record<string, string>;
  scene3dConfig?: Scene3dConfig;
  printBg?: string;
  printText?: string;
  printBorder?: string;
  printHeaderBorder?: string;
  printBadgeBg?: string;
  themeOverrideRows: ThemeOverrideRow[];
  themeTokensError: string;
  interactive3DEnabled?: boolean;
  onPreview3DScene?: () => void;
  onStudioLinkClick?: (e: React.MouseEvent<HTMLAnchorElement>) => void;
  onThemeConfigChange: (updated: Record<string, unknown>) => void;
  onAddThemeOverride: () => void;
  onUpdateThemeOverride: (rowId: string, field: 'key' | 'value', val: string) => void;
  onRemoveThemeOverride: (rowId: string) => void;
}

export const ThemeCustomizationSection = React.memo(function ThemeCustomizationSection({
  colorPrimary,
  colorSecondary,
  themePreset,
  layoutContainerMaxWidth,
  layoutGridGap,
  layoutCardPadding,
  layoutBorderRadius,
  themeTokens,
  scene3dConfig,
  printBg,
  printText,
  printBorder,
  printHeaderBorder,
  printBadgeBg,
  themeOverrideRows,
  themeTokensError,
  interactive3DEnabled = true,
  onPreview3DScene,
  onStudioLinkClick,
  onThemeConfigChange,
  onAddThemeOverride,
  onUpdateThemeOverride,
  onRemoveThemeOverride,
}: ThemeCustomizationSectionProps) {
  const themeValues = useMemo(
    () => ({
      colorPrimary,
      colorSecondary,
      themePreset,
      layoutContainerMaxWidth,
      layoutGridGap,
      layoutCardPadding,
      layoutBorderRadius,
      themeTokens,
      scene3dConfig,
      printBg: printBg || themeTokens?.['--print-bg'],
      printText: printText || themeTokens?.['--print-text'],
      printBorder: printBorder || themeTokens?.['--print-border'],
      printHeaderBorder: printHeaderBorder || themeTokens?.['--print-header-border'],
      printBadgeBg: printBadgeBg || themeTokens?.['--print-badge-bg'],
    }),
    [
      colorPrimary,
      colorSecondary,
      themePreset,
      layoutContainerMaxWidth,
      layoutGridGap,
      layoutCardPadding,
      layoutBorderRadius,
      themeTokens,
      scene3dConfig,
      printBg,
      printText,
      printBorder,
      printHeaderBorder,
      printBadgeBg,
    ]
  );

  return (
    <section className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow-md space-y-4">
      <h2 className="text-xl font-semibold mb-4">Theme Customization</h2>
      <ThemeConfigurationPanel values={themeValues} onChange={onThemeConfigChange} />
      <Scene3DCustomizationPanel
        themePreset={themePreset}
        themeTokens={themeTokens}
        scene3dConfig={scene3dConfig}
        interactive3DEnabled={interactive3DEnabled}
        onPreview3DScene={onPreview3DScene}
        onStudioLinkClick={onStudioLinkClick}
        onChange={onThemeConfigChange}
      />
      <div
        className="space-y-3 pt-4 border-t border-gray-200 dark:border-zinc-700"
        role="group"
        aria-labelledby="custom-theme-overrides-heading"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3
              id="custom-theme-overrides-heading"
              className="text-md font-semibold text-gray-900 dark:text-zinc-100"
            >
              Custom Theme Overrides
            </h3>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Fine-tune individual theme style values by adding named overrides (for example,
              --btn-radius set to 0.5rem).
            </p>
          </div>
          <Button type="button" variant="secondary" size="sm" onClick={onAddThemeOverride}>
            + Add Theme Override
          </Button>
        </div>

        {themeOverrideRows.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-gray-400 italic">
            No custom theme overrides added. Using your selected preset and controls above.
          </p>
        ) : (
          <div className="space-y-3">
            {themeOverrideRows.map((row, idx) => {
              const rowError = validateThemeOverrideRow(row);
              const keyInputId = `theme-override-key-${idx}`;
              const valueInputId = `theme-override-value-${idx}`;
              const rowErrorId = `theme-override-error-${idx}`;
              return (
                <div
                  key={row.id}
                  className="rounded-md border border-gray-200 dark:border-zinc-700 p-3 space-y-2 bg-gray-50/50 dark:bg-zinc-900/40"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-3 items-end">
                    <FormGroup state={rowError ? 'error' : 'default'}>
                      <Label htmlFor={keyInputId}>Override Name</Label>
                      <Input
                        id={keyInputId}
                        type="text"
                        value={row.key}
                        onChange={(e) => onUpdateThemeOverride(row.id, 'key', e.target.value)}
                        placeholder="e.g. --btn-radius"
                        aria-invalid={Boolean(rowError)}
                        aria-describedby={rowError ? rowErrorId : undefined}
                      />
                    </FormGroup>
                    <FormGroup state={rowError ? 'error' : 'default'}>
                      <Label htmlFor={valueInputId}>Override Value</Label>
                      <Input
                        id={valueInputId}
                        type="text"
                        value={row.value}
                        onChange={(e) => onUpdateThemeOverride(row.id, 'value', e.target.value)}
                        placeholder="e.g. 0.5rem or #ffffff"
                        aria-invalid={Boolean(rowError)}
                        aria-describedby={rowError ? rowErrorId : undefined}
                      />
                    </FormGroup>
                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      onClick={() => onRemoveThemeOverride(row.id)}
                      aria-label={`Remove theme override ${row.key || idx + 1}`}
                    >
                      Remove
                    </Button>
                  </div>
                  {rowError && (
                    <p id={rowErrorId} className="text-xs text-red-600 dark:text-red-400">
                      {rowError}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {themeTokensError && (
          <p role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">
            {themeTokensError}
          </p>
        )}
      </div>
    </section>
  );
});

const FEATURE_ENTRIES = Object.entries(FEATURE_METADATA) as Array<
  [FeatureId, (typeof FEATURE_METADATA)[FeatureId]]
>;

interface FeatureModulesSectionProps {
  modules: Parameters<typeof resolveModuleConfig>[0];
  onToggleFeature: (featureId: FeatureId, checked: boolean) => void;
}

export const FeatureModulesSection = React.memo(function FeatureModulesSection({
  modules,
  onToggleFeature,
}: FeatureModulesSectionProps) {
  const headingId = useId();
  const currentModules = useMemo(() => resolveModuleConfig(modules), [modules]);
  const isRegistryDisabled = !currentModules.registry;

  return (
    <section className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow-md space-y-4">
      <h2 id={headingId} className="text-xl font-semibold mb-2">Feature &amp; Module Management</h2>
      <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
        Enable or disable optional site capabilities. Disabling a feature removes its navigation
        links, protects page routes, disables backend API endpoints, and handles dependencies
        automatically.
      </p>

      <div
        role="note"
        aria-label="Guest login passcode configuration"
        className="p-4 rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50/50 dark:bg-blue-950/30 text-sm text-blue-900 dark:text-blue-200"
      >
        <p className="font-semibold">Guest Login Passcode</p>
        <p className="text-xs text-blue-800 dark:text-blue-300 mt-1">
          Site-wide guest login gatekeeping is controlled via environment configuration (
          <code className="font-mono">GUEST_PASSCODE</code> and{' '}
          <code className="font-mono">GUEST_SESSION_SECRET</code>) enforced in Edge middleware
          rather than a database toggle. Update your deployment environment variables to enable,
          rotate, or disable the guest passcode gate.
        </p>
      </div>

      <div role="group" aria-labelledby={headingId} className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {FEATURE_ENTRIES.map(([featureId, meta]) => {
          const isChecked = currentModules[featureId];
          const isDependencyBlocked =
            meta.dependencies?.includes('registry') && isRegistryDisabled;

          return (
            <div
              key={featureId}
              className={`p-4 rounded-lg border transition-colors ${
                isChecked
                  ? 'border-rose-200 dark:border-rose-900/60 bg-rose-50/30 dark:bg-rose-950/20'
                  : 'border-gray-200 dark:border-gray-700 bg-gray-50/50 dark:bg-gray-800/50 opacity-80'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <label
                    htmlFor={`feature-${featureId}`}
                    className="font-semibold text-gray-900 dark:text-gray-100 cursor-pointer flex items-center gap-2"
                  >
                    {meta.title}
                    {isDependencyBlocked && (
                      <span className="text-xs bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300 px-2 py-0.5 rounded font-normal">
                        Requires Registry
                      </span>
                    )}
                  </label>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                    {meta.description}
                  </p>
                </div>
                <input
                  id={`feature-${featureId}`}
                  type="checkbox"
                  checked={isChecked}
                  disabled={isDependencyBlocked}
                  onChange={(e) => onToggleFeature(featureId, e.target.checked)}
                  className="h-5 w-5 rounded border-gray-300 text-rose-600 focus:ring-rose-500 cursor-pointer mt-1"
                />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
});
