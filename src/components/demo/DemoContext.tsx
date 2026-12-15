'use client';

import React, { createContext, useContext } from 'react';
import ActiveDemoProvider from './ActiveDemoProvider';
import type { ThemePreset } from '@/lib/theme/presets';
import type { ArchetypeId } from '@/lib/sampleData/archetypes';
import type { PublicAppConfig } from '@/lib/config';
import type { RegistryShippingAddress } from '@/features/registry';
import type { DemoActiveDataset, DemoPersona } from '@/lib/staticDemo/types';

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

export function useOptionalDemo(): DemoContextValue | null {
  return useContext(DemoContext);
}
