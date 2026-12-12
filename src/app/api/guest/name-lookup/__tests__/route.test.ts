/** @jest-environment node */

jest.mock('@/lib/prisma', () => ({
  prisma: {
    invitationCode: {
      findMany: jest.fn(),
    },
    broadcastRecipient: {
      updateMany: jest.fn(),
    },
    authLockout: {
      findUnique: jest.fn(),
      upsert: jest.fn(),
      deleteMany: jest.fn(),
    },
  },
}));

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn(),
}));

jest.mock('@/lib/guestPortalBootstrap', () => ({
  isBootstrapFlagEnabled: jest.fn((value: string | null) => value === '1' || value === 'true'),
  buildGuestWorkspaceBootstrap: jest.fn(),
}));

import { NextRequest } from 'next/server';
import { POST as nameLookupRoute } from '../route';
import { prisma } from '@/lib/prisma';
import { getAppConfig } from '@/lib/config';
import { buildGuestWorkspaceBootstrap } from '@/lib/guestPortalBootstrap';
import { resetRateLimitsForTesting } from '@/utils/rateLimit';
import { signGuestToken, GUEST_COOKIE } from '@/core/auth/guest.server';
import { GUEST_INVITE_COOKIE } from '@/core/auth/guestInviteSession';

const mockFindMany = prisma.invitationCode.findMany as jest.Mock;
const mockBroadcastUpdateMany = prisma.broadcastRecipient.updateMany as jest.Mock;
const mockGetAppConfig = getAppConfig as jest.Mock;
const mockBuildBootstrap = buildGuestWorkspaceBootstrap as jest.Mock;
const mockAuthLockoutFindUnique = prisma.authLockout.findUnique as jest.Mock;
const mockAuthLockoutUpsert = prisma.authLockout.upsert as jest.Mock;

async function createPasscodeCookie(): Promise<string> {
  const token = await signGuestToken({ guest: true, exp: Date.now() + 1000 * 60 * 60 });
  return `${GUEST_COOKIE}=${token}`;
}

