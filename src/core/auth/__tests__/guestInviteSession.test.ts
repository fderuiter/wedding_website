/** @jest-environment node */

import { NextRequest } from 'next/server';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import {
  GUEST_INVITE_COOKIE,
  PRIVATE_SESSION_HEADERS,
  enforceActiveGuestPageSession,
  getGuestInviteSession,
  issueGuestInviteSession,
  signGuestInviteSessionToken,
  verifyGuestInviteSessionToken,
} from '../guestInviteSession';
import { buildGuestWorkspaceBootstrap } from '@/lib/guestPortalBootstrap';
import { getHydratedGuestInvitation } from '@/lib/requestContext';
import {
  GUEST_CALLBACK_URL_HEADER,
  GUEST_GATED_PAGE_HEADER,
  GUEST_HEADER_SIGNATURE_HEADER,
  signGuestInternalHeaders,
} from '../guestHeaderSignature';
import { prisma } from '@/lib/prisma';
import { env } from '@/env';
import { base64urlEncode, hmacSha256 } from '@/utils/crypto';

jest.mock('next/headers', () => ({
  cookies: jest.fn(),
  headers: jest.fn(),
}));

jest.mock('@/lib/guestPortalBootstrap', () => ({
  buildGuestWorkspaceBootstrap: jest.fn(),
}));

jest.mock('next/navigation', () => ({
  redirect: jest.fn((url: string) => {
    const err = new Error(`NEXT_REDIRECT:${url}`) as Error & { digest?: string };
    err.digest = `NEXT_REDIRECT;replace;${url};307;`;
    throw err;
  }),
}));

