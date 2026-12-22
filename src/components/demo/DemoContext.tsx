'use client';

import React, { createContext, useContext, useMemo } from 'react';
import ActiveDemoProvider from './ActiveDemoProvider';
import type { ThemePreset } from '@/lib/theme/presets';
import type { ArchetypeId } from '@/lib/sampleData/archetypes';
import type { PublicAppConfig } from '@/lib/config';
import type { RegistryShippingAddress } from '@/features/registry';
import type { DemoActiveDataset, DemoPersona } from '@/lib/staticDemo/types';
import { useStaticDemoPageOverrides } from '@/lib/staticDemo/runtime';

export interface DemoContextValue {
  isDemoMode: boolean;
  persona: DemoPersona;
  archetype: ArchetypeId;
  themePreset: ThemePreset;
  isToolbarCollapsed: boolean;
  setupAuthenticated: boolean;
  configOverrides: Partial<PublicAppConfig>;
  activeModules: string[];
  activeDataset: DemoActiveDataset;
  shippingAddress: RegistryShippingAddress;
  resetCounter: number;
  setPersona: (
    persona: DemoPersona,
    options?: { navigateTo?: string; skipNavigation?: boolean }
  ) => void;
  setArchetype: (archetype: ArchetypeId) => void;
  setThemePreset: (preset: ThemePreset) => void;
  setToolbarCollapsed: (collapsed: boolean) => void;
  setSetupAuthenticated: (authenticated: boolean) => void;
  updateConfigOverrides: (overrides: Partial<PublicAppConfig>) => void;
  applySampleSelection: (archetype: ArchetypeId, modules: string[]) => void;
  validateInviteCode: (
    code: string
  ) => { valid: boolean; code: string; guestName: string } | null;
  resetDemo: () => void;
}

export const DemoContext = createContext<DemoContextValue | null>(null);

interface DemoProviderProps {
  enabled: boolean;
  serverWeddingDate?: Date | string;
  children: React.ReactNode;
}

export function DemoProvider({
  enabled,
  serverWeddingDate,
  children,
}: DemoProviderProps) {
  if (!enabled) {
    return <>{children}</>;
  }
  return (
    <ActiveDemoProvider
      context={DemoContext}
      serverWeddingDate={serverWeddingDate}
    >
      {children}
    </ActiveDemoProvider>
  );
}

export interface EffectiveDemoSiteConfig {
  partner1Name?: string;
  partner2Name?: string;
  brideName?: string | null;
  groomName?: string | null;
  weddingDate?: Date | string | null;
  venueName?: string | null;
  venueAddress?: string | null;
  venueCity?: string | null;
  venueState?: string | null;
  venueZip?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  timezone?: string | null;
  travelAdvice?: string | null;
}

function resolveStringField(
  ...candidates: Array<string | null | undefined>
): string | undefined {
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim().length > 0) {
      return value;
    }
  }
  for (const value of candidates) {
    if (value !== undefined && value !== null) {
      return value;
    }
  }
  return undefined;
}

function resolveDateField(
  ...candidates: Array<Date | string | null | undefined>
): Date | string | undefined {
  for (const value of candidates) {
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
      return value;
    }
    if (typeof value === 'string' && value.trim().length > 0) {
      return value;
    }
  }
  return undefined;
}

function resolveCoordinatePair(
  ...sources: Array<{ latitude?: number | null; longitude?: number | null } | undefined>
): { latitude?: number; longitude?: number } {
  let latitude: number | undefined;
  let longitude: number | undefined;

  for (const source of sources) {
    if (!source) continue;
    const lat = source.latitude;
    const lng = source.longitude;
    const hasLat = typeof lat === 'number' && Number.isFinite(lat);
    const hasLng = typeof lng === 'number' && Number.isFinite(lng);
    if (hasLat && hasLng && lat === 0 && lng === 0) {
      continue;
    }
    if (latitude === undefined && hasLat) {
      latitude = lat;
    }
    if (longitude === undefined && hasLng) {
      longitude = lng;
    }
    if (latitude !== undefined && longitude !== undefined) {
      break;
    }
  }

  return { latitude, longitude };
}

export function useOptionalDemo(): DemoContextValue | null {
  return useContext(DemoContext);
}