describe('POST /api/guest/name-lookup', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetRateLimitsForTesting();
    mockGetAppConfig.mockResolvedValue({
      rsvpAccessMode: 'PASSCODE_AND_NAME',
    });
    mockBroadcastUpdateMany.mockResolvedValue({ count: 0 });
    mockAuthLockoutFindUnique.mockResolvedValue(null);
    mockAuthLockoutUpsert.mockResolvedValue({});
    mockBuildBootstrap.mockResolvedValue({
      guest: { code: 'VANCE26', guestName: 'Eleanor Vance' },
      events: [],
    });
  });

  describe('RSVP Entry Policy Enforcement', () => {
    it('returns 403 and mints no cookie when rsvpAccessMode is CODE_ONLY', async () => {
      mockGetAppConfig.mockResolvedValue({ rsvpAccessMode: 'CODE_ONLY' });
      const cookie = await createPasscodeCookie();

      const req = new NextRequest('http://localhost/api/guest/name-lookup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie,
        },
        body: JSON.stringify({ fullName: 'Eleanor Vance' }),
      });

      const res = await nameLookupRoute(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toMatch(/disabled/i);
      expect(mockFindMany).not.toHaveBeenCalled();
      expect(res.headers.get('set-cookie') || '').not.toContain(`${GUEST_INVITE_COOKIE}=`);
    });

    it('returns 401 when rsvpAccessMode is PASSCODE_AND_NAME and caller has no passcode session', async () => {
      const req = new NextRequest('http://localhost/api/guest/name-lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: 'Eleanor Vance' }),
      });

      const res = await nameLookupRoute(req);
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toMatch(/shared event passcode/i);
      expect(mockFindMany).not.toHaveBeenCalled();
      expect(res.headers.get('set-cookie') || '').not.toContain(`${GUEST_INVITE_COOKIE}=`);
    });

    it('allows unauthenticated lookup and mints cookie when rsvpAccessMode is OPEN_NAME_LOOKUP', async () => {
      mockGetAppConfig.mockResolvedValue({ rsvpAccessMode: 'OPEN_NAME_LOOKUP' });
      mockFindMany.mockResolvedValue([
        {
          id: 'inv-1',
          code: 'VANCE26',
          guestName: 'Eleanor Vance',
          email: null,
          phone: null,
          zipCode: null,
          plusOneFirstName: null,
          plusOneLastName: null,
          isSample: false,
          partyTags: [],
          members: [],
        },
      ]);

      const req = new NextRequest('http://localhost/api/guest/name-lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: 'Eleanor Vance' }),
      });

      const res = await nameLookupRoute(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.status).toBe('authenticated');
      expect(json.code).toBe('VANCE26');
      expect(res.headers.get('set-cookie') || '').toContain(`${GUEST_INVITE_COOKIE}=`);
    });
  });

  describe('Input Validation & Full-Name Guardrails', () => {
    it('rejects single-token queries with 400 before querying the database', async () => {
      const cookie = await createPasscodeCookie();

      for (const query of ['Vance', 'Mr. Smith', 'Dr. Jones']) {
        const req = new NextRequest('http://localhost/api/guest/name-lookup', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            cookie,
          },
          body: JSON.stringify({ fullName: query }),
        });

        const res = await nameLookupRoute(req);
        expect(res.status).toBe(400);
        const json = await res.json();
        expect(json.success).toBe(false);
        expect(json.error).toMatch(/first and last name/i);
        expect(res.headers.get('set-cookie') || '').not.toContain(`${GUEST_INVITE_COOKIE}=`);
      }

      expect(mockFindMany).not.toHaveBeenCalled();
    });
  });

  describe('Matching & Cookie Minting', () => {
    it('unlocks a paper-invite household with no email/phone and returns bootstrap payload when ?bootstrap=1', async () => {
      const cookie = await createPasscodeCookie();
      mockFindMany.mockResolvedValue([
        {
          id: 'inv-paper-1',
          code: 'VANCE26',
          guestName: 'Eleanor Vance',
          email: null,
          phone: null,
          zipCode: null,
          plusOneFirstName: null,
          plusOneLastName: null,
          isSample: false,
          partyTags: [],
          members: [],
        },
      ]);

      const req = new NextRequest('http://localhost/api/guest/name-lookup?bootstrap=1', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie,
        },
        body: JSON.stringify({ fullName: 'eleanor vance' }),
      });

      const res = await nameLookupRoute(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.status).toBe('authenticated');
      expect(json.guestName).toBe('Eleanor Vance');
      expect(json.code).toBe('VANCE26');
      expect(json.bootstrap).toEqual({
        guest: { code: 'VANCE26', guestName: 'Eleanor Vance' },
        events: [],
      });
      expect(res.headers.get('set-cookie') || '').toContain(`${GUEST_INVITE_COOKIE}=`);
      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            isSample: false,
            NOT: [{ code: '' }, { partyTags: { has: 'address-collection' } }],
          }),
        })
      );
    });

    it('matches individual names inside couple invitations, plus-ones, and adult household members', async () => {
      const cookie = await createPasscodeCookie();
      const household = {
        id: 'inv-couple-1',
        code: 'SMITH26',
        guestName: 'John & Jane Smith',
        email: 'smiths@example.com',
        zipCode: '94102',
        plusOneFirstName: 'Alex',
        plusOneLastName: 'Rivera',
        isSample: false,
        partyTags: [],
        members: [
          {
            id: 'mem-adult',
            fullName: 'Claire Bennett',
            firstName: 'Claire',
            lastName: 'Bennett',
            role: 'ADULT',
          },
          {
            id: 'mem-child',
            fullName: 'Tommy Smith',
            firstName: 'Tommy',
            lastName: 'Smith',
            role: 'CHILD',
          },
        ],
      };

      for (const query of ['Jane Smith', 'Alex Rivera', 'Claire Bennett']) {
        mockFindMany.mockResolvedValueOnce([household]);
        const req = new NextRequest('http://localhost/api/guest/name-lookup', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            cookie,
          },
          body: JSON.stringify({ fullName: query }),
        });

        const res = await nameLookupRoute(req);
        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.code).toBe('SMITH26');
        expect(res.headers.get('set-cookie') || '').toContain(`${GUEST_INVITE_COOKIE}=`);
      }

      // Child household member should not unlock the household
      mockFindMany.mockResolvedValueOnce([household]);
      const childReq = new NextRequest('http://localhost/api/guest/name-lookup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie,
        },
        body: JSON.stringify({ fullName: 'Tommy Smith' }),
      });
      const childRes = await nameLookupRoute(childReq);
      expect(childRes.status).toBe(404);
      expect(childRes.headers.get('set-cookie') || '').not.toContain(`${GUEST_INVITE_COOKIE}=`);
    });

    it('returns a uniform 404 when no household matches', async () => {
      const cookie = await createPasscodeCookie();
      mockFindMany.mockResolvedValue([]);

      const req = new NextRequest('http://localhost/api/guest/name-lookup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie,
        },
        body: JSON.stringify({ fullName: 'Unknown Person' }),
      });

      const res = await nameLookupRoute(req);
      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toMatch(/could not find a matching household/i);
      expect(res.headers.get('set-cookie') || '').not.toContain(`${GUEST_INVITE_COOKIE}=`);
    });
  });

  describe('Ambiguous Match Disambiguation', () => {
    const duplicateHouseholds = [
      {
        id: 'inv-dup-1',
        code: 'SMITH-NY',
        guestName: 'John & Sarah Smith',
        email: 'john.ny@example.com',
        zipCode: '10001',
        plusOneFirstName: null,
        plusOneLastName: null,
        isSample: false,
        partyTags: [],
        members: [],
      },
      {
        id: 'inv-dup-2',
        code: 'SMITH-CA',
        guestName: 'John & Maya Smith',
        email: 'john.ca@example.com',
        zipCode: '94102',
        plusOneFirstName: null,
        plusOneLastName: null,
        isSample: false,
        partyTags: [],
        members: [],
      },
    ];

    it('prompts for a secondary verifier without exposing candidate names or details when >1 household matches', async () => {
      const cookie = await createPasscodeCookie();
      mockFindMany.mockResolvedValue(duplicateHouseholds);

      const req = new NextRequest('http://localhost/api/guest/name-lookup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie,
        },
        body: JSON.stringify({ fullName: 'John Smith' }),
      });

      const res = await nameLookupRoute(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.requiresVerifier).toBe(true);
      expect(json.status).toBe('disambiguation_required');
      const serialized = JSON.stringify(json);
      expect(serialized).not.toContain('Sarah');
      expect(serialized).not.toContain('Maya');
      expect(serialized).not.toContain('SMITH-NY');
      expect(serialized).not.toContain('10001');
      expect(res.headers.get('set-cookie') || '').not.toContain(`${GUEST_INVITE_COOKIE}=`);
    });

    it('narrows ambiguous matches by partner name, email, or postal code and mints session cookie', async () => {
      const cookie = await createPasscodeCookie();

      const cases: Array<{ verifier: string; expectedCode: string }> = [
        { verifier: 'Sarah Smith', expectedCode: 'SMITH-NY' },
        { verifier: 'john.ca@example.com', expectedCode: 'SMITH-CA' },
        { verifier: '10001', expectedCode: 'SMITH-NY' },
      ];

      for (const { verifier, expectedCode } of cases) {
        mockFindMany.mockResolvedValueOnce(duplicateHouseholds);
        const req = new NextRequest('http://localhost/api/guest/name-lookup', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            cookie,
          },
          body: JSON.stringify({ fullName: 'John Smith', verifier }),
        });

        const res = await nameLookupRoute(req);
        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.success).toBe(true);
        expect(json.code).toBe(expectedCode);
        expect(res.headers.get('set-cookie') || '').toContain(`${GUEST_INVITE_COOKIE}=`);
      }
    });

    it('returns uniform 404 when the verifier does not uniquely narrow the households', async () => {
      const cookie = await createPasscodeCookie();
      mockFindMany.mockResolvedValue(duplicateHouseholds);

      const req = new NextRequest('http://localhost/api/guest/name-lookup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie,
        },
        body: JSON.stringify({ fullName: 'John Smith', verifier: '99999' }),
      });

      const res = await nameLookupRoute(req);
      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toMatch(/could not find a matching household/i);
      expect(res.headers.get('set-cookie') || '').not.toContain(`${GUEST_INVITE_COOKIE}=`);
    });
  });

  describe('AuthLockout Rate Limiting', () => {
    it('returns HTTP 429 after repeated failed lookup attempts from the same IP', async () => {
      const cookie = await createPasscodeCookie();
      mockFindMany.mockResolvedValue([]);

      for (let i = 0; i < 5; i += 1) {
        const req = new NextRequest('http://localhost/api/guest/name-lookup', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            cookie,
          },
          body: JSON.stringify({ fullName: 'Unknown Person' }),
        });
        const res = await nameLookupRoute(req);
        expect(res.status).toBe(404);
      }

      mockFindMany.mockClear();
      const lockedReq = new NextRequest('http://localhost/api/guest/name-lookup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie,
        },
        body: JSON.stringify({ fullName: 'Eleanor Vance' }),
      });

      const lockedRes = await nameLookupRoute(lockedReq);
      expect(lockedRes.status).toBe(429);
      expect(mockFindMany).not.toHaveBeenCalled();
    });

    it('also enforces HTTP 429 after repeated successful lookup attempts to prevent guest-list harvesting', async () => {
      const cookie = await createPasscodeCookie();
      mockFindMany.mockResolvedValue([
        {
          id: 'inv-1',
          code: 'VANCE26',
          guestName: 'Eleanor Vance',
          email: null,
          phone: null,
          zipCode: null,
          plusOneFirstName: null,
          plusOneLastName: null,
          isSample: false,
          partyTags: [],
          members: [],
        },
      ]);

      for (let i = 0; i < 5; i += 1) {
        const req = new NextRequest('http://localhost/api/guest/name-lookup', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            cookie,
          },
          body: JSON.stringify({ fullName: 'Eleanor Vance' }),
        });
        const res = await nameLookupRoute(req);
        expect(res.status).toBe(200);
      }

      mockFindMany.mockClear();
      const lockedReq = new NextRequest('http://localhost/api/guest/name-lookup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie,
        },
        body: JSON.stringify({ fullName: 'Eleanor Vance' }),
      });

      const lockedRes = await nameLookupRoute(lockedReq);
      expect(lockedRes.status).toBe(429);
      expect(mockFindMany).not.toHaveBeenCalled();
    });

    it('matches accented names via bounded fallback and hyphenated names regardless of hyphen spacing', async () => {
      const cookie = await createPasscodeCookie();
      const accentedHousehold = {
        id: 'inv-accent-1',
        code: 'GARCIA26',
        guestName: 'José García',
        email: 'jose@example.com',
        zipCode: '94102',
        plusOneFirstName: null,
        plusOneLastName: null,
        isSample: false,
        partyTags: [],
        members: [],
      };
      const hyphenatedHousehold = {
        id: 'inv-hyphen-1',
        code: 'AMSMITH26',
        guestName: 'Anne-Marie Smith',
        email: 'anne-marie@example.com',
        zipCode: '10001',
        plusOneFirstName: null,
        plusOneLastName: null,
        isSample: false,
        partyTags: [],
        members: [],
      };

      // Simulate PostgreSQL ILIKE returning zero rows for ASCII "Jose Garcia" against "José García"
      mockFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([accentedHousehold]);

      const accentReq = new NextRequest('http://localhost/api/guest/name-lookup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie,
        },
        body: JSON.stringify({ fullName: 'Jose Garcia' }),
      });

      const accentRes = await nameLookupRoute(accentReq);
      expect(accentRes.status).toBe(200);
      const accentJson = await accentRes.json();
      expect(accentJson.success).toBe(true);
      expect(accentJson.code).toBe('GARCIA26');
      expect(mockFindMany).toHaveBeenCalledTimes(2);
      expect(mockFindMany.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          include: {
            members: expect.objectContaining({
              where: { role: { not: 'CHILD' } },
              orderBy: { displayOrder: 'asc' },
            }),
          },
          take: 50,
        })
      );
      expect(mockFindMany.mock.calls[1][0]).toEqual(
        expect.objectContaining({
          where: {
            isSample: false,
            NOT: [{ code: '' }, { partyTags: { has: 'address-collection' } }],
          },
          include: {
            members: expect.objectContaining({
              where: { role: { not: 'CHILD' } },
              orderBy: { displayOrder: 'asc' },
            }),
          },
          take: 500,
        })
      );

      // Hyphenated name matched without hyphen
      mockFindMany.mockClear();
      mockFindMany.mockResolvedValueOnce([hyphenatedHousehold]);

      const hyphenReq = new NextRequest('http://localhost/api/guest/name-lookup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie,
        },
        body: JSON.stringify({ fullName: 'Anne Marie Smith' }),
      });

      const hyphenRes = await nameLookupRoute(hyphenReq);
      expect(hyphenRes.status).toBe(200);
      const hyphenJson = await hyphenRes.json();
      expect(hyphenJson.success).toBe(true);
      expect(hyphenJson.code).toBe('AMSMITH26');
    });

    it('uses schema-qualified $queryRaw fallback with CHILD exclusion when $queryRaw is available', async () => {
      const cookie = await createPasscodeCookie();
      const accentedHousehold = {
        id: 'inv-accent-raw-1',
        code: 'GARCIA26',
        guestName: 'José García',
        email: 'jose@example.com',
        zipCode: '94102',
        plusOneFirstName: null,
        plusOneLastName: null,
        isSample: false,
        partyTags: [],
        members: [],
      };
      const originalDatabaseUrl = process.env.DATABASE_URL;
      const mockQueryRaw = jest.fn().mockResolvedValueOnce([{ id: 'inv-accent-raw-1' }]);
      (prisma as unknown as { $queryRaw?: jest.Mock }).$queryRaw = mockQueryRaw;
      process.env.DATABASE_URL =
        'postgresql://wedding:secret@localhost:5432/wedding_db?schema=custom_schema';

      try {
        mockFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([accentedHousehold]);

        const req = new NextRequest('http://localhost/api/guest/name-lookup', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            cookie,
          },
          body: JSON.stringify({ fullName: 'Jose Garcia' }),
        });

        const res = await nameLookupRoute(req);
        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.success).toBe(true);
        expect(json.code).toBe('GARCIA26');

        expect(mockQueryRaw).toHaveBeenCalledTimes(1);
        const sqlArg = mockQueryRaw.mock.calls[0][0] as { sql: string; values: unknown[] };
        expect(sqlArg.sql).toContain('FROM "custom_schema"."InvitationCode" ic');
        expect(sqlArg.sql).toContain('FROM "custom_schema"."HouseholdMember" hm');
        expect(sqlArg.sql).toContain("AND hm.role <> 'CHILD'");
        expect(sqlArg.values).toEqual([500]);

        expect(mockFindMany).toHaveBeenCalledTimes(2);
        expect(mockFindMany.mock.calls[1][0]).toEqual(
          expect.objectContaining({
            where: {
              isSample: false,
              NOT: [{ code: '' }, { partyTags: { has: 'address-collection' } }],
              id: { in: ['inv-accent-raw-1'] },
            },
            include: {
              members: expect.objectContaining({
                where: { role: { not: 'CHILD' } },
                orderBy: { displayOrder: 'asc' },
              }),
            },
            take: 500,
          })
        );
      } finally {
        delete (prisma as unknown as { $queryRaw?: jest.Mock }).$queryRaw;
        if (originalDatabaseUrl === undefined) {
          delete process.env.DATABASE_URL;
        } else {
          process.env.DATABASE_URL = originalDatabaseUrl;
        }
      }
    });

    it('does not burn AuthLockout quota on HTTP 400 validation errors or initial disambiguation_required responses', async () => {
      const cookie = await createPasscodeCookie();
      const duplicateHouseholds = [
        {
          id: 'inv-dup-a',
          code: 'GARCIA-A',
          guestName: 'José & Elena García',
          email: 'jose.a@example.com',
          zipCode: '10001',
          plusOneFirstName: null,
          plusOneLastName: null,
          isSample: false,
          partyTags: [],
          members: [],
        },
        {
          id: 'inv-dup-b',
          code: 'GARCIA-B',
          guestName: 'José & Sofía García',
          email: 'jose.b@example.com',
          zipCode: '94102',
          plusOneFirstName: null,
          plusOneLastName: null,
          isSample: false,
          partyTags: [],
          members: [],
        },
      ];

      // 6 HTTP 400 validation errors should not trigger lockout
      for (let i = 0; i < 6; i += 1) {
        const res = await nameLookupRoute(
          new NextRequest('http://localhost/api/guest/name-lookup', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              cookie,
            },
            body: JSON.stringify({ fullName: 'Jose' }),
          })
        );
        expect(res.status).toBe(400);
      }

      // 6 initial disambiguation_required responses should not trigger lockout
      mockFindMany.mockResolvedValue(duplicateHouseholds);
      for (let i = 0; i < 6; i += 1) {
        const res = await nameLookupRoute(
          new NextRequest('http://localhost/api/guest/name-lookup', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              cookie,
            },
            body: JSON.stringify({ fullName: 'Jose Garcia' }),
          })
        );
        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.status).toBe('disambiguation_required');
        expect(json.requiresVerifier).toBe(true);
      }

      // Submitting a valid verifier still succeeds (quota was not burned)
      const confirmedRes = await nameLookupRoute(
        new NextRequest('http://localhost/api/guest/name-lookup', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            cookie,
          },
          body: JSON.stringify({ fullName: 'Jose Garcia', verifier: 'Sofia Garcia' }),
        })
      );
      expect(confirmedRes.status).toBe(200);
      const confirmedJson = await confirmedRes.json();
      expect(confirmedJson.success).toBe(true);
      expect(confirmedJson.code).toBe('GARCIA-B');
    });
  });
});
