'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';

// eslint-disable-next-line no-restricted-imports
import { apiClient } from '@/features/admin/apiClient';
import { useAdminSettings } from '@/hooks/admin/useAdminSettings';
import { Dialog, useDirtyConfirmClose } from '@/components/ui/Dialog';
import { AdminViewState } from '@/components/admin/AdminViewState';
import AdminPreviewLayout, { type AdminPreviewRoute } from '@/components/admin/AdminPreviewLayout';
import { FormGroup, Label, Input, Select, FormMessage } from '@/components/ui/forms';
import { Button } from '@/components/ui/Button';
import { StickyBar } from '@/components/ui/useStickyOffset';
import { useToast } from '@/components/ui/ToastProvider';
import { useAdminBroadcast } from '@/hooks/admin/useAdminBroadcast';
import { MAX_UPLOAD_SIZE, ACCEPTED_IMAGE_TYPES } from '@/utils/uploadValidation';
import { FeatureId, resolveModuleConfig } from '@/lib/modulesRuntime';
import type {
  AddressLookupCandidate,
  CoordinateBadgeState,
} from '@/components/admin/AddressLookupInput';
import { hasValidCoordinates, isNonPlaceholderVenueText } from '@/utils/maps';
import { formatCleanVenueParts, syncUnmodifiedStarterCopy } from '@/lib/setupCopy';
import {
  extractScene3dConfigFromTokens,
  mergeScene3dConfigs,
  normalizeScene3dConfig,
  stripAll3DThemeTokens,
  type Scene3dConfig,
} from '@/lib/scene3dRuntime';
import { stripPresetDefaultTokens } from '@/lib/theme/presets';
import {
  DEFAULT_CEREMONY_TIME,
  extractVenueDateAndTime,
  formatVenueCeremonyConfirmation,
  normalizeVenueWeddingDate,
} from '@/utils/venueDateTime';
import {
  CoreIdentitySection,
  VenueLocationSection,
} from './sections/CoreIdentityAndVenueSection';
import {
  NarrativeContentSection,
  RegistryShippingAndAccessSection,
  RsvpAccessControlSection,
} from './sections/RegistryAndRsvpSection';
import {
  FeatureModulesSection,
  ThemeCustomizationSection,
} from './sections/ThemeAndModulesSection';
import {
  BrandingAssetsSection,
  MessagingBroadcastSection,
  SeoMetadataSection,
} from './sections/MessagingBrandingAndSeoSection';
import {
  is3DTokenKey,
  isPrintTokenKey,
  validateThemeOverrideRow,
  type SettingsBrandingProfile,
  type SettingsDraftConfig,
  type ThemeOverrideRow,
} from './sections/types';

function getSettingsErrorMessage(err: unknown, fallback = ''): string {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const candidate = (err as { message?: unknown }).message;
    if (typeof candidate === 'string' && candidate) {
      return candidate;
    }
  }
  if (typeof err === 'string' && err) {
    return err;
  }
  return fallback;
}

function extractThemeOverrideRows(
  cfg: SettingsDraftConfig | null | undefined
): ThemeOverrideRow[] {
  const rawTokens: unknown = cfg?.themeTokens;
  if (!rawTokens) return [];
  try {
    const tokensObj =
      typeof rawTokens === 'string' ? JSON.parse(rawTokens) : rawTokens;
    if (!tokensObj || typeof tokensObj !== 'object' || Array.isArray(tokensObj)) {
      return [];
    }
    const sparseTokens = stripPresetDefaultTokens(
      tokensObj as Record<string, string>,
      cfg?.themePreset
    );
    return Object.entries(sparseTokens)
      .filter(([key]) => !isPrintTokenKey(key) && !is3DTokenKey(key))
      .map(([key, val], idx) => ({
        id: `override-${idx}-${key}`,
        key,
        value: String(val ?? ''),
      }));
  } catch {
    return [];
  }
}

function normalizeComparableConfigValue(config: SettingsDraftConfig, key: string): unknown {
  if (key === 'partner1Name' || key === 'brideName') {
    return config.partner1Name ?? config.brideName ?? '';
  }
  if (key === 'partner2Name' || key === 'groomName') {
    return config.partner2Name ?? config.groomName ?? '';
  }
  if (key === 'ceremonyTime') {
    return config.ceremonyTime ?? DEFAULT_CEREMONY_TIME;
  }
  const val = config[key];
  return val === undefined || val === null ? '' : val;
}

function hasSettingsDraftChanges(
  currentConfig: SettingsDraftConfig | null,
  baseConfig: SettingsDraftConfig | null,
  currentRows: ThemeOverrideRow[],
  baseRows: ThemeOverrideRow[]
): boolean {
  if (!currentConfig || !baseConfig) return false;
  if (currentRows.length !== baseRows.length) return true;
  for (let i = 0; i < currentRows.length; i += 1) {
    if (
      currentRows[i].key !== baseRows[i].key ||
      currentRows[i].value !== baseRows[i].value
    ) {
      return true;
    }
  }
  if (currentConfig === baseConfig) return false;
  const keys = new Set([...Object.keys(baseConfig), ...Object.keys(currentConfig)]);
  for (const key of keys) {
    const currVal = normalizeComparableConfigValue(currentConfig, key);
    const baseVal = normalizeComparableConfigValue(baseConfig, key);
    if (Object.is(currVal, baseVal)) {
      continue;
    }
    if (
      typeof currVal === 'object' &&
      currVal !== null &&
      typeof baseVal === 'object' &&
      baseVal !== null &&
      JSON.stringify(currVal) === JSON.stringify(baseVal)
    ) {
      continue;
    }
    return true;
  }
  return false;
}

