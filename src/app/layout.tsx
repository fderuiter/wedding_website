import './globals.css';
import {
  Geist,
  Geist_Mono,
  Playfair_Display,
  Cormorant_Garamond,
  Inter,
  Lora,
  Cinzel,
  Lato,
} from 'next/font/google';
import RootLayoutClient from '@/components/layout/RootLayoutClient';
import { generateMetadata, generateViewport } from './metadata';
import {
  getAppConfig,
  toPublicAppConfig,
  toUnauthenticatedAppConfig,
  isSiteInitialized,
} from '@/lib/config';
import { ThemeProvider, ThemeMode } from '@/components/ThemeProvider';
import SetupWizard from '@/components/setup/LazySetupWizard';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { cookies, headers } from 'next/headers';
import { CSP_NONCE_HEADER, isValidCspNonce } from '@/lib/csp';
import { generateThemeStylesheet } from '@/lib/theme/stylesheet';
import { isAdminRequest } from '@/core/auth/auth.server';
import { isGuestRequest } from '@/core/auth/guest.server';
import { verifyGuestInternalHeaders } from '@/core/auth/guestHeaderSignature';
import {
  getActivePhotoUploadSession,
  getGuestInviteSession,
  resolveEnforcedGuestPageSession,
} from '@/core/auth/guestInviteSession';
import type { GuestPortalSessionStatus } from '@/types/guestBootstrap';
import { logisticsService } from '@/features/logistics';
import { isFeatureEnabled } from '@/lib/modules';
import { withPageQuery } from '@/lib/query-wrapper';
import { env } from '@/env';

const geistSans = Geist({
  variable: '--font-geist-sans',
  subsets: ['latin'],
  preload: false,
});

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
  preload: false,
});

const playfair = Playfair_Display({
  variable: '--font-playfair',
  subsets: ['latin'],
  preload: false,
});

const cormorant = Cormorant_Garamond({
  variable: '--font-cormorant',
  subsets: ['latin'],
  preload: false,
});

const inter = Inter({
  variable: '--font-inter',
  subsets: ['latin'],
  preload: false,
});

const lora = Lora({
  variable: '--font-lora',
  subsets: ['latin'],
  preload: false,
});

const cinzel = Cinzel({
  variable: '--font-cinzel',
  subsets: ['latin'],
  preload: false,
});

const lato = Lato({
  variable: '--font-lato',
  subsets: ['latin'],
  weight: ['400', '700'],
  preload: false,
});

const fontClasses = `${geistSans.variable} ${geistMono.variable} ${playfair.variable} ${cormorant.variable} ${inter.variable} ${lora.variable} ${cinzel.variable} ${lato.variable}`;

export { generateMetadata, generateViewport };

/**
 * @layout RootLayout
 * @description The root layout for the entire application.
 *
 * This server component sets up the main HTML document structure, including the `<html>`
 * and `<body>` tags. It configures font variables and wraps page content with the `RootLayoutClient`
 * component.
 *
 * @param {object} props - The component props.
 * @param {React.ReactNode} props.children - The child components to be rendered within the layout.
 * @returns {JSX.Element} The rendered root layout.
 */
