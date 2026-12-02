'use client';

import React, { useId, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Checkbox, FormGroup, Input, Label, Textarea } from '@/components/ui/forms';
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
}: ExternalRegistryFormProps) {
  const generatedId = useId();
  const prefix = idPrefix ?? `external-registry-${generatedId}`;

  const initialPreset = getExternalRegistryPreset(initialValues?.provider ?? 'amazon');
  const [provider, setProvider] = useState<ExternalRegistryProvider>(initialPreset.id);
  const [name, setName] = useState<string>(
    initialValues?.name ?? initialPreset.defaultTitle,
  );
  const [url, setUrl] = useState<string>(initialValues?.url ?? '');
  const [note, setNote] = useState<string>(initialValues?.note ?? '');
  const [isVisible, setIsVisible] = useState<boolean>(
    initialValues?.isVisible !== false,
  );
  const [nameError, setNameError] = useState<string | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);

  const activePreset = getExternalRegistryPreset(provider);

  const handleSelectPreset = (nextProvider: ExternalRegistryProvider) => {
    const nextPreset = getExternalRegistryPreset(nextProvider);
    setProvider(nextProvider);
    setName((currentName) => {
      const trimmed = currentName.trim();
      if (!trimmed || PRESET_DEFAULT_TITLES.has(trimmed)) {
        return nextPreset.defaultTitle;
      }
      return currentName;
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
      return;
    }

    await onSubmit({
      name: trimmedName,
      provider,
      url: safeUrl,
      note: note.trim() ? note.trim() : null,
      isVisible,
    });
  };

  const nameErrorId = `${prefix}-name-error`;
  const urlHintId = `${prefix}-url-hint`;
  const urlErrorId = `${prefix}-url-error`;

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-5">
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
            setName(e.target.value);
            if (nameError && e.target.value.trim()) {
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
            role="alert"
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
            setUrl(e.target.value);
            if (urlError && sanitizeExternalRegistryHref(e.target.value)) {
              setUrlError(null);
            }
          }}
          placeholder={activePreset.urlPlaceholder}
          aria-invalid={Boolean(urlError)}
          aria-describedby={urlError ? `${urlHintId} ${urlErrorId}` : urlHintId}
          required
        />
        <p id={urlHintId} className="text-xs text-muted-text mt-1">
          Paste your public store registry share link (https:// or http://). Saved directly without product scraping.
        </p>
        {urlError && (
          <p
            id={urlErrorId}
            role="alert"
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
          onChange={(e) => setNote(e.target.value)}
          placeholder={activePreset.notePlaceholder}
        />
      </FormGroup>

      <FormGroup className="flex items-center space-y-0 space-x-2.5">
        <Checkbox
          id={`${prefix}-visible`}
          checked={isVisible}
          onChange={(e) => setIsVisible(e.target.checked)}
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
            onClick={onCancel}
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
