import { withApiMiddleware } from '../withApiMiddleware';
import { apiJson } from '../apiResponse';
import { ApiError } from '../ApiError';
import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { resetRateLimitsForTesting } from '../rateLimit';
import { GUEST_INVITE_COOKIE, getGuestInviteSession, signGuestInviteSessionToken } from '@/core/auth/guestInviteSession';
import { GUEST_COOKIE, signGuestToken } from '@/core/auth/guest.server';
import { ADMIN_COOKIE, signAdminToken } from '@/core/auth/auth.server';
import { prisma } from '@/lib/prisma';
import { invalidateAppConfigCache } from '@/lib/config';
import { createVerifiedSocketIpHeaders } from '@/lib/socket-ip-boundary.js';

describe('withApiMiddleware - Targeted Catch-Block Logging', () => {
  let loggerSpy: jest.SpyInstance;

  beforeEach(() => {
    loggerSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    loggerSpy.mockRestore();
  });

  test('withApiMiddleware exports a function', () => {
    expect(typeof withApiMiddleware).toBe('function');
  });

  test('logs error alongside route and apiVersion v2 even when legacy version header is sent', async () => {
    const handler = jest.fn().mockImplementation(() => {
      throw new Error('Database crash');
    });

    const middleware = withApiMiddleware(handler);
    const req = new NextRequest('http://localhost/api/registry/items');
    req.headers.get = jest.fn((key: string) => {
      if (key === 'x-api-version') return 'v1';
      return null;
    });

    const res = await middleware(req, {});
    expect(res.status).toBe(500);

    const body = await res.json();
    expect(body).toEqual({
      success: false,
      error: 'Database crash',
    });

    expect(loggerSpy).toHaveBeenCalledWith(
      'Unhandled API Error:',
      expect.any(Error),
      {
        apiVersion: 'v2',
        route: '/api/registry/items',
      }
    );
  });

  test('defaults API version to v2 when version metadata is absent', async () => {
    const handler = jest.fn().mockImplementation(() => {
      throw new Error('Network failure');
    });

    const middleware = withApiMiddleware(handler);
    const req = new NextRequest('http://localhost/api/attractions');

    const res = await middleware(req, {});
    expect(res.status).toBe(500);

    const body = await res.json();
    expect(body).toEqual({
      success: false,
      error: 'Network failure',
    });

    expect(loggerSpy).toHaveBeenCalledWith(
      'Unhandled API Error:',
      expect.any(Error),
      {
        apiVersion: 'v2',
        route: '/api/attractions',
      }
    );
  });

  test('request failures due to missing or malformed headers do not crash the error-logging block', async () => {
    const handler = jest.fn().mockImplementation(() => {
      throw new Error('Fatal service error');
    });

    const middleware = withApiMiddleware(handler);

    // Mock a request that throws on headers.get
    const req = {
      url: 'http://localhost/api/malformed',
      headers: {
        get: () => {
          throw new Error('Malformed header stream');
        },
      },
    } as unknown as NextRequest;

    const res = await middleware(req, {});
    expect(res.status).toBe(500);

    const body = await res.json();
    expect(body).toEqual({
      success: false,
      error: 'Malformed header stream',
    });

    // Logging should still have occurred successfully without crashing
    expect(loggerSpy).toHaveBeenCalledWith(
      'Unhandled API Error:',
      expect.any(Error),
      {
        apiVersion: 'v2',
        route: '/api/malformed',
      }
    );
  });

  describe('Production Environment Sanitization & Request Tracing', () => {
    const originalEnv = process.env.NODE_ENV;

    beforeEach(() => {
      (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    });

    afterEach(() => {
      (process.env as Record<string, string | undefined>).NODE_ENV = originalEnv;
    });

    test('masks uncaught exceptions in production and attaches referenceId in payload and logs', async () => {
      const internalError = new Error('Database password leak: secret123 at postgres://user:pass@host/db');
      const handler = jest.fn().mockImplementation(() => {
        throw internalError;
      });

      const middleware = withApiMiddleware(handler);
      const req = new NextRequest('http://localhost/api/registry/items');

      const res = await middleware(req, {});
      expect(res.status).toBe(500);

      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toBe('An unexpected error occurred. Please try again later.');
      expect(typeof body.referenceId).toBe('string');
      expect(body.referenceId.length).toBeGreaterThan(0);
      expect(body.error).not.toContain('Database password leak');

      expect(loggerSpy).toHaveBeenCalledWith(
        'Unhandled API Error:',
        internalError,
        {
          apiVersion: 'v2',
          route: '/api/registry/items',
          referenceId: body.referenceId,
        }
      );
    });

    test('sanitizes 500 response returned from route handler in production', async () => {
      const handler = jest.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'Internal query failure details' }), { status: 500, headers: { 'content-type': 'application/json' } })
      );

      const middleware = withApiMiddleware(handler);
      const req = new NextRequest('http://localhost/api/weather');

      const res = await middleware(req, {});
      expect(res.status).toBe(500);

      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toBe('An unexpected error occurred. Please try again later.');
      expect(typeof body.referenceId).toBe('string');

      expect(loggerSpy).toHaveBeenCalledWith(
        'Unhandled API Error:',
        'Internal query failure details',
        {
          apiVersion: 'v2',
          route: '/api/weather',
          referenceId: body.referenceId,
        }
      );
    });

    test('preserves 4xx operational errors (ApiError) without masking or adding referenceId in production', async () => {
      const handler = jest.fn().mockImplementation(() => {
        throw new ApiError(400, 'Invalid payload: email is required', { field: 'email' });
      });

      const middleware = withApiMiddleware(handler);
      const req = new NextRequest('http://localhost/api/registry/items');

      const res = await middleware(req, {});
      expect(res.status).toBe(400);

      const body = await res.json();
      expect(body).toEqual({
        success: false,
        error: 'Invalid payload: email is required',
        details: { field: 'email' },
      });
      expect(body.referenceId).toBeUndefined();
      expect(loggerSpy).not.toHaveBeenCalled();
    });
  });

  describe('Rate Limiting & Route Throttling', () => {
    beforeEach(() => {
      resetRateLimitsForTesting();
    });

    test('subjects /api/admin/me to standard rate limit (100 req/min) instead of strict login limit (5 req/15min)', async () => {
      const handler = jest.fn().mockResolvedValue(new Response(JSON.stringify({ authenticated: true }), { status: 200, headers: { 'content-type': 'application/json' } }));
      const middleware = withApiMiddleware(handler);

      for (let i = 0; i < 10; i++) {
        const req = new NextRequest('http://localhost/api/admin/me', {
          headers: { 'x-forwarded-for': '192.168.1.100' },
        });
        const res = await middleware(req, {});
        expect(res.status).toBe(200);
      }
      expect(handler).toHaveBeenCalledTimes(10);
    });

    test('subjects /api/admin/logout to standard rate limit (100 req/min) instead of strict login limit', async () => {
      const handler = jest.fn().mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'content-type': 'application/json' } }));
      const middleware = withApiMiddleware(handler);

      for (let i = 0; i < 10; i++) {
        const req = new NextRequest('http://localhost/api/admin/logout', {
          headers: { 'x-forwarded-for': '192.168.1.101' },
        });
        const res = await middleware(req, {});
        expect(res.status).toBe(200);
      }
      expect(handler).toHaveBeenCalledTimes(10);
    });

    test('allows 10 consecutive valid logins on /api/admin/login while enforcing strict 5 failed-attempt lockout and isolating socket IPs', async () => {
      let shouldFail = false;
      const handler = jest.fn().mockImplementation(() => {
        if (shouldFail) {
          throw new ApiError(401, 'Invalid password');
        }
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });
      const middleware = withApiMiddleware(handler);

      // Ten valid logins from 127.0.0.2 all return 200 without consuming the 5-attempt lockout
      for (let i = 0; i < 10; i++) {
        const req = new NextRequest('http://localhost/api/admin/login', {
          method: 'POST',
          headers: createVerifiedSocketIpHeaders('127.0.0.2'),
        });
        const res = await middleware(req, {});
        expect(res.status).toBe(200);
      }

      // Five failed attempts from 127.0.0.2 trigger lockout on the 6th attempt
      shouldFail = true;
      for (let i = 0; i < 5; i++) {
        const req = new NextRequest('http://localhost/api/admin/login', {
          method: 'POST',
          headers: createVerifiedSocketIpHeaders('127.0.0.2', {
            'x-forwarded-for': `198.51.100.${i + 1}`,
          }),
        });
        const res = await middleware(req, {});
        expect(res.status).toBe(401);
      }

      shouldFail = false;
      const callsBeforeBlocked = handler.mock.calls.length;
      const req6 = new NextRequest('http://localhost/api/admin/login', {
        method: 'POST',
        headers: createVerifiedSocketIpHeaders('127.0.0.2'),
      });
      const res6 = await middleware(req6, {});
      expect(res6.status).toBe(429);
      expect(handler).toHaveBeenCalledTimes(callsBeforeBlocked);
      const body = await res6.json();
      expect(body.success).toBe(false);
      expect(body.error).toContain('Too many requests');

      // Valid login from a distinct socket IP (127.0.0.3) still succeeds with 200
      const validPeerReq = new NextRequest('http://localhost/api/admin/login', {
        method: 'POST',
        headers: createVerifiedSocketIpHeaders('127.0.0.3'),
      });
      const validPeerRes = await middleware(validPeerReq, {});
      expect(validPeerRes.status).toBe(200);
    });

    test('allows 10 consecutive valid logins on /api/guest/login, locks out after 5 failed 401 responses, and caps total bursts at 100/min', async () => {
      let statusToReturn = 200;
      const handler = jest.fn().mockImplementation(() =>
        new Response(
          JSON.stringify(statusToReturn === 200 ? { success: true } : { success: false, error: 'Incorrect passcode' }),
          { status: statusToReturn, headers: { 'content-type': 'application/json' } }
        )
      );
      const middleware = withApiMiddleware(handler);

      // Ten valid guest logins from 127.0.0.2 succeed
      for (let i = 0; i < 10; i++) {
        const req = new NextRequest('http://localhost/api/guest/login', {
          method: 'POST',
          headers: createVerifiedSocketIpHeaders('127.0.0.2'),
        });
        const res = await middleware(req, {});
        expect(res.status).toBe(200);
      }

      // Five failed guest logins from 127.0.0.2 trigger 429 on next request
      statusToReturn = 401;
      for (let i = 0; i < 5; i++) {
        const req = new NextRequest('http://localhost/api/guest/login', {
          method: 'POST',
          headers: createVerifiedSocketIpHeaders('127.0.0.2'),
        });
        const res = await middleware(req, {});
        expect(res.status).toBe(401);
      }

      const lockedReq = new NextRequest('http://localhost/api/guest/login', {
        method: 'POST',
        headers: createVerifiedSocketIpHeaders('127.0.0.2'),
      });
      const lockedRes = await middleware(lockedReq, {});
      expect(lockedRes.status).toBe(429);

      // On another socket IP (127.0.0.3), generalStore caps total burst requests at 100/min
      statusToReturn = 200;
      for (let i = 0; i < 100; i++) {
        const burstReq = new NextRequest('http://localhost/api/guest/login', {
          method: 'POST',
          headers: createVerifiedSocketIpHeaders('127.0.0.3'),
        });
        const burstRes = await middleware(burstReq, {});
        expect(burstRes.status).toBe(200);
      }
      const burst101Req = new NextRequest('http://localhost/api/guest/login', {
        method: 'POST',
        headers: createVerifiedSocketIpHeaders('127.0.0.3'),
      });
      const burst101Res = await middleware(burst101Req, {});
      expect(burst101Res.status).toBe(429);
    });

    test('enforces strict 5 failed-attempt limit on POST /api/admin/setup while keeping GET /api/admin/setup under general quota', async () => {
      const handler = jest.fn().mockImplementation((req: NextRequest) => {
        if (req.method === 'POST') {
          throw new ApiError(403, 'Initial setup has already been completed.');
        }
        return new Response(JSON.stringify({ success: true, initialized: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });
      const middleware = withApiMiddleware(handler);

      // 15 GET requests do not consume POST credential budget or trigger 5-attempt lockout
      for (let i = 0; i < 15; i++) {
        const getReq = new NextRequest('http://localhost/api/admin/setup', { method: 'GET' });
        const getRes = await middleware(getReq, {});
        expect(getRes.status).toBe(200);
      }

      // 5 failed POST attempts pass to handler (403), 6th POST attempt returns 429 before handler
      for (let i = 0; i < 5; i++) {
        const postReq = new NextRequest('http://localhost/api/admin/setup', { method: 'POST' });
        const postRes = await middleware(postReq, {});
        expect(postRes.status).toBe(403);
      }

      const postReq6 = new NextRequest('http://localhost/api/admin/setup', { method: 'POST' });
      const postRes6 = await middleware(postReq6, {});
      expect(postRes6.status).toBe(429);

      // Subsequent GET status check still succeeds under general quota
      const statusReqAfterLockout = new NextRequest('http://localhost/api/admin/setup', { method: 'GET' });
      const statusResAfterLockout = await middleware(statusReqAfterLockout, {});
      expect(statusResAfterLockout.status).toBe(200);
    });

    test('allows 6+ valid checks on POST /api/registry/validate-code and enforces 5 failed-attempt lockout', async () => {
      const handler = jest.fn().mockImplementation(async (req: NextRequest) => {
        const body = (await req.json()) as { code?: string };
        if (body.code === 'VALID2026') {
          return new Response(JSON.stringify({ valid: true, guestName: 'Valid Household' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ error: 'Invalid invitation code.' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        });
      });
      const middleware = withApiMiddleware(handler);

      for (let i = 0; i < 6; i++) {
        const validReq = new NextRequest('http://localhost/api/registry/validate-code', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code: 'VALID2026' }),
        });
        const validRes = await middleware(validReq, {});
        expect(validRes.status).toBe(200);
      }

      for (let i = 0; i < 5; i++) {
        const req = new NextRequest('http://localhost/api/registry/validate-code', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code: `CODE000${i}` }),
        });
        const res = await middleware(req, {});
        expect(res.status).toBe(404);
      }

      const req6 = new NextRequest('http://localhost/api/registry/validate-code', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'VALID2026' }),
      });
      const res6 = await middleware(req6, {});
      expect(res6.status).toBe(429);
    });

    test('records AuthLockout quota usage on HTTP 200 responses for POST /api/guest/lookup and returns 429 on attempt 6', async () => {
      let shouldMatch = true;
      const handler = jest.fn().mockImplementation(() => {
        if (!shouldMatch) {
          throw new ApiError(404, 'No invitation found matching the provided details.');
        }
        return new Response(JSON.stringify({ success: true, guestName: 'J. D.' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });
      const middleware = withApiMiddleware(handler);

      // 5 consecutive HTTP 200 lookup matches from 127.0.0.4 exhaust the 5-attempt quota
      for (let i = 0; i < 5; i++) {
        const req = new NextRequest('http://localhost/api/guest/lookup', {
          method: 'POST',
          headers: createVerifiedSocketIpHeaders('127.0.0.4'),
        });
        const res = await middleware(req, {});
        expect(res.status).toBe(200);
      }

      const callsBeforeLocked = handler.mock.calls.length;
      const attempt6Req = new NextRequest('http://localhost/api/guest/lookup', {
        method: 'POST',
        headers: createVerifiedSocketIpHeaders('127.0.0.4'),
      });
      const attempt6Res = await middleware(attempt6Req, {});
      expect(attempt6Res.status).toBe(429);
      expect(handler).toHaveBeenCalledTimes(callsBeforeLocked);

      // Mixed 200 + 404 probes on a distinct IP (127.0.0.5) also lock out on attempt 6
      const statuses = [200, 404, 200, 404, 200];
      for (const expectedStatus of statuses) {
        shouldMatch = expectedStatus === 200;
        const req = new NextRequest('http://localhost/api/guest/lookup', {
          method: 'POST',
          headers: createVerifiedSocketIpHeaders('127.0.0.5'),
        });
        const res = await middleware(req, {});
        expect(res.status).toBe(expectedStatus);
      }

      const mixedAttempt6Req = new NextRequest('http://localhost/api/guest/lookup', {
        method: 'POST',
        headers: createVerifiedSocketIpHeaders('127.0.0.5'),
      });
      const mixedAttempt6Res = await middleware(mixedAttempt6Req, {});
      expect(mixedAttempt6Res.status).toBe(429);
    });

    test('exempts /api/health from rate limiting across more than 100 consecutive requests', async () => {
      const handler = jest.fn().mockResolvedValue(
        new Response(JSON.stringify({ status: 'ok', database: 'connected' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      const middleware = withApiMiddleware(handler);

      for (let i = 0; i < 110; i++) {
        const req = new NextRequest('http://localhost/api/health', {
          headers: { 'x-forwarded-for': '192.168.1.104' },
        });
        const res = await middleware(req, {});
        expect(res.status).toBe(200);
      }
      expect(handler).toHaveBeenCalledTimes(110);
    });

    test('falls back safely to root path evaluation when request lacks standard URL properties', async () => {
      const handler = jest.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'root' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      const middleware = withApiMiddleware(handler);

      const reqWithoutUrl = {
        headers: new Headers({ 'x-forwarded-for': '192.168.1.105' }),
      } as any;
      const res = await middleware(reqWithoutUrl, {});
      expect(res.status).toBe(200);
      expect(handler).toHaveBeenCalledTimes(1);
    });
  });

  describe('Active Guest Invitation Session Enforcement', () => {
    const prismaWithInvite = prisma as unknown as {
      invitationCode?: {
        findUnique?: jest.Mock;
      };
    };
    let originalInvitationCode: typeof prismaWithInvite.invitationCode;
    let mockFindUnique: jest.Mock;

    beforeEach(() => {
      resetRateLimitsForTesting();
      originalInvitationCode = prismaWithInvite.invitationCode;
      mockFindUnique = jest.fn();
      prismaWithInvite.invitationCode = {
        findUnique: mockFindUnique,
      };
    });

    afterEach(() => {
      prismaWithInvite.invitationCode = originalInvitationCode;
    });

    test('returns 401 and expires cookie when guest_invite_session has no active InvitationCode and fallback cookies are absent', async () => {
      mockFindUnique.mockResolvedValue(null);
      const handler = jest.fn();
      const middleware = withApiMiddleware(handler);

      const revokedToken = await signGuestInviteSessionToken({
        code: 'REVOKED1',
        guestName: 'Former Guest',
      });
      const req = new NextRequest('http://localhost/api/photos', {
        headers: {
          cookie: `${GUEST_INVITE_COOKIE}=${revokedToken}`,
        },
      });

      const res = await middleware(req, {});
      expect(res.status).toBe(401);
      expect(handler).not.toHaveBeenCalled();

      const body = await res.json();
      expect(body).toEqual({
        success: false,
        error: 'Unauthorized',
      });

      const setCookie = res.headers.get('set-cookie') || '';
      expect(setCookie).toContain(`${GUEST_INVITE_COOKIE}=`);
      expect(setCookie).toContain('Max-Age=0');
    });

    test('returns 401 when guest_invite_session resolves to a sample InvitationCode', async () => {
      mockFindUnique.mockResolvedValue({
        id: 'sample-1',
        code: 'SMITH2026',
        guestName: 'Sample Guest',
        isSample: true,
      });
      const handler = jest.fn();
      const middleware = withApiMiddleware(handler);

      const sampleToken = await signGuestInviteSessionToken({
        code: 'SMITH2026',
        guestName: 'Sample Guest',
      });
      const req = new NextRequest('http://localhost/api/registry/items', {
        headers: {
          cookie: `${GUEST_INVITE_COOKIE}=${sampleToken}`,
        },
      });

      const res = await middleware(req, {});
      expect(res.status).toBe(401);
      expect(handler).not.toHaveBeenCalled();
    });

    test('allows request to proceed when caller also holds valid guest_auth or admin_auth cookie', async () => {
      mockFindUnique.mockResolvedValue(null);
      const handler = jest.fn().mockImplementation(() =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      const middleware = withApiMiddleware(handler);

      const revokedToken = await signGuestInviteSessionToken({
        code: 'REVOKED1',
        guestName: 'Former Guest',
      });
      const guestToken = await signGuestToken({
        guest: true,
        exp: Date.now() + 60_000,
      });
      const adminToken = await signAdminToken({
        isAdmin: true,
        iat: Date.now(),
      });

      const guestReq = new NextRequest('http://localhost/api/photos', {
        headers: {
          cookie: `${GUEST_INVITE_COOKIE}=${revokedToken}; ${GUEST_COOKIE}=${guestToken}`,
        },
      });
      const guestRes = await middleware(guestReq, {});
      expect(guestRes.status).toBe(200);
      expect(guestRes.headers.get('set-cookie') || '').toContain(`${GUEST_INVITE_COOKIE}=`);
      expect(guestRes.headers.get('set-cookie') || '').toContain('Max-Age=0');

      const adminReq = new NextRequest('http://localhost/api/photos', {
        headers: {
          cookie: `${GUEST_INVITE_COOKIE}=${revokedToken}; ${ADMIN_COOKIE}=${adminToken}`,
        },
      });
      const adminRes = await middleware(adminReq, {});
      expect(adminRes.status).toBe(200);
      expect(adminRes.headers.get('set-cookie') || '').toContain(`${GUEST_INVITE_COOKIE}=`);
      expect(adminRes.headers.get('set-cookie') || '').toContain('Max-Age=0');
      expect(handler).toHaveBeenCalledTimes(2);

      // Also clears revoked invite cookie on 4xx ApiError and non-JSON responses when fallback auth is valid
      const errorMiddleware = withApiMiddleware(() => {
        throw new ApiError(403, 'Invitation session required');
      });
      const errRes = await errorMiddleware(
        new NextRequest('http://localhost/api/registry/contribute', {
          method: 'POST',
          headers: {
            cookie: `${GUEST_INVITE_COOKIE}=${revokedToken}; ${GUEST_COOKIE}=${guestToken}`,
          },
        }),
        {}
      );
      expect(errRes.status).toBe(403);
      expect(errRes.headers.get('set-cookie') || '').toContain(`${GUEST_INVITE_COOKIE}=`);
      expect(errRes.headers.get('set-cookie') || '').toContain('Max-Age=0');

      const csvMiddleware = withApiMiddleware(async () =>
        new Response('id,name\n1,Test', {
          status: 200,
          headers: { 'content-type': 'text/csv' },
        })
      );
      const csvRes = await csvMiddleware(
        new NextRequest('http://localhost/api/rsvp/export', {
          headers: {
            cookie: `${GUEST_INVITE_COOKIE}=${revokedToken}; ${GUEST_COOKIE}=${guestToken}`,
          },
        }),
        {}
      );
      expect(csvRes.status).toBe(200);
      expect(csvRes.headers.get('set-cookie') || '').toContain(`${GUEST_INVITE_COOKIE}=`);
      expect(csvRes.headers.get('set-cookie') || '').toContain('Max-Age=0');

      // Also expires __Host-guest_invite_session on HTTPS production requests
      const prevNodeEnv = process.env.NODE_ENV;
      (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
      try {
        const httpsCsvRes = await csvMiddleware(
          new NextRequest('https://wedding.example.com/api/rsvp/export', {
            headers: {
              cookie: `__Host-${GUEST_INVITE_COOKIE}=${revokedToken}; __Host-${GUEST_COOKIE}=${guestToken}`,
            },
          }),
          {}
        );
        expect(httpsCsvRes.status).toBe(200);
        const httpsSetCookie = httpsCsvRes.headers.get('set-cookie') || '';
        expect(httpsSetCookie).toContain(`__Host-${GUEST_INVITE_COOKIE}=`);
        expect(httpsSetCookie).toContain('Max-Age=0');
      } finally {
        (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
      }
    });

    test('exempts /api/registry/session from 401 middleware block so session route can return isVerified: false', async () => {
      mockFindUnique.mockResolvedValue(null);
      const handler = jest.fn().mockResolvedValue(
        new Response(JSON.stringify({ isVerified: false }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      const middleware = withApiMiddleware(handler);

      const revokedToken = await signGuestInviteSessionToken({
        code: 'REVOKED1',
        guestName: 'Former Guest',
      });
      const req = new NextRequest('http://localhost/api/registry/session', {
        headers: {
          cookie: `${GUEST_INVITE_COOKIE}=${revokedToken}`,
        },
      });

      const res = await middleware(req, {});
      expect(res.status).toBe(200);
      expect(handler).toHaveBeenCalledTimes(1);

      const guestSessionReq = new NextRequest('http://localhost/api/guest/session', {
        headers: {
          cookie: `${GUEST_INVITE_COOKIE}=${revokedToken}`,
        },
      });
      const guestSessionRes = await middleware(guestSessionReq, {});
      expect(guestSessionRes.status).toBe(200);
      expect(handler).toHaveBeenCalledTimes(2);
    });

    test('reuses verified guest_invite_session across middleware and downstream handler without repeating database lookup', async () => {
      mockFindUnique.mockResolvedValue({
        id: 'active-inv-1',
        code: 'REUSE2026',
        guestName: 'Reusable Session Guest',
        isSample: false,
      });

      const handler = jest.fn(async (incomingReq: NextRequest) => {
        const session = await getGuestInviteSession(incomingReq);
        return new Response(JSON.stringify({ code: session?.code }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

      const middleware = withApiMiddleware(handler);
      const validToken = await signGuestInviteSessionToken({
        code: 'REUSE2026',
        guestName: 'Reusable Session Guest',
      });
      const req = new NextRequest('http://localhost/api/registry/contribute', {
        method: 'POST',
        headers: {
          cookie: `${GUEST_INVITE_COOKIE}=${validToken}`,
        },
      });

      const res = await middleware(req, {});
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.code).toBe('REUSE2026');
      expect(mockFindUnique).toHaveBeenCalledTimes(1);
    });
  });

  describe('Per-IP Concurrent Auth Serialization & Bounded Queue Shedding', () => {
    beforeEach(() => {
      resetRateLimitsForTesting();
    });

    test('sending 30 concurrent failed logins from one IP invokes the handler 5 times and returns 25 HTTP 429 responses', async () => {
      const attackerHeaders = createVerifiedSocketIpHeaders('203.0.113.199');
      const handler = jest.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return new Response(JSON.stringify({ success: false, error: 'Invalid credentials' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      });

      const middleware = withApiMiddleware(handler);

      const responses = await Promise.all(
        Array.from({ length: 30 }, () =>
          middleware(
            new NextRequest('http://localhost/api/guest/login', {
              method: 'POST',
              headers: attackerHeaders,
            }),
            {}
          )
        )
      );

      expect(handler).toHaveBeenCalledTimes(5);
      const statusCounts = responses.reduce<Record<number, number>>((acc, res) => {
        acc[res.status] = (acc[res.status] ?? 0) + 1;
        return acc;
      }, {});
      expect(statusCounts[401]).toBe(5);
      expect(statusCounts[429]).toBe(25);

      // Unrelated client IP can still authenticate concurrently without interference
      const legitimateHeaders = createVerifiedSocketIpHeaders('203.0.113.200');
      const validHandler = jest.fn(async () =>
        new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      const validMiddleware = withApiMiddleware(validHandler);
      const validRes = await validMiddleware(
        new NextRequest('http://localhost/api/guest/login', {
          method: 'POST',
          headers: legitimateHeaders,
        }),
        {}
      );
      expect(validRes.status).toBe(200);
      expect(validHandler).toHaveBeenCalledTimes(1);
    });

    test('exempts HTTP 400 and disambiguation_required responses on POST /api/guest/name-lookup from AuthLockout while still counting 404 failures', async () => {
      const clientHeaders = createVerifiedSocketIpHeaders('203.0.113.210');

      const badReqMiddleware = withApiMiddleware(async () =>
        new Response(JSON.stringify({ success: false, error: 'Validation error' }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        })
      );
      for (let i = 0; i < 6; i += 1) {
        const res = await badReqMiddleware(
          new NextRequest('http://localhost/api/guest/name-lookup', {
            method: 'POST',
            headers: clientHeaders,
          }),
          {}
        );
        expect(res.status).toBe(400);
      }

      const disambigMiddleware = withApiMiddleware(async () =>
        new Response(
          JSON.stringify({
            success: false,
            status: 'disambiguation_required',
            requiresVerifier: true,
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        )
      );
      for (let i = 0; i < 6; i += 1) {
        const res = await disambigMiddleware(
          new NextRequest('http://localhost/api/guest/name-lookup', {
            method: 'POST',
            headers: clientHeaders,
          }),
          {}
        );
        expect(res.status).toBe(200);
      }

      const notFoundMiddleware = withApiMiddleware(async () =>
        new Response(JSON.stringify({ success: false, error: 'Not found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        })
      );
      for (let i = 0; i < 5; i += 1) {
        const res = await notFoundMiddleware(
          new NextRequest('http://localhost/api/guest/name-lookup', {
            method: 'POST',
            headers: clientHeaders,
          }),
          {}
        );
        expect(res.status).toBe(404);
      }

      const lockedRes = await notFoundMiddleware(
        new NextRequest('http://localhost/api/guest/name-lookup', {
          method: 'POST',
          headers: clientHeaders,
        }),
        {}
      );
      expect(lockedRes.status).toBe(429);
    });
  });

  describe('apiJson Direct Passthrough', () => {
    const prismaWithInvite = prisma as unknown as {
      invitationCode?: {
        findUnique?: jest.Mock;
      };
    };
    let originalInvitationCode: typeof prismaWithInvite.invitationCode;
    let mockFindUnique: jest.Mock;

    beforeEach(() => {
      resetRateLimitsForTesting();
      originalInvitationCode = prismaWithInvite.invitationCode;
      mockFindUnique = jest.fn();
      prismaWithInvite.invitationCode = {
        findUnique: mockFindUnique,
      };
    });

    afterEach(() => {
      prismaWithInvite.invitationCode = originalInvitationCode;
    });

    test('skips response.json(), preserves custom headers and Set-Cookie, and sets x-api-version: v2 on tagged 2xx responses', async () => {
      let jsonSpy: jest.SpyInstance | undefined;
      const middleware = withApiMiddleware(async () => {
        const res = apiJson(
          { success: true, data: [{ id: '1', name: 'Row 1' }] },
          {
            status: 201,
            headers: {
              'X-Total-Count': '42',
              'Cache-Control': 'private, max-age=300',
            },
          }
        );
        res.cookies.set('custom_session', 'abc123');
        jsonSpy = jest.spyOn(res, 'json');
        return res;
      });

      const req = new NextRequest('http://localhost/api/photos');
      const res = await middleware(req, {});

      expect(res.status).toBe(201);
      expect(jsonSpy).not.toHaveBeenCalled();
      expect(res.headers.get('x-api-version')).toBe('v2');
      expect(res.headers.get('X-Total-Count')).toBe('42');
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
      expect(res.headers.get('Vary')).toBe('Cookie');
      expect(res.headers.get('set-cookie') || '').toContain('custom_session=abc123');

      const body = await res.json();
      expect(body).toEqual({
        success: true,
        data: [{ id: '1', name: 'Row 1' }],
      });
    });

    test('expires revoked guest invite cookies on tagged 2xx apiJson responses when fallback auth is active', async () => {
      mockFindUnique.mockResolvedValue(null);
      let jsonSpy: jest.SpyInstance | undefined;

      const middleware = withApiMiddleware(async () => {
        const res = apiJson({ success: true, photos: [] });
        jsonSpy = jest.spyOn(res, 'json');
        return res;
      });

      const revokedToken = await signGuestInviteSessionToken({
        code: 'REVOKED_TAGGED',
        guestName: 'Former Guest',
      });
      const guestToken = await signGuestToken({
        guest: true,
        exp: Date.now() + 60_000,
      });

      const req = new NextRequest('http://localhost/api/photos', {
        headers: {
          cookie: `${GUEST_INVITE_COOKIE}=${revokedToken}; ${GUEST_COOKIE}=${guestToken}`,
        },
      });

      const res = await middleware(req, {});
      expect(res.status).toBe(200);
      expect(jsonSpy).not.toHaveBeenCalled();
      expect(res.headers.get('x-api-version')).toBe('v2');
      const setCookie = res.headers.get('set-cookie') || '';
      expect(setCookie).toContain(`${GUEST_INVITE_COOKIE}=`);
      expect(setCookie).toContain('Max-Age=0');
    });

    test('wraps untagged 2xx responses without a success field into { success: true, data }', async () => {
      const middleware = withApiMiddleware(async () =>
        new Response(JSON.stringify([{ id: 'item-1' }]), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'X-Custom-Header': 'kept',
          },
        })
      );

      const req = new NextRequest('http://localhost/api/photos');
      const res = await middleware(req, {});

      expect(res.status).toBe(200);
      expect(res.headers.get('x-api-version')).toBe('v2');
      expect(res.headers.get('X-Custom-Header')).toBe('kept');
      const body = await res.json();
      expect(body).toEqual({
        success: true,
        data: [{ id: 'item-1' }],
      });
    });

    test('still normalizes 4xx and sanitizes 5xx tagged apiJson responses in production', async () => {
      const originalEnv = process.env.NODE_ENV;
      (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
      try {
        const error500Middleware = withApiMiddleware(async () =>
          apiJson(
            { success: false, error: 'Sensitive SQL stack trace' },
            { status: 500 }
          )
        );
        const res500 = await error500Middleware(
          new NextRequest('http://localhost/api/photos'),
          {}
        );
        expect(res500.status).toBe(500);
        const body500 = await res500.json();
        expect(body500.success).toBe(false);
        expect(body500.error).toBe('An unexpected error occurred. Please try again later.');
        expect(typeof body500.referenceId).toBe('string');
        expect(body500.error).not.toContain('Sensitive SQL');

        const error400Middleware = withApiMiddleware(async () =>
          apiJson(
            { success: false, message: 'Bad request input', extraInternalField: 'stripped' },
            { status: 400 }
          )
        );
        const res400 = await error400Middleware(
          new NextRequest('http://localhost/api/photos'),
          {}
        );
        expect(res400.status).toBe(400);
        const body400 = await res400.json();
        expect(body400).toEqual({
          success: false,
          error: 'Bad request input',
        });
      } finally {
        (process.env as Record<string, string | undefined>).NODE_ENV = originalEnv;
      }
    });

    test('honors skipAuthLockout metadata on tagged POST /api/guest/name-lookup disambiguation without calling response.json(), while counting tagged 200 logins and 404 failures', async () => {
      const clientHeaders = createVerifiedSocketIpHeaders('203.0.113.215');
      let jsonCallCount = 0;

      const disambigMiddleware = withApiMiddleware(async () => {
        const res = apiJson(
          {
            success: false,
            status: 'disambiguation_required',
            requiresVerifier: true,
          },
          { status: 200, skipAuthLockout: true }
        );
        const origJson = res.json.bind(res);
        res.json = () => {
          jsonCallCount += 1;
          return origJson();
        };
        return res;
      });

      for (let i = 0; i < 6; i += 1) {
        const res = await disambigMiddleware(
          new NextRequest('http://localhost/api/guest/name-lookup', {
            method: 'POST',
            headers: clientHeaders,
          }),
          {}
        );
        expect(res.status).toBe(200);
        expect(res.headers.get('x-api-version')).toBe('v2');
      }
      expect(jsonCallCount).toBe(0);

      // Tagged 200 authenticated responses without skipAuthLockout still count toward AuthLockout
      const authMiddleware = withApiMiddleware(async () =>
        apiJson({ success: true, status: 'authenticated', valid: true }, { status: 200 })
      );
      for (let i = 0; i < 3; i += 1) {
        const res = await authMiddleware(
          new NextRequest('http://localhost/api/guest/name-lookup', {
            method: 'POST',
            headers: clientHeaders,
          }),
          {}
        );
        expect(res.status).toBe(200);
      }

      // Two 404 failures exhaust the remaining 2 attempts of the 5-attempt lockout
      const notFoundMiddleware = withApiMiddleware(async () =>
        new Response(JSON.stringify({ success: false, error: 'Not found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        })
      );
      for (let i = 0; i < 2; i += 1) {
        const res = await notFoundMiddleware(
          new NextRequest('http://localhost/api/guest/name-lookup', {
            method: 'POST',
            headers: clientHeaders,
          }),
          {}
        );
        expect(res.status).toBe(404);
      }

      const lockedRes = await notFoundMiddleware(
        new NextRequest('http://localhost/api/guest/name-lookup', {
          method: 'POST',
          headers: clientHeaders,
        }),
        {}
      );
      expect(lockedRes.status).toBe(429);
    });
  });

  describe('Null-body 304/204 response pass-through', () => {
    test('passes through 304 Not Modified with empty body while preserving ETag and setting x-api-version', async () => {
      const handler = jest.fn().mockImplementation(async () => {
        return new Response(null, {
          status: 304,
          headers: {
            ETag: 'W/"abc123"',
            'Cache-Control': 'no-cache',
          },
        });
      });

      const middleware = withApiMiddleware(handler);
      const res = await middleware(new NextRequest('http://localhost/api/photos'), {});

      expect(res.status).toBe(304);
      expect(res.headers.get('etag')).toBe('W/"abc123"');
      expect(res.headers.get('cache-control')).toBe('no-cache');
      expect(res.headers.get('x-api-version')).toBe('v2');
      expect(await res.text()).toBe('');
    });

    test('passes through 204 No Content with empty body and sets x-api-version', async () => {
      const handler = jest.fn().mockImplementation(async () => {
        return new Response(null, {
          status: 204,
          headers: {
            'x-custom-header': 'preserved',
          },
        });
      });

      const middleware = withApiMiddleware(handler);
      const res = await middleware(new NextRequest('http://localhost/api/photos'), {});

      expect(res.status).toBe(204);
      expect(res.headers.get('x-custom-header')).toBe('preserved');
      expect(res.headers.get('x-api-version')).toBe('v2');
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(res.headers.get('vary')).toBe('Cookie');
      expect(await res.text()).toBe('');
    });
  });

  describe('Default Cache-Control and Vary: Cookie headers', () => {
    beforeEach(() => {
      resetRateLimitsForTesting();
    });

    test('applies Cache-Control: private, no-store and Vary: Cookie by default on standard JSON responses', async () => {
      const middleware = withApiMiddleware(async () =>
        NextResponse.json({ guest: 'Alice' })
      );

      const res = await middleware(new NextRequest('http://localhost/api/guest/address'), {});

      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(res.headers.get('vary')).toBe('Cookie');
    });

    test('applies Cache-Control: private, no-store and Vary: Cookie by default on apiJson responses without Cache-Control', async () => {
      const middleware = withApiMiddleware(async () =>
        apiJson({ success: true, items: [] })
      );

      const res = await middleware(new NextRequest('http://localhost/api/schedule'), {});

      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(res.headers.get('vary')).toBe('Cookie');
    });

    test('preserves explicit Cache-Control on apiJson and standard JSON responses when no Set-Cookie is emitted', async () => {
      const apiJsonMiddleware = withApiMiddleware(async () =>
        apiJson(
          { success: true, data: [] },
          {
            headers: {
              'Cache-Control': 'private, max-age=300',
              Vary: 'Accept-Encoding',
            },
          }
        )
      );

      const resNoCookie = await apiJsonMiddleware(new NextRequest('http://localhost/api/faqs'), {});
      expect(resNoCookie.headers.get('cache-control')).toBe('private, max-age=300');
      expect(resNoCookie.headers.get('vary')).toBe('Accept-Encoding');

      const resWithCookie = await apiJsonMiddleware(
        new NextRequest('http://localhost/api/faqs', {
          headers: { cookie: 'guest_auth=signed' },
        }),
        {}
      );
      expect(resWithCookie.headers.get('cache-control')).toBe('private, max-age=300');
      expect(resWithCookie.headers.get('vary')).toBe('Accept-Encoding, Cookie');

      const standardMiddleware = withApiMiddleware(async () => {
        const res = NextResponse.json({ temp: 72 });
        res.headers.set('Cache-Control', 'private, max-age=1800');
        res.headers.set('Vary', 'Cookie');
        return res;
      });
      const weatherRes = await standardMiddleware(new NextRequest('http://localhost/api/weather'), {});
      expect(weatherRes.headers.get('cache-control')).toBe('private, max-age=1800');
      expect(weatherRes.headers.get('vary')).toBe('Cookie');
    });

    test('forces Cache-Control: private, no-store and Vary: Cookie when Set-Cookie is emitted even if handler set another Cache-Control', async () => {
      const middleware = withApiMiddleware(async () => {
        const res = NextResponse.json({ success: true });
        res.headers.set('Cache-Control', 'public, max-age=600');
        res.headers.set('Vary', 'Accept-Encoding');
        res.cookies.set('admin_session', 'token-123');
        return res;
      });

      const res = await middleware(new NextRequest('http://localhost/api/admin/login'), {});

      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(res.headers.get('vary')).toBe('Accept-Encoding, Cookie');
    });

    test('merges Cookie into Vary with case-insensitive deduplication while preserving existing tokens', async () => {
      const dedupMiddleware = withApiMiddleware(async () =>
        NextResponse.json(
          { ok: true },
          {
            headers: {
              Vary: 'Accept-Encoding, cookie, Origin',
            },
          }
        )
      );

      const dedupRes = await dedupMiddleware(new NextRequest('http://localhost/api/admin/me'), {});
      expect(dedupRes.headers.get('cache-control')).toBe('private, no-store');
      expect(dedupRes.headers.get('vary')).toBe('Accept-Encoding, cookie, Origin');

      const appendMiddleware = withApiMiddleware(async () =>
        NextResponse.json(
          { ok: true },
          {
            headers: {
              Vary: 'Accept-Encoding, RSC',
            },
          }
        )
      );

      const appendRes = await appendMiddleware(new NextRequest('http://localhost/api/admin/me'), {});
      expect(appendRes.headers.get('cache-control')).toBe('private, no-store');
      expect(appendRes.headers.get('vary')).toBe('Accept-Encoding, RSC, Cookie');
    });

    test('applies default Cache-Control: private, no-store and Vary: Cookie on attachment and non-JSON pass-through responses', async () => {
      const icsMiddleware = withApiMiddleware(async () =>
        new NextResponse('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n', {
          status: 200,
          headers: {
            'Content-Type': 'text/calendar; charset=utf-8',
            'Content-Disposition': 'attachment; filename="wedding.ics"',
          },
        })
      );

      const icsRes = await icsMiddleware(new NextRequest('http://localhost/api/schedule/ics'), {});
      expect(icsRes.status).toBe(200);
      expect(icsRes.headers.get('cache-control')).toBe('private, no-store');
      expect(icsRes.headers.get('vary')).toBe('Cookie');

      const backupMiddleware = withApiMiddleware(async () =>
        new NextResponse('{"guests":[]}', {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Content-Disposition': 'attachment; filename="wedding-backup.json"',
          },
        })
      );

      const adminToken = await signAdminToken({
        isAdmin: true,
        iat: Date.now(),
      });
      const backupRes = await backupMiddleware(
        new NextRequest('http://localhost/api/admin/maintenance/export', {
          headers: {
            cookie: `${ADMIN_COOKIE}=${adminToken}`,
          },
        }),
        {}
      );
      expect(backupRes.status).toBe(200);
      expect(backupRes.headers.get('cache-control')).toBe('private, no-store');
      expect(backupRes.headers.get('vary')).toBe('Cookie');
    });

    test('applies Cache-Control: private, no-store and Vary: Cookie on ApiError, unhandled 500, 403 origin violation, and 429 rate-limit responses', async () => {
      const apiErrMiddleware = withApiMiddleware(async () => {
        throw new ApiError(400, 'Bad input');
      });
      const apiErrRes = await apiErrMiddleware(new NextRequest('http://localhost/api/rsvp/draft'), {});
      expect(apiErrRes.status).toBe(400);
      expect(apiErrRes.headers.get('cache-control')).toBe('private, no-store');
      expect(apiErrRes.headers.get('vary')).toBe('Cookie');

      const unhandledMiddleware = withApiMiddleware(async () => {
        throw new Error('Boom');
      });
      const unhandledRes = await unhandledMiddleware(new NextRequest('http://localhost/api/rsvp/draft'), {});
      expect(unhandledRes.status).toBe(500);
      expect(unhandledRes.headers.get('cache-control')).toBe('private, no-store');
      expect(unhandledRes.headers.get('vary')).toBe('Cookie');

      const originMiddleware = withApiMiddleware(async () => NextResponse.json({ ok: true }));
      const originRes = await originMiddleware(
        new NextRequest('http://localhost/api/rsvp/draft', {
          method: 'POST',
          headers: {
            origin: 'https://evil.example.com',
            host: 'localhost',
          },
        }),
        {}
      );
      expect(originRes.status).toBe(403);
      expect(originRes.headers.get('cache-control')).toBe('private, no-store');
      expect(originRes.headers.get('vary')).toBe('Cookie');

      const limitedMiddleware = withApiMiddleware(async () => NextResponse.json({ ok: true }), {
        limit: 1,
        windowMs: 60_000,
        keyPrefix: 'cache-header-limit-test',
      });
      const clientHeaders = createVerifiedSocketIpHeaders('203.0.113.250');
      const firstOk = await limitedMiddleware(
        new NextRequest('http://localhost/api/rsvp/draft', { headers: clientHeaders }),
        {}
      );
      expect(firstOk.status).toBe(200);
      const rateLimited = await limitedMiddleware(
        new NextRequest('http://localhost/api/rsvp/draft', { headers: clientHeaders }),
        {}
      );
      expect(rateLimited.status).toBe(429);
      expect(rateLimited.headers.get('cache-control')).toBe('private, no-store');
      expect(rateLimited.headers.get('vary')).toBe('Cookie');
    });
  });

  describe('HEAD Null-Body Preservation, defaultHeaders, and /api/uploads/ Carve-out', () => {
    const prismaWithInvite = prisma as unknown as {
      invitationCode?: {
        findUnique?: jest.Mock;
      };
    };
    let originalInvitationCode: typeof prismaWithInvite.invitationCode;
    let mockFindUnique: jest.Mock;

    beforeEach(() => {
      resetRateLimitsForTesting();
      originalInvitationCode = prismaWithInvite.invitationCode;
      mockFindUnique = jest.fn();
      prismaWithInvite.invitationCode = {
        findUnique: mockFindUnique,
      };
    });

    afterEach(() => {
      prismaWithInvite.invitationCode = originalInvitationCode;
    });

    test('preserves a null body on HEAD responses across 200, 304, 400, 401, 404, and 429 statuses while applying defaultHeaders and Cache-Control: private, no-store on 429', async () => {
      const securityHeaders = {
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
        Vary: 'Cookie',
      };

      const statuses = [200, 304, 400, 401, 404];
      for (const status of statuses) {
        const handler = jest.fn().mockResolvedValue(
          new NextResponse(null, {
            status,
            headers: status === 200 || status === 304
              ? { ...securityHeaders, 'Cache-Control': 'private, no-cache' }
              : securityHeaders,
          })
        );
        const middleware = withApiMiddleware(handler, {
          preserveResponseBody: true,
          defaultHeaders: securityHeaders,
        });

        const res = await middleware(
          new NextRequest(`http://localhost/api/uploads/test-${status}.png`, {
            method: 'HEAD',
            headers: createVerifiedSocketIpHeaders(`203.0.113.${status % 250}`),
          }),
          {}
        );

        expect(res.status).toBe(status);
        expect(res.body ?? null).toBeNull();
        expect((await res.arrayBuffer()).byteLength).toBe(0);
        expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
        expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
        expect(res.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
      }

      // HEAD 429 rate-limit response must also have null body, defaultHeaders, and Cache-Control: private, no-store
      const handler = jest.fn().mockResolvedValue(
        new NextResponse(null, { status: 200, headers: securityHeaders })
      );
      const limitedMiddleware = withApiMiddleware(handler, {
        limit: 1,
        windowMs: 60_000,
        keyPrefix: 'head-429-test',
        preserveResponseBody: true,
        defaultHeaders: securityHeaders,
      });
      const clientHeaders = createVerifiedSocketIpHeaders('203.0.113.251');

      const first = await limitedMiddleware(
        new NextRequest('http://localhost/api/uploads/photo.jpg', {
          method: 'HEAD',
          headers: clientHeaders,
        }),
        {}
      );
      expect(first.status).toBe(200);
      expect(handler).toHaveBeenCalledTimes(1);

      const throttled = await limitedMiddleware(
        new NextRequest('http://localhost/api/uploads/photo.jpg', {
          method: 'HEAD',
          headers: clientHeaders,
        }),
        {}
      );
      expect(throttled.status).toBe(429);
      expect(throttled.body ?? null).toBeNull();
      expect((await throttled.arrayBuffer()).byteLength).toBe(0);
      expect(throttled.headers.get('Cache-Control')).toBe('private, no-store');
      expect(throttled.headers.get('Vary')).toBe('Cookie');
      expect(throttled.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(throttled.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
      expect(throttled.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
      expect(handler).toHaveBeenCalledTimes(1);
    });

    test('excludes /api/uploads/* and /uploads/* from generic invite-revocation pre-check so uploads route keeps granular public branding rules', async () => {
      mockFindUnique.mockResolvedValue(null);
      const handler = jest.fn().mockResolvedValue(
        new NextResponse(Buffer.from([1, 2, 3]), {
          status: 200,
          headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, no-cache' },
        })
      );
      const middleware = withApiMiddleware(handler, { preserveResponseBody: true });

      const revokedToken = await signGuestInviteSessionToken({
        code: 'REVOKED_UPLOAD',
        guestName: 'Former Guest',
      });

      for (const url of [
        'http://localhost/api/uploads/branding/og.png',
        'http://localhost/uploads/branding/og.png',
      ]) {
        const res = await middleware(
          new NextRequest(url, {
            headers: { cookie: `${GUEST_INVITE_COOKIE}=${revokedToken}` },
          }),
          {}
        );
        expect(res.status).toBe(200);
      }

      expect(handler).toHaveBeenCalledTimes(2);
      expect(mockFindUnique).not.toHaveBeenCalled();
    });
  });

  describe('Admin Session Revocation Enforcement on Non-Admin Routes', () => {
    const prismaWithMocks = prisma as unknown as {
      appConfig?: {
        findUnique?: jest.Mock;
        findFirst?: jest.Mock;
      };
      invitationCode?: {
        findUnique?: jest.Mock;
      };
    };
    let originalAppConfig: typeof prismaWithMocks.appConfig;
    let originalInvitationCode: typeof prismaWithMocks.invitationCode;
    let mockAppConfigFindUnique: jest.Mock;
    let mockInvitationFindUnique: jest.Mock;

    beforeEach(() => {
      resetRateLimitsForTesting();
      invalidateAppConfigCache();
      originalAppConfig = prismaWithMocks.appConfig;
      originalInvitationCode = prismaWithMocks.invitationCode;
      mockAppConfigFindUnique = jest.fn().mockResolvedValue({
        id: 'global',
        subdomain: null,
        adminSessionVersion: 2,
        guestSessionVersion: 1,
      });
      mockInvitationFindUnique = jest.fn().mockResolvedValue(null);
      prismaWithMocks.appConfig = {
        findUnique: mockAppConfigFindUnique,
        findFirst: mockAppConfigFindUnique,
      };
      prismaWithMocks.invitationCode = {
        findUnique: mockInvitationFindUnique,
      };
    });

    afterEach(() => {
      prismaWithMocks.appConfig = originalAppConfig;
      prismaWithMocks.invitationCode = originalInvitationCode;
      invalidateAppConfigCache();
    });

    test('rejects revoked admin_auth with HTTP 401, x-api-version: v2, and Max-Age=0 across guest-gated API routes without calling handler', async () => {
      const revokedAdminToken = await signAdminToken({
        isAdmin: true,
        sv: 1,
        iat: Date.now(),
      });

      const routes: Array<{ url: string; method: string }> = [
        { url: 'http://localhost/api/photos', method: 'GET' },
        { url: 'http://localhost/api/guest/photos/upload', method: 'POST' },
        { url: 'http://localhost/api/schedule', method: 'GET' },
      ];

      for (const route of routes) {
        const handler = jest.fn().mockResolvedValue(NextResponse.json({ ok: true }));
        const middleware = withApiMiddleware(handler);
        const req = new NextRequest(route.url, {
          method: route.method,
          headers: {
            cookie: `${ADMIN_COOKIE}=${revokedAdminToken}`,
          },
        });

        const res = await middleware(req, {});
        expect(res.status).toBe(401);
        expect(res.headers.get('x-api-version')).toBe('v2');
        expect(handler).not.toHaveBeenCalled();

        const body = await res.json();
        expect(body).toEqual({
          success: false,
          error: 'Unauthorized',
        });

        const setCookie = res.headers.get('set-cookie') || '';
        expect(setCookie).toContain(`${ADMIN_COOKIE}=`);
        expect(setCookie).toContain('Max-Age=0');
      }
    });

    test('rejects HEAD requests carrying only a revoked admin_auth cookie with HTTP 401, empty body, and Max-Age=0', async () => {
      const revokedAdminToken = await signAdminToken({
        isAdmin: true,
        sv: 1,
        iat: Date.now(),
      });
      const handler = jest.fn().mockResolvedValue(new NextResponse(null, { status: 200 }));
      const middleware = withApiMiddleware(handler);

      const req = new NextRequest('http://localhost/api/photos', {
        method: 'HEAD',
        headers: {
          cookie: `${ADMIN_COOKIE}=${revokedAdminToken}`,
        },
      });

      const res = await middleware(req, {});
      expect(res.status).toBe(401);
      expect(res.headers.get('x-api-version')).toBe('v2');
      expect(res.body ?? null).toBeNull();
      expect((await res.arrayBuffer()).byteLength).toBe(0);
      expect(handler).not.toHaveBeenCalled();

      const setCookie = res.headers.get('set-cookie') || '';
      expect(setCookie).toContain(`${ADMIN_COOKIE}=`);
      expect(setCookie).toContain('Max-Age=0');
    });

    test('expires __Host-admin_auth (and legacy unprefixed admin_auth when present) on HTTPS production 401 rejections', async () => {
      const handler = jest.fn().mockResolvedValue(NextResponse.json({ ok: true }));
      const middleware = withApiMiddleware(handler);

      const prevNodeEnv = process.env.NODE_ENV;
      const prevAdminSecret = process.env.ADMIN_SESSION_SECRET;
      (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
      process.env.ADMIN_SESSION_SECRET = 'prod-test-admin-session-secret-at-least-32-chars';
      try {
        const revokedAdminToken = await signAdminToken({
          isAdmin: true,
          sv: 1,
          iat: Date.now(),
        });

        const hostOnlyRes = await middleware(
          new NextRequest('https://wedding.example.com/api/photos', {
            headers: {
              cookie: `__Host-${ADMIN_COOKIE}=${revokedAdminToken}`,
            },
          }),
          {}
        );
        expect(hostOnlyRes.status).toBe(401);
        expect(handler).not.toHaveBeenCalled();
        const hostSetCookies =
          typeof hostOnlyRes.headers.getSetCookie === 'function'
            ? hostOnlyRes.headers.getSetCookie()
            : [hostOnlyRes.headers.get('set-cookie') || ''];
        expect(
          hostSetCookies.some(
            (header) => header.includes(`__Host-${ADMIN_COOKIE}=`) && header.includes('Max-Age=0')
          )
        ).toBe(true);

        const bothCookiesRes = await middleware(
          new NextRequest('https://wedding.example.com/api/schedule', {
            headers: {
              cookie: `__Host-${ADMIN_COOKIE}=${revokedAdminToken}; ${ADMIN_COOKIE}=${revokedAdminToken}`,
            },
          }),
          {}
        );
        expect(bothCookiesRes.status).toBe(401);
        const bothSetCookies =
          typeof bothCookiesRes.headers.getSetCookie === 'function'
            ? bothCookiesRes.headers.getSetCookie()
            : [bothCookiesRes.headers.get('set-cookie') || ''];
        expect(
          bothSetCookies.some(
            (header) => header.includes(`__Host-${ADMIN_COOKIE}=`) && header.includes('Max-Age=0')
          )
        ).toBe(true);
        expect(
          bothSetCookies.some(
            (header) =>
              header.startsWith(`${ADMIN_COOKIE}=`) && header.includes('Max-Age=0')
          )
        ).toBe(true);
      } finally {
        (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
        if (prevAdminSecret === undefined) {
          delete process.env.ADMIN_SESSION_SECRET;
        } else {
          process.env.ADMIN_SESSION_SECRET = prevAdminSecret;
        }
      }
    });

    test('allows revoked admin_auth to coexist with valid guest_auth or active guest_invite_session while expiring revoked admin_auth across JSON, apiJson, non-JSON, HEAD, and error responses', async () => {
      const revokedAdminToken = await signAdminToken({
        isAdmin: true,
        sv: 1,
        iat: Date.now(),
      });
      const validGuestToken = await signGuestToken({
        guest: true,
        sv: 1,
        exp: Date.now() + 60_000,
      });
      const validInviteToken = await signGuestInviteSessionToken({
        code: 'ACTIVE2026',
        guestName: 'Active Guest',
      });
      mockInvitationFindUnique.mockResolvedValue({
        id: 'inv-active-1',
        code: 'ACTIVE2026',
        guestName: 'Active Guest',
        isSample: false,
        sessionVersion: 1,
      });

      const guestCookieHeader = `${ADMIN_COOKIE}=${revokedAdminToken}; ${GUEST_COOKIE}=${validGuestToken}`;
      const inviteCookieHeader = `${ADMIN_COOKIE}=${revokedAdminToken}; ${GUEST_INVITE_COOKIE}=${validInviteToken}`;

      // 1. Standard JSON response with valid guest_auth fallback
      const jsonHandler = jest.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      const jsonRes = await withApiMiddleware(jsonHandler)(
        new NextRequest('http://localhost/api/photos', {
          headers: { cookie: guestCookieHeader },
        }),
        {}
      );
      expect(jsonRes.status).toBe(200);
      expect(jsonHandler).toHaveBeenCalledTimes(1);
      expect(jsonRes.headers.get('set-cookie') || '').toContain(`${ADMIN_COOKIE}=`);
      expect(jsonRes.headers.get('set-cookie') || '').toContain('Max-Age=0');

      // 2. Tagged apiJson response with active guest_invite_session fallback
      const apiJsonRes = await withApiMiddleware(async () =>
        apiJson({ success: true, items: [] })
      )(
        new NextRequest('http://localhost/api/schedule', {
          headers: { cookie: inviteCookieHeader },
        }),
        {}
      );
      expect(apiJsonRes.status).toBe(200);
      expect(apiJsonRes.headers.get('set-cookie') || '').toContain(`${ADMIN_COOKIE}=`);
      expect(apiJsonRes.headers.get('set-cookie') || '').toContain('Max-Age=0');

      // 3. Non-JSON pass-through response
      const csvRes = await withApiMiddleware(async () =>
        new Response('id,name\n1,Guest', {
          status: 200,
          headers: { 'content-type': 'text/csv' },
        })
      )(
        new NextRequest('http://localhost/api/rsvp/export', {
          headers: { cookie: guestCookieHeader },
        }),
        {}
      );
      expect(csvRes.status).toBe(200);
      expect(csvRes.headers.get('set-cookie') || '').toContain(`${ADMIN_COOKIE}=`);
      expect(csvRes.headers.get('set-cookie') || '').toContain('Max-Age=0');

      // 4. HEAD pass-through response
      const headRes = await withApiMiddleware(async () =>
        new NextResponse(null, { status: 200 })
      )(
        new NextRequest('http://localhost/api/photos', {
          method: 'HEAD',
          headers: { cookie: guestCookieHeader },
        }),
        {}
      );
      expect(headRes.status).toBe(200);
      expect(headRes.body ?? null).toBeNull();
      expect(headRes.headers.get('set-cookie') || '').toContain(`${ADMIN_COOKIE}=`);
      expect(headRes.headers.get('set-cookie') || '').toContain('Max-Age=0');

      // 5. Operational 4xx ApiError response
      const apiErrRes = await withApiMiddleware(async () => {
        throw new ApiError(403, 'Forbidden action');
      })(
        new NextRequest('http://localhost/api/photos', {
          headers: { cookie: guestCookieHeader },
        }),
        {}
      );
      expect(apiErrRes.status).toBe(403);
      expect(apiErrRes.headers.get('set-cookie') || '').toContain(`${ADMIN_COOKIE}=`);
      expect(apiErrRes.headers.get('set-cookie') || '').toContain('Max-Age=0');

      // 6. Unhandled 500 error response
      const err500Res = await withApiMiddleware(async () => {
        throw new Error('Unexpected failure');
      })(
        new NextRequest('http://localhost/api/photos', {
          headers: { cookie: guestCookieHeader },
        }),
        {}
      );
      expect(err500Res.status).toBe(500);
      expect(err500Res.headers.get('set-cookie') || '').toContain(`${ADMIN_COOKIE}=`);
      expect(err500Res.headers.get('set-cookie') || '').toContain('Max-Age=0');
    });

    test('allows active non-revoked admin_auth cookie on guest-gated APIs without clearing the cookie', async () => {
      const activeAdminToken = await signAdminToken({
        isAdmin: true,
        sv: 2,
        iat: Date.now(),
      });
      const handler = jest.fn().mockResolvedValue(
        apiJson({ success: true, photos: [] })
      );
      const middleware = withApiMiddleware(handler);

      const res = await middleware(
        new NextRequest('http://localhost/api/photos', {
          headers: {
            cookie: `${ADMIN_COOKIE}=${activeAdminToken}`,
          },
        }),
        {}
      );

      expect(res.status).toBe(200);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(res.headers.get('set-cookie')).toBeNull();
    });

    test('avoids database lookups for anonymous requests and preserves excluded API path exemptions', async () => {
      const handler = jest.fn().mockResolvedValue(apiJson({ success: true }));
      const middleware = withApiMiddleware(handler);

      const anonRes = await middleware(new NextRequest('http://localhost/api/photos'), {});
      expect(anonRes.status).toBe(200);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(mockAppConfigFindUnique).not.toHaveBeenCalled();

      const revokedAdminToken = await signAdminToken({
        isAdmin: true,
        sv: 1,
        iat: Date.now(),
      });
      const excludedRes = await middleware(
        new NextRequest('http://localhost/api/admin/me', {
          headers: { cookie: `${ADMIN_COOKIE}=${revokedAdminToken}` },
        }),
        {}
      );
      expect(excludedRes.status).toBe(200);
      expect(handler).toHaveBeenCalledTimes(2);
      expect(mockAppConfigFindUnique).not.toHaveBeenCalled();
    });

    test('remains compatible with partial Jest mocks of @/core/auth/auth.server omitting getRawSignedAdminSession and clearAdminAuthCookie', async () => {
      await jest.isolateModulesAsync(async () => {
        jest.doMock('@/core/auth/auth.server', () => ({
          isAdminRequest: jest.fn().mockResolvedValue(false),
        }));

        const { withApiMiddleware: isolatedMiddleware } = await import('../withApiMiddleware');
        const handler = jest.fn().mockResolvedValue(NextResponse.json({ ok: true }));
        const wrapped = isolatedMiddleware(handler);

        const res = await wrapped(
          new NextRequest('http://localhost/api/photos', {
            headers: { cookie: `${ADMIN_COOKIE}=any-token` },
          }),
          {}
        );

        expect(res.status).toBe(200);
        expect(handler).toHaveBeenCalledTimes(1);
      });

      await jest.isolateModulesAsync(async () => {
        jest.doMock('@/core/auth/auth.server', () => ({
          isAdminRequest: jest.fn().mockResolvedValue(false),
          getRawSignedAdminSession: jest.fn().mockResolvedValue({ isAdmin: true, sv: 1 }),
        }));

        const { withApiMiddleware: isolatedMiddleware } = await import('../withApiMiddleware');
        const handler = jest.fn().mockResolvedValue(NextResponse.json({ ok: true }));
        const wrapped = isolatedMiddleware(handler);

        const res = await wrapped(
          new NextRequest('http://localhost/api/photos', {
            headers: { cookie: `${ADMIN_COOKIE}=revoked-token` },
          }),
          {}
        );

        expect(res.status).toBe(401);
        expect(handler).not.toHaveBeenCalled();
        const setCookie = res.headers.get('set-cookie') || '';
        expect(setCookie).toContain(`${ADMIN_COOKIE}=`);
        expect(setCookie).toContain('Max-Age=0');
      });
    });
  });
});
