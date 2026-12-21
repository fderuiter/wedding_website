import React from 'react';
import RootLayout from '../layout';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { GUEST_INVITE_COOKIE, signGuestInviteSessionToken } from '@/core/auth/guestInviteSession';
import { GUEST_PHOTO_COOKIE, signPhotoUploadSessionToken } from '@/core/auth/photoUploadToken';
import {
  GUEST_CALLBACK_URL_HEADER,
  GUEST_GATED_PAGE_HEADER,
  GUEST_HEADER_SIGNATURE_HEADER,
  signGuestInternalHeaders,
} from '@/core/auth/guestHeaderSignature';
import { GUEST_COOKIE, signGuestToken } from '@/core/auth/guest.server';
import { ADMIN_COOKIE, signAdminToken } from '@/core/auth/auth.server';
import { prisma } from '@/lib/prisma';
import { logisticsService } from '@/features/logistics';

jest.mock('@/features/logistics', () => ({
  logisticsService: {
    getVisibleFaqs: jest.fn(),
    hasVisibleFaqs: jest.fn(),
  },
}));

jest.mock('next/headers', () => ({
  cookies: jest.fn(),
  headers: jest.fn(),
}));

jest.mock('next/navigation', () => ({
  redirect: jest.fn((url: string) => {
    const error = new Error('NEXT_REDIRECT') as Error & { digest?: string };
    error.digest = `NEXT_REDIRECT;replace;${url};307;`;
    throw error;
  }),
}));

jest.mock('@/lib/config', () => {
  const actual = jest.requireActual('@/lib/config');
  const mockGetAppConfig = jest.fn().mockResolvedValue({ partner1Name: 'Alice', partner2Name: 'Bob' });
  return {
    getAppConfig: mockGetAppConfig,
    getAuthoritativeAppConfig: jest.fn((...args: unknown[]) => mockGetAppConfig(...args)),
    toPublicAppConfig: jest.fn((cfg) => actual.toPublicAppConfig(cfg)),
    toUnauthenticatedAppConfig: jest.fn((cfg) => actual.toUnauthenticatedAppConfig(cfg)),
    isSiteInitialized: jest.fn().mockReturnValue(true),
  };
});

jest.mock('@/components/layout/RootLayoutClient', () => {
  return function MockRootLayoutClient({
    children,
    config,
    faqs,
    hasVisibleFaqs,
    initialGuestSessionStatus,
  }: {
    children: React.ReactNode;
    config?: unknown;
    faqs?: unknown;
    hasVisibleFaqs?: boolean;
    initialGuestSessionStatus?: string;
  }) {
    return (
      <div
        data-testid="root-layout-client"
        data-config={JSON.stringify(config)}
        data-faqs={JSON.stringify(faqs)}
        data-has-visible-faqs={String(hasVisibleFaqs)}
        data-initial-guest-session-status={String(initialGuestSessionStatus)}
      >
        {children}
      </div>
    );
  };
});

