'use client';

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import {
  Checkbox,
  FormGroup,
  Input,
  Label,
  Textarea,
  focusFirstInvalidControl,
} from '@/components/ui/forms';
import { useFormPersist } from '@/hooks/useFormPersist';
import {
  EXTERNAL_REGISTRY_PRESETS,
  getExternalRegistryPreset,
  sanitizeExternalRegistryHref,
  type ExternalRegistryProvider,
} from '@/utils/externalRegistryPresets';
import type { ExternalRegistry } from '../types';

export interface ExternalRegistryFormValues {
  name: string;
  provider: ExternalRegistryProvider;
  url: string;
  note: string | null;
  isVisible: boolean;
}

export interface ExternalRegistryFormProps {
  initialValues?: Partial<ExternalRegistry>;
  onSubmit: (_values: ExternalRegistryFormValues) => Promise<void> | void;
  onCancel?: () => void;
  isSubmitting?: boolean;
  submitLabel?: string;
  idPrefix?: string;
  persistKey?: string;
  onDirtyChange?: (_isDirty: boolean) => void;
}

interface ExternalRegistryDraft {
  provider: ExternalRegistryProvider;
  name: string;
  url: string;
  note: string;
  isVisible: boolean;
}

const PRESET_DEFAULT_TITLES = new Set(
  EXTERNAL_REGISTRY_PRESETS.map((preset) => preset.defaultTitle).filter(Boolean),
);

