import { createContext, createElement, Fragment, type ReactNode } from 'react';
import type { DemoContextValue, EffectiveDemoSiteConfig } from './DemoContext';

export const DemoContext = createContext<DemoContextValue | null>(null);

export function DemoProvider({
  children,
}: {
  enabled: boolean;
  serverWeddingDate?: Date | string;
  children: ReactNode;
}) {
  return createElement(Fragment, null, children);
}

export function useOptionalDemo(): DemoContextValue | null {
  return null;
}

export function useEffectiveDemoSiteConfig(
  fallback?: EffectiveDemoSiteConfig,
): EffectiveDemoSiteConfig {
  return fallback ?? {};
}
