/** @jest-environment node */

import crypto from 'node:crypto';
import { NextRequest } from 'next/server';
import * as validateCodeRouteModule from '../route';
import { POST } from '../route';
import { POST as guestLoginPost } from '@/app/api/guest/login/route';
import { POST as adminLoginPost } from '@/app/api/admin/login/route';
import { prisma } from '@/lib/prisma';
import { rateLimit, resetRateLimitsForTesting } from '@/utils/rateLimit';
import { GUEST_INVITE_COOKIE } from '@/core/auth/guestInviteSession';
import { GUEST_COOKIE } from '@/core/auth/guest.server';
import { ADMIN_COOKIE } from '@/core/auth/auth.server';
import { env } from '@/env';

jest.mock('@/lib/prisma', () => ({
  prisma: {
    invitationCode: {
      findUnique: jest.fn(),
    },
    broadcastRecipient: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  },
}));

describe('/api/registry/validate-code', () => {
  const mockFindUnique = prisma.invitationCode.findUnique as jest.Mock;
  const mockRecipientUpdateMany = prisma.broadcastRecipient.updateMany as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    resetRateLimitsForTesting();
  });

  test('does not export a GET handler so query-string secrets are rejected with 405', () => {
    expect('GET' in validateCodeRouteModule).toBe(false);
  });

  test('POST returns 400 when code is missing', async () => {
    const req = new NextRequest('http://localhost/api/registry/validate-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  test('POST returns 404 when invitation code does not exist, is sample data, or is address-collection', async () => {
    mockFindUnique.mockResolvedValueOnce(null);
    const missingRes = await POST(
      new NextRequest('http://localhost/api/registry/validate-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'NOPE1234' }),
      })
    );
    expect(missingRes.status).toBe(404);

    mockFindUnique.mockResolvedValueOnce({ id: 'sample-1', code: 'SAMPLE12', guestName: 'Sample Guest', isSample: true });
    const sampleRes = await POST(
      new NextRequest('http://localhost/api/registry/validate-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'SAMPLE12' }),
      })
    );
    expect(sampleRes.status).toBe(404);
    mockFindUnique.mockResolvedValueOnce({
      id: 'collect-1',
      code: 'COLLECT1',
      guestName: 'Address Collector',
      isSample: false,
      partyTags: ['address-collection'],
    });
    const collectRes = await POST(
      new NextRequest('http://localhost/api/registry/validate-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'COLLECT1' }),
      })
    );
    expect(collectRes.status).toBe(404);
    expect(collectRes.cookies.get(GUEST_INVITE_COOKIE)).toBeUndefined();
    expect(mockRecipientUpdateMany).not.toHaveBeenCalled();
  });

  test('POST issues guest_invite_session cookie, no-store headers, and transitions SENT BroadcastRecipient rows to VIEWED on valid non-sample invitation code', async () => {
    mockFindUnique.mockResolvedValueOnce({
      id: 'inv-valid-1',
      code: 'VALID123',
      guestName: 'Alex & Sam',
      isSample: false,
    });

    const res = await POST(
      new NextRequest('http://localhost/api/registry/validate-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'valid123' }),
      })
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('vary')).toContain('Cookie');
    const body = await res.json();
    expect(body.data).toEqual({
      valid: true,
      guestName: 'Alex & Sam',
      code: 'VALID123',
      email: null,
    });
    expect(res.cookies.get(GUEST_INVITE_COOKIE)?.value).toBeTruthy();
    expect(mockRecipientUpdateMany).toHaveBeenCalledWith({
      where: {
        invitationCodeId: 'inv-valid-1',
        status: 'SENT',
      },
      data: {
        status: 'VIEWED',
      },
    });
  });

  test('POST rejects cross-site Fetch Metadata with 403 and non-JSON Content-Type with 415', async () => {
    const crossSiteRes = await POST(
      new NextRequest('http://localhost/api/registry/validate-code', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Sec-Fetch-Site': 'cross-site',
        },
        body: JSON.stringify({ code: 'VALID123' }),
      })
    );
    expect(crossSiteRes.status).toBe(403);
    expect(mockFindUnique).not.toHaveBeenCalled();

    const textPlainRes = await POST(
      new NextRequest('http://localhost/api/registry/validate-code', {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain',
        },
        body: '{"code":"VALID123"}',
      })
    );
    expect(textPlainRes.status).toBe(415);
    expect(mockFindUnique).not.toHaveBeenCalled();
  });

  test('enforces 5-attempt lockout per 15 minutes and returns 429 on 6th POST attempt', async () => {
    mockFindUnique.mockResolvedValue(null);

    for (let i = 1; i <= 5; i++) {
      const req = new NextRequest('http://localhost/api/registry/validate-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: `MARK000${i}` }),
      });
      const res = await POST(req);
      expect(res.status).toBe(404);
    }

    const req6 = new NextRequest('http://localhost/api/registry/validate-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'MARK0006' }),
    });
    const res6 = await POST(req6);
    expect(res6.status).toBe(429);
    const body = await res6.json();
    expect(body.success).toBe(false);
    expect(body.error).toMatch(/too many requests/i);
  });

  test('returns 200 with shared_passcode guidance, no-store headers, and no invite cookie when code matches GUEST_PASSCODE on POST', async () => {
    const prevPasscode = process.env.GUEST_PASSCODE;
    process.env.GUEST_PASSCODE = 'WEDDING2026';
    try {
      mockFindUnique.mockResolvedValueOnce(null);
      const postRes = await POST(
        new NextRequest('http://localhost/api/registry/validate-code', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: 'wedding2026' }),
        })
      );
      expect(postRes.status).toBe(200);
      expect(postRes.headers.get('cache-control')).toBe('private, no-store');
      expect(postRes.headers.get('vary')).toContain('Cookie');
      const postBody = await postRes.json();
      expect(postBody.success).toBe(true);
      expect(postBody.data).toMatchObject({
        valid: false,
        reason: 'shared_passcode',
      });
      expect(postBody.data.error).toMatch(/shared website passcode/i);
      expect(postRes.cookies.get(GUEST_INVITE_COOKIE)?.value).toBeUndefined();
      expect(mockRecipientUpdateMany).not.toHaveBeenCalled();
      expect(mockFindUnique).toHaveBeenCalledWith({ where: { code: 'WEDDING2026' } });
    } finally {
      if (prevPasscode === undefined) {
        delete process.env.GUEST_PASSCODE;
      } else {
        process.env.GUEST_PASSCODE = prevPasscode;
      }
    }
  });

  test('repeated POST checks for one code reuse incoming cookie and share one canonical household rate-limit bucket', async () => {
    mockFindUnique.mockResolvedValue({
      id: 'inv-household-1',
      code: 'HOUSEHOLD1',
      guestName: 'The Miller Household',
      isSample: false,
    });

    const firstRes = await POST(
      new NextRequest('http://localhost/api/registry/validate-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'household1' }),
      })
    );
    expect(firstRes.status).toBe(200);
    const firstToken = firstRes.cookies.get(GUEST_INVITE_COOKIE)?.value;
    expect(firstToken).toBeTruthy();

    await new Promise((resolve) => setTimeout(resolve, 5));

    // Re-checking with valid incoming cookie rotates the token (new token string) while preserving household rate-limit bucket
    const rotatedRes = await POST(
      new NextRequest('http://localhost/api/registry/validate-code', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie: `${GUEST_INVITE_COOKIE}=${firstToken}`,
        },
        body: JSON.stringify({ code: 'HOUSEHOLD1' }),
      })
    );
    expect(rotatedRes.status).toBe(200);
    const rotatedToken = rotatedRes.cookies.get(GUEST_INVITE_COOKIE)?.value;
    expect(rotatedToken).toBeTruthy();
    expect(rotatedToken).not.toBe(firstToken);

    // Even when a caller omits the cookie to obtain a second distinct token, both share one household bucket
    const uncookieSecondRes = await POST(
      new NextRequest('http://localhost/api/registry/validate-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'HOUSEHOLD1' }),
      })
    );
    const secondToken = uncookieSecondRes.cookies.get(GUEST_INVITE_COOKIE)?.value;
    expect(secondToken).toBeTruthy();
    expect(secondToken).not.toBe(firstToken);

    const reqWithFirstToken = new NextRequest('http://localhost/api/registry/items', {
      headers: { cookie: `${GUEST_INVITE_COOKIE}=${firstToken}` },
    });
    const reqWithSecondToken = new NextRequest('http://localhost/api/registry/items', {
      headers: { cookie: `${GUEST_INVITE_COOKIE}=${secondToken}` },
    });

    expect(await rateLimit(reqWithFirstToken, 1, 60_000)).toBeNull();
    expect((await rateLimit(reqWithSecondToken, 1, 60_000))?.status).toBe(429);
  });

  test('rotates valid incoming cookies on guest and admin login and rejects 257-char login secrets before scrypt', async () => {
    const previousAdminPassword = process.env.ADMIN_PASSWORD;
    process.env.ADMIN_PASSWORD =
      'scrypt:8R6mvU36W2Cqp3C8vq+r1g==:XlhFCFplIJUauzo9FzPUPVgA5458RRwbTpQtFCRWjoLN4AI6VCH76jOksMQdQX/5f45ALowp67Xxo58mFrcb3g==';
    const scryptSpy = jest.spyOn(crypto, 'scrypt');

    try {
      // 1. 257-char secrets rejected before scrypt on admin login, guest login, and validate-code
      const oversizedAdminRes = await adminLoginPost(
        new NextRequest('http://localhost/api/admin/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: 'a'.repeat(257) }),
        })
      );
      expect(oversizedAdminRes.status).toBe(400);

      const oversizedGuestRes = await guestLoginPost(
        new NextRequest('http://localhost/api/guest/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passcode: 'p'.repeat(257) }),
        })
      );
      expect(oversizedGuestRes.status).toBe(400);

      const oversizedPostCodeRes = await POST(
        new NextRequest('http://localhost/api/registry/validate-code', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: 'C'.repeat(257) }),
        })
      );
      expect(oversizedPostCodeRes.status).toBe(400);
      expect(scryptSpy).not.toHaveBeenCalled();

      // 2. Guest shared-passcode login rotates valid incoming guest_auth cookie
      const guestRes1 = await guestLoginPost(
        new NextRequest('http://localhost/api/guest/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passcode: env.GUEST_PASSCODE }),
        })
      );
      expect(guestRes1.status).toBe(200);
      const guestToken1 = guestRes1.cookies.get(GUEST_COOKIE)?.value;
      expect(guestToken1).toBeTruthy();

      await new Promise((resolve) => setTimeout(resolve, 5));

      const guestRes2 = await guestLoginPost(
        new NextRequest('http://localhost/api/guest/login', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            cookie: `${GUEST_COOKIE}=${guestToken1}`,
          },
          body: JSON.stringify({ passcode: env.GUEST_PASSCODE }),
        })
      );
      expect(guestRes2.status).toBe(200);
      const guestToken2 = guestRes2.cookies.get(GUEST_COOKIE)?.value;
      expect(guestToken2).toBeTruthy();
      expect(guestToken2).not.toBe(guestToken1);

      // 2b. Guest invitation-code login rotates valid incoming guest_invite_session cookie
      mockFindUnique.mockResolvedValue({
        id: 'inv-login-reuse-1',
        code: 'INVREUSE1',
        guestName: 'Taylor Household',
        isSample: false,
      });
      const inviteLoginRes1 = await guestLoginPost(
        new NextRequest('http://localhost/api/guest/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passcode: 'invreuse1' }),
        })
      );
      expect(inviteLoginRes1.status).toBe(200);
      const inviteLoginToken1 = inviteLoginRes1.cookies.get(GUEST_INVITE_COOKIE)?.value;
      expect(inviteLoginToken1).toBeTruthy();

      await new Promise((resolve) => setTimeout(resolve, 5));

      const inviteLoginRes2 = await guestLoginPost(
        new NextRequest('http://localhost/api/guest/login', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            cookie: `${GUEST_INVITE_COOKIE}=${inviteLoginToken1}`,
          },
          body: JSON.stringify({ passcode: 'INVREUSE1' }),
        })
      );
      expect(inviteLoginRes2.status).toBe(200);
      const inviteLoginToken2 = inviteLoginRes2.cookies.get(GUEST_INVITE_COOKIE)?.value;
      expect(inviteLoginToken2).toBeTruthy();
      expect(inviteLoginToken2).not.toBe(inviteLoginToken1);

      // 3. Admin login rotates valid incoming admin_auth cookie
      const adminRes1 = await adminLoginPost(
        new NextRequest('http://localhost/api/admin/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: 'secret' }),
        })
      );
      expect(adminRes1.status).toBe(200);
      const adminToken1 = adminRes1.cookies.get(ADMIN_COOKIE)?.value;
      expect(adminToken1).toBeTruthy();

      await new Promise((resolve) => setTimeout(resolve, 5));

      const adminRes2 = await adminLoginPost(
        new NextRequest('http://localhost/api/admin/login', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            cookie: `${ADMIN_COOKIE}=${adminToken1}`,
          },
          body: JSON.stringify({ password: 'secret' }),
        })
      );
      expect(adminRes2.status).toBe(200);
      const adminToken2 = adminRes2.cookies.get(ADMIN_COOKIE)?.value;
      expect(adminToken2).toBeTruthy();
      expect(adminToken2).not.toBe(adminToken1);
    } finally {
      scryptSpy.mockRestore();
      if (previousAdminPassword === undefined) {
        delete process.env.ADMIN_PASSWORD;
      } else {
        process.env.ADMIN_PASSWORD = previousAdminPassword;
      }
    }
  });
});