export function ExternalRegistryForm({
  initialValues,
  onSubmit,
  onCancel,
  isSubmitting = false,
  submitLabel = 'Save Store Registry',
  idPrefix,
  persistKey,
  onDirtyChange,
}: ExternalRegistryFormProps) {
  const generatedId = useId();
  const prefix = idPrefix ?? `external-registry-${generatedId}`;
  const formRef = useRef<HTMLFormElement>(null);

  const initialPreset = getExternalRegistryPreset(initialValues?.provider ?? 'amazon');
  const baselineValues = useMemo<ExternalRegistryDraft>(
    () => ({
      provider: initialPreset.id,
      name: initialValues?.name ?? initialPreset.defaultTitle,
      url: initialValues?.url ?? '',
      note: initialValues?.note ?? '',
      isVisible: initialValues?.isVisible !== false,
    }),
    [
      initialPreset.defaultTitle,
      initialPreset.id,
      initialValues?.isVisible,
      initialValues?.name,
      initialValues?.note,
      initialValues?.url,
    ],
  );

  const [draft, setDraft, clearPersistedState] = useFormPersist<ExternalRegistryDraft>(
    persistKey ?? `external-registry-ephemeral-${prefix}`,
    baselineValues,
    { enabled: Boolean(persistKey) },
  );

  const lastAppliedPrefillUrlRef = useRef<string | null>(null);
  useEffect(() => {
    const incomingUrl = initialValues?.url?.trim();
    if (
      persistKey &&
      incomingUrl &&
      incomingUrl !== lastAppliedPrefillUrlRef.current
    ) {
      lastAppliedPrefillUrlRef.current = incomingUrl;
      const incomingPreset = getExternalRegistryPreset(
        initialValues?.provider ?? 'amazon',
      );
      setDraft((prev) => ({
        ...prev,
        provider: incomingPreset.id,
        name: initialValues?.name ?? incomingPreset.defaultTitle,
        url: incomingUrl,
      }));
    }
  }, [initialValues?.name, initialValues?.provider, initialValues?.url, persistKey, setDraft]);

  const { provider, name, url, note, isVisible } = draft;
  const [nameError, setNameError] = useState<string | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [validationErrorTick, setValidationErrorTick] = useState(0);

  const isDirty =
    provider !== baselineValues.provider ||
    name !== baselineValues.name ||
    url !== baselineValues.url ||
    note !== baselineValues.note ||
    isVisible !== baselineValues.isVisible;

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    if (validationErrorTick > 0) {
      focusFirstInvalidControl(formRef.current);
    }
  }, [validationErrorTick]);

  const activePreset = getExternalRegistryPreset(provider);

  const handleSelectPreset = (nextProvider: ExternalRegistryProvider) => {
    const nextPreset = getExternalRegistryPreset(nextProvider);
    setDraft((prev) => {
      const trimmed = prev.name.trim();
      const nextName =
        !trimmed || PRESET_DEFAULT_TITLES.has(trimmed)
          ? nextPreset.defaultTitle
          : prev.name;
      return {
        ...prev,
        provider: nextProvider,
        name: nextName,
      };
    });
    if (nameError && nextPreset.defaultTitle) {
      setNameError(null);
    }
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const trimmedName = name.trim();
    const safeUrl = sanitizeExternalRegistryHref(url);

    let hasError = false;
    if (!trimmedName) {
      setNameError('Store title is required.');
      hasError = true;
    } else {
      setNameError(null);
    }

    if (!safeUrl) {
      setUrlError('Enter a valid http:// or https:// store registry URL.');
      hasError = true;
    } else {
      setUrlError(null);
    }

    if (hasError || !safeUrl) {
      setValidationErrorTick((tick) => tick + 1);
      return;
    }

    await onSubmit({
      name: trimmedName,
      provider,
      url: safeUrl,
      note: note.trim() ? note.trim() : null,
      isVisible,
    });
    clearPersistedState();
  };

  const handleCancelClick = () => {
    clearPersistedState();
    onCancel?.();
  };

  const nameErrorId = `${prefix}-name-error`;
  const urlHintId = `${prefix}-url-hint`;
  const urlErrorId = `${prefix}-url-error`;

  return (
    <form ref={formRef} onSubmit={handleSubmit} noValidate className="space-y-5">
      <fieldset>
        <legend className="text-sm font-semibold text-foreground mb-2">
          Quick Retailer Presets
        </legend>
        <div className="flex flex-wrap gap-2">
          {EXTERNAL_REGISTRY_PRESETS.map((preset) => {
            const isSelected = provider === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={isSelected}
                data-testid={`store-preset-${preset.id}`}
                onClick={() => handleSelectPreset(preset.id)}
                className={`inline-flex items-center justify-center min-h-9 px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  isSelected
                    ? 'bg-primary text-[var(--color-text-on-primary,#ffffff)] border-primary shadow-xs'
                    : 'bg-surface text-foreground border-stone-300 dark:border-stone-600 hover:border-primary hover:text-primary'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </fieldset>

      <FormGroup>
        <Label htmlFor={`${prefix}-name`}>Store Title</Label>
        <Input
          id={`${prefix}-name`}
          type="text"
          maxLength={120}
          value={name}
          onChange={(e) => {
            const nextValue = e.target.value;
            setDraft((prev) => ({ ...prev, name: nextValue }));
            if (nameError && nextValue.trim()) {
              setNameError(null);
            }
          }}
          placeholder={activePreset.defaultTitle || 'e.g., Heath Ceramics Registry'}
          aria-invalid={Boolean(nameError)}
          aria-describedby={nameError ? nameErrorId : undefined}
          required
        />
        {nameError && (
          <p
            id={nameErrorId}
            className="text-xs font-medium text-red-700 dark:text-red-300 mt-1"
          >
            {nameError}
          </p>
        )}
      </FormGroup>

      <FormGroup>
        <Label htmlFor={`${prefix}-url`}>Registry URL</Label>
        <Input
          id={`${prefix}-url`}
          type="url"
          inputMode="url"
          maxLength={2000}
          value={url}
          onChange={(e) => {
            const nextValue = e.target.value;
            setDraft((prev) => ({ ...prev, url: nextValue }));
            if (urlError && sanitizeExternalRegistryHref(nextValue)) {
              setUrlError(null);
            }
          }}
          placeholder={activePreset.urlPlaceholder}
          aria-invalid={Boolean(urlError)}
          aria-describedby={urlError ? `${urlHintId} ${urlErrorId}` : urlHintId}
          required
        />
        <p id={urlHintId} className="text-xs text-muted-text mt-1">
          Paste your public store registry share link (e.g., www.amazon.com/wedding/share/... or https://...). Saved directly without product scraping.
        </p>
        {urlError && (
          <p
            id={urlErrorId}
            className="text-xs font-medium text-red-700 dark:text-red-300 mt-1"
          >
            {urlError}
          </p>
        )}
      </FormGroup>

      <FormGroup>
        <Label htmlFor={`${prefix}-note`}>Guest Note (Optional)</Label>
        <Textarea
          id={`${prefix}-note`}
          rows={2}
          maxLength={300}
          value={note}
          onChange={(e) => {
            const nextValue = e.target.value;
            setDraft((prev) => ({ ...prev, note: nextValue }));
          }}
          placeholder={activePreset.notePlaceholder}
        />
      </FormGroup>

      <FormGroup className="flex items-center space-y-0 space-x-2.5">
        <Checkbox
          id={`${prefix}-visible`}
          checked={isVisible}
          onChange={(e) => {
            const nextChecked = e.target.checked;
            setDraft((prev) => ({ ...prev, isVisible: nextChecked }));
          }}
        />
        <Label htmlFor={`${prefix}-visible`} className="font-normal cursor-pointer">
          Display on public registry directory
        </Label>
      </FormGroup>

      <div className="flex flex-wrap justify-end gap-2.5 pt-2">
        {onCancel && (
          <Button
            type="button"
            variant="outline"
            disabled={isSubmitting}
            onClick={handleCancelClick}
          >
            Cancel
          </Button>
        )}
        <Button type="submit" variant="primary" disabled={isSubmitting}>
          {isSubmitting ? 'Saving...' : submitLabel}
        </Button>
      </div>
    </form>
  );
}
