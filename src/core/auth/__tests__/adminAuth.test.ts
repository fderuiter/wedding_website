import { NextRequest, NextResponse } from 'next/server';
import {
  ADMIN_COOKIE,
  getAdminCookieOptions,
  isAdminRequest,
  setAdminAuthCookie,
  signAdminToken,
  verifyAdminToken,
} from '@/core/auth/auth.server';
import {
  GUEST_COOKIE,
  isGuestRequest,
  signGuestToken,
} from '@/core/auth/guest.server';
import { BUILD_FALLBACK_ADMIN_PASSWORD } from '@/lib/blockedAdminSecrets.js';
import { base64urlEncode, deriveAdminSigningKey, hmacSha256 } from '@/utils/crypto';
import { resetRateLimitsForTesting } from '@/utils/rateLimit';
import { withApiMiddleware } from '@/utils/withApiMiddleware';

describe('admin authentication helpers', () => {
  const previousAdminPassword = process.env.ADMIN_PASSWORD;

  beforeAll(() => {
    process.env.ADMIN_PASSWORD = 'test-admin-secret';
  });

  afterAll(() => {
    if (previousAdminPassword === undefined) {
      delete process.env.ADMIN_PASSWORD;
    } else {
      process.env.ADMIN_PASSWORD = previousAdminPassword;
    }
  });

  describe('getAdminCookieOptions', () => {
    it('returns default options with 8-hour maxAge', () => {
      const options = getAdminCookieOptions();
      expect(options).toEqual({
        httpOnly: true,
        secure: false,
        sameSite: 'lax',
        path: '/',
        maxAge: 28800,
      });
    });

    it('returns custom maxAge options when specified (e.g. 0 for logout)', () => {
      const options = getAdminCookieOptions(0);
      expect(options).toEqual({
        httpOnly: true,
        secure: false,
        sameSite: 'lax',
        path: '/',
        maxAge: 0,
      });
    });
  });

  describe('setAdminAuthCookie', () => {
    it('sets cookie on response with default maxAge', () => {
      const response = NextResponse.json({ success: true });
      const setSpy = jest.spyOn(response.cookies, 'set');
      setAdminAuthCookie(response, 'test-token');

      expect(setSpy).toHaveBeenCalledWith(
        ADMIN_COOKIE,
        'test-token',
        getAdminCookieOptions()
      );
    });

    it('sets cookie on response with custom maxAge', () => {
      const response = NextResponse.json({ success: true });
      const setSpy = jest.spyOn(response.cookies, 'set');
      setAdminAuthCookie(response, '', 0);

      expect(setSpy).toHaveBeenCalledWith(
        ADMIN_COOKIE,
        '',
        getAdminCookieOptions(0)
      );
    });
  });

  describe('isAdminRequest', () => {
    let token: string;
    
    beforeAll(async () => {
      token = await signAdminToken({ isAdmin: true, iat: Date.now() });
    });

    it('returns true for request with valid signed admin cookie', async () => {
      const req = {
        cookies: {
          get: () => ({ value: token }),
        },
        headers: {
          get: () => `admin_auth=${token}`,
        },
      } as unknown as NextRequest;
      await expect(isAdminRequest(req)).resolves.toBe(true);
    });

    it('returns false for request with invalid cookie value (e.g. just "true")', async () => {
      const req = {
        cookies: {
          get: () => ({ value: 'true' }),
        },
        headers: {
          get: () => 'admin_auth=true',
        },
      } as unknown as NextRequest;
      await expect(isAdminRequest(req)).resolves.toBe(false);
    });

    it('returns true for request with admin header but without cookie (edge case in logic)', async () => {
      const req = {
        cookies: {
          get: () => undefined,
        },
        headers: {
          get: () => `admin_auth=${token}`,
        },
      } as unknown as NextRequest;
      await expect(isAdminRequest(req)).resolves.toBe(true);
    });

    it('returns false for request without admin cookie', async () => {
      const req = {
        cookies: {
          get: () => undefined,
        },
        headers: {
          get: () => null,
        },
      } as unknown as NextRequest;
      await expect(isAdminRequest(req)).resolves.toBe(false);
    });
  });

  describe('verifyAdminToken', () => {
    it('returns the payload when the token is valid and signature matches', async () => {
      const token = await signAdminToken({ isAdmin: true, iat: Date.now() });
      const payload = await verifyAdminToken(token);
      expect(payload).not.toBeNull();
      expect(payload?.isAdmin).toBe(true);
    });

    it('returns null when token is invalid or malformed', async () => {
      expect(await verifyAdminToken('')).toBeNull();
      expect(await verifyAdminToken('invalid-token')).toBeNull();
      expect(await verifyAdminToken('invalid.token.structure')).toBeNull();
      expect(await verifyAdminToken('eyJhbGciOiJIUzI1NiJ9.invalidSig')).toBeNull();
    });

    it('returns null when token is expired via exp claim', async () => {
      const expiredToken = await signAdminToken({
        isAdmin: true,
        exp: Date.now() - 5000,
      });
      expect(await verifyAdminToken(expiredToken)).toBeNull();
    });

    it('returns null when token without exp has expired past 8 hours via iat', async () => {
      const expiredIatToken = await signAdminToken({
        isAdmin: true,
        iat: Date.now() - (9 * 60 * 60 * 1000),
      });
      expect(await verifyAdminToken(expiredIatToken)).toBeNull();
    });

    it('derives a domain-separated signing key from 64-byte scrypt hashes and rejects raw ADMIN_PASSWORD signatures', async () => {
      const savedPassword = process.env.ADMIN_PASSWORD;
      const scryptHash =
        'scrypt:dW5pdC10ZXN0LXNhbHQxNg==:PxxxlLtwOUqVGvw72ACcfwWGGFau07MUM+msUoc1D7VCuwBRorFQiYrVmcl29ZeTYQoAfO/azRoQ1cQKvm9Tmw==';
      process.env.ADMIN_PASSWORD = scryptHash;
      try {
        const derivedToken = await signAdminToken({ isAdmin: true, iat: Date.now() });
        expect(await verifyAdminToken(derivedToken)).toEqual(
          expect.objectContaining({ isAdmin: true })
        );

        const encodedPayload = base64urlEncode(JSON.stringify({ isAdmin: true, iat: Date.now() }));
        const rawHashToken = `${encodedPayload}.${await hmacSha256(scryptHash, encodedPayload)}`;
        expect(await verifyAdminToken(rawHashToken)).toBeNull();

        const rawReq = {
          cookies: { get: () => ({ value: rawHashToken }) },
          headers: { get: () => `admin_auth=${rawHashToken}` },
        } as unknown as NextRequest;
        await expect(isAdminRequest(rawReq)).resolves.toBe(false);
      } finally {
        process.env.ADMIN_PASSWORD = savedPassword;
      }
    });
  });

  describe('per-request WeakMap memoization, expiry re-check, and secret rotation', () => {
    beforeEach(() => {
      resetRateLimitsForTesting();
    });

    it('verifies admin_auth token at most once across rateLimit, withApiMiddleware, and route handler for the same NextRequest', async () => {
      const token = await signAdminToken({
        isAdmin: true,
        iat: Date.now(),
        exp: Date.now() + 60_000,
      });

      const subtleSignSpy = jest.spyOn(globalThis.crypto.subtle, 'sign');
      try {
        const handler = withApiMiddleware(async (req: NextRequest) => {
          const stillAdmin = await isAdminRequest(req);
          return NextResponse.json({ ok: stillAdmin });
        });

        const req = new NextRequest('http://localhost:3000/api/admin/settings', {
          method: 'GET',
          headers: {
            host: 'localhost:3000',
            cookie: `${ADMIN_COOKIE}=${token}`,
          },
        });

        const res = await handler(req);
        expect(res.status).toBe(200);
        await expect(res.json()).resolves.toEqual({ success: true, data: { ok: true } });
        expect(subtleSignSpy).toHaveBeenCalledTimes(1);
      } finally {
        subtleSignSpy.mockRestore();
      }
    });

    it('re-checks admin token expiry against Date.now() on cached NextRequest reads', async () => {
      const now = Date.now();
      const shortLivedToken = await signAdminToken({
        isAdmin: true,
        iat: now,
        exp: now + 5_000,
      });

      const req = new NextRequest('http://localhost:3000/api/admin/settings', {
        headers: {
          host: 'localhost:3000',
          cookie: `${ADMIN_COOKIE}=${shortLivedToken}`,
        },
      });

      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(now + 1_000);
      try {
        await expect(isAdminRequest(req)).resolves.toBe(true);

        // Advance time past exp on the same NextRequest instance
        nowSpy.mockReturnValue(now + 10_000);
        await expect(isAdminRequest(req)).resolves.toBe(false);
      } finally {
        nowSpy.mockRestore();
      }
    });

    it('invalidates cached admin tokens immediately when ADMIN_PASSWORD rotates at runtime', async () => {
      const savedPassword = process.env.ADMIN_PASSWORD;
      try {
        process.env.ADMIN_PASSWORD = 'rotation-secret-v1';
        const v1Token = await signAdminToken({
          isAdmin: true,
          iat: Date.now(),
          exp: Date.now() + 60_000,
        });
        const req = new NextRequest('http://localhost:3000/api/admin/settings', {
          headers: {
            host: 'localhost:3000',
            cookie: `${ADMIN_COOKIE}=${v1Token}`,
          },
        });

        await expect(isAdminRequest(req)).resolves.toBe(true);

        // Rotate ADMIN_PASSWORD: same request with v1 token must fail immediately
        process.env.ADMIN_PASSWORD = 'rotation-secret-v2';
        await expect(isAdminRequest(req)).resolves.toBe(false);

        const v2Token = await signAdminToken({
          isAdmin: true,
          iat: Date.now(),
          exp: Date.now() + 60_000,
        });
        const v2Req = new NextRequest('http://localhost:3000/api/admin/settings', {
          headers: {
            host: 'localhost:3000',
            cookie: `${ADMIN_COOKIE}=${v2Token}`,
          },
        });
        await expect(isAdminRequest(v2Req)).resolves.toBe(true);
      } finally {
        process.env.ADMIN_PASSWORD = savedPassword;
      }
    });

    it('memoizes guest_auth verification per NextRequest, re-checks exp, and reacts to GUEST_SESSION_SECRET rotation', async () => {
      const savedGuestSecret = process.env.GUEST_SESSION_SECRET;
      const now = Date.now();
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(now);
      const subtleSignSpy = jest.spyOn(globalThis.crypto.subtle, 'sign');

      try {
        process.env.GUEST_SESSION_SECRET = 'guest-secret-rotation-v1-32-chars-min';
        const guestToken = await signGuestToken({
          guest: true,
          iat: now,
          exp: now + 5_000,
        });
        const req = new NextRequest('http://localhost:3000/api/photos', {
          headers: {
            host: 'localhost:3000',
            cookie: `${GUEST_COOKIE}=${guestToken}`,
          },
        });

        subtleSignSpy.mockClear();
        await expect(isGuestRequest(req)).resolves.toBe(true);
        await expect(isGuestRequest(req)).resolves.toBe(true);
        expect(subtleSignSpy).toHaveBeenCalledTimes(1);

        // Rotate GUEST_SESSION_SECRET -> immediate invalidation on same NextRequest
        process.env.GUEST_SESSION_SECRET = 'guest-secret-rotation-v2-32-chars-min';
        await expect(isGuestRequest(req)).resolves.toBe(false);

        // Restore v1 secret and advance time past exp -> rejected by expiry re-check
        process.env.GUEST_SESSION_SECRET = 'guest-secret-rotation-v1-32-chars-min';
        nowSpy.mockReturnValue(now + 10_000);
        await expect(isGuestRequest(req)).resolves.toBe(false);
      } finally {
        nowSpy.mockRestore();
        subtleSignSpy.mockRestore();
        if (savedGuestSecret === undefined) {
          delete process.env.GUEST_SESSION_SECRET;
        } else {
          process.env.GUEST_SESSION_SECRET = savedGuestSecret;
        }
      }
    });
  });

  describe('Production Edge fail-closed verification', () => {
    const validProdScryptHash =
      'scrypt:dW5pdC10ZXN0LXNhbHQxNg==:PxxxlLtwOUqVGvw72ACcfwWGGFau07MUM+msUoc1D7VCuwBRorFQiYrVmcl29ZeTYQoAfO/azRoQ1cQKvm9Tmw==';
    const validProdSessionSecret = 'a-dedicated-prod-admin-session-secret-32-chars-min!';

    it('fails closed in production Edge when admin secrets are unset or set to BUILD_FALLBACK_ADMIN_PASSWORD, while allowing valid credentials', async () => {
      const savedNodeEnv = process.env.NODE_ENV;
      const savedNextRuntime = process.env.NEXT_RUNTIME;
      const savedAdminPassword = process.env.ADMIN_PASSWORD;
      const savedAdminSessionSecret = process.env.ADMIN_SESSION_SECRET;
      const savedAdminSetupToken = process.env.ADMIN_SETUP_TOKEN;

      try {
        // Forge a cookie signed with the key derived from BUILD_FALLBACK_ADMIN_PASSWORD in non-prod mode
        (process.env as { NODE_ENV?: string }).NODE_ENV = 'test';
        const fallbackKey = await deriveAdminSigningKey(BUILD_FALLBACK_ADMIN_PASSWORD);
        expect(fallbackKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
        const payloadB64 = base64urlEncode(
          JSON.stringify({ isAdmin: true, iat: Date.now(), exp: Date.now() + 60_000 })
        );
        const forgedToken = `${payloadB64}.${await hmacSha256(fallbackKey, payloadB64)}`;
        const forgedReq = new NextRequest('https://wedding.example.com/admin', {
          headers: {
            host: 'wedding.example.com',
            cookie: `${ADMIN_COOKIE}=${forgedToken}`,
          },
        });

        // Switch to production Edge with unset admin secrets
        (process.env as { NODE_ENV?: string }).NODE_ENV = 'production';
        process.env.NEXT_RUNTIME = 'edge';
        delete process.env.ADMIN_PASSWORD;
        delete process.env.ADMIN_SESSION_SECRET;
        delete process.env.ADMIN_SETUP_TOKEN;

        await expect(verifyAdminToken(forgedToken)).resolves.toBeNull();
        await expect(isAdminRequest(forgedReq, { edgeOnly: true })).resolves.toBe(false);

        // Explicitly setting BUILD_FALLBACK_ADMIN_PASSWORD still fails closed
        process.env.ADMIN_PASSWORD = BUILD_FALLBACK_ADMIN_PASSWORD;
        await expect(verifyAdminToken(forgedToken)).resolves.toBeNull();
        await expect(isAdminRequest(forgedReq, { edgeOnly: true })).resolves.toBe(false);

        // Valid production scrypt ADMIN_PASSWORD succeeds
        process.env.ADMIN_PASSWORD = validProdScryptHash;
        const validPasswordToken = await signAdminToken({
          isAdmin: true,
          iat: Date.now(),
          exp: Date.now() + 60_000,
        });
        const validPasswordReq = new NextRequest('https://wedding.example.com/admin', {
          headers: {
            host: 'wedding.example.com',
            cookie: `${ADMIN_COOKIE}=${validPasswordToken}`,
          },
        });
        await expect(verifyAdminToken(validPasswordToken)).resolves.toMatchObject({ isAdmin: true });
        await expect(isAdminRequest(validPasswordReq, { edgeOnly: true })).resolves.toBe(true);

        // Valid production ADMIN_SESSION_SECRET (>= 32 non-blocked chars) succeeds without ADMIN_PASSWORD
        delete process.env.ADMIN_PASSWORD;
        process.env.ADMIN_SESSION_SECRET = validProdSessionSecret;
        const validSessionToken = await signAdminToken({
          isAdmin: true,
          iat: Date.now(),
          exp: Date.now() + 60_000,
        });
        const validSessionReq = new NextRequest('https://wedding.example.com/admin', {
          headers: {
            host: 'wedding.example.com',
            cookie: `${ADMIN_COOKIE}=${validSessionToken}`,
          },
        });
        await expect(verifyAdminToken(validSessionToken)).resolves.toMatchObject({ isAdmin: true });
        await expect(isAdminRequest(validSessionReq, { edgeOnly: true })).resolves.toBe(true);
      } finally {
        (process.env as { NODE_ENV?: string }).NODE_ENV = savedNodeEnv;
        if (savedNextRuntime === undefined) delete process.env.NEXT_RUNTIME;
        else process.env.NEXT_RUNTIME = savedNextRuntime;
        if (savedAdminPassword === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = savedAdminPassword;
        if (savedAdminSessionSecret === undefined) delete process.env.ADMIN_SESSION_SECRET;
        else process.env.ADMIN_SESSION_SECRET = savedAdminSessionSecret;
        if (savedAdminSetupToken === undefined) delete process.env.ADMIN_SETUP_TOKEN;
        else process.env.ADMIN_SETUP_TOKEN = savedAdminSetupToken;
      }
    });
  });
});
