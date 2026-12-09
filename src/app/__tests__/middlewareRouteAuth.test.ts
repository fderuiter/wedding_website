/** @jest-environment node */

import { NextRequest, NextResponse } from 'next/server';
import { middleware, config as middlewareConfig } from '@/middleware';
import { signAdminToken, ADMIN_COOKIE } from '@/core/auth/auth.server';
import { signGuestToken, GUEST_COOKIE } from '@/core/auth/guest.server';
import {
  signGuestInviteSessionToken,
  GUEST_INVITE_COOKIE,
} from '@/core/auth/guestInviteToken';

describe('Middleware Route Classification and Authorization Bypass', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = {
      ...originalEnv,
      ALLOWED_HOSTS: 'localhost,127.0.0.1,*.localhost',
      CRON_SECRET: 'test-cron-secret-123',
    };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('Stripe webhook and standalone uploads exclusions', () => {
    it('allows unauthenticated POST /api/registry/webhook/stripe without session cookies', async () => {
      const req = new NextRequest('http://localhost:3000/api/registry/webhook/stripe', {
        method: 'POST',
        headers: {
          host: 'localhost:3000',
          'stripe-signature': 't=1700000000,v1=deadbeef',
        },
      });

      const res = await middleware(req);
      expect(res.status).toBe(200);
      expect(res.headers.get('location')).toBeNull();
    });

    it('gates unauthenticated GET and HEAD on /uploads/photos/* and /api/uploads/photos/* with HTTP 401 while delegating non-photo /uploads/* to the route handler', async () => {
      expect(middlewareConfig.matcher).toContain('/uploads/:path*');

      for (const photoUploadPath of [
        '/uploads/photos/guest-1.jpg',
        '/uploads/photos/nested/guest-2.webp',
        '/api/uploads/photos/guest-1.jpg',
      ]) {
        const getRes = await middleware(
          new NextRequest(`http://localhost:3000${photoUploadPath}`, {
            method: 'GET',
            headers: { host: 'localhost:3000' },
          })
        );
        expect(getRes.status).toBe(401);
        expect(getRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
        expect(getRes.headers.get('Vary')).toBe('Cookie');
        expect(await getRes.json()).toEqual({ error: 'Unauthorized' });

        const headRes = await middleware(
          new NextRequest(`http://localhost:3000${photoUploadPath}`, {
            method: 'HEAD',
            headers: { host: 'localhost:3000' },
          })
        );
        expect(headRes.status).toBe(401);
        expect(headRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
        expect(headRes.headers.get('Vary')).toBe('Cookie');
        expect((await headRes.arrayBuffer()).byteLength).toBe(0);
      }

      const guestToken = await signGuestToken({ guest: true, exp: Date.now() + 1000 * 60 * 60 });
      const authedPhotoRes = await middleware(
        new NextRequest('http://localhost:3000/uploads/photos/guest-1.jpg', {
          headers: {
            host: 'localhost:3000',
            cookie: `${GUEST_COOKIE}=${guestToken}`,
          },
        })
      );
      expect(authedPhotoRes.status).toBe(200);

      for (const nonPhotoUploadPath of [
        '/uploads/og-banner.png',
        '/uploads/nested/hero.webp',
        '/uploads/favicon.ico',
        '/api/uploads/og-banner.png',
      ]) {
        const req = new NextRequest(`http://localhost:3000${nonPhotoUploadPath}`, {
          headers: { host: 'localhost:3000' },
        });
        const res = await middleware(req);
        expect(res.status).toBe(200);
        expect(res.headers.get('location')).toBeNull();
      }
    });
  });

  describe('First-run setup route classification (/api/admin/setup)', () => {
    it('allows unauthenticated GET /api/admin/setup to pass middleware without cookies', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/setup', {
        headers: { host: 'localhost:3000' },
      });

      const res = await middleware(req);
      // Status 200 from NextResponse.next()
      expect(res.status).toBe(200);
      expect(res.headers.get('location')).toBeNull();
    });

    it('allows unauthenticated POST /api/admin/setup to pass middleware without cookies', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/setup', {
        method: 'POST',
        headers: { host: 'localhost:3000' },
      });

      const res = await middleware(req);
      expect(res.status).toBe(200);
      expect(res.headers.get('location')).toBeNull();
    });

    it('allows trailing slash /api/admin/setup/ without cookies', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/setup/', {
        headers: { host: 'localhost:3000' },
      });

      const res = await middleware(req);
      expect(res.status).toBe(200);
    });
  });

  describe('Cron routes bearer authorization bypass (/api/cron/*)', () => {
    it('allows GET /api/cron/broadcasts with valid Bearer token', async () => {
      const req = new NextRequest('http://localhost:3000/api/cron/broadcasts', {
        headers: {
          host: 'localhost:3000',
          authorization: 'Bearer test-cron-secret-123',
        },
      });

      const res = await middleware(req);
      expect(res.status).toBe(200);
      expect(res.headers.get('location')).toBeNull();
    });

    it('allows POST /api/cron/broadcasts with valid Bearer token', async () => {
      const req = new NextRequest('http://localhost:3000/api/cron/broadcasts', {
        method: 'POST',
        headers: {
          host: 'localhost:3000',
          authorization: 'Bearer test-cron-secret-123',
        },
      });

      const res = await middleware(req);
      expect(res.status).toBe(200);
    });

    it('allows trailing slash /api/cron/broadcasts/ with valid Bearer token', async () => {
      const req = new NextRequest('http://localhost:3000/api/cron/broadcasts/', {
        headers: {
          host: 'localhost:3000',
          authorization: 'Bearer test-cron-secret-123',
        },
      });

      const res = await middleware(req);
      expect(res.status).toBe(200);
    });

    it('blocks GET /api/cron/broadcasts without Authorization header with HTTP 401', async () => {
      const req = new NextRequest('http://localhost:3000/api/cron/broadcasts', {
        headers: { host: 'localhost:3000' },
      });

      const res = await middleware(req);
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.error).toBe('Unauthorized');
    });

    it('blocks GET /api/cron/broadcasts with invalid Bearer token with HTTP 401', async () => {
      const req = new NextRequest('http://localhost:3000/api/cron/broadcasts', {
        headers: {
          host: 'localhost:3000',
          authorization: 'Bearer wrong-secret-token',
        },
      });

      const res = await middleware(req);
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.error).toBe('Unauthorized');
    });

    it('blocks GET /api/cron/broadcasts with empty or malformed authorization header', async () => {
      const emptyBearerReq = new NextRequest('http://localhost:3000/api/cron/broadcasts', {
        headers: {
          host: 'localhost:3000',
          authorization: 'Bearer ',
        },
      });
      const emptyRes = await middleware(emptyBearerReq);
      expect(emptyRes.status).toBe(401);

      const basicAuthReq = new NextRequest('http://localhost:3000/api/cron/broadcasts', {
        headers: {
          host: 'localhost:3000',
          authorization: 'Basic dXNlcjpwYXNz',
        },
      });
      const basicRes = await middleware(basicAuthReq);
      expect(basicRes.status).toBe(401);
    });
  });

  describe('Perimeter security and isolation', () => {
    it('blocks access to protected administrative routes even when valid cron bearer token is presented', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/seating', {
        headers: {
          host: 'localhost:3000',
          authorization: 'Bearer test-cron-secret-123',
        },
      });

      const res = await middleware(req);
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.error).toBe('Unauthorized');
    });

    it('blocks access to protected administrative routes without session cookies', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/settings', {
        headers: { host: 'localhost:3000' },
      });

      const res = await middleware(req);
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.error).toBe('Unauthorized');
    });

    it('allows access to protected administrative routes when valid admin cookie is provided', async () => {
      const token = await signAdminToken({ isAdmin: true, iat: Date.now() });
      const req = new NextRequest('http://localhost:3000/api/admin/settings', {
        headers: {
          host: 'localhost:3000',
          cookie: `${ADMIN_COOKIE}=${token}`,
        },
      });

      const res = await middleware(req);
      expect(res.status).toBe(200);
    });

    it('blocks unauthenticated API requests to non-excluded endpoints with 401', async () => {
      const req = new NextRequest('http://localhost:3000/api/weather', {
        headers: { host: 'localhost:3000' },
      });

      const res = await middleware(req);
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.error).toBe('Unauthorized');
    });

    it('blocks guest-authenticated GET requests to /api/media and /api/media/ with 401 while allowing /api/photos', async () => {
      const guestToken = await signGuestToken({ guest: true, exp: Date.now() + 1000 * 60 * 60 });
      const guestHeaders = {
        host: 'localhost:3000',
        cookie: `${GUEST_COOKIE}=${guestToken}`,
      };

      const mediaRes = await middleware(new NextRequest('http://localhost:3000/api/media?page=1&limit=100', { headers: guestHeaders }));
      expect(mediaRes.status).toBe(401);

      const trailingSlashRes = await middleware(new NextRequest('http://localhost:3000/api/media/', { headers: guestHeaders }));
      expect(trailingSlashRes.status).toBe(401);

      const childRes = await middleware(new NextRequest('http://localhost:3000/api/media/123', { headers: guestHeaders }));
      expect(childRes.status).toBe(401);

      const photosRes = await middleware(new NextRequest('http://localhost:3000/api/photos', { headers: guestHeaders }));
      expect(photosRes.status).toBe(200);
    });

    it('enforces auth checks on /api/* paths ending with image suffixes while still excluding public static images', async () => {
      const adminPngReq = new NextRequest('http://localhost:3000/api/admin/evict/key-0.png', {
        headers: { host: 'localhost:3000' },
      });
      const adminPngRes = await middleware(adminPngReq);
      expect(adminPngRes.status).toBe(401);

      const apiPhotoSvgReq = new NextRequest('http://localhost:3000/api/photos/banner.svg', {
        headers: { host: 'localhost:3000' },
      });
      const apiPhotoSvgRes = await middleware(apiPhotoSvgReq);
      expect(apiPhotoSvgRes.status).toBe(401);

      const publicImgReq = new NextRequest('http://localhost:3000/images/sunset-embrace.jpg', {
        headers: { host: 'localhost:3000' },
      });
      const publicImgRes = await middleware(publicImgReq);
      expect(publicImgRes.status).toBe(200);
      expect(publicImgRes.headers.get('location')).toBeNull();
    });

    it('allows unauthenticated POST /api/registry/webhook/stripe without cookies while blocking non-POST methods', async () => {
      const postWebhookReq = new NextRequest('http://localhost:3000/api/registry/webhook/stripe', {
        method: 'POST',
        headers: {
          host: 'localhost:3000',
          'stripe-signature': 't=12345,v1=test_sig',
        },
      });
      const postWebhookRes = await middleware(postWebhookReq);
      expect(postWebhookRes.status).toBe(200);
      expect(postWebhookRes.headers.get('location')).toBeNull();

      const trailingSlashPostReq = new NextRequest('http://localhost:3000/api/registry/webhook/stripe/', {
        method: 'POST',
        headers: {
          host: 'localhost:3000',
          'stripe-signature': 't=12345,v1=test_sig',
        },
      });
      const trailingSlashPostRes = await middleware(trailingSlashPostReq);
      expect(trailingSlashPostRes.status).toBe(200);

      const getWebhookReq = new NextRequest('http://localhost:3000/api/registry/webhook/stripe', {
        method: 'GET',
        headers: { host: 'localhost:3000' },
      });
      const getWebhookRes = await middleware(getWebhookReq);
      expect(getWebhookRes.status).toBe(401);
    });
  });

  describe('Public Open Graph and Admin Auth Lifecycle Exclusions (/api/og, /api/admin/me, /api/admin/logout)', () => {
    it('allows unauthenticated GET /api/og, GET /api/admin/me, and POST /api/admin/logout through middleware while blocking non-exempt methods', async () => {
      for (const [method, url] of [
        ['GET', 'http://localhost:3000/api/og'],
        ['GET', 'http://localhost:3000/api/og/'],
        ['GET', 'http://localhost:3000/api/admin/me'],
        ['GET', 'http://localhost:3000/api/admin/me/'],
        ['POST', 'http://localhost:3000/api/admin/logout'],
        ['POST', 'http://localhost:3000/api/admin/logout/'],
      ] as const) {
        const req = new NextRequest(url, {
          method,
          headers: { host: 'localhost:3000' },
        });
        const res = await middleware(req);
        expect(res.status).toBe(200);
        expect(res.headers.get('location')).toBeNull();
      }

      for (const [method, url] of [
        ['POST', 'http://localhost:3000/api/og'],
        ['POST', 'http://localhost:3000/api/admin/me'],
        ['GET', 'http://localhost:3000/api/admin/logout'],
      ] as const) {
        const req = new NextRequest(url, {
          method,
          headers: { host: 'localhost:3000' },
        });
        const res = await middleware(req);
        expect(res.status).toBe(401);
      }
    });

    it('serves image/png from GET /api/og, { isAdmin: false } from GET /api/admin/me, and clears admin_auth on POST /api/admin/logout without cookies', async () => {
      const { GET: getOg } = await import('@/app/api/og/route');
      const { GET: getAdminMe } = await import('@/app/api/admin/me/route');
      const { POST: postAdminLogout } = await import('@/app/api/admin/logout/route');

      const ogRes = await getOg(
        new Request('http://localhost:3000/api/og?p1=Alex&p2=Taylor')
      );
      expect(ogRes.status).toBe(200);
      expect(ogRes.headers.get('content-type')).toContain('image/png');

      const meRes = await getAdminMe(
        new NextRequest('http://localhost:3000/api/admin/me', {
          headers: { host: 'localhost:3000' },
        })
      );
      expect(meRes.status).toBe(200);
      await expect(meRes.json()).resolves.toEqual({
        success: true,
        isAdmin: false,
      });

      const logoutRes = await postAdminLogout(
        new NextRequest('http://localhost:3000/api/admin/logout', {
          method: 'POST',
          headers: { host: 'localhost:3000' },
        })
      );
      expect(logoutRes.status).toBe(200);
      await expect(logoutRes.json()).resolves.toEqual({ success: true });
      const setCookie = logoutRes.headers.get('set-cookie') ?? '';
      expect(setCookie).toContain(`${ADMIN_COOKIE}=`);
      expect(setCookie).toMatch(/Max-Age=0/i);
    });
  });

  describe('Explicit public asset prefix exclusions vs crafted image suffixes', () => {
    it('allows /images/hero.jpg, /assets/logo.svg, /fonts/inter.woff2, /_next/static/chunk.js, /_next/image, /favicon.ico, and /robots.txt without cookies', async () => {
      const matcherPattern = middlewareConfig.matcher.find((entry) => entry.startsWith('/((?!'));
      expect(matcherPattern).toBeDefined();
      const matcherRegex = new RegExp(`^${matcherPattern}$`);

      for (const assetPath of [
        '/images/hero.jpg',
        '/assets/logo.svg',
        '/fonts/inter.woff2',
        '/_next/static/chunk.js',
        '/_next/image',
        '/favicon.ico',
        '/robots.txt',
      ]) {
        expect(matcherRegex.test(assetPath)).toBe(false);
        const req = new NextRequest(`http://localhost:3000${assetPath}`, {
          headers: { host: 'localhost:3000' },
        });
        const res = await middleware(req);
        expect(res.status).toBe(200);
        expect(res.headers.get('location')).toBeNull();
      }
    });

    it('requires authentication on /admin/dashboard/leak.png, /rsvp.png, and /api/admin/export.png', async () => {
      const matcherPattern = middlewareConfig.matcher.find((entry) => entry.startsWith('/((?!'));
      const matcherRegex = new RegExp(`^${matcherPattern}$`);
      expect(matcherRegex.test('/admin/dashboard/leak.png')).toBe(true);
      expect(matcherRegex.test('/rsvp.png')).toBe(true);

      const adminLeakRes = await middleware(
        new NextRequest('http://localhost:3000/admin/dashboard/leak.png', {
          headers: { host: 'localhost:3000' },
        })
      );
      expect(adminLeakRes.status).toBe(303);
      expect(adminLeakRes.headers.get('location')).toBe('http://localhost:3000/admin/login');

      const guestLeakRes = await middleware(
        new NextRequest('http://localhost:3000/rsvp.png', {
          headers: { host: 'localhost:3000' },
        })
      );
      expect(guestLeakRes.status).toBe(303);
      expect(guestLeakRes.headers.get('location')).toBe(
        'http://localhost:3000/guest/login?callbackUrl=%2Frsvp.png'
      );

      const apiAdminLeakRes = await middleware(
        new NextRequest('http://localhost:3000/api/admin/export.png', {
          headers: { host: 'localhost:3000' },
        })
      );
      expect(apiAdminLeakRes.status).toBe(401);
    });

    it('strips incoming client x-guest-* headers and stamps a valid HMAC signature on forwarded request headers', async () => {
      (NextResponse.next as jest.Mock).mockClear();
      const {
        GUEST_CALLBACK_URL_HEADER,
        GUEST_GATED_PAGE_HEADER,
        GUEST_HEADER_SIGNATURE_HEADER,
        verifyGuestInternalHeaders,
      } = await import('@/core/auth/guestHeaderSignature');
      const guestToken = await signGuestToken({
        guest: true,
        iat: Date.now(),
        exp: Date.now() + 60_000,
      });

      const req = new NextRequest('http://localhost:3000/photos?view=grid', {
        headers: {
          host: 'localhost:3000',
          cookie: `${GUEST_COOKIE}=${guestToken}`,
          'x-guest-gated-page': '0',
          'x-guest-callback-url': '/guest/login',
          'x-guest-custom-spoof': 'forged',
        },
      });

      const res = await middleware(req);
      expect(res.status).toBe(200);

      const nextInit = (NextResponse.next as jest.Mock).mock.calls.at(-1)?.[0] as
        | { request?: { headers?: Headers } }
        | undefined;
      const forwardedHeaders = nextInit?.request?.headers;
      expect(forwardedHeaders).toBeInstanceOf(Headers);
      expect(forwardedHeaders?.get('x-guest-custom-spoof')).toBeNull();
      expect(forwardedHeaders?.get(GUEST_GATED_PAGE_HEADER)).toBe('1');
      expect(forwardedHeaders?.get(GUEST_CALLBACK_URL_HEADER)).toBe('/photos?view=grid');
      expect(forwardedHeaders?.get(GUEST_HEADER_SIGNATURE_HEADER)).toMatch(/^[A-Za-z0-9_-]{43}$/);

      await expect(verifyGuestInternalHeaders(forwardedHeaders!)).resolves.toEqual({
        valid: true,
        gatedPage: '1',
        callbackUrl: '/photos?view=grid',
      });
    });
  });

  describe('Personal invitation ?code= upgrade for shared-passcode sessions', () => {
    it('redirects a returning passcode-only guest visiting /?code=VALID or /photos?code=VALID with HTTP 303 to /guest/login and a clean callbackUrl', async () => {
      const guestToken = await signGuestToken({
        guest: true,
        iat: Date.now(),
        exp: Date.now() + 60_000,
      });
      const passcodeHeaders = {
        host: 'localhost:3000',
        cookie: `${GUEST_COOKIE}=${guestToken}`,
      };

      const homeRes = await middleware(
        new NextRequest('http://localhost:3000/?code=VALID2026', {
          method: 'GET',
          headers: passcodeHeaders,
        })
      );
      expect(homeRes.status).toBe(303);
      expect(homeRes.headers.get('location')).toBe(
        'http://localhost:3000/guest/login?callbackUrl=%2F&code=VALID2026'
      );

      const photosRes = await middleware(
        new NextRequest('http://localhost:3000/photos?tab=guest&code=VALID2026', {
          method: 'GET',
          headers: passcodeHeaders,
        })
      );
      expect(photosRes.status).toBe(303);
      expect(photosRes.headers.get('location')).toBe(
        'http://localhost:3000/guest/login?callbackUrl=%2Fphotos%3Ftab%3Dguest&code=VALID2026'
      );

      const headPhotosRes = await middleware(
        new NextRequest('http://localhost:3000/photos?code=VALID2026', {
          method: 'HEAD',
          headers: passcodeHeaders,
        })
      );
      expect(headPhotosRes.status).toBe(303);
      expect(headPhotosRes.headers.get('location')).toBe(
        'http://localhost:3000/guest/login?callbackUrl=%2Fphotos&code=VALID2026'
      );
    });

    it('lets guests who already hold a valid GUEST_INVITE_COOKIE pass through without an extra redirect', async () => {
      const inviteToken = await signGuestInviteSessionToken({
        code: 'VALID2026',
        guestName: 'Eleanor Vance',
      });
      const inviteHeaders = {
        host: 'localhost:3000',
        cookie: `${GUEST_INVITE_COOKIE}=${inviteToken}`,
      };

      const homeRes = await middleware(
        new NextRequest('http://localhost:3000/?code=VALID2026', {
          method: 'GET',
          headers: inviteHeaders,
        })
      );
      expect(homeRes.status).toBe(200);
      expect(homeRes.headers.get('location')).toBeNull();

      const photosRes = await middleware(
        new NextRequest('http://localhost:3000/photos?code=VALID2026', {
          method: 'GET',
          headers: inviteHeaders,
        })
      );
      expect(photosRes.status).toBe(200);
      expect(photosRes.headers.get('location')).toBeNull();
    });

    it('excludes /api/*, /uploads/*, non-GET/HEAD requests, and blank ?code= values from the invite upgrade redirect', async () => {
      const guestToken = await signGuestToken({
        guest: true,
        iat: Date.now(),
        exp: Date.now() + 60_000,
      });
      const passcodeHeaders = {
        host: 'localhost:3000',
        cookie: `${GUEST_COOKIE}=${guestToken}`,
      };

      const apiRes = await middleware(
        new NextRequest('http://localhost:3000/api/photos?code=VALID2026', {
          method: 'GET',
          headers: passcodeHeaders,
        })
      );
      expect(apiRes.status).toBe(200);
      expect(apiRes.headers.get('location')).toBeNull();

      const uploadRes = await middleware(
        new NextRequest('http://localhost:3000/uploads/photos/guest-1.jpg?code=VALID2026', {
          method: 'GET',
          headers: passcodeHeaders,
        })
      );
      expect(uploadRes.status).toBe(200);
      expect(uploadRes.headers.get('location')).toBeNull();

      const postRes = await middleware(
        new NextRequest('http://localhost:3000/photos?code=VALID2026', {
          method: 'POST',
          headers: {
            ...passcodeHeaders,
            origin: 'http://localhost:3000',
          },
        })
      );
      expect(postRes.status).toBe(200);
      expect(postRes.headers.get('location')).toBeNull();

      const blankCodeRes = await middleware(
        new NextRequest('http://localhost:3000/?code=%20', {
          method: 'GET',
          headers: passcodeHeaders,
        })
      );
      expect(blankCodeRes.status).toBe(200);
      expect(blankCodeRes.headers.get('location')).toBeNull();
    });
  });

  describe('Edge middleware auth deduplication and API/upload header signing skip', () => {
    it('verifies admin_auth once, skips signGuestInternalHeaders, and still strips spoofed client x-guest-* headers on protected admin API routes', async () => {
      const token = await signAdminToken({
        isAdmin: true,
        iat: Date.now(),
        exp: Date.now() + 60_000,
      });

      const subtleSignSpy = jest.spyOn(globalThis.crypto.subtle, 'sign');
      try {
        (NextResponse.next as jest.Mock).mockClear();
        subtleSignSpy.mockClear();

        const req = new NextRequest('http://localhost:3000/api/admin/settings', {
          method: 'GET',
          headers: {
            host: 'localhost:3000',
            cookie: `${ADMIN_COOKIE}=${token}`,
            'x-guest-gated-page': '0',
            'x-guest-callback-url': '/spoofed',
            'x-guest-header-signature': 'forged',
          },
        });

        const res = await middleware(req);
        expect(res.status).toBe(200);
        // Exactly 1 HMAC verification for isAdminRequest and 0 calls to signGuestInternalHeaders
        expect(subtleSignSpy).toHaveBeenCalledTimes(1);

        const nextInit = (NextResponse.next as jest.Mock).mock.calls.at(-1)?.[0] as
          | { request?: { headers?: Headers } }
          | undefined;
        const forwardedHeaders = nextInit?.request?.headers;
        expect(forwardedHeaders?.get('x-guest-gated-page')).toBeNull();
        expect(forwardedHeaders?.get('x-guest-callback-url')).toBeNull();
        expect(forwardedHeaders?.get('x-guest-header-signature')).toBeNull();
      } finally {
        subtleSignSpy.mockRestore();
      }
    });

    it('skips signGuestInternalHeaders on /uploads/* routes while stripping spoofed client x-guest-* headers', async () => {
      const subtleSignSpy = jest.spyOn(globalThis.crypto.subtle, 'sign');

      try {
        (NextResponse.next as jest.Mock).mockClear();
        subtleSignSpy.mockClear();

        const req = new NextRequest('http://localhost:3000/uploads/og-banner.png', {
          method: 'GET',
          headers: {
            host: 'localhost:3000',
            'x-guest-gated-page': '0',
            'x-guest-custom-spoof': 'forged',
          },
        });

        const res = await middleware(req);
        expect(res.status).toBe(200);
        expect(subtleSignSpy).not.toHaveBeenCalled();

        const nextInit = (NextResponse.next as jest.Mock).mock.calls.at(-1)?.[0] as
          | { request?: { headers?: Headers } }
          | undefined;
        const forwardedHeaders = nextInit?.request?.headers;
        expect(forwardedHeaders?.get('x-guest-gated-page')).toBeNull();
        expect(forwardedHeaders?.get('x-guest-custom-spoof')).toBeNull();
      } finally {
        subtleSignSpy.mockRestore();
      }
    });
  });
});
