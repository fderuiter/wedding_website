'use client';

import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { usePathname, useRouter } from 'next/navigation';
import { useTheme } from '@/components/ThemeProvider';
import { useOptionalToast } from '@/components/ui/ToastProvider';
import { getServerExportTokens, type ThemePreset } from '@/lib/theme/presets';
import { DEFAULT_SCENE3D_CONFIG } from '@/lib/scene3d';
import type { ArchetypeId } from '@/lib/sampleData/archetypes';
import type { PublicAppConfig } from '@/lib/config';
import {
  ADMIN_ONBOARDING_MILESTONES_QUERY_KEY,
  ADMIN_SAMPLE_DATA_QUERY_KEY,
  ADMIN_SEATING_QUERY_KEY,
  invalidateSampleDataCaches,
} from '@/lib/adminCacheSync';
import {
  findStaticDemoGuestByCode,
  installStaticDemoFetchRouter,
} from '@/lib/staticDemo/runtime';
import { isStaticDemoAdminDashboardRoute } from '@/lib/staticDemo/url';
import { projectActiveDataset } from '@/lib/staticDemo/dtoMappers';
import { buildArchetypeSeedSnapshot, DEMO_SHIPPING_ADDRESS } from '@/lib/staticDemo/seeds';
import type {
  DemoPersona,
  StaticDemoSnapshot,
  StaticDemoStore,
} from '@/lib/staticDemo/types';
import type { DemoContextValue } from './DemoContext';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const serverSnapshotCache = new Map<string, StaticDemoSnapshot>();
function getServerDemoSnapshot(
  serverWeddingDate?: Date | string,
  isAdminDashboard = false,
): StaticDemoSnapshot {
  const dateKey =
    serverWeddingDate instanceof Date
      ? serverWeddingDate.toISOString()
      : typeof serverWeddingDate === 'string'
        ? serverWeddingDate.trim()
        : '';
  const cacheKey = `${dateKey}|${isAdminDashboard ? 'admin' : 'guest'}`;
  const cached = serverSnapshotCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  const seed = buildArchetypeSeedSnapshot(
    'classic',
    dateKey ? { anchorWeddingDate: dateKey } : undefined,
  );
  seed.persona = isAdminDashboard ? 'admin' : 'guest';
  seed.isAdminAuthenticated = isAdminDashboard;
  seed.isToolbarCollapsed = false;
  serverSnapshotCache.set(cacheKey, seed);
  return seed;
}

function getActiveStore(): StaticDemoStore | null {
  if (typeof window === 'undefined') {
    return null;
  }
  return window.__STATIC_DEMO_INSTALLED__?.store ?? installStaticDemoFetchRouter();
}

function subscribeActiveStore(listener: () => void): () => void {
  const store = getActiveStore();
  return store ? store.subscribe(listener) : () => {};
}

function syncDemoRegistryItemsCache(
  queryClient: ReturnType<typeof useQueryClient>,
  registryItems: ReturnType<typeof projectActiveDataset>['registryItems'],
): void {
  const page = {
    items: registryItems,
    total: registryItems.length,
    page: 1,
    limit: Math.max(100, registryItems.length),
    totalPages: 1,
  };
  for (const query of queryClient.getQueryCache().findAll({ queryKey: ['registry-items'] })) {
    const isInfiniteRegistryQuery =
      (Array.isArray(query.queryKey) &&
        query.queryKey.length > 1 &&
        typeof query.queryKey[1] === 'object' &&
        query.queryKey[1] !== null) ||
      (typeof query.state.data === 'object' &&
        query.state.data !== null &&
        'pages' in query.state.data);
    queryClient.setQueryData(
      query.queryKey,
      isInfiniteRegistryQuery ? { pages: [page], pageParams: [1] } : page,
    );
  }
}

function getClientDemoSnapshot(): StaticDemoSnapshot {
  const store = getActiveStore();
  return store ? store.getSnapshot() : getServerDemoSnapshot();
}

