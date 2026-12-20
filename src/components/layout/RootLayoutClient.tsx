'use client';

import {
  useState,
  useEffect,
  useRef,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';
import dynamic from 'next/dynamic';
import { useRouter, usePathname } from 'next/navigation';
import { QueryClient, QueryClientProvider, MutationCache } from '@tanstack/react-query';
import Navbar from './Navbar';
import { HomeFooterContent } from '@/components/home/HomeFooterContent';
import {
  GuestHelpProvider,
  type GuestHelpConfig,
  type GuestHelpFaqItem,
} from '@/components/guest/GuestHelpModal';
import { GlobalRadialGlow } from '@/components/ui/GlobalRadialGlow';
import { MainLandmark, SiteFooter } from '@/components/ui/Layout';
import {
  RouteErrorContext,
  type RouteErrorContextValue,
} from '@/components/ui/RouteErrorFallback';
import { useStickyOffset } from '@/components/ui/useStickyOffset';
import { useToast } from '@/components/ui/ToastProvider';
import { useTheme } from '@/components/ThemeProvider';
import { useDraftPreviewListener } from '@/hooks/useDraftPreviewListener';
import type { ThemePreset } from '@/lib/theme/presets';
import type { ContentNodeDTO } from '@/features/content';
import type { StaticDemoPageOverrides } from '@/lib/staticDemo/runtime';
import {
  invalidateOnboardingMilestones,
  invalidateSampleDataCaches,
} from '@/lib/adminCacheSync';
import { isFeatureEnabled } from '@/lib/modulesRuntime';

import type { PublicAppConfig } from '@/lib/config';
import type { GuestPortalSessionStatus } from '@/types/guestBootstrap';
import { withBasePath } from '@/lib/basePath';
import { DemoProvider, useOptionalDemo } from '@/components/demo/DemoContext';

const DynamicDemoSetupSlot = dynamic(
  () => import('@/components/demo/DemoSetupSlot').then((mod) => mod.DemoSetupSlot),
  { ssr: false }
);

const DynamicDemoToolbar = dynamic(
  () => import('@/components/demo/DemoToolbar').then((mod) => mod.DemoToolbar),
  { ssr: false }
);

const DynamicStaticDemoOverridesBridge = dynamic(
  () =>
    import('@/lib/staticDemo/runtime').then((mod) => {
      function StaticDemoOverridesBridge({
        onChange,
      }: {
        onChange: (overrides: StaticDemoPageOverrides | null) => void;
      }) {
        const overrides = mod.useStaticDemoPageOverrides();
        useEffect(() => {
          onChange(overrides);
        }, [onChange, overrides]);
        return null;
      }
      return StaticDemoOverridesBridge;
    }),
  { ssr: false }
);

/**
 * @interface RootLayoutClientProps
 * @description Defines the props for the RootLayoutClient component.
 * @property {React.ReactNode} children - The child components to be rendered within the layout.
 * @property {AppConfig} config - The app config.
 */
interface RootLayoutClientProps {
  children: React.ReactNode;
  config: PublicAppConfig;
  faqs?: ContentNodeDTO[];
  hasVisibleFaqs?: boolean;
  isStaticExport?: boolean;
  isPreview?: boolean;
  initialGuestSessionStatus?: GuestPortalSessionStatus;
}

function subscribeToPreviewLocation(onStoreChange: () => void) {
  if (typeof window === 'undefined') {
    return () => {};
  }
  window.addEventListener('popstate', onStoreChange);
  return () => {
    window.removeEventListener('popstate', onStoreChange);
  };
}

function getPreviewSearchSnapshot(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  return new URLSearchParams(window.location.search).get('preview') === 'true';
}

function getServerPreviewSearchSnapshot(): boolean {
  return false;
}

function RootLayoutInner({
  children,
  config: baseConfig,
  faqs: baseFaqs,
  hasVisibleFaqs: baseHasVisibleFaqs,
  isStaticExport = false,
  isPreview: isPreviewProp,
  initialGuestSessionStatus,
}: RootLayoutClientProps) {
  const demo = useOptionalDemo();
  const isDemoMode = Boolean(demo?.isDemoMode);
  const [demoOverrides, setDemoOverrides] = useState<StaticDemoPageOverrides | null>(null);
  const effectiveDemoOverrides = isStaticExport ? demoOverrides : null;
  const { setPreviewConfig } = useTheme();
  const isPreviewQuery = useSyncExternalStore(
    subscribeToPreviewLocation,
    getPreviewSearchSnapshot,
    getServerPreviewSearchSnapshot
  );
  const isPreview = isPreviewProp ?? isPreviewQuery;
  const [previewDraftConfig, setPreviewDraftConfig] =
    useState<Partial<PublicAppConfig> | null>(null);
  const [storageIsAdmin, setStorageIsAdmin] = useState(false);
  const [activeRouteErrorCount, setActiveRouteErrorCount] = useState(0);
  const routeErrorContextValue = useMemo<RouteErrorContextValue>(
    () => ({
      reportRouteErrorMounted: () => {
        setActiveRouteErrorCount((count) => count + 1);
        return () => {
          setActiveRouteErrorCount((count) => Math.max(0, count - 1));
        };
      },
    }),
    []
  );
  const hasRouteError = activeRouteErrorCount > 0;
  const router = useRouter();
  const pathname = usePathname();
  const headerRef = useRef<HTMLElement>(null);
  const [mainPaddingTop, setMainPaddingTop] = useState(64);

  useDraftPreviewListener(
    'config',
    (draftData) => {
      if (draftData && typeof draftData === 'object' && !Array.isArray(draftData)) {
        setPreviewDraftConfig((prev) => ({
          ...(prev ?? {}),
          ...(draftData as Partial<PublicAppConfig>),
        }));
      }
    },
    { enabled: isPreview }
  );

  useEffect(() => {
    if (isDemoMode || isPreview || !effectiveDemoOverrides || typeof setPreviewConfig !== 'function') return;
    if (typeof window !== 'undefined' && window !== window.parent) return;
    setPreviewConfig({
      themePreset: effectiveDemoOverrides.config.themePreset as ThemePreset,
      colorPrimary: effectiveDemoOverrides.config.colorPrimary,
      colorSecondary: effectiveDemoOverrides.config.colorSecondary,
      contactEmail: effectiveDemoOverrides.config.contactEmail,
      isMessagingActive: effectiveDemoOverrides.config.isMessagingActive,
      rsvpAccessMode: effectiveDemoOverrides.config.rsvpAccessMode,
    });
  }, [
    isDemoMode,
    isPreview,
    effectiveDemoOverrides,
    effectiveDemoOverrides?.config.themePreset,
    effectiveDemoOverrides?.config.colorPrimary,
    effectiveDemoOverrides?.config.colorSecondary,
    effectiveDemoOverrides?.config.contactEmail,
    effectiveDemoOverrides?.config.isMessagingActive,
    effectiveDemoOverrides?.config.rsvpAccessMode,
    setPreviewConfig,
  ]);

  useEffect(() => {
    if (isDemoMode) return;
    const checkLoginStatus = () => {
      const loggedIn = localStorage.getItem('isAdminLoggedIn') === 'true';
      setStorageIsAdmin(loggedIn);
    };

    checkLoginStatus();
    window.addEventListener('storage', checkLoginStatus);

    return () => {
      window.removeEventListener('storage', checkLoginStatus);
    };
  }, [isDemoMode]);

  const isSetupPersona = isDemoMode
    ? demo?.persona === 'setup'
    : Boolean(effectiveDemoOverrides?.isSetupMode);
  const isAdmin = isDemoMode
    ? demo?.persona === 'admin'
    : effectiveDemoOverrides
      ? effectiveDemoOverrides.isAdminAuthenticated
      : storageIsAdmin;

  const effectiveConfig = useMemo<PublicAppConfig>(() => {
    const seededBase = effectiveDemoOverrides?.config ?? baseConfig;
    const withPreview =
      isPreview && previewDraftConfig
        ? { ...seededBase, ...previewDraftConfig }
        : seededBase;
    if (isDemoMode && demo) {
      return {
        ...withPreview,
        isMessagingActive: demo.configOverrides.isMessagingActive !== false,
        ...demo.configOverrides,
      };
    }
    return withPreview;
  }, [baseConfig, demo, effectiveDemoOverrides, isDemoMode, isPreview, previewDraftConfig]);

  const effectiveFaqs = useMemo<ContentNodeDTO[] | undefined>(() => {
    if (isDemoMode && demo) {
      return demo.activeDataset.faqs;
    }
    return effectiveDemoOverrides?.faqs ?? baseFaqs;
  }, [baseFaqs, demo, effectiveDemoOverrides, isDemoMode]);

  const normalizedPathname =
    pathname && pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const isHomePage = normalizedPathname === '/';
  const isHeartPage = normalizedPathname === '/heart';
  const isSlideshowPage =
    normalizedPathname === '/photos/slideshow' &&
    isFeatureEnabled('gallery', effectiveConfig.modules);
  const isSetupPage =
    normalizedPathname === '/admin/setup' ||
    Boolean(normalizedPathname?.startsWith('/admin/setup/'));
  const isStandaloneGuestPage = isHeartPage || isSlideshowPage;
  const isStandalonePage = isSetupPage || (isStandaloneGuestPage && !hasRouteError);
  const isAdminDashboardPage =
    normalizedPathname === '/admin/dashboard' ||
    Boolean(normalizedPathname?.startsWith('/admin/dashboard/')) ||
    isSetupPage;
  const isAdminRoute =
    normalizedPathname === '/admin' ||
    Boolean(normalizedPathname?.startsWith('/admin/'));
  const isProjectInfoPage = normalizedPathname === '/project-info';
  const showSiteFooter =
    !isStandalonePage && !isAdminRoute && !isProjectInfoPage;
  const delegatesMainLandmark =
    isAdminDashboardPage || (isSlideshowPage && !hasRouteError);

  const previewRegionRef = useRef<HTMLElement>(null);
  const isEmbeddedIframe =
    typeof window !== 'undefined' && window !== window.parent;
  const isInlinePreview = Boolean(
    isPreview && !isPreviewQuery && !isEmbeddedIframe
  );
  const hasVisibleHeader = !isSetupPersona && !isStandalonePage;

  useStickyOffset({
    edge: 'top',
    scope: 'document',
    cssVar: '--header-h',
    combineMode: 'max',
    targetRef: headerRef,
    containerRef: isInlinePreview ? previewRegionRef : undefined,
    enabled: hasVisibleHeader,
    onMeasure: setMainPaddingTop,
  });

  useLayoutEffect(() => {
    if (hasVisibleHeader || isInlinePreview || typeof document === 'undefined') {
      return;
    }
    const rootEl = document.documentElement;
    rootEl.style.setProperty('--header-h', '0px');
    return () => {
      rootEl.style.removeProperty('--header-h');
    };
  }, [hasVisibleHeader, isInlinePreview]);

  const handleLogout = async () => {
    if (isDemoMode && demo) {
      demo.setPersona('guest');
      return;
    }
    try {
      await fetch(withBasePath('/api/admin/logout'), { method: 'POST' });
    } catch (error) {
      console.error('Logout error:', error);
    } finally {
      localStorage.removeItem('isAdminLoggedIn');
      setStorageIsAdmin(false);
      router.push('/admin/login');
    }
  };

  const helpConfig = useMemo<GuestHelpConfig>(() => {
    if (!effectiveFaqs) return effectiveConfig;
    const mappedFaqs: GuestHelpFaqItem[] = effectiveFaqs
      .filter((n): n is Extract<ContentNodeDTO, { type: 'FAQ' }> => n.type === 'FAQ')
      .map((n, index) => ({
        id: n.id,
        question: n.data.question || '',
        answer: n.data.answer || '',
        category: n.data.category,
        isVisible: n.data.isVisible,
        displayOrder:
          typeof n.data.displayOrder === 'number' ? n.data.displayOrder : index,
      }));
    return {
      ...effectiveConfig,
      faqs: mappedFaqs,
    };
  }, [effectiveConfig, effectiveFaqs]);

  const bottomToolbarClearance = !isPreview
    ? 'pb-[calc(var(--sticky-bottom-extra,0px)+var(--focus-scroll-clearance,8px))]'
    : '';
  const footerBottomToolbarClearance = !isPreview
    ? 'pb-[max(2.5rem,calc(var(--sticky-bottom-extra,0px)+var(--focus-scroll-clearance,8px)))]'
    : '';

  return (
    <RouteErrorContext.Provider value={routeErrorContextValue}>
      <GuestHelpProvider config={helpConfig} pathname={pathname}>
        <GlobalRadialGlow />
        {isStaticExport && <DynamicStaticDemoOverridesBridge onChange={setDemoOverrides} />}
        {isSetupPersona ? (
          <DynamicDemoSetupSlot
            className={bottomToolbarClearance}
            resetCounter={demo?.resetCounter ?? 0}
            onDemoComplete={() => router.push('/admin/dashboard')}
          />
        ) : (
          <>
            {!isStandalonePage && (
              <Navbar
                headerRef={headerRef}
                isAdmin={isAdmin}
                handleLogout={handleLogout}
                config={effectiveConfig}
                hasVisibleFaqs={effectiveFaqs ? effectiveFaqs.length > 0 : baseHasVisibleFaqs}
                isPreview={isPreview}
                initialGuestSessionStatus={
                  isStaticExport || isDemoMode ? undefined : initialGuestSessionStatus
                }
              />
            )}
            {delegatesMainLandmark ? (
              <div
                className={bottomToolbarClearance}
                style={{ paddingTop: isStandalonePage ? 0 : mainPaddingTop }}
              >
                {children}
              </div>
            ) : isPreview ? (
              <MainLandmark
                ref={previewRegionRef}
                suppressLandmark
                role="region"
                aria-label="Live Preview"
                data-scroll-region={isInlinePreview ? '' : undefined}
                className={bottomToolbarClearance}
                style={
                  {
                    paddingTop: isStandalonePage ? 0 : mainPaddingTop,
                    ...(mainPaddingTop > 0
                      ? {
                        '--header-h': `${mainPaddingTop}px`,
                        '--local-sticky-top': `${mainPaddingTop}px`,
                      }
                      : {}),
                  } as React.CSSProperties
                }
              >
                {children}
                {showSiteFooter && (
                  <SiteFooter
                    suppressLandmark
                    className={
                      !isHomePage
                        ? 'pt-6 gap-2 border-t border-gray-200/70 dark:border-gray-800'
                        : undefined
                    }
                  >
                    <HomeFooterContent
                      config={effectiveConfig}
                      compact={!isHomePage}
                    />
                  </SiteFooter>
                )}
              </MainLandmark>
            ) : (
              <>
                <MainLandmark
                  aria-label="Application Content"
                  className={!showSiteFooter ? bottomToolbarClearance : undefined}
                  style={{ paddingTop: isStandalonePage ? 0 : mainPaddingTop }}
                >
                  {children}
                </MainLandmark>
                {showSiteFooter && (
                  <SiteFooter
                    className={
                      isHomePage
                        ? footerBottomToolbarClearance
                        : `pt-6 gap-2 border-t border-gray-200/70 dark:border-gray-800 ${footerBottomToolbarClearance}`
                    }
                  >
                    <HomeFooterContent
                      config={effectiveConfig}
                      compact={!isHomePage}
                    />
                  </SiteFooter>
                )}
              </>
            )}
          </>
        )}
        {!isPreview && isDemoMode ? <DynamicDemoToolbar /> : null}
      </GuestHelpProvider>
    </RouteErrorContext.Provider>
  );
}

/**
 * @function RootLayoutClient
 * @description A client-side component that wraps the main application layout.
 * It handles the admin login state, provides a query client for React Query.
 * It also dynamically adjusts the main content padding to account for the fixed navbar height.
 * @param {RootLayoutClientProps} props - The component props.
 * @returns {JSX.Element} The rendered RootLayoutClient component.
 */
export default function RootLayoutClient({
  children,
  config,
  faqs,
  hasVisibleFaqs,
  isStaticExport = false,
  isPreview,
  initialGuestSessionStatus,
}: RootLayoutClientProps) {
  useEffect(() => {
    if (!isStaticExport) {
      return;
    }
    void import('@/lib/staticDemo/runtime').then((mod) => {
      mod.ensureStaticDemoRuntime();
    });
  }, [isStaticExport]);
  const { addToast } = useToast();

  const [queryClient] = useState(() => {
    const client: QueryClient = new QueryClient({
      mutationCache: new MutationCache({
        onSuccess: (_data, _variables, _context, mutation) => {
          invalidateOnboardingMilestones(client);
          if (mutation.meta?.successMessage) {
            addToast(mutation.meta.successMessage as string, 'success');
          } else if (mutation.meta?.showSuccessToast !== false) {
            addToast('Operation completed successfully!', 'success');
          }
        },
        onError: (error: any, _variables, _context, mutation) => {
          if (error && typeof error === 'object' && 'status' in error && error.status === 404) {
            void invalidateSampleDataCaches(client);
          }
          if (mutation.meta?.errorMessage) {
            addToast(mutation.meta.errorMessage as string, 'error');
          } else if (mutation.meta?.showErrorToast !== false) {
            let message = error?.message || 'An error occurred during the operation.';
            if (error && typeof error === 'object' && 'status' in error) {
              switch (error.status) {
                case 400: message = 'Invalid request. Please check your inputs.'; break;
                case 401: message = 'Please log in to continue.'; break;
                case 403: message = 'You do not have permission to perform this action.'; break;
                case 404: message = 'The requested resource was not found.'; break;
                case 500: message = 'An unexpected server error occurred. Please try again later.'; break;
              }
            }
            addToast(message, 'error');
          }
        },
      }),
    });
    return client;
  });

  const layoutTree = (
    <DemoProvider enabled={isStaticExport} serverWeddingDate={config.weddingDate}>
      <RootLayoutInner
        config={config}
        faqs={faqs}
        hasVisibleFaqs={hasVisibleFaqs}
        isStaticExport={isStaticExport}
        isPreview={isPreview}
        initialGuestSessionStatus={initialGuestSessionStatus}
      >
        {children}
      </RootLayoutInner>
    </DemoProvider>
  );

  return (
    <QueryClientProvider client={queryClient}>
      {layoutTree}
    </QueryClientProvider>
  );
}
