/** @jest-environment node */

import fs from 'node:fs';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import {
  ADMIN_COOKIE,
  getVerifiedAdminSession,
  isAdminRequest,
  signAdminToken,
  verifyAdminToken,
} from '@/core/auth/auth.server';
import {
  GUEST_COOKIE,
  isGuestRequest,
  signGuestToken,
  verifyGuestToken,
} from '@/core/auth/guest.server';
import {
  GUEST_INVITE_COOKIE,
  getGuestInviteSession,
  issueGuestInviteSession,
  verifyGuestInviteSessionToken,
} from '@/core/auth/guestInviteSession';
import { enforceAdminPageSession } from '@/core/auth/adminPageGuard';
import { POST as postAdminLogin } from '@/app/api/admin/login/route';
import { POST as postAdminLogout } from '@/app/api/admin/logout/route';
import { POST as postAdminSetup } from '@/app/api/admin/setup/route';
import { POST as postGuestLogin } from '@/app/api/guest/login/route';
import { DELETE as deleteGuestSession } from '@/app/api/guest/session/route';
import { DELETE as deleteRegistrySession } from '@/app/api/registry/session/route';
import { prisma } from '@/lib/prisma';
import {
  APP_DEFAULTS,
  clearAppConfigCache,
  toPublicAppConfig,
} from '@/lib/config';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { resetRateLimitsForTesting } from '@/utils/rateLimit';
import { hashPassword } from '@/utils/password';
import { sanitizeDemoVersionData } from '@/utils/versionSnapshots';

jest.mock('next/navigation', () => ({
  redirect: jest.fn((url: string) => {
    const err = new Error(`NEXT_REDIRECT:${url}`) as Error & { digest?: string };
    err.digest = `NEXT_REDIRECT;replace;${url};307;`;
    throw err;
  }),
}));

jest.mock('next/headers', () => ({
  cookies: jest.fn(),
  headers: jest.fn().mockResolvedValue(new Headers()),
}));

jest.mock('@/lib/prisma', () => ({
  prisma: {
    appConfig: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      upsert: jest.fn(),
      updateMany: jest.fn(),
      create: jest.fn(),
    },
    invitationCode: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      updateMany: jest.fn(),
    },
    broadcastRecipient: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    snapshotVersion: {
      create: jest.fn().mockResolvedValue({ id: 'snap-1' }),
    },
    authLockout: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  },
}));