export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const isStaticExport = process.env.STATIC_EXPORT === 'true' ||
                         process.env.STATIC_EXPORT === '1' ||
                         process.env.npm_lifecycle_event === 'build:export';

  const [config, enforcedSession] = await Promise.all([
    getAppConfig(),
    isStaticExport ? Promise.resolve(null) : resolveEnforcedGuestPageSession(),
  ]);
  const isUninitialized = !isSiteInitialized(config);

  let initialThemeMode: ThemeMode = 'system';
  let isAdminSession = false;
  let isAuthenticated = isStaticExport;
  let initialGuestSessionStatus: GuestPortalSessionStatus | undefined;
  let cspNonce: string | undefined;
  let requestPathname: string | null = null;
  if (!isStaticExport && enforcedSession) {

    try {
      isAdminSession =
        enforcedSession.isAdmin !== undefined
          ? enforcedSession.isAdmin
          : await isAdminRequest();
      if (isAdminSession) {
        isAuthenticated = true;
        initialGuestSessionStatus = 'none';
      } else {
        const isGuestSession =
          enforcedSession.isGuest !== undefined
            ? enforcedSession.isGuest
            : await isGuestRequest();
        const inviteSession =
          enforcedSession.inviteSession !== undefined
            ? enforcedSession.inviteSession
            : await getGuestInviteSession();

        if (inviteSession) {
          isAuthenticated = true;
          initialGuestSessionStatus = 'invitation';
        } else if (isGuestSession) {
          isAuthenticated = true;
          initialGuestSessionStatus = 'passcode';
        } else {
          const photoSession =
            typeof getActivePhotoUploadSession === 'function'
              ? await getActivePhotoUploadSession()
              : null;
          isAuthenticated = false;
          initialGuestSessionStatus = photoSession ? 'photo_qr' : 'none';
        }
      }
    } catch {
      isAdminSession = false;
      isAuthenticated = false;
      initialGuestSessionStatus = 'none';
    }

    try {
      const cookieStore = await cookies();
      const rawThemeMode = cookieStore.get('theme_mode')?.value;

      if (rawThemeMode === 'light' || rawThemeMode === 'dark' || rawThemeMode === 'system') {
        initialThemeMode = rawThemeMode as ThemeMode;
      }
    } catch {
      // Ignore if cookies are unavailable
    }

    try {
      const headerStore = await headers();
      const rawNonce = headerStore?.get(CSP_NONCE_HEADER)?.trim();
      if (isValidCspNonce(rawNonce)) {
        cspNonce = rawNonce;
      }
      const verifiedHeaders =
        enforcedSession.verifiedHeaders != null
          ? enforcedSession.verifiedHeaders
          : await verifyGuestInternalHeaders(headerStore);
      if (verifiedHeaders.valid && verifiedHeaders.callbackUrl) {
        const rawPath = verifiedHeaders.callbackUrl.split(/[?#]/)[0] || '/';
        requestPathname = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;
      }
    } catch {
      // Ignore if headers are unavailable
    }
  }

  const layoutConfig = isAuthenticated
    ? toPublicAppConfig(config)
    : toUnauthenticatedAppConfig(config);

  const hasFaqFeatureSection =
    Array.isArray(layoutConfig.features) &&
    layoutConfig.features.some(
      (f) => f && f.visible && Boolean(f.id) && (f.id === 'faq' || f.type === 'faq')
    );
  const isStandaloneRoute =
    requestPathname === '/heart' ||
    requestPathname === '/admin/setup' ||
    Boolean(requestPathname?.startsWith('/admin/setup/')) ||
    (requestPathname === '/photos/slideshow' &&
      isFeatureEnabled('gallery', layoutConfig.modules));

  const shouldCheckVisibleFaqs =
    !isStaticExport &&
    !isUninitialized &&
    isAuthenticated &&
    !isAdminSession &&
    !isStandaloneRoute &&
    hasFaqFeatureSection;

  const hasVisibleFaqs = shouldCheckVisibleFaqs
    ? await withPageQuery(() => logisticsService.hasVisibleFaqs(), false)
    : undefined;

  const initialHtmlClass =
    initialThemeMode === 'dark' ? 'dark' : initialThemeMode === 'light' ? 'light' : '';

  const serverThemeStyles = generateThemeStylesheet(layoutConfig);

  const themeScript =
    '(function(){var m=null;try{m=localStorage.getItem(\'theme_mode\');}catch(e){}if(m!==\'dark\'&&m!==\'light\'&&m!==\'system\'){try{var c=document.cookie.match(/(?:^|;\\s*)theme_mode=(dark|light|system)(?:;|$)/);if(c)m=c[1];}catch(e2){}}var d=false;if(m===\'dark\')d=true;else if(m===\'light\')d=false;else{try{d=!!(window.matchMedia&&window.matchMedia(\'(prefers-color-scheme: dark)\').matches);}catch(e3){d=false;}}try{var r=document.documentElement;if(d){r.classList.add(\'dark\');r.classList.remove(\'light\');}else{r.classList.add(\'light\');r.classList.remove(\'dark\');}}catch(e4){}})();';

  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={[initialHtmlClass, fontClasses].filter(Boolean).join(' ')}
    >
      <head>
        <script nonce={cspNonce} dangerouslySetInnerHTML={{ __html: themeScript }} />
        <style id="dynamic-theme-style" dangerouslySetInnerHTML={{ __html: serverThemeStyles }} />
      </head>
      <body
        className="bg-[var(--color-background)] text-[var(--color-foreground)] selection:bg-[var(--color-primary)]"
      >
        <a href="#main-content" className="skip-link">Skip to main content</a>
        <ThemeProvider config={layoutConfig} initialThemeMode={initialThemeMode} hasServerStylesheet>
          {isUninitialized ? (
            <SetupWizard
              {...(!env.ADMIN_PASSWORD && env.ADMIN_SETUP_TOKEN && !config.adminPasswordHash
                ? { bootstrapMode: true }
                : {})}
            />
          ) : (
            <ToastProvider>
              <RootLayoutClient
                config={layoutConfig}
                hasVisibleFaqs={hasVisibleFaqs}
                isStaticExport={isStaticExport}
                initialGuestSessionStatus={initialGuestSessionStatus}
              >
                {children}
              </RootLayoutClient>
            </ToastProvider>
          )}
        </ThemeProvider>
      </body>
    </html>
  );
}