export default function AdminSettingsPage() {
  const router = useRouter();
  const { addToast, confirm } = useToast();
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [activePreviewRoute, setActivePreviewRoute] = useState<string>('/');
  const [mobilePane, setMobilePane] = useState<'editor' | 'preview'>('editor');
  const [fallbackPreviewIso] = useState<string>(() => new Date().toISOString());

  const {
    config: initialConfig,
    loading,
    saving,
    error,
    saveSettings,
    profiles,
    loadingList,
    createProfile,
    creating,
    fetchAll,
  } = useAdminSettings(selectedProfileId ?? undefined);

  const activeProfileId = useMemo<string | undefined>(() => {
    if (selectedProfileId) return selectedProfileId;
    if (typeof initialConfig?.id === 'string' && initialConfig.id.trim().length > 0) {
      return initialConfig.id;
    }
    if (
      Array.isArray(profiles) &&
      typeof profiles[0]?.id === 'string' &&
      profiles[0].id.trim().length > 0
    ) {
      return profiles[0].id;
    }
    return undefined;
  }, [selectedProfileId, initialConfig?.id, profiles]);

  const { testConnection, testingConnection } = useAdminBroadcast();

  const [configOverride, setConfigOverride] = useState<{
    base: SettingsDraftConfig | null | undefined;
    value: SettingsDraftConfig | null;
  } | null>(null);
  const [overrideRowsState, setOverrideRowsState] = useState<{
    base: SettingsDraftConfig | null | undefined;
    rows: ThemeOverrideRow[];
  } | null>(null);
  const [savedBaselineState, setSavedBaselineState] = useState<{
    base: SettingsDraftConfig | null | undefined;
    config: SettingsDraftConfig | null;
    rows: ThemeOverrideRow[];
  } | null>(null);
  const [themeTokensError, setThemeTokensError] = useState('');
  const [venueCoordsPending, setVenueCoordsPending] = useState(false);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [newProfileData, setNewProfileData] = useState({
    partner1Name: '',
    partner2Name: '',
    subdomain: '',
  });
  const [createError, setCreateError] = useState('');

  const localConfig: SettingsDraftConfig | null =
    configOverride && configOverride.base === initialConfig
      ? configOverride.value
      : ((initialConfig as SettingsDraftConfig | null | undefined) ?? null);
  const themeOverrideRows = useMemo(
    () =>
      overrideRowsState && overrideRowsState.base === initialConfig
        ? overrideRowsState.rows
        : extractThemeOverrideRows(initialConfig as SettingsDraftConfig | null | undefined),
    [overrideRowsState, initialConfig]
  );
  const baselineConfig: SettingsDraftConfig | null =
    savedBaselineState && savedBaselineState.base === initialConfig
      ? savedBaselineState.config
      : ((initialConfig as SettingsDraftConfig | null | undefined) ?? null);
  const baselineRows = useMemo(
    () =>
      savedBaselineState && savedBaselineState.base === initialConfig
        ? savedBaselineState.rows
        : extractThemeOverrideRows(initialConfig as SettingsDraftConfig | null | undefined),
    [savedBaselineState, initialConfig]
  );

  const isDirty = useMemo(
    () => hasSettingsDraftChanges(localConfig, baselineConfig, themeOverrideRows, baselineRows),
    [localConfig, baselineConfig, themeOverrideRows, baselineRows]
  );

  const localConfigRef = useRef(localConfig);
  const themeOverrideRowsRef = useRef(themeOverrideRows);
  const isDirtyRef = useRef(isDirty);

  useEffect(() => {
    localConfigRef.current = localConfig;
    themeOverrideRowsRef.current = themeOverrideRows;
    isDirtyRef.current = isDirty;
  }, [localConfig, themeOverrideRows, isDirty]);

  const isCreateProfileDirty = Boolean(
    newProfileData.partner1Name.trim() ||
      newProfileData.partner2Name.trim() ||
      newProfileData.subdomain.trim()
  );

  const closeCreateProfileDialog = useCallback(() => {
    setIsCreateOpen(false);
    setCreateError('');
    setNewProfileData({ partner1Name: '', partner2Name: '', subdomain: '' });
  }, []);

  const handleRequestCloseCreateProfile = useDirtyConfirmClose(
    isCreateProfileDirty,
    closeCreateProfileDialog
  );

  useEffect(() => {
    if (!isDirty) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  const confirmDiscardChanges = useCallback(async () => {
    if (!isDirtyRef.current) return true;
    if (typeof confirm === 'function') {
      return confirm('You have unsaved changes. Are you sure you want to discard them?');
    }
    return true;
  }, [confirm]);

  const setLocalConfig = useCallback(
    (
      updater:
        | SettingsDraftConfig
        | null
        | ((prev: SettingsDraftConfig | null) => SettingsDraftConfig | null)
    ) => {
      setConfigOverride((prev) => {
        const current =
          prev && prev.base === initialConfig
            ? prev.value
            : ((initialConfig as SettingsDraftConfig | null | undefined) ?? null);
        const next = typeof updater === 'function' ? updater(current) : updater;
        return { base: initialConfig as SettingsDraftConfig | null | undefined, value: next };
      });
    },
    [initialConfig]
  );

  const syncThemeOverrideRows = useCallback(
    (nextRows: ThemeOverrideRow[]) => {
      setOverrideRowsState({ base: initialConfig, rows: nextRows });

      const firstRowError = nextRows.map(validateThemeOverrideRow).find(Boolean) || '';
      const seenKeys = new Set<string>();
      let duplicateError = '';
      for (const row of nextRows) {
        const k = row.key.trim();
        if (!k) continue;
        if (seenKeys.has(k)) {
          duplicateError = `Duplicate override name "${k}". Each override name should appear once.`;
          break;
        }
        seenKeys.add(k);
      }

      const combinedError = firstRowError || duplicateError;
      setThemeTokensError(combinedError);

      if (!combinedError) {
        setLocalConfig((prev) => {
          const existingTokens =
            prev?.themeTokens && typeof prev.themeTokens === 'object' ? prev.themeTokens : {};
          const preservedManagedTokens: Record<string, string> = {};
          for (const [k, v] of Object.entries(existingTokens)) {
            if ((isPrintTokenKey(k) || is3DTokenKey(k)) && typeof v === 'string') {
              preservedManagedTokens[k] = v;
            }
          }
          const customTokens: Record<string, string> = { ...preservedManagedTokens };
          for (const row of nextRows) {
            const trimmedKey = row.key.trim();
            if (trimmedKey) {
              customTokens[trimmedKey] = row.value;
            }
          }
          return { ...(prev ?? {}), themeTokens: customTokens };
        });
      }
    },
    [initialConfig, setLocalConfig]
  );

  const handleTestConnection = useCallback(
    async (type: 'email' | 'sms') => {
      const cfg = localConfigRef.current;
      try {
        const res = (await testConnection({
          type,
          provider: type === 'email' ? cfg?.emailProvider : cfg?.smsProvider,
          smtpHost: cfg?.smtpHost,
          smtpPort: cfg?.smtpPort ? Number(cfg.smtpPort) : 587,
          smtpUser: cfg?.smtpUser,
          smtpPass: cfg?.smtpPass,
          smtpFrom: cfg?.smtpFrom,
          smtpSecure: Boolean(cfg?.smtpSecure) || Number(cfg?.smtpPort) === 465,
          resendApiKey: cfg?.resendApiKey,
          resendFrom: cfg?.resendFrom,
          sendgridApiKey: cfg?.sendgridApiKey,
          sendgridFrom: cfg?.sendgridFrom,
          twilioAccountSid: cfg?.twilioAccountSid,
          twilioAuthToken: cfg?.twilioAuthToken,
          twilioFromNumber: cfg?.twilioFromNumber,
        })) as { success?: boolean; error?: string };

        if (res.success) {
          addToast(`Successfully verified ${type.toUpperCase()} provider configuration!`, 'success');
        } else {
          addToast(`Connection test failed: ${res.error || 'Unknown error'}`, 'error');
        }
      } catch (err: unknown) {
        addToast(`Connection test failed: ${getSettingsErrorMessage(err, 'Unknown error')}`, 'error');
      }
    },
    [testConnection, addToast]
  );

  const handleTestEmail = useCallback(() => {
    void handleTestConnection('email');
  }, [handleTestConnection]);

  const handleTestSms = useCallback(() => {
    void handleTestConnection('sms');
  }, [handleTestConnection]);

  const handleLogsClick = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>) => {
      if (!isDirtyRef.current) return;
      e.preventDefault();
      void confirmDiscardChanges().then((ok) => {
        if (ok) {
          router.push('/admin/dashboard/history?tab=broadcasts');
        }
      });
    },
    [confirmDiscardChanges, router]
  );

  const handleAddThemeOverride = useCallback(() => {
    const currentRows = themeOverrideRowsRef.current;
    const newRow: ThemeOverrideRow = {
      id: `override-${Date.now()}-${currentRows.length}`,
      key: '',
      value: '',
    };
    syncThemeOverrideRows([...currentRows, newRow]);
  }, [syncThemeOverrideRows]);

  const handleUpdateThemeOverride = useCallback(
    (rowId: string, field: 'key' | 'value', val: string) => {
      const nextRows = themeOverrideRowsRef.current.map((row) =>
        row.id === rowId ? { ...row, [field]: val } : row
      );
      syncThemeOverrideRows(nextRows);
    },
    [syncThemeOverrideRows]
  );

  const handleRemoveThemeOverride = useCallback(
    (rowId: string) => {
      const nextRows = themeOverrideRowsRef.current.filter((row) => row.id !== rowId);
      syncThemeOverrideRows(nextRows);
    },
    [syncThemeOverrideRows]
  );

  const handleThemeConfigChange = useCallback(
    (updated: Record<string, unknown>) => {
      const currentCfg = localConfigRef.current;
      const prevPreset = currentCfg?.themePreset || 'classic';
      const nextPreset = (updated.themePreset as string | undefined) || prevPreset;
      const isPresetSwitch = Boolean(
        updated.themePreset && updated.themePreset !== prevPreset
      );

      if (isPresetSwitch) {
        const filteredRows = themeOverrideRowsRef.current.filter((row) => {
          const k = row.key.trim();
          if (!k) return true;
          const cleaned = stripPresetDefaultTokens({ [k]: row.value }, nextPreset, prevPreset);
          return Object.prototype.hasOwnProperty.call(cleaned, k);
        });
        setOverrideRowsState({
          base: initialConfig as SettingsDraftConfig | null | undefined,
          rows: filteredRows,
        });
      }

      setLocalConfig((prev) => {
        const activePrevPreset = prev?.themePreset || 'classic';
        const activeNextPreset =
          (updated.themePreset as string | undefined) || activePrevPreset;
        let nextThemeTokens: Record<string, string>;

        if (updated.themePreset && updated.themePreset !== activePrevPreset) {
          nextThemeTokens = stripPresetDefaultTokens(
            (updated.themeTokens as Record<string, string> | undefined) ?? prev?.themeTokens,
            activeNextPreset,
            activePrevPreset
          );
        } else if (updated.themeTokens !== undefined) {
          const customUnmanaged: Record<string, string> = {};
          for (const [k, v] of Object.entries(prev?.themeTokens || {})) {
            if (!isPrintTokenKey(k) && !is3DTokenKey(k) && typeof v === 'string') {
              customUnmanaged[k] = v;
            }
          }
          nextThemeTokens = stripPresetDefaultTokens(
            {
              ...customUnmanaged,
              ...(updated.themeTokens as Record<string, string>),
            },
            activeNextPreset
          );
        } else {
          nextThemeTokens = prev?.themeTokens || {};
        }

        return {
          ...(prev ?? {}),
          ...updated,
          themeTokens: nextThemeTokens,
        };
      });
    },
    [initialConfig, setLocalConfig]
  );

  const handleToggleFeature = useCallback(
    (featureId: FeatureId, newChecked: boolean) => {
      setLocalConfig((prev) => {
        const currentModules = resolveModuleConfig(prev?.modules);
        const updatedModules = { ...currentModules, [featureId]: newChecked };
        if (featureId === 'registry' && !newChecked) {
          updatedModules.groupGifting = false;
        }
        if (featureId === 'countdown') {
          return {
            ...(prev ?? {}),
            showCountdown: newChecked,
            modules: updatedModules,
          };
        }
        if (featureId === 'addToCalendar') {
          return {
            ...(prev ?? {}),
            showAddToCalendar: newChecked,
            modules: updatedModules,
          };
        }
        return {
          ...(prev ?? {}),
          modules: updatedModules,
        };
      });
    },
    [setLocalConfig]
  );

  const handleSubmit = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!localConfig) return;
    if (themeTokensError) {
      addToast(themeTokensError, 'error');
      return;
    }
    try {
      const rawTokens =
        localConfig.themeTokens && typeof localConfig.themeTokens === 'object'
          ? localConfig.themeTokens
          : {};
      const payloadScene3dConfig = mergeScene3dConfigs(
        normalizeScene3dConfig(localConfig.scene3dConfig),
        extractScene3dConfigFromTokens(rawTokens),
      );
      const payloadThemeTokens = stripAll3DThemeTokens(
        stripPresetDefaultTokens(rawTokens, localConfig.themePreset),
      );
      const normalizedMaxPendingReservations =
        localConfig.maxPendingReservations !== undefined && localConfig.maxPendingReservations !== ''
          ? Math.min(100, Math.max(1, Math.trunc(Number(localConfig.maxPendingReservations))))
          : undefined;
      const payloadToSave = {
        ...localConfig,
        ...(normalizedMaxPendingReservations !== undefined &&
        !Number.isNaN(normalizedMaxPendingReservations)
          ? { maxPendingReservations: normalizedMaxPendingReservations }
          : {}),
        themeTokens: payloadThemeTokens,
        scene3dConfig: payloadScene3dConfig,
      };
      const saved = (await saveSettings(payloadToSave)) as Partial<SettingsDraftConfig> | null;
      const savedDateTime =
        saved && typeof saved === 'object' && saved.weddingDate
          ? extractVenueDateAndTime(
            String(saved.weddingDate),
            String(saved.timezone || localConfig?.timezone || 'UTC')
          )
          : null;
      const nextSavedConfig: SettingsDraftConfig = {
        ...localConfig,
        ...(saved && typeof saved === 'object' ? saved : {}),
        weddingDate: savedDateTime ? savedDateTime.date : localConfig?.weddingDate,
        ceremonyTime: savedDateTime
          ? savedDateTime.time
          : (localConfig?.ceremonyTime ?? DEFAULT_CEREMONY_TIME),
        smtpPass: '',
        resendApiKey: '',
        sendgridApiKey: '',
        twilioAuthToken: '',
      };
      setLocalConfig(nextSavedConfig);
      setVenueCoordsPending(false);
      setSavedBaselineState({
        base: initialConfig as SettingsDraftConfig | null | undefined,
        config: nextSavedConfig,
        rows: themeOverrideRows,
      });
    } catch (err: unknown) {
      addToast(getSettingsErrorMessage(err, 'Failed to save profile'), 'error');
    }
  };

  const handleCreateProfile = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setCreateError('');
    try {
      const created = (await createProfile(newProfileData)) as { id?: string } | null;
      setIsCreateOpen(false);
      setNewProfileData({ partner1Name: '', partner2Name: '', subdomain: '' });
      if (created && created.id) {
        setConfigOverride(null);
        setOverrideRowsState(null);
        setSavedBaselineState(null);
        setSelectedProfileId(created.id);
        setLocalConfig(null);
      }
    } catch (err: unknown) {
      setCreateError(
        getSettingsErrorMessage(err, 'Failed to create profile. Ensure subdomain is unique.')
      );
    }
  };

  const handleUpload = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>, fieldName: string) => {
      const input = e.target;
      const file = input.files?.[0];
      if (!file) return;

      const uploadFieldLabels: Record<string, string> = {
        brandLogoUrl: 'Brand logo',
        heroImageUrl: 'Hero background image',
        brandWatermarkUrl: 'Brand watermark',
        badgeGraphicUrl: 'Badge graphic',
        faviconUrl: 'Favicon',
        ogImageUrl: 'Social sharing image',
      };

      try {
        if (file.size > MAX_UPLOAD_SIZE) {
          addToast('File size exceeds 5MB limit', 'error');
          return;
        }

        if (!ACCEPTED_IMAGE_TYPES.includes(file.type)) {
          addToast('Invalid file format. Only JPG, PNG, WebP, and ICO are supported', 'error');
          return;
        }

        const formData = new FormData();
        formData.append('file', file);

        const { url } = await apiClient.post<{ url: string }>('/api/admin/upload', formData);
        setLocalConfig((prev) => ({ ...(prev ?? {}), [fieldName]: url }));
        const fieldLabel = uploadFieldLabels[fieldName] ?? 'Image';
        addToast(`${fieldLabel} uploaded successfully.`, 'success');
      } catch (err: unknown) {
        addToast(`Upload failed: ${getSettingsErrorMessage(err, 'Unknown error')}`, 'error');
      } finally {
        input.value = '';
      }
    },
    [addToast, setLocalConfig]
  );

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
      const { name, value } = e.target;
      const isVenueAddressField =
        name === 'venueAddress' ||
        name === 'venueCity' ||
        name === 'venueState' ||
        name === 'venueZip';
      const isManualCoordField = name === 'latitude' || name === 'longitude';
      const nextFieldValue =
        e.target instanceof HTMLInputElement && e.target.type === 'checkbox'
          ? e.target.checked
          : name === 'maxPendingReservations'
            ? value === ''
              ? ''
              : Number(value)
            : value;
      if (isVenueAddressField) {
        setVenueCoordsPending(true);
      } else if (isManualCoordField) {
        setVenueCoordsPending(false);
      }
      setLocalConfig((prev) => {
        const next: SettingsDraftConfig = {
          ...(prev ?? {}),
          [name]: nextFieldValue,
        };
        if (name === 'partner1Name') {
          next.brideName = value;
        } else if (name === 'partner2Name') {
          next.groomName = value;
        }
        if (isVenueAddressField) {
          next.latitude = 0;
          next.longitude = 0;
        }
        return next;
      });
    },
    [setLocalConfig]
  );

  const handleTimezoneChange = useCallback(
    (val: string) => {
      setLocalConfig((prev) => ({ ...(prev ?? {}), timezone: val }));
    },
    [setLocalConfig]
  );

  const handleSubdomainChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const sanitized = e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '');
      setLocalConfig((prev) => ({ ...(prev ?? {}), subdomain: sanitized }));
    },
    [setLocalConfig]
  );

  const handleAddressSelect = useCallback(
    (match: AddressLookupCandidate) => {
      setVenueCoordsPending(false);
      setLocalConfig((prev) => ({
        ...(prev ?? {}),
        venueName:
          !isNonPlaceholderVenueText(prev?.venueName) && match.name
            ? match.name
            : prev?.venueName || match.name,
        venueAddress: match.streetAddress || match.displayName || prev?.venueAddress || '',
        venueCity: match.city || prev?.venueCity || '',
        venueState: match.state || prev?.venueState || '',
        venueZip: match.zip || prev?.venueZip || '',
        latitude: match.latitude,
        longitude: match.longitude,
      }));
    },
    [setLocalConfig]
  );

  const handleToggleRsvpOpen = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const checked = e.target.checked;
      setLocalConfig((prev) => ({
        ...(prev ?? {}),
        rsvpOpen: checked,
      }));
    },
    [setLocalConfig]
  );

  const handleClearCutoffDate = useCallback(() => {
    setLocalConfig((prev) => ({
      ...(prev ?? {}),
      rsvpDeadlineDate: '',
    }));
  }, [setLocalConfig]);

  const handleGracePeriodChange = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      const hours = Number(e.target.value);
      setLocalConfig((prev) => ({
        ...(prev ?? {}),
        rsvpGracePeriodHours: hours,
      }));
    },
    [setLocalConfig]
  );

  const handleBackToDashboard = async () => {
    if (!(await confirmDiscardChanges())) return;
    router.push('/admin/dashboard');
  };

  const handleProfileSwitch = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextProfileId = e.target.value;
    if (nextProfileId === activeProfileId) return;
    if (!(await confirmDiscardChanges())) return;
    setVenueCoordsPending(false);
    setConfigOverride(null);
    setOverrideRowsState(null);
    setSavedBaselineState(null);
    setSelectedProfileId(nextProfileId);
    setLocalConfig(null);
  };

  const handlePreviewRestore = useCallback(() => {
    setVenueCoordsPending(false);
    setConfigOverride(null);
    setOverrideRowsState(null);
    setSavedBaselineState(null);
    fetchAll();
  }, [fetchAll]);

  const isMultisite = Boolean(localConfig?.multisiteEnabled);
  const resolvedModules = useMemo(
    () => resolveModuleConfig(localConfig?.modules),
    [localConfig?.modules]
  );
  const isInteractive3DEnabled = resolvedModules.interactive3D;

  const handlePreview3DScene = useCallback(() => {
    setActivePreviewRoute('/heart');
    setMobilePane('preview');
  }, []);

  const handleStudioLinkClick = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>) => {
      if (!isDirtyRef.current) return;
      e.preventDefault();
      const targetHref = isInteractive3DEnabled ? '/heart' : '/heart?preview=true';
      void confirmDiscardChanges().then((ok) => {
        if (ok) {
          router.push(targetHref);
        }
      });
    },
    [confirmDiscardChanges, isInteractive3DEnabled, router]
  );

  const previewRoutes = useMemo<AdminPreviewRoute[]>(
    () => [
      {
        id: 'homepage',
        label: 'Homepage',
        url: '/',
      },
      {
        id: 'interactive-3d',
        label: 'Interactive 3D',
        url: '/heart',
        disabled: !isInteractive3DEnabled,
        disabledTitle: 'Interactive 3D is currently disabled',
        disabledReason:
          'Turn on Interactive 3D in Feature & Module Management below (or click Enable Interactive 3D) to preview the live 3D heart scene.',
        disabledActionLabel: 'Enable Interactive 3D',
        onDisabledAction: () => handleToggleFeature('interactive3D', true),
      },
    ],
    [isInteractive3DEnabled, handleToggleFeature]
  );
  const weddingDateVal = localConfig?.weddingDate;
  const ceremonyTimeVal = localConfig?.ceremonyTime;
  const timezoneVal = localConfig?.timezone;
  const ceremonyConfirmation = useMemo(
    () =>
      formatVenueCeremonyConfirmation(
        weddingDateVal,
        ceremonyTimeVal,
        timezoneVal || 'America/Chicago'
      ),
    [weddingDateVal, ceremonyTimeVal, timezoneVal]
  );
  const draftPreviewWeddingDateIso = useMemo(
    () =>
      (weddingDateVal
        ? normalizeVenueWeddingDate(
          weddingDateVal,
          timezoneVal || 'America/Chicago',
          ceremonyTimeVal
        )?.toISOString()
        : undefined) ?? fallbackPreviewIso,
    [weddingDateVal, timezoneVal, ceremonyTimeVal, fallbackPreviewIso]
  );

  const syncedStarterCopy = useMemo(() => {
    if (!localConfig) return null;
    const baselineWeddingDateIso = baselineConfig?.weddingDate
      ? normalizeVenueWeddingDate(
        baselineConfig.weddingDate,
        baselineConfig.timezone || 'America/Chicago',
        baselineConfig.ceremonyTime
      )?.toISOString() ?? baselineConfig.weddingDate
      : undefined;
    return syncUnmodifiedStarterCopy(
      baselineConfig
        ? {
          ...baselineConfig,
          weddingDate: baselineWeddingDateIso,
        }
        : null,
      {
        ...localConfig,
        weddingDate: draftPreviewWeddingDateIso,
      }
    );
  }, [baselineConfig, localConfig, draftPreviewWeddingDateIso]);

  const venueReverifyQuery = useMemo(
    () =>
      [
        localConfig?.venueName,
        localConfig?.venueAddress,
        localConfig?.venueCity,
        localConfig?.venueState,
        localConfig?.venueZip,
      ]
        .filter((part) => isNonPlaceholderVenueText(part))
        .map((part) => String(part).trim())
        .join(', '),
    [
      localConfig?.venueName,
      localConfig?.venueAddress,
      localConfig?.venueCity,
      localConfig?.venueState,
      localConfig?.venueZip,
    ]
  );

  const venueCoordinateStatus: CoordinateBadgeState | undefined = useMemo(() => {
    if (venueCoordsPending) return 'pending';
    const lat =
      typeof localConfig?.latitude === 'number'
        ? localConfig.latitude
        : localConfig?.latitude !== undefined && localConfig.latitude !== ''
          ? Number(localConfig.latitude)
          : undefined;
    const lng =
      typeof localConfig?.longitude === 'number'
        ? localConfig.longitude
        : localConfig?.longitude !== undefined && localConfig.longitude !== ''
          ? Number(localConfig.longitude)
          : undefined;
    if (hasValidCoordinates(lat, lng)) return 'verified';
    return venueReverifyQuery ? 'unverified' : undefined;
  }, [venueCoordsPending, localConfig?.latitude, localConfig?.longitude, venueReverifyQuery]);

  const starterCopySyncNotice = useMemo(() => {
    if (!syncedStarterCopy || syncedStarterCopy.refreshedFields.length === 0) {
      return null;
    }
    const cleanVenue = formatCleanVenueParts({
      venueName: localConfig?.venueName,
      venueCity: localConfig?.venueCity,
      venueState: localConfig?.venueState,
    });
    if (cleanVenue.cityState) {
      return `Unmodified starter hero, story, and SEO copy will update to ${cleanVenue.cityState} automatically on save.`;
    }
    return 'Unmodified starter hero, story, and SEO copy will update automatically on save.';
  }, [
    syncedStarterCopy,
    localConfig?.venueName,
    localConfig?.venueCity,
    localConfig?.venueState,
  ]);

  const previewDraftData = useMemo(
    () =>
      localConfig
        ? {
          ...localConfig,
          ...(syncedStarterCopy
            ? {
              heroTitle: syncedStarterCopy.heroTitle,
              heroSubtitle: syncedStarterCopy.heroSubtitle,
              storyText: syncedStarterCopy.storyText,
              seoTitle: syncedStarterCopy.seoTitle,
              seoDescription: syncedStarterCopy.seoDescription,
            }
            : {}),
          smtpPass: undefined,
          resendApiKey: undefined,
          sendgridApiKey: undefined,
          twilioAuthToken: undefined,
          shippingRecipientName: undefined,
          shippingAddressLine1: undefined,
          shippingAddressLine2: undefined,
          shippingCity: undefined,
          shippingState: undefined,
          shippingZip: undefined,
          shippingCountry: undefined,
          shippingPhone: undefined,
          shippingDeliveryNotes: undefined,
          weddingDate: draftPreviewWeddingDateIso,
        }
        : null,
    [localConfig, syncedStarterCopy, draftPreviewWeddingDateIso]
  );

  return (
    <AdminViewState
      isLoading={loading || loadingList}
      error={error || (!(loading || loadingList) && !localConfig ? 'Failed to load settings.' : null)}
      onRetry={fetchAll}
      loadingMessage="Loading settings..."
    >
      {localConfig && (
        <AdminPreviewLayout
          previewUrl="/"
          previewRoutes={previewRoutes}
          activePreviewRoute={activePreviewRoute}
          onPreviewRouteChange={setActivePreviewRoute}
          mobilePane={mobilePane}
          onMobilePaneChange={setMobilePane}
          draftType="config"
          draftData={previewDraftData}
          entityId={activeProfileId}
          onRestore={handlePreviewRestore}
        >
          <div className="mx-auto max-w-4xl p-6">
            <div className="flex flex-wrap justify-between items-center gap-4 mb-8">
              <h1 className="text-3xl font-bold">Site Settings</h1>
              <Button variant="ghost" onClick={() => void handleBackToDashboard()}>
                Back to Dashboard
              </Button>
            </div>

            {isMultisite && (
              <div className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow-md mb-8 flex flex-col md:flex-row md:items-center justify-between gap-4 border border-gray-100 dark:border-zinc-700">
                <div className="space-y-1">
                  <h2 className="text-lg font-medium text-gray-900 dark:text-zinc-100">
                    Branding &amp; Staging Profiles
                  </h2>
                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    Manage parallel configuration profiles or test changes on staging subdomains.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-4">
                  <FormGroup className="space-y-0">
                    <Label htmlFor="brandingProfileSelect" className="sr-only">
                      Active Branding Profile
                    </Label>
                    <Select
                      id="brandingProfileSelect"
                      value={activeProfileId ?? ''}
                      onChange={(e) => void handleProfileSwitch(e)}
                      className="w-auto"
                    >
                      {Array.isArray(profiles) ? (
                        (profiles as SettingsBrandingProfile[]).map((p) => {
                          const isCurrent = p.id === activeProfileId;
                          const p1 =
                            (isCurrent
                              ? localConfig?.partner1Name || localConfig?.brideName
                              : p.partner1Name || p.brideName) ||
                            p.partner1Name ||
                            p.brideName ||
                            'Partner 1';
                          const p2 =
                            (isCurrent
                              ? localConfig?.partner2Name || localConfig?.groomName
                              : p.partner2Name || p.groomName) ||
                            p.partner2Name ||
                            p.groomName ||
                            'Partner 2';
                          return (
                            <option key={p.id} value={p.id}>
                              {p.id === 'global'
                                ? 'Production (Default)'
                                : `${p1} & ${p2} (subdomain: ${p.subdomain})`}
                            </option>
                          );
                        })
                      ) : (
                        <option value={activeProfileId ?? 'global'}>
                          {activeProfileId && activeProfileId !== 'global'
                            ? `${localConfig.partner1Name || localConfig.brideName || 'Partner 1'} & ${localConfig.partner2Name || localConfig.groomName || 'Partner 2'}${localConfig.subdomain ? ` (subdomain: ${localConfig.subdomain})` : ''}`
                            : 'Production (Default)'}
                        </option>
                      )}
                    </Select>
                  </FormGroup>
                  <Button variant="primary" onClick={() => setIsCreateOpen(true)}>
                    New Profile
                  </Button>
                </div>
              </div>
            )}

            <form
              onSubmit={handleSubmit}
              className="space-y-8"
              style={{
                paddingBottom:
                  'calc(var(--local-sticky-bottom, 0px) + var(--focus-scroll-clearance, 8px))',
              }}
            >
              <CoreIdentitySection
                partner1Name={localConfig.partner1Name ?? localConfig.brideName ?? ''}
                partner2Name={localConfig.partner2Name ?? localConfig.groomName ?? ''}
                weddingDate={localConfig.weddingDate || ''}
                ceremonyTime={localConfig.ceremonyTime ?? DEFAULT_CEREMONY_TIME}
                timezone={localConfig.timezone || ''}
                ceremonyConfirmation={ceremonyConfirmation}
                baseUrl={localConfig.baseUrl || ''}
                contactEmail={localConfig.contactEmail || ''}
                photoAlbumUrl={localConfig.photoAlbumUrl || ''}
                showSubdomainField={isMultisite && Boolean(activeProfileId) && activeProfileId !== 'global'}
                subdomain={localConfig.subdomain || ''}
                onChange={handleChange}
                onTimezoneChange={handleTimezoneChange}
                onSubdomainChange={handleSubdomainChange}
              />

              <VenueLocationSection
                venueName={localConfig.venueName || ''}
                venueAddress={localConfig.venueAddress || ''}
                venueCity={localConfig.venueCity || ''}
                venueState={localConfig.venueState || ''}
                venueZip={localConfig.venueZip || ''}
                latitude={localConfig.latitude}
                longitude={localConfig.longitude}
                coordinateStatus={venueCoordinateStatus}
                reverifyQuery={venueReverifyQuery}
                starterCopySyncNotice={starterCopySyncNotice}
                onChange={handleChange}
                onAddressSelect={handleAddressSelect}
              />

              <RegistryShippingAndAccessSection
                shippingRecipientName={localConfig.shippingRecipientName || ''}
                shippingPhone={localConfig.shippingPhone || ''}
                shippingAddressLine1={localConfig.shippingAddressLine1 || ''}
                shippingAddressLine2={localConfig.shippingAddressLine2 || ''}
                shippingCity={localConfig.shippingCity || ''}
                shippingState={localConfig.shippingState || ''}
                shippingZip={localConfig.shippingZip || ''}
                shippingCountry={localConfig.shippingCountry || ''}
                shippingDeliveryNotes={localConfig.shippingDeliveryNotes || ''}
                defaultPaymentHandleType={localConfig.defaultPaymentHandleType || ''}
                defaultPaymentHandle={localConfig.defaultPaymentHandle || ''}
                registryGiftAccessTier={localConfig.registryGiftAccessTier || 'PASSCODE_GUESTS'}
                shippingDisclosureTier={localConfig.shippingDisclosureTier || 'PASSCODE_GUESTS'}
                maxPendingReservations={localConfig.maxPendingReservations ?? 5}
                onChange={handleChange}
              />

              <RsvpAccessControlSection
                rsvpOpen={localConfig.rsvpOpen !== false}
                rsvpDeadlineDate={localConfig.rsvpDeadlineDate || ''}
                rsvpGracePeriodHours={localConfig.rsvpGracePeriodHours ?? 0}
                rsvpClosedMessage={localConfig.rsvpClosedMessage || ''}
                rsvpAccessMode={localConfig.rsvpAccessMode || 'PASSCODE_AND_NAME'}
                timezone={localConfig.timezone || ''}
                onChange={handleChange}
                onToggleRsvpOpen={handleToggleRsvpOpen}
                onClearCutoffDate={handleClearCutoffDate}
                onGracePeriodChange={handleGracePeriodChange}
              />

              <NarrativeContentSection
                heroTitle={localConfig.heroTitle || ''}
                heroSubtitle={localConfig.heroSubtitle || ''}
                storyText={localConfig.storyText || ''}
                venueDescription={localConfig.venueDescription || ''}
                travelAdvice={localConfig.travelAdvice || ''}
                derivedHeroTitlePreview={
                  syncedStarterCopy?.refreshedFields.includes('heroTitle')
                    ? syncedStarterCopy.heroTitle
                    : undefined
                }
                derivedHeroSubtitlePreview={
                  syncedStarterCopy?.refreshedFields.includes('heroSubtitle')
                    ? syncedStarterCopy.heroSubtitle
                    : undefined
                }
                derivedStoryTextPreview={
                  syncedStarterCopy?.refreshedFields.includes('storyText')
                    ? syncedStarterCopy.storyText
                    : undefined
                }
                onChange={handleChange}
              />

              <ThemeCustomizationSection
                colorPrimary={localConfig.colorPrimary}
                colorSecondary={localConfig.colorSecondary}
                themePreset={localConfig.themePreset}
                layoutContainerMaxWidth={localConfig.layoutContainerMaxWidth}
                layoutGridGap={localConfig.layoutGridGap}
                layoutCardPadding={localConfig.layoutCardPadding}
                layoutBorderRadius={localConfig.layoutBorderRadius}
                themeTokens={localConfig.themeTokens}
                scene3dConfig={localConfig.scene3dConfig as Scene3dConfig | undefined}
                printBg={localConfig.printBg}
                printText={localConfig.printText}
                printBorder={localConfig.printBorder}
                printHeaderBorder={localConfig.printHeaderBorder}
                printBadgeBg={localConfig.printBadgeBg}
                themeOverrideRows={themeOverrideRows}
                themeTokensError={themeTokensError}
                interactive3DEnabled={isInteractive3DEnabled}
                onPreview3DScene={handlePreview3DScene}
                onStudioLinkClick={handleStudioLinkClick}
                onThemeConfigChange={handleThemeConfigChange}
                onAddThemeOverride={handleAddThemeOverride}
                onUpdateThemeOverride={handleUpdateThemeOverride}
                onRemoveThemeOverride={handleRemoveThemeOverride}
              />

              <FeatureModulesSection
                modules={localConfig.modules}
                onToggleFeature={handleToggleFeature}
              />

              <MessagingBroadcastSection
                testingConnection={testingConnection}
                emailProvider={localConfig.emailProvider || 'smtp'}
                smsProvider={localConfig.smsProvider || 'none'}
                smtpHost={localConfig.smtpHost || ''}
                smtpPort={localConfig.smtpPort || 587}
                smtpFrom={localConfig.smtpFrom || ''}
                smtpUser={localConfig.smtpUser || ''}
                smtpPass={localConfig.smtpPass || ''}
                smtpSecure={Boolean(localConfig.smtpSecure)}
                hasSmtpPass={Boolean(localConfig.hasSmtpPass)}
                resendApiKey={localConfig.resendApiKey || ''}
                resendFrom={localConfig.resendFrom || ''}
                hasResendApiKey={Boolean(localConfig.hasResendApiKey)}
                sendgridApiKey={localConfig.sendgridApiKey || ''}
                sendgridFrom={localConfig.sendgridFrom || ''}
                hasSendgridApiKey={Boolean(localConfig.hasSendgridApiKey)}
                twilioAccountSid={localConfig.twilioAccountSid || ''}
                twilioAuthToken={localConfig.twilioAuthToken || ''}
                twilioFromNumber={localConfig.twilioFromNumber || ''}
                hasTwilioAuthToken={Boolean(localConfig.hasTwilioAuthToken)}
                broadcastBatchSize={localConfig.broadcastBatchSize || 50}
                broadcastBatchDelayMs={localConfig.broadcastBatchDelayMs || 500}
                onChange={handleChange}
                onTestEmail={handleTestEmail}
                onTestSms={handleTestSms}
                onLogsClick={handleLogsClick}
              />

              <BrandingAssetsSection
                brandMonogram={localConfig.brandMonogram || ''}
                brandLogoAlt={localConfig.brandLogoAlt || ''}
                brandLogoUrl={localConfig.brandLogoUrl || ''}
                heroImageAlt={localConfig.heroImageAlt || ''}
                heroImageUrl={localConfig.heroImageUrl || ''}
                brandWatermarkAlt={localConfig.brandWatermarkAlt || ''}
                brandWatermarkUrl={localConfig.brandWatermarkUrl || ''}
                badgeGraphicAlt={localConfig.badgeGraphicAlt || ''}
                badgeGraphicUrl={localConfig.badgeGraphicUrl || ''}
                onChange={handleChange}
                onUpload={handleUpload}
              />

              <SeoMetadataSection
                seoTitle={localConfig.seoTitle || ''}
                seoDescription={localConfig.seoDescription || ''}
                seoKeywords={localConfig.seoKeywords || ''}
                faviconUrl={localConfig.faviconUrl || ''}
                ogImageUrl={localConfig.ogImageUrl || ''}
                derivedSeoTitlePreview={
                  syncedStarterCopy?.refreshedFields.includes('seoTitle')
                    ? syncedStarterCopy.seoTitle
                    : undefined
                }
                derivedSeoDescriptionPreview={
                  syncedStarterCopy?.refreshedFields.includes('seoDescription')
                    ? syncedStarterCopy.seoDescription
                    : undefined
                }
                onChange={handleChange}
                onUpload={handleUpload}
              />

              <StickyBar
                edge="bottom"
                scope="scroll-region"
                containerSelector="#studio-left-pane"
                className="flex justify-end sticky bottom-0 z-20 bg-gray-100 dark:bg-gray-900 py-4 shadow-t"
              >
                <Button type="submit" disabled={saving} variant="primary">
                  {saving ? 'Saving...' : 'Save Settings'}
                </Button>
              </StickyBar>
            </form>
          </div>

          <Dialog
            isOpen={isCreateOpen}
            onClose={closeCreateProfileDialog}
            isDirty={isCreateProfileDirty}
            title="Create Staging Profile"
            description="Create a new staging profile assigned to a unique testing subdomain."
          >
            <form onSubmit={handleCreateProfile} className="space-y-4">
              {createError && (
                <div className="p-3 text-sm bg-red-100 dark:bg-red-900 text-red-600 dark:text-red-200 rounded">
                  {createError}
                </div>
              )}
              <FormGroup>
                <Label>Partner 1 Name</Label>
                <Input
                  required
                  type="text"
                  value={newProfileData.partner1Name}
                  onChange={(e) =>
                    setNewProfileData((prev) => ({ ...prev, partner1Name: e.target.value }))
                  }
                  placeholder="e.g. Abby"
                />
              </FormGroup>
              <FormGroup>
                <Label>Partner 2 Name</Label>
                <Input
                  required
                  type="text"
                  value={newProfileData.partner2Name}
                  onChange={(e) =>
                    setNewProfileData((prev) => ({ ...prev, partner2Name: e.target.value }))
                  }
                  placeholder="e.g. Liam"
                />
              </FormGroup>
              <FormGroup>
                <Label>Testing Subdomain</Label>
                <Input
                  required
                  type="text"
                  value={newProfileData.subdomain}
                  onChange={(e) =>
                    setNewProfileData((prev) => ({
                      ...prev,
                      subdomain: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''),
                    }))
                  }
                  placeholder="e.g. staging-ops"
                />
                <FormMessage>
                  Only lowercase alphanumeric characters and hyphens. Aligned to subdomain routing.
                </FormMessage>
              </FormGroup>
              <div className="flex justify-end gap-2 pt-4">
                <Button type="button" variant="ghost" onClick={handleRequestCloseCreateProfile}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" disabled={creating}>
                  {creating ? 'Creating...' : 'Create Profile'}
                </Button>
              </div>
            </form>
          </Dialog>
        </AdminPreviewLayout>
      )}
    </AdminViewState>
  );
}