describe('Session token server-side revocation and login rotation', () => {
  const savedEnv = {
    ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
    ADMIN_SESSION_SECRET: process.env.ADMIN_SESSION_SECRET,
    ADMIN_SETUP_TOKEN: process.env.ADMIN_SETUP_TOKEN,
    GUEST_PASSCODE: process.env.GUEST_PASSCODE,
    GUEST_SESSION_SECRET: process.env.GUEST_SESSION_SECRET,
    MULTISITE_ENABLED: process.env.MULTISITE_ENABLED,
  };

  let dbAppConfig: Record<string, unknown>;
  let dbInvitations: Map<string, Record<string, unknown>>;

  beforeEach(async () => {
    jest.clearAllMocks();
    clearAppConfigCache();
    resetRateLimitsForTesting();

    process.env.ADMIN_PASSWORD = await hashPassword('AdminPass2026!');
    process.env.ADMIN_SESSION_SECRET = 'test-admin-session-secret-at-least-32-characters-long';
    process.env.ADMIN_SETUP_TOKEN = 'test-setup-token-16-chars-min';
    process.env.GUEST_PASSCODE = 'guestpass2026';
    process.env.GUEST_SESSION_SECRET = 'test-guest-session-secret-at-least-32-characters-long';
    process.env.MULTISITE_ENABLED = 'false';

    dbAppConfig = {
      ...APP_DEFAULTS,
      id: 'global',
      subdomain: null,
      adminSessionVersion: 1,
      guestSessionVersion: 1,
      adminPasswordHash: null,
      setupCompleted: true,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    };

    dbInvitations = new Map([
      [
        'HOUSE2026',
        {
          id: 'inv-house-1',
          code: 'HOUSE2026',
          guestName: 'Taylor & Jordan',
          email: 'taylor@example.com',
          isSample: false,
          partyTags: [],
          sessionVersion: 1,
        },
      ],
    ]);

    (prisma.appConfig.findUnique as jest.Mock).mockImplementation(async () => ({
      ...dbAppConfig,
    }));
    (prisma.appConfig.findFirst as jest.Mock).mockImplementation(async () => ({
      ...dbAppConfig,
    }));
    (prisma.appConfig.upsert as jest.Mock).mockImplementation(
      async ({ update, create }: { update?: Record<string, unknown>; create?: Record<string, unknown> }) => {
        if (update) {
          for (const [key, value] of Object.entries(update)) {
            if (value && typeof value === 'object' && 'increment' in value) {
              const inc = Number((value as { increment: number }).increment);
              dbAppConfig[key] = Number(dbAppConfig[key] ?? 1) + inc;
            } else {
              dbAppConfig[key] = value;
            }
          }
        } else if (create) {
          dbAppConfig = { ...dbAppConfig, ...create };
        }
        return { ...dbAppConfig };
      }
    );
    (prisma.appConfig.updateMany as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => {
        for (const [key, value] of Object.entries(data)) {
          if (value && typeof value === 'object' && 'increment' in value) {
            const inc = Number((value as { increment: number }).increment);
            dbAppConfig[key] = Number(dbAppConfig[key] ?? 1) + inc;
          } else {
            dbAppConfig[key] = value;
          }
        }
        return { count: 1 };
      }
    );
    (prisma.appConfig.create as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => {
        dbAppConfig = { ...dbAppConfig, ...data };
        return { ...dbAppConfig };
      }
    );

    const lookupInvite = async ({ where }: { where?: Record<string, unknown> }) => {
      const rawCode =
        typeof where?.code === 'string'
          ? where.code
          : typeof (where?.code as { equals?: string } | undefined)?.equals === 'string'
            ? (where?.code as { equals: string }).equals
            : '';
      const row = dbInvitations.get(rawCode.trim().toUpperCase());
      return row ? { ...row } : null;
    };
    (prisma.invitationCode.findUnique as jest.Mock).mockImplementation(lookupInvite);
    (prisma.invitationCode.findFirst as jest.Mock).mockImplementation(lookupInvite);
    (prisma.invitationCode.updateMany as jest.Mock).mockImplementation(
      async ({
        where,
        data,
      }: {
        where?: { code?: string | { equals?: string } };
        data?: { sessionVersion?: { increment: number } };
      }) => {
        const rawCode =
          typeof where?.code === 'string'
            ? where.code
            : typeof where?.code?.equals === 'string'
              ? where.code.equals
              : '';
        const key = rawCode.trim().toUpperCase();
        const row = dbInvitations.get(key);
        if (!row) {
          return { count: 0 };
        }
        if (data?.sessionVersion?.increment) {
          row.sessionVersion = Number(row.sessionVersion ?? 1) + data.sessionVersion.increment;
        }
        return { count: 1 };
      }
    );
  });

  afterAll(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it('revokes copied admin_auth cookies after POST /api/admin/logout on both protected API routes (401) and admin SSR pages (303 redirect)', async () => {
    const loginRes = await postAdminLogin(
      new NextRequest('http://localhost/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'AdminPass2026!' }),
      })
    );
    expect(loginRes.status).toBe(200);
    const copiedAdminToken = loginRes.cookies.get(ADMIN_COOKIE)?.value;
    expect(copiedAdminToken).toBeTruthy();

    const verifiedPayload = await verifyAdminToken(copiedAdminToken!);
    expect(verifiedPayload?.sv).toBe(1);

    const protectedAdminHandler = withApiMiddleware(async () =>
      NextResponse.json({ ok: true })
    );

    const beforeLogoutReq = new NextRequest('http://localhost/api/admin/settings', {
      headers: { cookie: `${ADMIN_COOKIE}=${copiedAdminToken}` },
    });
    expect((await protectedAdminHandler(beforeLogoutReq)).status).toBe(200);

    // Logout increments adminSessionVersion and clears cookie
    const logoutRes = await postAdminLogout(
      new NextRequest('http://localhost/api/admin/logout', {
        method: 'POST',
        headers: { cookie: `${ADMIN_COOKIE}=${copiedAdminToken}` },
      })
    );
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.cookies.get(ADMIN_COOKIE)?.value).toBe('');
    expect(dbAppConfig.adminSessionVersion).toBe(2);

    // Replayed pre-logout cookie fails with HTTP 401 on protected admin API
    const replayApiReq = new NextRequest('http://localhost/api/admin/settings', {
      headers: { cookie: `${ADMIN_COOKIE}=${copiedAdminToken}` },
    });
    const replayApiRes = await protectedAdminHandler(replayApiReq);
    expect(replayApiRes.status).toBe(401);

    // Replayed pre-logout cookie redirects with 303 on admin SSR pages
    const { cookies } = await import('next/headers');
    (cookies as jest.Mock).mockResolvedValue({
      get: (name: string) => (name === ADMIN_COOKIE ? { value: copiedAdminToken } : undefined),
    });
    await expect(enforceAdminPageSession()).rejects.toMatchObject({
      digest: expect.stringContaining(';303;'),
    });

    // Fresh login after logout mints sv=2 and succeeds
    const reLoginRes = await postAdminLogin(
      new NextRequest('http://localhost/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'AdminPass2026!' }),
      })
    );
    const freshAdminToken = reLoginRes.cookies.get(ADMIN_COOKIE)?.value;
    expect(freshAdminToken).toBeTruthy();
    expect((await verifyAdminToken(freshAdminToken!))?.sv).toBe(2);

    const afterReLoginReq = new NextRequest('http://localhost/api/admin/settings', {
      headers: { cookie: `${ADMIN_COOKIE}=${freshAdminToken}` },
    });
    expect((await protectedAdminHandler(afterReLoginReq)).status).toBe(200);
  });

  it('revokes copied guest_invite_session cookies after DELETE /api/guest/session and DELETE /api/registry/session', async () => {
    const loginRes = await postGuestLogin(
      new NextRequest('http://localhost/api/guest/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'HOUSE2026' }),
      })
    );
    expect(loginRes.status).toBe(200);
    const copiedInviteToken = loginRes.cookies.get(GUEST_INVITE_COOKIE)?.value;
    expect(copiedInviteToken).toBeTruthy();
    expect((await verifyGuestInviteSessionToken(copiedInviteToken!))?.sv).toBe(1);

    const protectedGuestApi = withApiMiddleware(async () => NextResponse.json({ ok: true }));

    // Before logout: valid
    const validReq = new NextRequest('http://localhost/api/schedule', {
      headers: { cookie: `${GUEST_INVITE_COOKIE}=${copiedInviteToken}` },
    });
    expect(await getGuestInviteSession(validReq)).not.toBeNull();
    expect((await protectedGuestApi(validReq)).status).toBe(200);

    // DELETE /api/guest/session increments household sessionVersion
    const delGuestRes = await deleteGuestSession(
      new NextRequest('http://localhost/api/guest/session', {
        method: 'DELETE',
        headers: { cookie: `${GUEST_INVITE_COOKIE}=${copiedInviteToken}` },
      })
    );
    expect(delGuestRes.status).toBe(200);
    expect(dbInvitations.get('HOUSE2026')?.sessionVersion).toBe(2);

    // Replayed pre-logout token fails getGuestInviteSession and returns 401 in withApiMiddleware
    const replayReq = new NextRequest('http://localhost/api/schedule', {
      headers: { cookie: `${GUEST_INVITE_COOKIE}=${copiedInviteToken}` },
    });
    expect(await getGuestInviteSession(replayReq)).toBeNull();
    expect((await protectedGuestApi(replayReq)).status).toBe(401);

    // Re-login mints sv=2; DELETE /api/registry/session increments to 3 and revokes sv=2
    const reLoginRes = await postGuestLogin(
      new NextRequest('http://localhost/api/guest/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'HOUSE2026' }),
      })
    );
    const secondInviteToken = reLoginRes.cookies.get(GUEST_INVITE_COOKIE)?.value;
    expect((await verifyGuestInviteSessionToken(secondInviteToken!))?.sv).toBe(2);

    const delRegRes = await deleteRegistrySession(
      new NextRequest('http://localhost/api/registry/session', {
        method: 'DELETE',
        headers: { cookie: `${GUEST_INVITE_COOKIE}=${secondInviteToken}` },
      })
    );
    expect(delRegRes.status).toBe(200);
    expect(dbInvitations.get('HOUSE2026')?.sessionVersion).toBe(3);

    const replaySecondReq = new NextRequest('http://localhost/api/schedule', {
      headers: { cookie: `${GUEST_INVITE_COOKIE}=${secondInviteToken}` },
    });
    expect(await getGuestInviteSession(replaySecondReq)).toBeNull();
    expect((await protectedGuestApi(replaySecondReq)).status).toBe(401);
  });

  it('revokes copied guest_auth passcode cookies via DELETE /api/guest/session?scope=all while preserving default household-only logout', async () => {
    const loginRes = await postGuestLogin(
      new NextRequest('http://localhost/api/guest/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'guestpass2026' }),
      })
    );
    expect(loginRes.status).toBe(200);
    const copiedGuestToken = loginRes.cookies.get(GUEST_COOKIE)?.value;
    expect(copiedGuestToken).toBeTruthy();
    expect((await verifyGuestToken(copiedGuestToken!))?.sv).toBe(1);

    const protectedGuestApi = withApiMiddleware(async () => NextResponse.json({ ok: true }));

    // Before revocation: valid
    const beforeReq = new NextRequest('http://localhost/api/schedule', {
      headers: { cookie: `${GUEST_COOKIE}=${copiedGuestToken}` },
    });
    expect(await isGuestRequest(beforeReq)).toBe(true);
    expect((await protectedGuestApi(beforeReq)).status).toBe(200);

    // Default DELETE /api/guest/session preserves guest_auth
    const defaultDelRes = await deleteGuestSession(
      new NextRequest('http://localhost/api/guest/session', {
        method: 'DELETE',
        headers: { cookie: `${GUEST_COOKIE}=${copiedGuestToken}` },
      })
    );
    expect(defaultDelRes.status).toBe(200);
    expect(dbAppConfig.guestSessionVersion).toBe(1);

    // DELETE /api/guest/session?scope=all revokes guest_auth server-side
    const revokeAllRes = await deleteGuestSession(
      new NextRequest('http://localhost/api/guest/session?scope=all', {
        method: 'DELETE',
        headers: { cookie: `${GUEST_COOKIE}=${copiedGuestToken}` },
      })
    );
    expect(revokeAllRes.status).toBe(200);
    expect(dbAppConfig.guestSessionVersion).toBe(2);
    expect(revokeAllRes.cookies.get(GUEST_COOKIE)?.value).toBe('');

    // Replayed pre-revocation guest_auth cookie fails isGuestRequest and returns HTTP 401
    const replayReq = new NextRequest('http://localhost/api/schedule', {
      headers: { cookie: `${GUEST_COOKIE}=${copiedGuestToken}` },
    });
    expect(await isGuestRequest(replayReq)).toBe(false);
    const replayRes = await protectedGuestApi(replayReq);
    expect(replayRes.status).toBe(401);
  });

  it('rotates tokens with newer iat and active sv on re-authentication for admin, guest, and invite sessions', async () => {
    const oldIat = Date.now() - 10_000;
    const oldAdminToken = await signAdminToken({
      isAdmin: true,
      sv: 1,
      iat: oldIat,
      exp: Date.now() + 60_000,
    });
    const adminRes = await postAdminLogin(
      new NextRequest('http://localhost/api/admin/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie: `${ADMIN_COOKIE}=${oldAdminToken}`,
        },
        body: JSON.stringify({ password: 'AdminPass2026!' }),
      })
    );
    const newAdminToken = adminRes.cookies.get(ADMIN_COOKIE)?.value ?? '';
    expect(newAdminToken).toBeTruthy();
    expect(newAdminToken).not.toBe(oldAdminToken);
    expect((await verifyAdminToken(newAdminToken))?.iat).toBeGreaterThan(oldIat);

    const oldGuestToken = await signGuestToken({
      guest: true,
      sv: 1,
      iat: oldIat,
      exp: Date.now() + 60_000,
    });
    const guestRes = await postGuestLogin(
      new NextRequest('http://localhost/api/guest/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie: `${GUEST_COOKIE}=${oldGuestToken}`,
        },
        body: JSON.stringify({ passcode: 'guestpass2026' }),
      })
    );
    const newGuestToken = guestRes.cookies.get(GUEST_COOKIE)?.value ?? '';
    expect(newGuestToken).toBeTruthy();
    expect(newGuestToken).not.toBe(oldGuestToken);
    expect((await verifyGuestToken(newGuestToken))?.iat).toBeGreaterThan(oldIat);

    const oldInviteToken = (
      await issueGuestInviteSession(
        { id: 'inv-house-1', code: 'HOUSE2026', guestName: 'Taylor & Jordan', sessionVersion: 1 },
        new NextRequest('http://localhost/api/guest/login')
      )
    ).token;
    await new Promise((resolve) => setTimeout(resolve, 5));
    const rotatedInvite = await issueGuestInviteSession(
      { id: 'inv-house-1', code: 'HOUSE2026', guestName: 'Taylor & Jordan', sessionVersion: 1 },
      new NextRequest('http://localhost/api/guest/login', {
        headers: { cookie: `${GUEST_INVITE_COOKIE}=${oldInviteToken}` },
      })
    );
    expect(rotatedInvite.token).not.toBe(oldInviteToken);
    const oldPayload = await verifyGuestInviteSessionToken(oldInviteToken);
    const newPayload = await verifyGuestInviteSessionToken(rotatedInvite.token);
    expect(newPayload?.iat).toBeGreaterThan(oldPayload!.iat!);
  });

  it('invalidates prior admin_auth cookies when adminPasswordHash is bootstrapped even with ADMIN_SESSION_SECRET set', async () => {
    delete process.env.ADMIN_PASSWORD;
    dbAppConfig.setupCompleted = false;
    dbAppConfig.partner1Name = '';
    dbAppConfig.partner2Name = '';
    dbAppConfig.adminPasswordHash = null;
    dbAppConfig.adminSessionVersion = 1;

    // Pre-bootstrap admin_auth token signed with ADMIN_SESSION_SECRET and sv=1
    const preBootstrapToken = await signAdminToken({
      isAdmin: true,
      sv: 1,
      iat: Date.now() - 5000,
      exp: Date.now() + 60_000,
    });
    const preReq = new NextRequest('http://localhost/api/admin/settings', {
      headers: { cookie: `${ADMIN_COOKIE}=${preBootstrapToken}` },
    });
    expect(await getVerifiedAdminSession(preReq)).not.toBeNull();

    // Bootstrap password via POST /api/admin/setup
    const setupRes = await postAdminSetup(
      new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          setupToken: 'test-setup-token-16-chars-min',
          newPassword: 'BrandNewStrongPassword2026!',
        }),
      })
    );
    expect(setupRes.status).toBe(200);
    expect(dbAppConfig.adminSessionVersion).toBe(2);

    const postBootstrapToken = setupRes.cookies.get(ADMIN_COOKIE)?.value;
    expect(postBootstrapToken).toBeTruthy();
    expect((await verifyAdminToken(postBootstrapToken!))?.sv).toBe(2);

    // Pre-bootstrap cookie is now rejected despite identical ADMIN_SESSION_SECRET
    const replayPreReq = new NextRequest('http://localhost/api/admin/settings', {
      headers: { cookie: `${ADMIN_COOKIE}=${preBootstrapToken}` },
    });
    expect(await isAdminRequest(replayPreReq)).toBe(false);

    // Newly issued cookie is accepted
    const postReq = new NextRequest('http://localhost/api/admin/settings', {
      headers: { cookie: `${ADMIN_COOKIE}=${postBootstrapToken}` },
    });
    expect(await isAdminRequest(postReq)).toBe(true);
  });

  it('keeps src/proxy.ts strictly Edge-safe with zero Prisma imports and stateless edgeOnly checks', async () => {
    const proxySource = fs.readFileSync(
      path.join(process.cwd(), 'src/proxy.ts'),
      'utf8'
    );
    expect(proxySource).not.toMatch(/@\/lib\/prisma/);
    expect(proxySource).not.toMatch(/sessionVersion\.node/);
    expect(proxySource).toContain('isAdminRequest(request, { edgeOnly: true })');
    expect(proxySource).toContain('isGuestRequest(request, { edgeOnly: true })');

    // edgeOnly checks never query prisma.appConfig
    const adminToken = await signAdminToken({ isAdmin: true, sv: 1 });
    const guestToken = await signGuestToken({ guest: true, sv: 1 });
    (prisma.appConfig.findUnique as jest.Mock).mockClear();
    (prisma.appConfig.findFirst as jest.Mock).mockClear();

    const edgeAdminReq = new NextRequest('http://localhost/admin/dashboard', {
      headers: { cookie: `${ADMIN_COOKIE}=${adminToken}` },
    });
    const edgeGuestReq = new NextRequest('http://localhost/schedule', {
      headers: { cookie: `${GUEST_COOKIE}=${guestToken}` },
    });
    expect(await isAdminRequest(edgeAdminReq, { edgeOnly: true })).toBe(true);
    expect(await isGuestRequest(edgeGuestReq, { edgeOnly: true })).toBe(true);
    expect(prisma.appConfig.findUnique).not.toHaveBeenCalled();
    expect(prisma.appConfig.findFirst).not.toHaveBeenCalled();
  });

  it('redacts adminSessionVersion and guestSessionVersion from public DTOs and demo snapshots', () => {
    const publicDto = toPublicAppConfig(dbAppConfig as unknown as typeof APP_DEFAULTS);
    expect('adminSessionVersion' in publicDto).toBe(false);
    expect('guestSessionVersion' in publicDto).toBe(false);

    const redacted = sanitizeDemoVersionData(
      {
        venueName: 'Grand Hall',
        adminSessionVersion: 7,
        guestSessionVersion: 4,
      },
      'AppConfig'
    );
    expect(redacted).toEqual({ venueName: 'Grand Hall' });
  });
});