export default function ActiveDemoProvider({
  context: Context,
  serverWeddingDate,
  children,
}: {
  context: React.Context<DemoContextValue | null>;
  serverWeddingDate?: Date | string;
  children: React.ReactNode;
}) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const { setPreviewConfig } = useTheme();
  const toast = useOptionalToast();

  // Synchronously ensure the single staticDemo fetch router is installed before
  // any child useLayoutEffect or useEffect fires an /api/* request on cold start.
  if (typeof window !== 'undefined') {
    installStaticDemoFetchRouter();
  }

  useIsomorphicLayoutEffect(() => {
    installStaticDemoFetchRouter();
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.staticDemo = 'true';
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.__STATIC_DEMO_INSTALLED__?.uninstall();
      }
      if (typeof document !== 'undefined') {
        delete document.documentElement.dataset.staticDemo;
      }
    };
  }, []);

  const isAdminDashboardRoute = isStaticDemoAdminDashboardRoute(pathname ?? '');
  const wasOnAdminDashboardRef = useRef(false);

  // Align active store persona to admin when entering /admin/dashboard routes.
  // Tracked via route-entry ref so explicit switches to Invited Guest or logout
  // on /admin/dashboard navigate away without triggering an admin promotion loop.
  useIsomorphicLayoutEffect(() => {
    if (isAdminDashboardRoute && !wasOnAdminDashboardRef.current) {
      const store = getActiveStore();
      const current = store?.getSnapshot();
      if (
        store &&
        current &&
        (current.persona !== 'admin' || !current.isAdminAuthenticated)
      ) {
        store.setPersona('admin');
      }
    }
    wasOnAdminDashboardRef.current = isAdminDashboardRoute;
  }, [isAdminDashboardRoute]);

  const getHydrationServerSnapshot = useCallback(
    () => getServerDemoSnapshot(serverWeddingDate, isAdminDashboardRoute),
    [serverWeddingDate, isAdminDashboardRoute],
  );

  const snapshot = useSyncExternalStore(
    subscribeActiveStore,
    getClientDemoSnapshot,
    getHydrationServerSnapshot,
  );

  const prevPathnameRef = useRef(pathname);

  // Clear setup mode when navigating to a different route (e.g. via browser
  // history) while keeping initial mount and same-URL reloads in setup mode.
  useEffect(() => {
    if (prevPathnameRef.current === pathname) {
      return;
    }
    prevPathnameRef.current = pathname;
    const store = getActiveStore();
    if (store?.getSnapshot().persona === 'setup') {
      store.setPersona('guest');
    }
  }, [pathname]);

  // Synchronize client seed dates after mount so returning sessions with
  // expired default dates refresh against the visitor's live clock.
  useEffect(() => {
    getActiveStore()?.syncSeedDates();
  }, []);

  const activeDataset = useMemo(() => {
    return projectActiveDataset(snapshot);
  }, [snapshot]);

  // Sync active themePreset and color overrides into ThemeProvider live stylesheet
  useEffect(() => {
    if (typeof setPreviewConfig !== 'function') return;
    const exportTokens = getServerExportTokens(snapshot.themePreset);
    setPreviewConfig({
      themePreset: snapshot.themePreset,
      colorPrimary:
        snapshot.configOverrides.colorPrimary || exportTokens.colorPrimary,
      colorSecondary:
        snapshot.configOverrides.colorSecondary || exportTokens.colorSecondary,
      fontHeading: exportTokens.fontHeading,
      fontBody: exportTokens.fontBody,
      contactEmail:
        snapshot.configOverrides.contactEmail ?? activeDataset.siteConfig.contactEmail,
      isMessagingActive: snapshot.configOverrides.isMessagingActive !== false,
      themeTokens: snapshot.configOverrides.themeTokens ?? {},
      scene3dConfig: snapshot.configOverrides.scene3dConfig ?? DEFAULT_SCENE3D_CONFIG,
    });
  }, [
    setPreviewConfig,
    snapshot.activeArchetype,
    snapshot.themePreset,
    snapshot.configOverrides.colorPrimary,
    snapshot.configOverrides.colorSecondary,
    snapshot.configOverrides.contactEmail,
    snapshot.configOverrides.isMessagingActive,
    snapshot.configOverrides.themeTokens,
    snapshot.configOverrides.scene3dConfig,
    snapshot.resetCounter,
    activeDataset.siteConfig.contactEmail,
  ]);

  // Refresh cached queries whenever active archetype, modules, or resetCounter changes
  useEffect(() => {
    const store = getActiveStore();
    if (!store) return;
    const dataset = projectActiveDataset(store.getSnapshot());
    syncDemoRegistryItemsCache(queryClient, dataset.registryItems);
    void queryClient.invalidateQueries({ queryKey: ['admin-registry'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-wedding-party'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-attractions'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-invitation-codes'] });
    void queryClient.invalidateQueries({ queryKey: ['schedule'] });
    void queryClient.invalidateQueries({ queryKey: ['photos'] });
    void queryClient.invalidateQueries({ queryKey: ['sub-events'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-sub-events'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-content'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-media'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-features'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-settings'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-profiles-list'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-broadcast-history'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-broadcast-detail'] });
    void queryClient.invalidateQueries({ queryKey: ['thank-you-notes'] });
    void queryClient.invalidateQueries({ queryKey: ADMIN_SEATING_QUERY_KEY });
    void queryClient.invalidateQueries({
      queryKey: ADMIN_ONBOARDING_MILESTONES_QUERY_KEY,
    });
    void queryClient.invalidateQueries({ queryKey: ADMIN_SAMPLE_DATA_QUERY_KEY });
    void invalidateSampleDataCaches();
  }, [
    queryClient,
    snapshot.activeArchetype,
    snapshot.activeModules,
    snapshot.resetCounter,
  ]);

  // Refresh admin-registry queries whenever demo admin authentication changes
  // so hidden stores and contributor details reload without stale guest data.
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: ['admin-registry'] });
  }, [queryClient, snapshot.isAdminAuthenticated]);

  const handleSetPersona = useCallback(
    (
      nextPersona: DemoPersona,
      options?: { navigateTo?: string; skipNavigation?: boolean },
    ) => {
      getActiveStore()?.setPersona(nextPersona);
      if (options?.navigateTo) {
        router.push(options.navigateTo);
        return;
      }
      if (options?.skipNavigation) {
        return;
      }
      if (nextPersona === 'admin' && !pathname?.startsWith('/admin')) {
        router.push('/admin/dashboard');
      } else if (nextPersona === 'guest' && pathname?.startsWith('/admin')) {
        router.push('/');
      }
    },
    [pathname, router],
  );

  const handleSetArchetype = useCallback((nextArchetype: ArchetypeId) => {
    getActiveStore()?.switchArchetype(nextArchetype);
  }, []);

  const handleSetThemePreset = useCallback((nextPreset: ThemePreset) => {
    getActiveStore()?.setThemePreset(nextPreset);
  }, []);

  const handleSetToolbarCollapsed = useCallback((collapsed: boolean) => {
    getActiveStore()?.setToolbarCollapsed(collapsed);
  }, []);

  const handleSetSetupAuthenticated = useCallback((authenticated: boolean) => {
    getActiveStore()?.setSetupAuthenticated(authenticated);
  }, []);

  const handleUpdateConfigOverrides = useCallback(
    (overrides: Partial<PublicAppConfig>) => {
      getActiveStore()?.updateConfigOverrides(overrides);
    },
    [],
  );

  const handleApplySampleSelection = useCallback(
    (nextArchetype: ArchetypeId, modules: string[]) => {
      getActiveStore()?.applySampleSelection(nextArchetype, modules);
    },
    [],
  );

  const handleValidateInviteCode = useCallback((rawCode: string) => {
    const matched = findStaticDemoGuestByCode(rawCode);
    if (!matched) return null;
    getActiveStore()?.setGuestSession({
      code: matched.code,
      guestName: matched.guestName,
      sessionType: 'invite',
    });
    return {
      valid: true,
      code: matched.code,
      guestName: matched.guestName,
    };
  }, []);

  const handleResetDemo = useCallback(() => {
    const store = getActiveStore();
    let freshSnapshot = store?.reset('classic');
    if (store && freshSnapshot && freshSnapshot.persona !== 'guest') {
      freshSnapshot = store.setPersona('guest');
    }
    const freshDataset = freshSnapshot
      ? projectActiveDataset(freshSnapshot)
      : projectActiveDataset(getServerDemoSnapshot());
    syncDemoRegistryItemsCache(queryClient, freshDataset.registryItems);
    if (typeof setPreviewConfig === 'function') {
      const classicTokens = getServerExportTokens('classic');
      setPreviewConfig({
        themePreset: 'classic',
        colorPrimary: classicTokens.colorPrimary,
        colorSecondary: classicTokens.colorSecondary,
        fontHeading: classicTokens.fontHeading,
        fontBody: classicTokens.fontBody,
        themeTokens: {},
        scene3dConfig: DEFAULT_SCENE3D_CONFIG,
      });
    }
    if (pathname?.startsWith('/admin')) {
      router.push('/');
    }
    toast?.addToast(
      'Demo reset to default Invited Guest role, Classic Celebration archetype, and Classic theme.',
      'info',
    );
  }, [pathname, queryClient, router, setPreviewConfig, toast]);

  const contextValue = useMemo<DemoContextValue>(
    () => ({
      isDemoMode: true,
      persona: snapshot.persona,
      archetype: snapshot.activeArchetype,
      themePreset: snapshot.themePreset,
      isToolbarCollapsed: snapshot.isToolbarCollapsed,
      setupAuthenticated: snapshot.setupAuthenticated,
      configOverrides: snapshot.configOverrides,
      activeModules: snapshot.activeModules,
      activeDataset,
      shippingAddress: DEMO_SHIPPING_ADDRESS,
      resetCounter: snapshot.resetCounter,
      setPersona: handleSetPersona,
      setArchetype: handleSetArchetype,
      setThemePreset: handleSetThemePreset,
      setToolbarCollapsed: handleSetToolbarCollapsed,
      setSetupAuthenticated: handleSetSetupAuthenticated,
      updateConfigOverrides: handleUpdateConfigOverrides,
      applySampleSelection: handleApplySampleSelection,
      validateInviteCode: handleValidateInviteCode,
      resetDemo: handleResetDemo,
    }),
    [
      snapshot.persona,
      snapshot.activeArchetype,
      snapshot.themePreset,
      snapshot.isToolbarCollapsed,
      snapshot.setupAuthenticated,
      snapshot.configOverrides,
      snapshot.activeModules,
      snapshot.resetCounter,
      activeDataset,
      handleSetPersona,
      handleSetArchetype,
      handleSetThemePreset,
      handleSetToolbarCollapsed,
      handleSetSetupAuthenticated,
      handleUpdateConfigOverrides,
      handleApplySampleSelection,
      handleValidateInviteCode,
      handleResetDemo,
    ],
  );

  return (
    <Context.Provider value={contextValue}>{children}</Context.Provider>
  );
}