describe('RootLayout Server Component Cookie Hydration', () => {
  const mockCookies = cookies as unknown as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('applies light class when theme_mode cookie is light', async () => {
    mockCookies.mockResolvedValue({
      get: (name: string) => (name === 'theme_mode' ? { value: 'light' } : undefined),
    });

    const jsx = await RootLayout({ children: <div>Child Content</div> });
    expect(jsx.type).toBe('html');
    expect(jsx.props.className).toContain('light');
    expect(jsx.props.className).not.toContain('dark');
  });

  it('applies dark class when theme_mode cookie is dark', async () => {
    mockCookies.mockResolvedValue({
      get: (name: string) => (name === 'theme_mode' ? { value: 'dark' } : undefined),
    });

    const jsx = await RootLayout({ children: <div>Child Content</div> });
    expect(jsx.type).toBe('html');
    expect(jsx.props.className).toContain('dark');
    expect(jsx.props.className).not.toContain('light');
  });

  it('does not force dark class on SSR when theme_mode cookie is missing or system', async () => {
    mockCookies.mockResolvedValue({
      get: () => undefined,
    });

    const jsx = await RootLayout({ children: <div>Child Content</div> });
    expect(jsx.type).toBe('html');
    expect(jsx.props.className).not.toContain('dark');
  });

  it('evaluates saved storage, cookies, and OS media queries in order in pre-paint themeScript', async () => {
    mockCookies.mockResolvedValue({
      get: () => undefined,
    });

    const jsx = await RootLayout({ children: <div>Child Content</div> });
    const head = jsx.props.children[0];
    const scriptEl = React.Children.toArray(head.props.children).find(
      (child): child is React.ReactElement<{ dangerouslySetInnerHTML: { __html: string } }> =>
        React.isValidElement(child) && child.type === 'script'
    );
    expect(scriptEl).toBeDefined();
    const scriptCode = scriptEl!.props.dangerouslySetInnerHTML.__html;

    const prevMatchMedia = window.matchMedia;
    try {
      // 1. Light OS, no storage, no cookie -> light
      localStorage.clear();
      document.cookie = 'theme_mode=; path=/; max-age=0';
      document.documentElement.className = '';
      window.matchMedia = jest.fn().mockReturnValue({ matches: false });
      new Function(scriptCode)();
      expect(document.documentElement.classList.contains('light')).toBe(true);
      expect(document.documentElement.classList.contains('dark')).toBe(false);

      // 2. Dark OS, no storage, no cookie -> dark
      document.documentElement.className = '';
      window.matchMedia = jest.fn().mockReturnValue({ matches: true });
      new Function(scriptCode)();
      expect(document.documentElement.classList.contains('dark')).toBe(true);

      // 3. Cookie overrides OS media query when localStorage is empty
      document.documentElement.className = '';
      document.cookie = 'theme_mode=light; path=/';
      window.matchMedia = jest.fn().mockReturnValue({ matches: true });
      new Function(scriptCode)();
      expect(document.documentElement.classList.contains('light')).toBe(true);
      expect(document.documentElement.classList.contains('dark')).toBe(false);

      // 4. Saved localStorage overrides cookie and OS media query
      document.documentElement.className = '';
      localStorage.setItem('theme_mode', 'dark');
      document.cookie = 'theme_mode=light; path=/';
      window.matchMedia = jest.fn().mockReturnValue({ matches: false });
      new Function(scriptCode)();
      expect(document.documentElement.classList.contains('dark')).toBe(true);
      expect(document.documentElement.classList.contains('light')).toBe(false);
    } finally {
      localStorage.clear();
      document.cookie = 'theme_mode=; path=/; max-age=0';
      document.documentElement.className = '';
      window.matchMedia = prevMatchMedia;
    }
  });

  it('wraps SetupWizard inside ThemeProvider when site is uninitialized and supports STATIC_EXPORT without cookies', async () => {
    const configMod = await import('@/lib/config');
    (configMod.isSiteInitialized as jest.Mock).mockReturnValueOnce(false);
    const prevStaticExport = process.env.STATIC_EXPORT;
    process.env.STATIC_EXPORT = 'true';

    try {
      const jsx = await RootLayout({ children: <div>Child Content</div> });
      expect(mockCookies).not.toHaveBeenCalled();

      const body = jsx.props.children[1];
      const themeProviderEl = React.Children.toArray(body.props.children).find(
        (child): child is React.ReactElement<{ hasServerStylesheet?: boolean; children?: React.ReactNode }> =>
          React.isValidElement(child) &&
          (child.props as { hasServerStylesheet?: boolean }).hasServerStylesheet === true
      );
      expect(themeProviderEl).toBeDefined();
      const innerChild = themeProviderEl!.props.children as React.ReactElement;
      expect(React.isValidElement(innerChild)).toBe(true);
      expect(typeof innerChild.type === 'function' && innerChild.type.name).toBe('SetupWizard');
      expect(headers).not.toHaveBeenCalled();
    } finally {
      if (prevStaticExport === undefined) {
        delete process.env.STATIC_EXPORT;
      } else {
        process.env.STATIC_EXPORT = prevStaticExport;
      }
    }
  });

  it('reads x-nonce from headers() in dynamic mode and attaches nonce to the inline theme script while ignoring invalid nonces', async () => {
    const mockHeaders = headers as unknown as jest.Mock;
    mockCookies.mockResolvedValue({
      get: () => undefined,
    });
    mockHeaders.mockResolvedValueOnce({
      get: (name: string) => (name === 'x-nonce' ? 'dGVzdC1ub25jZS1hcHA=' : null),
    });

    const jsxWithNonce = await RootLayout({ children: <div>Child Content</div> });
    const headWithNonce = jsxWithNonce.props.children[0];
    const scriptWithNonce = React.Children.toArray(headWithNonce.props.children).find(
      (child): child is React.ReactElement<{ nonce?: string; dangerouslySetInnerHTML: { __html: string } }> =>
        React.isValidElement(child) && child.type === 'script'
    );
    expect(scriptWithNonce).toBeDefined();
    expect(scriptWithNonce!.props.nonce).toBe('dGVzdC1ub25jZS1hcHA=');

    mockHeaders.mockResolvedValueOnce({
      get: (name: string) => (name === 'x-nonce' ? 'bad"nonce<script>' : null),
    });
    const jsxInvalidNonce = await RootLayout({ children: <div>Child Content</div> });
    const headInvalidNonce = jsxInvalidNonce.props.children[0];
    const scriptInvalidNonce = React.Children.toArray(headInvalidNonce.props.children).find(
      (child): child is React.ReactElement<{ nonce?: string }> =>
        React.isValidElement(child) && child.type === 'script'
    );
    expect(scriptInvalidNonce!.props.nonce).toBeUndefined();
  });

  it('renders complete server stylesheet in head with dynamic-theme-style id and WCAG contrast tokens', async () => {
    mockCookies.mockResolvedValue({
      get: () => undefined,
    });

    const jsx = await RootLayout({ children: <div>Child Content</div> });
    const head = jsx.props.children[0];
    expect(head.type).toBe('head');

    // Find style element in head
    const styleEl = React.Children.toArray(head.props.children).find(
      (child): child is React.ReactElement<{ id?: string; dangerouslySetInnerHTML: { __html: string } }> =>
        React.isValidElement(child) && child.type === 'style' && (child.props as { id?: string }).id === 'dynamic-theme-style'
    );

    expect(styleEl).toBeDefined();
    const serverCss = styleEl!.props.dangerouslySetInnerHTML.__html;

    // Check complete token sets: root, light, dark, and container selectors
    expect(serverCss).toContain(':root {');
    expect(serverCss).toContain('--color-primary:');
    expect(serverCss).toContain('--color-primary-text:');
    expect(serverCss).toContain('html:not(.dark),');
    expect(serverCss).toContain('.dark {');
    expect(serverCss).toContain('.bg-white,');

    // Check body has ThemeProvider configured with hasServerStylesheet
    const body = jsx.props.children[1];
    expect(body.type).toBe('body');
    const themeProviderEl = React.Children.toArray(body.props.children).find(
      (child): child is React.ReactElement<{ hasServerStylesheet?: boolean }> =>
        React.isValidElement(child) &&
        (typeof child.type === 'function' && child.type.name === 'ThemeProvider' || (child.props as { hasServerStylesheet?: boolean }).hasServerStylesheet !== undefined)
    );

    expect(themeProviderEl).toBeDefined();
    expect(themeProviderEl!.props.hasServerStylesheet).toBe(true);
  });

  describe('Self-Hosted Google Font Preload Configuration', () => {
    it('configures preload: false across all eight next/font/google families and exposes font variables on html without duplicating on body', async () => {
      const fontCalls: Record<string, Record<string, unknown>[]> = {};
      const expectedFonts: Array<[string, string]> = [
        ['Geist', '--font-geist-sans'],
        ['Geist_Mono', '--font-geist-mono'],
        ['Playfair_Display', '--font-playfair'],
        ['Cormorant_Garamond', '--font-cormorant'],
        ['Inter', '--font-inter'],
        ['Lora', '--font-lora'],
        ['Cinzel', '--font-cinzel'],
        ['Lato', '--font-lato'],
      ];

      await jest.isolateModulesAsync(async () => {
        jest.doMock('next/font/google', () => {
          const mockModule: Record<string, jest.Mock> = {};
          for (const [fontName] of expectedFonts) {
            mockModule[fontName] = jest.fn((options: Record<string, unknown>) => {
              fontCalls[fontName] = fontCalls[fontName] || [];
              fontCalls[fontName].push(options);
              const varSlug = String(options?.variable || fontName).replace(/^--/, '');
              return {
                className: `class-${varSlug}`,
                variable: `var-class-${varSlug}`,
                style: { fontFamily: fontName },
              };
            });
          }
          return mockModule;
        });

        const { cookies: isolatedCookies } = await import('next/headers');
        (isolatedCookies as unknown as jest.Mock).mockResolvedValue({
          get: () => undefined,
        });

        const { default: IsolatedRootLayout } = await import('../layout');
        const jsx = await IsolatedRootLayout({ children: <div>Child Content</div> });

        expect(jsx.type).toBe('html');
        const htmlClassTokens = String(jsx.props.className).split(/\s+/).filter(Boolean);

        const body = jsx.props.children[1];
        expect(body.type).toBe('body');
        const bodyClassTokens = String(body.props.className).split(/\s+/).filter(Boolean);

        for (const [fontName, cssVar] of expectedFonts) {
          expect(fontCalls[fontName]).toHaveLength(1);
          const callOptions = fontCalls[fontName][0];
          expect(callOptions).toMatchObject({
            variable: cssVar,
            subsets: ['latin'],
            preload: false,
          });
          expect(callOptions.adjustFontFallback).not.toBe(false);
          if (callOptions.display !== undefined) {
            expect(callOptions.display).toBe('swap');
          }

          const expectedVarClass = `var-class-${cssVar.replace(/^--/, '')}`;
          expect(htmlClassTokens).toContain(expectedVarClass);
          expect(bodyClassTokens).not.toContain(expectedVarClass);
        }

        expect(fontCalls.Lato[0]).toMatchObject({
          weight: ['400', '700'],
          preload: false,
        });

        expect(body.props.className).toBe(
          'bg-[var(--color-background)] text-[var(--color-foreground)] selection:bg-[var(--color-primary)]'
        );
      });
    });
  });

  describe('Revoked Guest Invitation SSR Guard', () => {
    const mockHeaders = headers as unknown as jest.Mock;
    const mockRedirect = redirect as unknown as jest.Mock;
    const prismaWithInvite = prisma as unknown as {
      invitationCode?: {
        findUnique?: jest.Mock;
      };
    };
    let originalInvitationCode: typeof prismaWithInvite.invitationCode;
    let mockFindUnique: jest.Mock;

    beforeEach(() => {
      originalInvitationCode = prismaWithInvite.invitationCode;
      mockFindUnique = jest.fn();
      prismaWithInvite.invitationCode = {
        findUnique: mockFindUnique,
      };
    });

    afterEach(() => {
      prismaWithInvite.invitationCode = originalInvitationCode;
    });

    it('redirects with 303 digest to /guest/login when guest_invite_session is deleted or rotated and fallback cookies are absent', async () => {
      mockFindUnique.mockResolvedValue(null);
      const revokedToken = await signGuestInviteSessionToken({
        code: 'REVOKEME1',
        guestName: 'Former Guest',
      });

      mockCookies.mockResolvedValue({
        get: (name: string) => (name === GUEST_INVITE_COOKIE ? { value: revokedToken } : undefined),
      });
      const validPhotosSig = await signGuestInternalHeaders('1', '/photos');
      mockHeaders.mockResolvedValue({
        get: (name: string) => {
          if (name === GUEST_GATED_PAGE_HEADER) return '1';
          if (name === GUEST_CALLBACK_URL_HEADER) return '/photos';
          if (name === GUEST_HEADER_SIGNATURE_HEADER) return validPhotosSig;
          return null;
        },
      });

      let caughtError: (Error & { digest?: string }) | null = null;
      try {
        await RootLayout({ children: <div>Photos Content</div> });
      } catch (err) {
        caughtError = err as Error & { digest?: string };
      }

      expect(mockRedirect).toHaveBeenCalledWith('/guest/login?callbackUrl=%2Fphotos');
      expect(caughtError?.digest).toBe('NEXT_REDIRECT;replace;/guest/login?callbackUrl=%2Fphotos;303;');
    });

    it('does not redirect when caller also holds a valid guest_auth cookie', async () => {
      mockFindUnique.mockResolvedValue(null);
      const revokedToken = await signGuestInviteSessionToken({
        code: 'REVOKEME1',
        guestName: 'Former Guest',
      });
      const validGuestToken = await signGuestToken({
        guest: true,
        exp: Date.now() + 60_000,
      });

      mockCookies.mockResolvedValue({
        get: (name: string) => {
          if (name === GUEST_INVITE_COOKIE) return { value: revokedToken };
          if (name === GUEST_COOKIE) return { value: validGuestToken };
          return undefined;
        },
      });
      mockHeaders.mockResolvedValue({
        get: (name: string) => (name === 'x-guest-gated-page' ? '1' : null),
      });

      const jsx = await RootLayout({ children: <div>Guest Content</div> });
      expect(jsx.type).toBe('html');
      expect(mockRedirect).not.toHaveBeenCalled();
    });

    it('does not redirect on excluded /guest/login route even when holding a revoked guest_invite_session', async () => {
      mockFindUnique.mockResolvedValue(null);
      const revokedToken = await signGuestInviteSessionToken({
        code: 'REVOKEME1',
        guestName: 'Former Guest',
      });

      mockCookies.mockResolvedValue({
        get: (name: string) => (name === GUEST_INVITE_COOKIE ? { value: revokedToken } : undefined),
      });
      const validExcludedSig = await signGuestInternalHeaders('0', '/guest/login');
      mockHeaders.mockResolvedValue({
        get: (name: string) => {
          if (name === GUEST_GATED_PAGE_HEADER) return '0';
          if (name === GUEST_CALLBACK_URL_HEADER) return '/guest/login';
          if (name === GUEST_HEADER_SIGNATURE_HEADER) return validExcludedSig;
          return null;
        },
      });

      const jsx = await RootLayout({ children: <div>Login Form</div> });
      expect(jsx.type).toBe('html');
      expect(mockRedirect).not.toHaveBeenCalled();
    });

    it('queries InvitationCode and redirects with 303 to /guest/login when caller forges unsigned x-guest-gated-page: 0 or x-guest-callback-url', async () => {
      mockFindUnique.mockResolvedValue(null);
      const revokedToken = await signGuestInviteSessionToken({
        code: 'REVOKEME1',
        guestName: 'Former Guest',
      });

      mockCookies.mockResolvedValue({
        get: (name: string) => (name === GUEST_INVITE_COOKIE ? { value: revokedToken } : undefined),
      });
      mockHeaders.mockResolvedValue({
        get: (name: string) => {
          if (name === GUEST_GATED_PAGE_HEADER) return '0';
          if (name === GUEST_CALLBACK_URL_HEADER) return '/guest/login';
          return null;
        },
      });

      let caughtError: (Error & { digest?: string }) | null = null;
      try {
        await RootLayout({ children: <div>Protected Content</div> });
      } catch (err) {
        caughtError = err as Error & { digest?: string };
      }

      expect(mockFindUnique).toHaveBeenCalledWith({
        where: { code: 'REVOKEME1', isSample: false },
      });
      expect(mockRedirect).toHaveBeenCalledWith('/guest/login');
      expect(caughtError?.digest).toBe('NEXT_REDIRECT;replace;/guest/login;303;');
    });
  });

  describe('Layout Config Authentication Gating', () => {
    const mockHeaders = headers as unknown as jest.Mock;
    const prismaWithInvite = prisma as unknown as {
      invitationCode?: {
        findUnique?: jest.Mock;
      };
    };
    let originalInvitationCode: typeof prismaWithInvite.invitationCode;
    let mockFindUnique: jest.Mock;

    const fullRawConfig = {
      id: 'global',
      partner1Name: 'Alice',
      partner2Name: 'Bob',
      brideName: 'Alice',
      groomName: 'Bob',
      weddingDate: new Date('2026-06-20T16:00:00.000Z'),
      baseUrl: 'https://wedding.example',
      venueName: 'Private Estate',
      venueAddress: '99 Secret Garden Way',
      venueCity: 'Napa',
      venueState: 'CA',
      venueZip: '94558',
      latitude: 38.2975,
      longitude: -122.2869,
      venueDescription: 'Enter via private west gate',
      storyText: 'Private love story details',
      travelAdvice: 'Shuttle departs from private terminal',
      heroTitle: 'Welcome to Napa',
      heroSubtitle: 'Private Estate Weekend',
      photoAlbumUrl: 'https://photos.example.invalid/album-secret',
      seoTitle: 'Alice & Bob',
      seoDescription: 'Wedding celebration',
      seoKeywords: 'wedding',
      faviconUrl: '/assets/favicon.png',
      ogImageUrl: '/images/placeholder.png',
      brandMonogram: 'A & B',
      brandLogoAlt: 'Alice & Bob Crest',
      heroImageAlt: 'Alice & Bob Portrait',
      brandWatermarkAlt: 'Alice & Bob Watermark',
      badgeGraphicAlt: 'Alice & Bob Seal',
      contactEmail: 'hosts@wedding.example',
      timezone: 'America/Los_Angeles',
      rsvpOpen: true,
      rsvpDeadlineDate: '2099-05-01',
      rsvpClosedMessage: 'RSVPs are closed.',
      colorPrimary: '#991B1B',
      colorSecondary: '#B45309',
      features: [
        {
          id: 'venue',
          type: 'venue',
          title: 'Estate Directions',
          content: 'Gate code 1234',
          visible: true,
        },
        {
          id: 'hidden-draft',
          type: 'custom',
          title: 'Hidden Section Title',
          content: 'Hidden Section Secret Copy',
          visible: false,
        },
      ],
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    };

    function extractThemeProviderConfig(jsx: Awaited<ReturnType<typeof RootLayout>>) {
      const body = jsx.props.children[1] as React.ReactElement<{ children?: React.ReactNode }>;
      const themeProviderEl = React.Children.toArray(body.props.children).find(
        (child): child is React.ReactElement<{ config: Record<string, any>; hasServerStylesheet?: boolean }> =>
          React.isValidElement(child) &&
          (child.props as { hasServerStylesheet?: boolean }).hasServerStylesheet === true
      );
      expect(themeProviderEl).toBeDefined();
      return themeProviderEl!.props.config;
    }

    function extractRootLayoutClientProps(jsx: Awaited<ReturnType<typeof RootLayout>>) {
      const themeProviderEl = React.Children.toArray(
        (jsx.props.children[1] as React.ReactElement<{ children?: React.ReactNode }>).props.children
      ).find(
        (child): child is React.ReactElement<{ children?: React.ReactNode; hasServerStylesheet?: boolean }> =>
          React.isValidElement(child) &&
          (child.props as { hasServerStylesheet?: boolean }).hasServerStylesheet === true
      );
      expect(themeProviderEl).toBeDefined();
      const toastProviderEl = themeProviderEl!.props.children as React.ReactElement<{
        children?: React.ReactNode;
      }>;
      const clientEl = toastProviderEl.props.children as React.ReactElement<{
        config: Record<string, any>;
        faqs?: unknown[];
        hasVisibleFaqs?: boolean;
      }>;
      return clientEl.props;
    }

    beforeEach(async () => {
      originalInvitationCode = prismaWithInvite.invitationCode;
      mockFindUnique = jest.fn();
      prismaWithInvite.invitationCode = {
        findUnique: mockFindUnique,
      };
      (logisticsService.getVisibleFaqs as jest.Mock).mockResolvedValue([
        {
          id: 'faq-1',
          question: 'Where is shuttle pickup?',
          answer: 'Private hotel lobby at 3:30 PM.',
          category: 'Logistics',
          displayOrder: 0,
          isVisible: true,
        },
      ]);
      (logisticsService.hasVisibleFaqs as jest.Mock).mockResolvedValue(true);
      const configMod = await import('@/lib/config');
      (configMod.getAppConfig as jest.Mock).mockResolvedValue(fullRawConfig);
      const validLoginHeaderSig = await signGuestInternalHeaders('0', '/guest/login');
      mockHeaders.mockResolvedValue({
        get: (name: string) => {
          if (name === GUEST_GATED_PAGE_HEADER) return '0';
          if (name === GUEST_CALLBACK_URL_HEADER) return '/guest/login';
          if (name === GUEST_HEADER_SIGNATURE_HEADER) return validLoginHeaderSig;
          return null;
        },
      });
    });

    afterEach(() => {
      prismaWithInvite.invitationCode = originalInvitationCode;
    });

    it('passes redacted toUnauthenticatedAppConfig to layout client components for unauthenticated requests', async () => {
      const configMod = await import('@/lib/config');
      mockCookies.mockResolvedValue({
        get: () => undefined,
      });

      const jsx = await RootLayout({ children: <div>Login</div> });
      const passedConfig = extractThemeProviderConfig(jsx);

      expect(configMod.toUnauthenticatedAppConfig).toHaveBeenCalledWith(fullRawConfig);
      expect(passedConfig.photoAlbumUrl).toBe('');
      expect(passedConfig.venueName).toBe('');
      expect(passedConfig.venueAddress).toBe('');
      expect(passedConfig.travelAdvice).toBe('');
      expect(passedConfig.storyText).toBe('');
      expect(passedConfig.heroTitle).toBe('');
      expect(passedConfig.heroSubtitle).toBe('');
      expect(passedConfig.features).toEqual([]);
      expect(passedConfig.partner1Name).toBe('');
      expect(passedConfig.partner2Name).toBe('');
      expect(passedConfig.brideName).toBe('');
      expect(passedConfig.groomName).toBe('');
      expect(passedConfig.weddingDate).toBe('');
      expect(passedConfig.seoTitle).toBe('');
      expect(passedConfig.seoDescription).toBe('');
      expect(passedConfig.seoKeywords).toBe('');
      expect(passedConfig.contactEmail).toBe('');
      expect(passedConfig.brandMonogram).toBe('');
      expect(passedConfig.brandLogoAlt).toBe('');
      expect(passedConfig.heroImageAlt).toBe('');
      expect(passedConfig.brandWatermarkAlt).toBe('');
      expect(passedConfig.badgeGraphicAlt).toBe('');
      expect(passedConfig.rsvpDeadlineDate).toBe('');
      expect(passedConfig.rsvpClosedMessage).toBe('');
      expect(passedConfig.colorPrimary).toBe('#991B1B');
      expect(passedConfig.colorSecondary).toBe('#B45309');

      const serialized = JSON.stringify(passedConfig);
      expect(serialized).not.toContain('hosts@wedding.example');
      expect(serialized).not.toContain('A & B');
      expect(serialized).not.toContain('Alice');
      expect(serialized).not.toContain('Bob');
      expect(serialized).not.toContain('2099-05-01');
      expect(serialized).not.toContain('RSVPs are closed.');

      expect(logisticsService.getVisibleFaqs).not.toHaveBeenCalled();
      expect(logisticsService.hasVisibleFaqs).not.toHaveBeenCalled();
      const clientProps = extractRootLayoutClientProps(jsx);
      expect(clientProps.faqs).toBeUndefined();
      expect(clientProps.hasVisibleFaqs).toBeUndefined();
    });

    it('withholds gated config on /guest/login when caller holds a revoked or sample guest_invite_session cookie', async () => {
      const revokedToken = await signGuestInviteSessionToken({
        code: 'REVOKED99',
        guestName: 'Revoked Guest',
      });
      mockFindUnique.mockResolvedValueOnce(null);
      mockCookies.mockResolvedValue({
        get: (name: string) => (name === GUEST_INVITE_COOKIE ? { value: revokedToken } : undefined),
      });

      const revokedJsx = await RootLayout({ children: <div>Login</div> });
      const revokedConfig = extractThemeProviderConfig(revokedJsx);
      expect(revokedConfig.photoAlbumUrl).toBe('');
      expect(revokedConfig.venueAddress).toBe('');
      expect(revokedConfig.features).toEqual([]);

      const sampleToken = await signGuestInviteSessionToken({
        code: 'SAMPLE99',
        guestName: 'Sample Guest',
      });
      mockFindUnique.mockResolvedValueOnce({
        id: 'sample-id',
        code: 'SAMPLE99',
        isSample: true,
      });
      mockCookies.mockResolvedValue({
        get: (name: string) => (name === GUEST_INVITE_COOKIE ? { value: sampleToken } : undefined),
      });

      const sampleJsx = await RootLayout({ children: <div>Login</div> });
      const sampleConfig = extractThemeProviderConfig(sampleJsx);
      expect(sampleConfig.photoAlbumUrl).toBe('');
      expect(sampleConfig.venueAddress).toBe('');
      expect(sampleConfig.features).toEqual([]);
      expect(logisticsService.getVisibleFaqs).not.toHaveBeenCalled();
      expect(logisticsService.hasVisibleFaqs).not.toHaveBeenCalled();
      expect(extractRootLayoutClientProps(sampleJsx).faqs).toBeUndefined();
    });

    it('passes toPublicAppConfig (with hidden sections still redacted) when authenticated via active guest_invite_session, guest_auth, or admin_auth', async () => {
      // 1. Active non-sample guest_invite_session
      const activeInviteToken = await signGuestInviteSessionToken({
        code: 'ACTIVE2026',
        guestName: 'Invited Guest',
      });
      mockFindUnique.mockResolvedValueOnce({
        id: 'inv-active',
        code: 'ACTIVE2026',
        isSample: false,
      });
      mockCookies.mockResolvedValue({
        get: (name: string) => (name === GUEST_INVITE_COOKIE ? { value: activeInviteToken } : undefined),
      });

      const inviteJsx = await RootLayout({ children: <div>Home</div> });
      const inviteConfig = extractThemeProviderConfig(inviteJsx);
      expect(inviteConfig.photoAlbumUrl).toBe('https://photos.example.invalid/album-secret');
      expect(inviteConfig.venueAddress).toBe('99 Secret Garden Way');
      expect(inviteConfig.travelAdvice).toBe('Shuttle departs from private terminal');
      expect(inviteConfig.features).toEqual([
        {
          id: 'venue',
          type: 'venue',
          title: 'Estate Directions',
          content: 'Gate code 1234',
          visible: true,
        },
        {
          id: 'hidden-draft',
          type: 'custom',
          title: '',
          content: '',
          visible: false,
        },
      ]);

      // 2. Valid guest_auth token
      const guestToken = await signGuestToken({
        guest: true,
        exp: Date.now() + 60_000,
      });
      mockCookies.mockResolvedValue({
        get: (name: string) => (name === GUEST_COOKIE ? { value: guestToken } : undefined),
      });

      const guestJsx = await RootLayout({ children: <div>Home</div> });
      const guestConfig = extractThemeProviderConfig(guestJsx);
      expect(guestConfig.venueAddress).toBe('99 Secret Garden Way');
      expect(guestConfig.features[1]).toEqual({
        id: 'hidden-draft',
        type: 'custom',
        title: '',
        content: '',
        visible: false,
      });

      // 3. Valid admin_auth token
      const adminToken = await signAdminToken({
        isAdmin: true,
        iat: Date.now(),
        exp: Date.now() + 60_000,
      });
      mockCookies.mockResolvedValue({
        get: (name: string) => (name === ADMIN_COOKIE ? { value: adminToken } : undefined),
      });

      const adminJsx = await RootLayout({ children: <div>Dashboard</div> });
      const adminConfig = extractThemeProviderConfig(adminJsx);
      expect(adminConfig.venueAddress).toBe('99 Secret Garden Way');
      expect(adminConfig.photoAlbumUrl).toBe('https://photos.example.invalid/album-secret');
      expect(logisticsService.getVisibleFaqs).not.toHaveBeenCalled();
      expect(logisticsService.hasVisibleFaqs).not.toHaveBeenCalled();
      expect(extractRootLayoutClientProps(adminJsx).faqs).toBeUndefined();
      expect(extractRootLayoutClientProps(adminJsx).hasVisibleFaqs).toBeUndefined();
    });

    it('runs lightweight hasVisibleFaqs only for non-admin authenticated requests on non-standalone routes with a visible faq section', async () => {
      const configMod = await import('@/lib/config');
      const configWithVisibleFaq = {
        ...fullRawConfig,
        features: [
          ...fullRawConfig.features,
          {
            id: 'faq',
            type: 'faq',
            title: 'FAQ',
            content: '',
            visible: true,
          },
        ],
      };
      (configMod.getAppConfig as jest.Mock).mockResolvedValue(configWithVisibleFaq);

      const guestToken = await signGuestToken({
        guest: true,
        exp: Date.now() + 60_000,
      });
      mockCookies.mockResolvedValue({
        get: (name: string) => (name === GUEST_COOKIE ? { value: guestToken } : undefined),
      });

      const setHeaderRoute = async (pathname: string) => {
        const sig = await signGuestInternalHeaders('1', pathname);
        mockHeaders.mockResolvedValue({
          get: (name: string) => {
            if (name === GUEST_GATED_PAGE_HEADER) return '1';
            if (name === GUEST_CALLBACK_URL_HEADER) return pathname;
            if (name === GUEST_HEADER_SIGNATURE_HEADER) return sig;
            return null;
          },
        });
      };

      // Non-standalone guest route with visible faq feature -> calls hasVisibleFaqs once
      await setHeaderRoute('/registry');
      const registryJsx = await RootLayout({ children: <div>Registry</div> });
      expect(logisticsService.getVisibleFaqs).not.toHaveBeenCalled();
      expect(logisticsService.hasVisibleFaqs).toHaveBeenCalledTimes(1);
      expect(extractRootLayoutClientProps(registryJsx).faqs).toBeUndefined();
      expect(extractRootLayoutClientProps(registryJsx).hasVisibleFaqs).toBe(true);

      // Standalone routes skip hasVisibleFaqs completely
      (logisticsService.hasVisibleFaqs as jest.Mock).mockClear();
      for (const standaloneRoute of ['/heart', '/admin/setup', '/photos/slideshow']) {
        await setHeaderRoute(standaloneRoute);
        const standaloneJsx = await RootLayout({ children: <div>Standalone</div> });
        expect(extractRootLayoutClientProps(standaloneJsx).hasVisibleFaqs).toBeUndefined();
      }
      expect(logisticsService.hasVisibleFaqs).not.toHaveBeenCalled();

      // Admin session skips hasVisibleFaqs completely even on non-standalone routes
      const adminToken = await signAdminToken({
        isAdmin: true,
        iat: Date.now(),
        exp: Date.now() + 60_000,
      });
      mockCookies.mockResolvedValue({
        get: (name: string) => (name === ADMIN_COOKIE ? { value: adminToken } : undefined),
      });
      await setHeaderRoute('/admin/dashboard');
      const adminJsx = await RootLayout({ children: <div>Admin</div> });
      expect(logisticsService.hasVisibleFaqs).not.toHaveBeenCalled();
      expect(extractRootLayoutClientProps(adminJsx).hasVisibleFaqs).toBeUndefined();
    });

    it('memoizes verifyGuestInternalHeaders per header store and runs verifyGuestInternalHeaders, isAdminRequest, and isGuestRequest at most once during RootLayout SSR', async () => {
      const actualAuth = jest.requireActual('@/core/auth/auth.server');
      const actualGuest = jest.requireActual('@/core/auth/guest.server');
      const actualHeaderSig = jest.requireActual('@/core/auth/guestHeaderSignature');

      const isAdminSpy = jest.fn((...args: Parameters<typeof actualAuth.isAdminRequest>) =>
        actualAuth.isAdminRequest(...args)
      );
      const isGuestSpy = jest.fn((...args: Parameters<typeof actualGuest.isGuestRequest>) =>
        actualGuest.isGuestRequest(...args)
      );
      const verifyHeadersSpy = jest.fn(
        (...args: Parameters<typeof actualHeaderSig.verifyGuestInternalHeaders>) =>
          actualHeaderSig.verifyGuestInternalHeaders(...args)
      );

      await jest.isolateModulesAsync(async () => {
        jest.doMock('@/core/auth/auth.server', () => ({
          ...actualAuth,
          isAdminRequest: isAdminSpy,
        }));
        jest.doMock('@/core/auth/guest.server', () => ({
          ...actualGuest,
          isGuestRequest: isGuestSpy,
        }));
        jest.doMock('@/core/auth/guestHeaderSignature', () => ({
          ...actualHeaderSig,
          verifyGuestInternalHeaders: verifyHeadersSpy,
        }));

        const { cookies: isolatedCookies, headers: isolatedHeaders } = await import('next/headers');
        const { prisma: isolatedPrisma } = await import('@/lib/prisma');
        (
          isolatedPrisma as unknown as {
            invitationCode?: { findUnique?: jest.Mock };
          }
        ).invitationCode = {
          findUnique: jest.fn().mockResolvedValue({
            id: 'inv-dedup',
            code: 'DEDUP2026',
            guestName: 'Deduplicated Guest',
            isSample: false,
          }),
        };

        const activeInviteToken = await signGuestInviteSessionToken({
          code: 'DEDUP2026',
          guestName: 'Deduplicated Guest',
        });
        (isolatedCookies as unknown as jest.Mock).mockResolvedValue({
          get: (name: string) =>
            name === GUEST_INVITE_COOKIE ? { value: activeInviteToken } : undefined,
        });

        const validSig = await signGuestInternalHeaders('1', '/photos');
        const sharedHeaderStore = {
          get: (name: string) => {
            if (name === GUEST_GATED_PAGE_HEADER) return '1';
            if (name === GUEST_CALLBACK_URL_HEADER) return '/photos';
            if (name === GUEST_HEADER_SIGNATURE_HEADER) return validSig;
            return null;
          },
        };
        (isolatedHeaders as unknown as jest.Mock).mockResolvedValue(sharedHeaderStore);

        const { default: IsolatedRootLayout } = await import('../layout');
        const jsx = await IsolatedRootLayout({ children: <div>Photos</div> });
        expect(jsx.type).toBe('html');
        expect(verifyHeadersSpy).toHaveBeenCalledTimes(1);
        expect(isAdminSpy).toHaveBeenCalledTimes(1);
        expect(isGuestSpy).toHaveBeenCalledTimes(1);

        // Subsequent verifyGuestInternalHeaders call on the same header store hits WeakMap cache (0 new subtle.sign calls)
        const subtleSignSpy = jest.spyOn(globalThis.crypto.subtle, 'sign');
        try {
          const cachedResult = await actualHeaderSig.verifyGuestInternalHeaders(sharedHeaderStore);
          expect(cachedResult).toEqual({
            valid: true,
            gatedPage: '1',
            callbackUrl: '/photos',
          });
          expect(subtleSignSpy).not.toHaveBeenCalled();
        } finally {
          subtleSignSpy.mockRestore();
        }
      });
    });
  });

  describe('initialGuestSessionStatus SSR resolution', () => {
    const extractRootLayoutClientProps = (jsx: React.ReactElement<any>) => {
      const body = jsx.props.children[1];
      const themeProvider = React.Children.toArray(body.props.children).find(
        (child): child is React.ReactElement<any> =>
          React.isValidElement(child) &&
          (child.props as { hasServerStylesheet?: boolean }).hasServerStylesheet === true
      );
      const toastProvider = themeProvider?.props.children as React.ReactElement<any>;
      const clientEl = toastProvider?.props.children as React.ReactElement<any>;
      return clientEl?.props as { initialGuestSessionStatus?: string; isStaticExport?: boolean };
    };

    const mockHeaders = headers as unknown as jest.Mock;

    beforeEach(() => {
      mockHeaders.mockResolvedValue({ get: () => null });
    });

    it('passes initialGuestSessionStatus="invitation" when an active invitation cookie is present (taking precedence over passcode)', async () => {
      const originalInviteDelegate = (prisma as unknown as Record<string, unknown>).invitationCode;
      (prisma as unknown as Record<string, unknown>).invitationCode = {
        findUnique: jest.fn().mockResolvedValue({
          id: 'inv-ssr-status',
          code: 'SSR2026',
          guestName: 'Invited Guest',
          isSample: false,
        }),
      };

      try {
        const [inviteToken, passcodeToken] = await Promise.all([
          signGuestInviteSessionToken({ code: 'SSR2026', guestName: 'Invited Guest' }),
          signGuestToken({ guest: true, exp: Date.now() + 60_000 }),
        ]);
        mockCookies.mockResolvedValue({
          get: (name: string) => {
            if (name === GUEST_INVITE_COOKIE) return { value: inviteToken };
            if (name === GUEST_COOKIE) return { value: passcodeToken };
            return undefined;
          },
        });

        const jsx = await RootLayout({ children: <div>Home</div> });
        const clientProps = extractRootLayoutClientProps(jsx);
        expect(clientProps.initialGuestSessionStatus).toBe('invitation');
      } finally {
        (prisma as unknown as Record<string, unknown>).invitationCode = originalInviteDelegate;
      }
    });

    it('passes initialGuestSessionStatus="passcode" when only a valid guest passcode cookie is present', async () => {
      const passcodeToken = await signGuestToken({ guest: true, exp: Date.now() + 60_000 });
      mockCookies.mockResolvedValue({
        get: (name: string) => (name === GUEST_COOKIE ? { value: passcodeToken } : undefined),
      });

      const jsx = await RootLayout({ children: <div>Home</div> });
      const clientProps = extractRootLayoutClientProps(jsx);
      expect(clientProps.initialGuestSessionStatus).toBe('passcode');
    });

    it('passes initialGuestSessionStatus="photo_qr" when an active photo QR cookie is present on a photo route', async () => {
      const configMod = await import('@/lib/config');
      (configMod.getAppConfig as jest.Mock).mockResolvedValueOnce({
        partner1Name: 'Alice',
        partner2Name: 'Bob',
        guestPhotoQrTokenVersion: 1,
      });
      (configMod.getAuthoritativeAppConfig as jest.Mock).mockResolvedValueOnce({
        partner1Name: 'Alice',
        partner2Name: 'Bob',
        guestPhotoQrTokenVersion: 1,
      });
      (configMod.getAuthoritativeAppConfig as jest.Mock).mockResolvedValueOnce({
        partner1Name: 'Alice',
        partner2Name: 'Bob',
        guestPhotoQrTokenVersion: 1,
      });

      const photoToken = await signPhotoUploadSessionToken({ v: 1 });
      mockCookies.mockResolvedValue({
        get: (name: string) => (name === GUEST_PHOTO_COOKIE ? { value: photoToken } : undefined),
      });
      const validSig = await signGuestInternalHeaders('1', '/photos');
      mockHeaders.mockResolvedValue({
        get: (name: string) => {
          if (name === GUEST_GATED_PAGE_HEADER) return '1';
          if (name === GUEST_CALLBACK_URL_HEADER) return '/photos';
          if (name === GUEST_HEADER_SIGNATURE_HEADER) return validSig;
          return null;
        },
      });

      const jsx = await RootLayout({ children: <div>Photos</div> });
      const clientProps = extractRootLayoutClientProps(jsx);
      expect(clientProps.initialGuestSessionStatus).toBe('photo_qr');
    });

    it('passes initialGuestSessionStatus="none" when unauthenticated or when admin session is active', async () => {
      mockCookies.mockResolvedValue({ get: () => undefined });
      const unauthJsx = await RootLayout({ children: <div>Login</div> });
      expect(extractRootLayoutClientProps(unauthJsx).initialGuestSessionStatus).toBe('none');

      const adminToken = await signAdminToken({
        isAdmin: true,
        iat: Date.now(),
        exp: Date.now() + 60_000,
      });
      mockCookies.mockResolvedValue({
        get: (name: string) => (name === ADMIN_COOKIE ? { value: adminToken } : undefined),
      });
      const adminJsx = await RootLayout({ children: <div>Admin</div> });
      expect(extractRootLayoutClientProps(adminJsx).initialGuestSessionStatus).toBe('none');
    });

    it('omits initialGuestSessionStatus when STATIC_EXPORT=true', async () => {
      const prevStaticExport = process.env.STATIC_EXPORT;
      process.env.STATIC_EXPORT = 'true';
      try {
        const jsx = await RootLayout({ children: <div>Demo</div> });
        const clientProps = extractRootLayoutClientProps(jsx);
        expect(clientProps.isStaticExport).toBe(true);
        expect(clientProps.initialGuestSessionStatus).toBeUndefined();
      } finally {
        if (prevStaticExport === undefined) {
          delete process.env.STATIC_EXPORT;
        } else {
          process.env.STATIC_EXPORT = prevStaticExport;
        }
      }
    });
  });

  describe('Stage 1 Concurrent Fetch and Redirect Propagation', () => {
    it('starts getAppConfig and resolveEnforcedGuestPageSession concurrently in the same tick when not in static export', async () => {
      let resolveConfig!: (value: Record<string, unknown>) => void;
      let resolveSession!: (value: Record<string, unknown>) => void;
      const stage1Started: string[] = [];

      await jest.isolateModulesAsync(async () => {
        const configMod = await import('@/lib/config');
        (configMod.getAppConfig as jest.Mock).mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              stage1Started.push('getAppConfig');
              resolveConfig = resolve;
            })
        );

        const actualGuestInviteSession = jest.requireActual('@/core/auth/guestInviteSession');
        jest.doMock('@/core/auth/guestInviteSession', () => ({
          ...actualGuestInviteSession,
          resolveEnforcedGuestPageSession: jest.fn(
            () =>
              new Promise((resolve) => {
                stage1Started.push('resolveEnforcedGuestPageSession');
                resolveSession = resolve;
              })
          ),
        }));

        const { cookies: isolatedCookies, headers: isolatedHeaders } = await import('next/headers');
        (isolatedCookies as unknown as jest.Mock).mockResolvedValue({ get: () => undefined });
        (isolatedHeaders as unknown as jest.Mock).mockResolvedValue({ get: () => null });

        const { default: IsolatedRootLayout } = await import('../layout');
        const renderPromise = IsolatedRootLayout({ children: <div>Child</div> });

        expect(stage1Started).toEqual(['getAppConfig', 'resolveEnforcedGuestPageSession']);

        resolveConfig({ partner1Name: 'Alice', partner2Name: 'Bob' });
        resolveSession({
          isAdmin: false,
          isGuest: false,
          inviteSession: null,
          verifiedHeaders: { valid: false, gatedPage: null, callbackUrl: null },
        });

        const jsx = await renderPromise;
        expect(jsx.type).toBe('html');
      });
    });

    it('propagates HTTP 303 NEXT_REDIRECT from resolveEnforcedGuestPageSession without running hasVisibleFaqs', async () => {
      const redirectError = Object.assign(new Error('NEXT_REDIRECT'), {
        digest: 'NEXT_REDIRECT;replace;/guest/login?callbackUrl=%2Fphotos;303;',
      });

      await jest.isolateModulesAsync(async () => {
        const configMod = await import('@/lib/config');
        (configMod.getAppConfig as jest.Mock).mockResolvedValueOnce({
          partner1Name: 'Alice',
          partner2Name: 'Bob',
          features: [{ id: 'faq', type: 'faq', visible: true }],
        });

        const actualGuestInviteSession = jest.requireActual('@/core/auth/guestInviteSession');
        jest.doMock('@/core/auth/guestInviteSession', () => ({
          ...actualGuestInviteSession,
          resolveEnforcedGuestPageSession: jest.fn().mockRejectedValue(redirectError),
        }));

        const { logisticsService: isolatedLogistics } = await import('@/features/logistics');
        const { default: IsolatedRootLayout } = await import('../layout');

        await expect(
          IsolatedRootLayout({ children: <div>Protected</div> })
        ).rejects.toBe(redirectError);
        expect(isolatedLogistics.hasVisibleFaqs).not.toHaveBeenCalled();
      });
    });

    it('skips resolveEnforcedGuestPageSession when STATIC_EXPORT=true', async () => {
      const prevStaticExport = process.env.STATIC_EXPORT;
      process.env.STATIC_EXPORT = 'true';

      try {
        await jest.isolateModulesAsync(async () => {
          const mockResolveSession = jest.fn();
          const actualGuestInviteSession = jest.requireActual('@/core/auth/guestInviteSession');
          jest.doMock('@/core/auth/guestInviteSession', () => ({
            ...actualGuestInviteSession,
            resolveEnforcedGuestPageSession: mockResolveSession,
          }));

          const { default: IsolatedRootLayout } = await import('../layout');
          const jsx = await IsolatedRootLayout({ children: <div>Static</div> });

          expect(jsx.type).toBe('html');
          expect(mockResolveSession).not.toHaveBeenCalled();
        });
      } finally {
        if (prevStaticExport === undefined) {
          delete process.env.STATIC_EXPORT;
        } else {
          process.env.STATIC_EXPORT = prevStaticExport;
        }
      }
    });
  });
});