export function useEffectiveDemoSiteConfig(
  fallback?: EffectiveDemoSiteConfig,
): EffectiveDemoSiteConfig {
  const demo = useOptionalDemo();
  const demoOverrides = useStaticDemoPageOverrides();

  const isDemoMode = Boolean(demo?.isDemoMode);
  const overrides = isDemoMode ? demo?.configOverrides : undefined;
  const datasetConfig = isDemoMode ? demo?.activeDataset?.siteConfig : undefined;
  const staticConfig = demoOverrides?.config;

  const fallbackPartner1Name = fallback?.partner1Name;
  const fallbackPartner2Name = fallback?.partner2Name;
  const fallbackBrideName = fallback?.brideName;
  const fallbackGroomName = fallback?.groomName;
  const fallbackWeddingDate = fallback?.weddingDate;
  const fallbackVenueName = fallback?.venueName;
  const fallbackVenueAddress = fallback?.venueAddress;
  const fallbackVenueCity = fallback?.venueCity;
  const fallbackVenueState = fallback?.venueState;
  const fallbackVenueZip = fallback?.venueZip;
  const fallbackLatitude = fallback?.latitude;
  const fallbackLongitude = fallback?.longitude;
  const fallbackTimezone = fallback?.timezone;
  const fallbackTravelAdvice = fallback?.travelAdvice;

  return useMemo<EffectiveDemoSiteConfig>(() => {
    const coords = resolveCoordinatePair(
      overrides,
      datasetConfig,
      staticConfig,
      { latitude: fallbackLatitude, longitude: fallbackLongitude },
    );

    return {
      partner1Name: resolveStringField(
        overrides?.partner1Name,
        datasetConfig?.partner1Name,
        staticConfig?.partner1Name,
        fallbackPartner1Name,
      ),
      partner2Name: resolveStringField(
        overrides?.partner2Name,
        datasetConfig?.partner2Name,
        staticConfig?.partner2Name,
        fallbackPartner2Name,
      ),
      brideName: resolveStringField(
        overrides?.brideName,
        datasetConfig?.brideName,
        staticConfig?.brideName,
        fallbackBrideName,
      ),
      groomName: resolveStringField(
        overrides?.groomName,
        datasetConfig?.groomName,
        staticConfig?.groomName,
        fallbackGroomName,
      ),
      weddingDate: resolveDateField(
        overrides?.weddingDate,
        datasetConfig?.weddingDate,
        staticConfig?.weddingDate,
        fallbackWeddingDate,
      ),
      venueName: resolveStringField(
        overrides?.venueName,
        datasetConfig?.venueName,
        staticConfig?.venueName,
        fallbackVenueName,
      ),
      venueAddress: resolveStringField(
        overrides?.venueAddress,
        datasetConfig?.venueAddress,
        staticConfig?.venueAddress,
        fallbackVenueAddress,
      ),
      venueCity: resolveStringField(
        overrides?.venueCity,
        datasetConfig?.venueCity,
        staticConfig?.venueCity,
        fallbackVenueCity,
      ),
      venueState: resolveStringField(
        overrides?.venueState,
        datasetConfig?.venueState,
        staticConfig?.venueState,
        fallbackVenueState,
      ),
      venueZip: resolveStringField(
        overrides?.venueZip,
        datasetConfig?.venueZip,
        staticConfig?.venueZip,
        fallbackVenueZip,
      ),
      latitude: coords.latitude,
      longitude: coords.longitude,
      timezone: resolveStringField(
        overrides?.timezone,
        datasetConfig?.timezone,
        staticConfig?.timezone,
        fallbackTimezone,
      ),
      travelAdvice: resolveStringField(
        overrides?.travelAdvice,
        datasetConfig?.travelAdvice,
        staticConfig?.travelAdvice,
        fallbackTravelAdvice,
      ),
    };
  }, [
    overrides,
    datasetConfig,
    staticConfig,
    fallbackPartner1Name,
    fallbackPartner2Name,
    fallbackBrideName,
    fallbackGroomName,
    fallbackWeddingDate,
    fallbackVenueName,
    fallbackVenueAddress,
    fallbackVenueCity,
    fallbackVenueState,
    fallbackVenueZip,
    fallbackLatitude,
    fallbackLongitude,
    fallbackTimezone,
    fallbackTravelAdvice,
  ]);
}