describe('guestInviteSession', () => {
  it('signs and verifies a valid guest invite token', async () => {
    const token = await signGuestInviteSessionToken({
      code: 'WEDDING2026',
      guestName: 'Jane Doe',
    });

    expect(typeof token).toBe('string');

    const payload = await verifyGuestInviteSessionToken(token);
    expect(payload).not.toBeNull();
    expect(payload?.code).toBe('WEDDING2026');
    expect(payload?.guestName).toBe('Jane Doe');
  });

  it('rejects tokens signed with the shared guest passcode', async () => {
    const payload = {
      code: 'FORGED2026',
      guestName: 'Impostor Guest',
      iat: Date.now(),
      exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    };
    const data = base64urlEncode(JSON.stringify(payload));
    const forgedSignature = await hmacSha256(env.GUEST_PASSCODE, data);
    const forgedToken = `${data}.${forgedSignature}`;

    const verified = await verifyGuestInviteSessionToken(forgedToken);
    expect(verified).toBeNull();
  });

  it('rejects tokens signed with process.env.GUEST_PASSCODE fallback', async () => {
    const passcode = process.env.GUEST_PASSCODE || 'wedding2026';
    const payload = {
      code: 'ATTACKER_CODE',
      guestName: 'Attacker Name',
      iat: Date.now(),
      exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    };
    const data = base64urlEncode(JSON.stringify(payload));
    const forgedSignature = await hmacSha256(passcode, data);
    const forgedToken = `${data}.${forgedSignature}`;

    const verified = await verifyGuestInviteSessionToken(forgedToken);
    expect(verified).toBeNull();
  });

  it('throws an error if GUEST_SESSION_SECRET is configured to match GUEST_PASSCODE', async () => {
    const originalSecret = process.env.GUEST_SESSION_SECRET;
    try {
      process.env.GUEST_SESSION_SECRET = env.GUEST_PASSCODE;
      await expect(
        signGuestInviteSessionToken({
          code: 'WEDDING2026',
          guestName: 'Jane Doe',
        })
      ).rejects.toThrow('GUEST_SESSION_SECRET must not use the value of GUEST_PASSCODE');
    } finally {
      if (originalSecret !== undefined) {
        process.env.GUEST_SESSION_SECRET = originalSecret;
      } else {
        delete process.env.GUEST_SESSION_SECRET;
      }
    }
  });

  it('rejects tokens signed with default-guest-session-secret fallback when distinct secret is configured', async () => {
    const payload = {
      code: 'DEFAULT_ATTACK',
      guestName: 'Attacker Default',
      iat: Date.now(),
      exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    };
    const data = base64urlEncode(JSON.stringify(payload));
    const forgedSignature = await hmacSha256('default-guest-session-secret', data);
    const forgedToken = `${data}.${forgedSignature}`;

    const originalSecret = process.env.GUEST_SESSION_SECRET;
    try {
      process.env.GUEST_SESSION_SECRET = 'a-secure-production-secret-of-32-chars-or-more';
      const verified = await verifyGuestInviteSessionToken(forgedToken);
      expect(verified).toBeNull();
    } finally {
      if (originalSecret !== undefined) {
        process.env.GUEST_SESSION_SECRET = originalSecret;
      } else {
        delete process.env.GUEST_SESSION_SECRET;
      }
    }
  });

  describe('production environment secret enforcement', () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalSecret = process.env.GUEST_SESSION_SECRET;

    beforeEach(() => {
      (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    });

    afterEach(() => {
      (process.env as Record<string, string | undefined>).NODE_ENV = originalNodeEnv;
      if (originalSecret !== undefined) {
        process.env.GUEST_SESSION_SECRET = originalSecret;
      } else {
        delete process.env.GUEST_SESSION_SECRET;
      }
    });

    it('throws in production when GUEST_SESSION_SECRET is default-guest-session-secret', async () => {
      process.env.GUEST_SESSION_SECRET = 'default-guest-session-secret';
      await expect(
        signGuestInviteSessionToken({
          code: 'WEDDING2026',
          guestName: 'Jane Doe',
        })
      ).rejects.toThrow('GUEST_SESSION_SECRET must be configured with a distinct secret in production');
    });

    it('throws in production when GUEST_SESSION_SECRET has fewer than 32 characters', async () => {
      process.env.GUEST_SESSION_SECRET = 'short-secret-under-32-chars';
      await expect(
        signGuestInviteSessionToken({
          code: 'WEDDING2026',
          guestName: 'Jane Doe',
        })
      ).rejects.toThrow('GUEST_SESSION_SECRET must be at least 32 characters long in production');
    });

    it('succeeds in production when GUEST_SESSION_SECRET is at least 32 characters', async () => {
      process.env.GUEST_SESSION_SECRET = 'a-valid-production-secret-with-at-least-32-chars';
      const token = await signGuestInviteSessionToken({
        code: 'WEDDING2026',
        guestName: 'Jane Doe',
      });
      expect(typeof token).toBe('string');
      const payload = await verifyGuestInviteSessionToken(token);
      expect(payload?.code).toBe('WEDDING2026');
    });
  });

  it('returns null for an invalid or tampered token', async () => {
    const token = await signGuestInviteSessionToken({
      code: 'WEDDING2026',
      guestName: 'Jane Doe',
    });

    const tampered = token + 'extra';
    const payload = await verifyGuestInviteSessionToken(tampered);
    expect(payload).toBeNull();
  });

  it('returns null for an expired token', async () => {
    const expiredToken = await signGuestInviteSessionToken({
      code: 'WEDDING2026',
      guestName: 'Jane Doe',
      iat: Date.now() - 100000,
      exp: Date.now() - 1000,
    });

    const payload = await verifyGuestInviteSessionToken(expiredToken);
    expect(payload).toBeNull();
  });

  describe('getGuestInviteSession active database record validation', () => {
    const prismaWithInvite = prisma as unknown as {
      invitationCode?: {
        findUnique?: jest.Mock;
        findFirst?: jest.Mock;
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
      delete process.env.STATIC_EXPORT;
    });

    it('returns the session payload when an active non-sample InvitationCode exists', async () => {
      mockFindUnique.mockResolvedValue({
        id: 'inv-active-1',
        code: 'ACTIVE2026',
        guestName: 'Taylor Household',
        isSample: false,
      });

      const token = await signGuestInviteSessionToken({
        code: 'ACTIVE2026',
        guestName: 'Taylor Household',
      });
      const req = new NextRequest('http://localhost/api/photos', {
        headers: { cookie: `${GUEST_INVITE_COOKIE}=${token}` },
      });

      const session = await getGuestInviteSession(req);
      expect(session).toEqual(
        expect.objectContaining({
          code: 'ACTIVE2026',
          guestName: 'Taylor Household',
        })
      );
      expect(mockFindUnique).toHaveBeenCalledWith({
        where: { code: 'ACTIVE2026', isSample: false },
      });
    });

    it('includes ordered household members only for GET /api/schedule and GET /api/guest/session?bootstrap=true', async () => {
      mockFindUnique.mockResolvedValue({
        id: 'inv-active-2',
        code: 'ROSTER2026',
        guestName: 'Rivera Household',
        isSample: false,
        members: [],
      });

      const token = await signGuestInviteSessionToken({
        code: 'ROSTER2026',
        guestName: 'Rivera Household',
      });

      await getGuestInviteSession(
        new NextRequest('http://localhost/api/schedule', {
          headers: { cookie: `${GUEST_INVITE_COOKIE}=${token}` },
        })
      );
      expect(mockFindUnique).toHaveBeenLastCalledWith({
        where: { code: 'ROSTER2026', isSample: false },
        include: {
          members: {
            orderBy: { displayOrder: 'asc' },
          },
        },
      });

      await getGuestInviteSession(
        new NextRequest('http://localhost/api/guest/session?bootstrap=true', {
          headers: { cookie: `${GUEST_INVITE_COOKIE}=${token}` },
        })
      );
      expect(mockFindUnique).toHaveBeenLastCalledWith({
        where: { code: 'ROSTER2026', isSample: false },
        include: {
          members: {
            orderBy: { displayOrder: 'asc' },
          },
        },
      });

      await getGuestInviteSession(
        new NextRequest('http://localhost/api/guest/session', {
          headers: { cookie: `${GUEST_INVITE_COOKIE}=${token}` },
        })
      );
      expect(mockFindUnique).toHaveBeenLastCalledWith({
        where: { code: 'ROSTER2026', isSample: false },
      });
    });

    it('returns null when the invitation record has been deleted', async () => {
      mockFindUnique.mockResolvedValue(null);

      const token = await signGuestInviteSessionToken({
        code: 'DELETED2026',
        guestName: 'Former Guest',
      });
      const req = new NextRequest('http://localhost/api/photos', {
        headers: { cookie: `${GUEST_INVITE_COOKIE}=${token}` },
      });

      const session = await getGuestInviteSession(req);
      expect(session).toBeNull();
    });

    it('returns null when the invitation code has been rotated to a new value', async () => {
      mockFindUnique.mockImplementation(async ({ where }: { where: { code: string; isSample: boolean } }) => {
        if (where.code === 'ROTATEDNEW' && where.isSample === false) {
          return {
            id: 'inv-rot-1',
            code: 'ROTATEDNEW',
            guestName: 'Rotated Guest',
            isSample: false,
          };
        }
        return null;
      });

      const oldToken = await signGuestInviteSessionToken({
        code: 'LEAKEDOLD',
        guestName: 'Rotated Guest',
      });
      const oldReq = new NextRequest('http://localhost/api/photos', {
        headers: { cookie: `${GUEST_INVITE_COOKIE}=${oldToken}` },
      });
      expect(await getGuestInviteSession(oldReq)).toBeNull();

      const newToken = await signGuestInviteSessionToken({
        code: 'ROTATEDNEW',
        guestName: 'Rotated Guest',
      });
      const newReq = new NextRequest('http://localhost/api/photos', {
        headers: { cookie: `${GUEST_INVITE_COOKIE}=${newToken}` },
      });
      expect(await getGuestInviteSession(newReq)).toEqual(
        expect.objectContaining({
          code: 'ROTATEDNEW',
          guestName: 'Rotated Guest',
        })
      );
    });

    it('returns null when the matching invitation record is flagged as sample data', async () => {
      mockFindUnique.mockResolvedValue({
        id: 'inv-sample-1',
        code: 'SMITH2026',
        guestName: 'Sample Guest',
        isSample: true,
      });

      const token = await signGuestInviteSessionToken({
        code: 'SMITH2026',
        guestName: 'Sample Guest',
      });
      const req = new NextRequest('http://localhost/api/photos', {
        headers: { cookie: `${GUEST_INVITE_COOKIE}=${token}` },
      });

      const session = await getGuestInviteSession(req);
      expect(session).toBeNull();
    });

    it('returns null when the matching invitation record has partyTags containing address-collection', async () => {
      mockFindUnique.mockResolvedValue({
        id: 'inv-collect-1',
        code: 'COLLECT26',
        guestName: 'Collector Household',
        isSample: false,
        partyTags: ['address-collection'],
      });

      const token = await signGuestInviteSessionToken({
        code: 'COLLECT26',
        guestName: 'Collector Household',
      });
      const req = new NextRequest('http://localhost/api/photos', {
        headers: { cookie: `${GUEST_INVITE_COOKIE}=${token}` },
      });

      const session = await getGuestInviteSession(req);
      expect(session).toBeNull();
    });

    it('skips database lookups and returns null during STATIC_EXPORT builds', async () => {
      process.env.STATIC_EXPORT = 'true';

      const token = await signGuestInviteSessionToken({
        code: 'ACTIVE2026',
        guestName: 'Taylor Household',
      });
      const req = new NextRequest('http://localhost/api/photos', {
        headers: { cookie: `${GUEST_INVITE_COOKIE}=${token}` },
      });

      const session = await getGuestInviteSession(req);
      expect(session).toBeNull();
      expect(mockFindUnique).not.toHaveBeenCalled();
    });

    it('memoizes verified invitation lookup within the same NextRequest without caching across distinct requests', async () => {
      mockFindUnique.mockResolvedValue({
        id: 'inv-memo-1',
        code: 'MEMO2026',
        guestName: 'Memoized Household',
        isSample: false,
      });

      const token = await signGuestInviteSessionToken({
        code: 'MEMO2026',
        guestName: 'Memoized Household',
      });
      const sameReq = new NextRequest('http://localhost/api/registry/contribute', {
        method: 'POST',
        headers: { cookie: `${GUEST_INVITE_COOKIE}=${token}` },
      });

      const [firstCall, secondCall] = await Promise.all([
        getGuestInviteSession(sameReq),
        getGuestInviteSession(sameReq),
      ]);
      const thirdCall = await getGuestInviteSession(sameReq);

      expect(firstCall?.code).toBe('MEMO2026');
      expect(secondCall?.code).toBe('MEMO2026');
      expect(thirdCall?.code).toBe('MEMO2026');
      expect(mockFindUnique).toHaveBeenCalledTimes(1);

      // Subsequent distinct request re-queries the database and sees revocation immediately
      mockFindUnique.mockResolvedValueOnce(null);
      const nextReq = new NextRequest('http://localhost/api/registry/contribute', {
        method: 'POST',
        headers: { cookie: `${GUEST_INVITE_COOKIE}=${token}` },
      });
      expect(await getGuestInviteSession(nextReq)).toBeNull();
      expect(mockFindUnique).toHaveBeenCalledTimes(2);
    });
  });

  describe('enforceActiveGuestPageSession redirect target construction', () => {
    const mockCookies = cookies as jest.MockedFunction<typeof cookies>;
    const mockHeaders = headers as jest.MockedFunction<typeof headers>;
    const mockRedirect = redirect as jest.MockedFunction<typeof redirect>;
    const mockFindUnique = prisma.invitationCode.findUnique as jest.Mock;

    beforeEach(() => {
      mockRedirect.mockClear();
      mockFindUnique.mockReset();
    });

    async function runRevokedSessionRedirect(callbackUrl: string | null): Promise<string | null> {
      const token = await signGuestInviteSessionToken({
        code: 'REVOKED2026',
        guestName: 'Revoked Guest',
      });
      mockFindUnique.mockResolvedValue(null);
      mockCookies.mockResolvedValue({
        get: (name: string) => (name === GUEST_INVITE_COOKIE ? { name, value: token } : undefined),
        getAll: (name?: string) =>
          !name || name === GUEST_INVITE_COOKIE ? [{ name: GUEST_INVITE_COOKIE, value: token }] : [],
        delete: jest.fn(),
      } as unknown as Awaited<ReturnType<typeof cookies>>);

      const headerMap = new Map<string, string>();
      if (callbackUrl !== null) {
        const sig = await signGuestInternalHeaders('1', callbackUrl);
        headerMap.set(GUEST_GATED_PAGE_HEADER, '1');
        headerMap.set(GUEST_CALLBACK_URL_HEADER, callbackUrl);
        if (sig) {
          headerMap.set(GUEST_HEADER_SIGNATURE_HEADER, sig);
        }
      }
      mockHeaders.mockResolvedValue({
        get: (key: string) => headerMap.get(key.toLowerCase()) ?? null,
      } as unknown as Awaited<ReturnType<typeof headers>>);

      mockRedirect.mockClear();
      try {
        await enforceActiveGuestPageSession();
        return null;
      } catch {
        return (mockRedirect.mock.calls[0]?.[0] as string | undefined) ?? null;
      }
    }

    it('preserves valid same-origin relative paths including query strings and hashes', async () => {
      expect(await runRevokedSessionRedirect('/photos')).toBe('/guest/login?callbackUrl=%2Fphotos');
      expect(await runRevokedSessionRedirect('/rsvp?tab=dinner#details')).toBe(
        '/guest/login?callbackUrl=%2Frsvp%3Ftab%3Ddinner%23details'
      );
    });

    it('falls back to /guest/login for unsafe callback URLs and skips redirecting on /guest/login routes', async () => {
      expect(await runRevokedSessionRedirect(null)).toBe('/guest/login');
      expect(await runRevokedSessionRedirect('')).toBe('/guest/login');
      expect(await runRevokedSessionRedirect('//evil.test')).toBe('/guest/login');
      expect(await runRevokedSessionRedirect('///evil.test')).toBe('/guest/login');
      expect(await runRevokedSessionRedirect('/\\evil.test')).toBe('/guest/login');
      expect(await runRevokedSessionRedirect('/\t/evil.test')).toBe('/guest/login');
      expect(await runRevokedSessionRedirect('/\n/evil.test')).toBe('/guest/login');
      expect(await runRevokedSessionRedirect('/\r/evil.test')).toBe('/guest/login');
      expect(await runRevokedSessionRedirect('https://evil.test')).toBe('/guest/login');
      expect(await runRevokedSessionRedirect('/rsvp/../guest/login')).toBe('/guest/login');
      expect(await runRevokedSessionRedirect('/guest/login#help')).toBe('/guest/login');

      // Excluded /guest/login callback routes avoid redirect loops altogether
      expect(await runRevokedSessionRedirect('/guest/login')).toBeNull();
      expect(await runRevokedSessionRedirect('/guest/login?callbackUrl=%2Frsvp')).toBeNull();
    });
  });

  describe('issueGuestInviteSession', () => {
    const prismaWithBroadcast = prisma as unknown as {
      broadcastRecipient?: { updateMany?: jest.Mock };
    };
    const originalBroadcastRecipient = prismaWithBroadcast.broadcastRecipient;
    const mockBuildBootstrap = buildGuestWorkspaceBootstrap as jest.Mock;
    let mockUpdateMany: jest.Mock;

    beforeEach(() => {
      mockUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
      prismaWithBroadcast.broadcastRecipient = { updateMany: mockUpdateMany };
      mockBuildBootstrap.mockReset();
      mockBuildBootstrap.mockResolvedValue({
        events: [],
        householdProfile: null,
        rsvpStatus: { isClosed: false, deadline: null, reason: null },
        plusOneAllocations: {},
        savedPlusOneNames: {},
        rsvpDraft: null,
        householdMembers: [],
        moduleVisibility: {},
      });
    });

    afterEach(() => {
      prismaWithBroadcast.broadcastRecipient = originalBroadcastRecipient;
    });

    it('exports standard private session cache headers', () => {
      expect(PRIVATE_SESSION_HEADERS).toEqual({
        'Cache-Control': 'private, no-store',
        Vary: 'Cookie',
      });
    });

    it('marks SENT broadcast recipients as VIEWED and signs a fresh token when no cookie is present', async () => {
      const req = new NextRequest('http://localhost/api/guest/login', { method: 'POST' });

      const result = await issueGuestInviteSession(
        { id: 'inv-100', code: 'FRESH2026', guestName: 'Jordan Lee' },
        req
      );

      expect(mockUpdateMany).toHaveBeenCalledTimes(1);
      expect(mockUpdateMany).toHaveBeenCalledWith({
        where: { invitationCodeId: 'inv-100', status: 'SENT' },
        data: { status: 'VIEWED' },
      });
      expect(result.bootstrap).toBeUndefined();
      expect(mockBuildBootstrap).not.toHaveBeenCalled();

      const verified = await verifyGuestInviteSessionToken(result.token);
      expect(verified).not.toBeNull();
      expect(verified?.code).toBe('FRESH2026');
      expect(verified?.guestName).toBe('Jordan Lee');
      expect(typeof verified?.iat).toBe('number');
      expect(typeof verified?.exp).toBe('number');
      expect((verified!.exp as number) - (verified!.iat as number)).toBe(7 * 24 * 60 * 60 * 1000);
    });

    it('skips broadcastRecipient update when invite.id is absent', async () => {
      const req = new NextRequest('http://localhost/api/guest/login', { method: 'POST' });

      const result = await issueGuestInviteSession(
        { code: 'NOID2026', guestName: 'Morgan Reid' },
        req
      );

      expect(mockUpdateMany).not.toHaveBeenCalled();
      const verified = await verifyGuestInviteSessionToken(result.token);
      expect(verified?.code).toBe('NOID2026');
    });

    it('rotates a matching verified guest_invite_session cookie by signing a fresh token with newer iat and active sv', async () => {
      const priorIat = Date.now() - 5000;
      const existingToken = await signGuestInviteSessionToken({
        code: 'reuse2026',
        guestName: 'Alex & Sam',
        sv: 2,
        iat: priorIat,
        exp: Date.now() + 60_000,
      });

      const req = new NextRequest('http://localhost/api/registry/validate-code', {
        method: 'POST',
        headers: {
          cookie: `${GUEST_INVITE_COOKIE}=${existingToken}`,
        },
      });

      const result = await issueGuestInviteSession(
        { id: 'inv-reuse', code: 'REUSE2026', guestName: 'Alex & Sam', sessionVersion: 2 },
        req
      );

      expect(result.token).not.toBe(existingToken);
      const verified = await verifyGuestInviteSessionToken(result.token);
      expect(verified?.code).toBe('REUSE2026');
      expect(verified?.sv).toBe(2);
      expect(verified?.iat).toBeGreaterThan(priorIat);
      expect(mockUpdateMany).toHaveBeenCalledTimes(1);
    });

    it('signs a new token when the existing cookie belongs to a different household or is invalid', async () => {
      const otherToken = await signGuestInviteSessionToken({
        code: 'OTHER2026',
        guestName: 'Other Household',
      });

      const mismatchReq = new NextRequest('http://localhost/api/guest/name-lookup', {
        method: 'POST',
        headers: {
          cookie: `${GUEST_INVITE_COOKIE}=${otherToken}`,
        },
      });

      const mismatchResult = await issueGuestInviteSession(
        { id: 'inv-new', code: 'TARGET2026', guestName: 'Target Household' },
        mismatchReq
      );

      expect(mismatchResult.token).not.toBe(otherToken);
      const verified = await verifyGuestInviteSessionToken(mismatchResult.token);
      expect(verified?.code).toBe('TARGET2026');
      expect(verified?.guestName).toBe('Target Household');

      const invalidReq = new NextRequest('http://localhost/api/guest/name-lookup', {
        method: 'POST',
        headers: {
          cookie: `${GUEST_INVITE_COOKIE}=not-a-valid-token`,
        },
      });

      const invalidResult = await issueGuestInviteSession(
        { id: 'inv-new', code: 'TARGET2026', guestName: 'Target Household' },
        invalidReq
      );
      expect(invalidResult.token).not.toBe('not-a-valid-token');
    });

    it('hydrates invitation context and builds workspace bootstrap when includeBootstrap is true', async () => {
      const callOrder: string[] = [];
      mockUpdateMany.mockImplementation(async () => {
        callOrder.push('broadcastUpdate');
        return { count: 1 };
      });
      mockBuildBootstrap.mockImplementation(async (code: string, req?: NextRequest) => {
        callOrder.push('bootstrap');
        const hydrated = getHydratedGuestInvitation(code, req);
        expect(hydrated).not.toBeNull();
        expect(hydrated?.code).toBe('BOOT2026');
        expect(hydrated?.guestName).toBe('Bootstrap Guest');
        return { guest: { code, guestName: 'Bootstrap Guest' } };
      });

      const req = new NextRequest('http://localhost/api/guest/name-lookup?bootstrap=1', {
        method: 'POST',
      });

      const result = await issueGuestInviteSession(
        {
          id: 'inv-boot',
          code: 'BOOT2026',
          guestName: 'Bootstrap Guest',
          email: 'boot@example.com',
        },
        req,
        { includeBootstrap: true }
      );

      expect(callOrder).toEqual(['broadcastUpdate', 'bootstrap']);
      expect(mockBuildBootstrap).toHaveBeenCalledWith('BOOT2026', req);
      expect(result.bootstrap).toEqual({
        guest: { code: 'BOOT2026', guestName: 'Bootstrap Guest' },
      });
      expect(result.token).toBeTruthy();
    });

    it('defers broadcastRecipient.updateMany via Next.js after() inside an active request scope', async () => {
      const runWithAfterScope = (
        globalThis as unknown as {
          __runWithAfterScope?: <T>(
            cb: () => Promise<T>
          ) => Promise<{ result: T; flush: () => Promise<void>; pendingCount: () => number }>;
        }
      ).__runWithAfterScope;
      expect(typeof runWithAfterScope).toBe('function');

      const req = new NextRequest('http://localhost/api/guest/login', { method: 'POST' });
      const { result, flush, pendingCount } = await runWithAfterScope!(async () =>
        issueGuestInviteSession(
          { id: 'inv-after-1', code: 'AFTER2026', guestName: 'Deferred Guest' },
          req
        )
      );

      expect(result.token).toBeTruthy();
      expect(mockUpdateMany).not.toHaveBeenCalled();
      expect(pendingCount()).toBe(1);

      await flush();

      expect(mockUpdateMany).toHaveBeenCalledTimes(1);
      expect(mockUpdateMany).toHaveBeenCalledWith({
        where: { invitationCodeId: 'inv-after-1', status: 'SENT' },
        data: { status: 'VIEWED' },
      });
    });

    it('suppresses broadcastRecipient.updateMany errors in both after() scope and inline fallback', async () => {
      const runWithAfterScope = (
        globalThis as unknown as {
          __runWithAfterScope?: <T>(
            cb: () => Promise<T>
          ) => Promise<{ result: T; flush: () => Promise<void>; pendingCount: () => number }>;
        }
      ).__runWithAfterScope;

      mockUpdateMany.mockRejectedValue(new Error('DB pool exhausted'));

      // 1. Inside active request scope (after() flush)
      const afterReq = new NextRequest('http://localhost/api/guest/login', { method: 'POST' });
      const { result: afterResult, flush } = await runWithAfterScope!(async () =>
        issueGuestInviteSession(
          { id: 'inv-err-after', code: 'ERRA2026', guestName: 'Resilient Guest' },
          afterReq
        )
      );
      expect(afterResult.token).toBeTruthy();
      await expect(flush()).resolves.toBeUndefined();
      expect(mockUpdateMany).toHaveBeenCalledTimes(1);

      // 2. Outside active request scope (inline fallback)
      const inlineReq = new NextRequest('http://localhost/api/guest/login', { method: 'POST' });
      const inlineResult = await issueGuestInviteSession(
        { id: 'inv-err-inline', code: 'ERRI2026', guestName: 'Inline Guest' },
        inlineReq
      );
      expect(inlineResult.token).toBeTruthy();
      expect(mockUpdateMany).toHaveBeenCalledTimes(2);
    });
  });
});
