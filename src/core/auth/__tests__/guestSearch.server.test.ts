/** @jest-environment node */

jest.mock('@/lib/prisma', () => ({
  prisma: {
    $queryRaw: jest.fn(),
    invitationCode: {
      findMany: jest.fn(),
    },
  },
}));

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import {
  ADULT_HOUSEHOLD_MEMBER_SEARCH_QUERY,
  ELIGIBLE_GUEST_INVITATION_WHERE,
  FALLBACK_GUEST_SEARCH_LIMIT,
  buildGuestNameSearchWhere,
  findFallbackGuestSearchCandidates,
} from '@/core/auth/guestSearch.server';
import { parseGuestLookupFullName } from '@/utils/guestSignInRecovery';

const mockFindMany = prisma.invitationCode.findMany as jest.Mock;

describe('guestSearch.server', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalQueryRaw = prisma.$queryRaw;

  beforeEach(() => {
    jest.clearAllMocks();
    (prisma as unknown as { $queryRaw?: unknown }).$queryRaw = originalQueryRaw;
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
  });

  afterEach(() => {
    (prisma as unknown as { $queryRaw?: unknown }).$queryRaw = originalQueryRaw;
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
  });

  describe('ADULT_HOUSEHOLD_MEMBER_SEARCH_QUERY & buildGuestNameSearchWhere', () => {
    it('filters out CHILD members and orders by displayOrder ascending', () => {
      expect(ADULT_HOUSEHOLD_MEMBER_SEARCH_QUERY).toEqual({
        where: { role: { not: 'CHILD' } },
        orderBy: { displayOrder: 'asc' },
        select: {
          fullName: true,
          firstName: true,
          lastName: true,
          role: true,
          email: true,
          phone: true,
          displayOrder: true,
        },
      });
    });

    it('builds eligible where predicates with CHILD exclusion on member matches', () => {
      const parsed = parseGuestLookupFullName('Dr. Sean O\'Connor');
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      const where = buildGuestNameSearchWhere(parsed.data);
      expect(where).toMatchObject(ELIGIBLE_GUEST_INVITATION_WHERE);
      expect(where.OR).toEqual(
        expect.arrayContaining([
          { guestName: { equals: "Dr. Sean O'Connor", mode: 'insensitive' } },
        ])
      );
      const serialized = JSON.stringify(where);
      expect(serialized).toContain('"role":{"not":"CHILD"}');
      expect(serialized).toContain('"sean"');
      expect(serialized).toContain('"connor"');
    });
  });

  describe('findFallbackGuestSearchCandidates', () => {
    it('qualifies InvitationCode and HouseholdMember with custom ?schema= from DATABASE_URL', async () => {
      process.env.DATABASE_URL =
        'postgresql://wedding:secret@localhost:5432/wedding_db?schema=custom_schema';
      const mockQueryRaw = prisma.$queryRaw as jest.Mock;
      mockQueryRaw.mockResolvedValueOnce([{ id: 'inv-accent-1' }]);
      mockFindMany.mockResolvedValueOnce([{ id: 'inv-accent-1', code: 'GARCIA26' }]);

      const result = await findFallbackGuestSearchCandidates({
        include: { members: ADULT_HOUSEHOLD_MEMBER_SEARCH_QUERY },
      });

      expect(result).toEqual([{ id: 'inv-accent-1', code: 'GARCIA26' }]);
      expect(mockQueryRaw).toHaveBeenCalledTimes(1);

      const sqlArg = mockQueryRaw.mock.calls[0][0] as Prisma.Sql;
      expect(sqlArg.sql).toContain('FROM "custom_schema"."InvitationCode" ic');
      expect(sqlArg.sql).toContain('FROM "custom_schema"."HouseholdMember" hm');
      expect(sqlArg.sql).toContain("AND hm.role <> 'CHILD'");
      expect(sqlArg.values).toEqual([FALLBACK_GUEST_SEARCH_LIMIT]);

      expect(mockFindMany).toHaveBeenCalledWith({
        where: {
          ...ELIGIBLE_GUEST_INVITATION_WHERE,
          id: { in: ['inv-accent-1'] },
        },
        include: { members: ADULT_HOUSEHOLD_MEMBER_SEARCH_QUERY },
        take: FALLBACK_GUEST_SEARCH_LIMIT,
      });
    });

    it('defaults to the "public" schema when DATABASE_URL omits ?schema=', async () => {
      process.env.DATABASE_URL = 'postgresql://wedding:secret@localhost:5432/wedding_db';
      const mockQueryRaw = prisma.$queryRaw as jest.Mock;
      mockQueryRaw.mockResolvedValueOnce([]);

      const result = await findFallbackGuestSearchCandidates({
        select: {
          id: true,
          code: true,
          members: ADULT_HOUSEHOLD_MEMBER_SEARCH_QUERY,
        },
      });

      expect(result).toEqual([]);
      expect(mockQueryRaw).toHaveBeenCalledTimes(1);

      const sqlArg = mockQueryRaw.mock.calls[0][0] as Prisma.Sql;
      expect(sqlArg.sql).toContain('FROM "public"."InvitationCode" ic');
      expect(sqlArg.sql).toContain('FROM "public"."HouseholdMember" hm');
      expect(mockFindMany).not.toHaveBeenCalled();
    });

    it('falls back to a bounded findMany capped at 500 rows when prisma.$queryRaw is absent', async () => {
      delete (prisma as unknown as { $queryRaw?: unknown }).$queryRaw;
      mockFindMany.mockResolvedValueOnce([{ id: 'inv-fallback-1' }]);

      const result = await findFallbackGuestSearchCandidates({
        select: {
          id: true,
          members: ADULT_HOUSEHOLD_MEMBER_SEARCH_QUERY,
        },
      });

      expect(result).toEqual([{ id: 'inv-fallback-1' }]);
      expect(mockFindMany).toHaveBeenCalledTimes(1);
      expect(mockFindMany).toHaveBeenCalledWith({
        where: ELIGIBLE_GUEST_INVITATION_WHERE,
        select: {
          id: true,
          members: ADULT_HOUSEHOLD_MEMBER_SEARCH_QUERY,
        },
        take: 500,
      });
    });
  });
});
