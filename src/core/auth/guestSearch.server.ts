import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { qualifyPostgresTable } from '@/lib/postgres-url.js';
import {
  extractSignificantRecoveryNameSearchGroups,
  type ParsedRecoveryIdentifier,
} from '@/utils/guestSignInRecovery';

export const FALLBACK_GUEST_SEARCH_LIMIT = 500;

export const ELIGIBLE_GUEST_INVITATION_WHERE: Prisma.InvitationCodeWhereInput = {
  isSample: false,
  NOT: [{ code: '' }, { partyTags: { has: 'address-collection' } }],
};

export const ADULT_HOUSEHOLD_MEMBER_SEARCH_QUERY = {
  where: { role: { not: 'CHILD' } },
  orderBy: { displayOrder: 'asc' as const },
  select: {
    fullName: true,
    firstName: true,
    lastName: true,
    role: true,
    email: true,
    phone: true,
    displayOrder: true,
  },
} satisfies Prisma.InvitationCode$membersArgs;

export function buildGuestNameSearchWhere(
  parsedName: Extract<ParsedRecoveryIdentifier, { kind: 'name' }>,
  extractNameGroups: (
    parsed: Extract<ParsedRecoveryIdentifier, { kind: 'name' }>
  ) => string[][] = extractSignificantRecoveryNameSearchGroups
): Prisma.InvitationCodeWhereInput {
  const nameGroups = extractNameGroups(parsedName);
  const groupPredicates: Prisma.InvitationCodeWhereInput[] = nameGroups.map((variants) => ({
    OR: variants.flatMap((term): Prisma.InvitationCodeWhereInput[] => [
      { guestName: { contains: term, mode: 'insensitive' } },
      { plusOneFirstName: { contains: term, mode: 'insensitive' } },
      { plusOneLastName: { contains: term, mode: 'insensitive' } },
      {
        members: {
          some: {
            role: { not: 'CHILD' },
            OR: [
              { fullName: { contains: term, mode: 'insensitive' } },
              { firstName: { contains: term, mode: 'insensitive' } },
              { lastName: { contains: term, mode: 'insensitive' } },
            ],
          },
        },
      },
    ]),
  }));

  return {
    ...ELIGIBLE_GUEST_INVITATION_WHERE,
    OR: [
      { guestName: { equals: parsedName.fullName, mode: 'insensitive' } },
      ...(groupPredicates.length > 0 ? [{ AND: groupPredicates }] : []),
    ],
  };
}

async function loadFallbackCandidates(
  where: Prisma.InvitationCodeWhereInput,
  options:
    | { select: Prisma.InvitationCodeSelect; include?: undefined }
    | { include: Prisma.InvitationCodeInclude; select?: undefined },
  limit: number
): Promise<unknown[]> {
  if ('select' in options && options.select !== undefined) {
    return prisma.invitationCode.findMany({
      where,
      select: options.select,
      take: limit,
    });
  }
  return prisma.invitationCode.findMany({
    where,
    include: options.include,
    take: limit,
  });
}

export async function findFallbackGuestSearchCandidates<
  TSelect extends Prisma.InvitationCodeSelect,
>(options: {
  select: TSelect;
  limit?: number;
}): Promise<Array<Prisma.InvitationCodeGetPayload<{ select: TSelect }>>>;
export async function findFallbackGuestSearchCandidates<
  TInclude extends Prisma.InvitationCodeInclude,
>(options: {
  include: TInclude;
  limit?: number;
}): Promise<Array<Prisma.InvitationCodeGetPayload<{ include: TInclude }>>>;
export async function findFallbackGuestSearchCandidates(
  options:
    | { select: Prisma.InvitationCodeSelect; include?: undefined; limit?: number }
    | { include: Prisma.InvitationCodeInclude; select?: undefined; limit?: number }
): Promise<unknown[]> {
  const limit = options.limit ?? FALLBACK_GUEST_SEARCH_LIMIT;

  if (typeof prisma.$queryRaw === 'function') {
    const invitationCodeTable = Prisma.raw(qualifyPostgresTable('InvitationCode'));
    const householdMemberTable = Prisma.raw(qualifyPostgresTable('HouseholdMember'));
    const accentedRows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT ic.id
      FROM ${invitationCodeTable} ic
      WHERE ic."isSample" = false
        AND ic.code <> ''
        AND NOT ('address-collection' = ANY(ic."partyTags"))
        AND (
          ic."guestName" ~ '[^[:ascii:]]'
          OR ic."plusOneFirstName" ~ '[^[:ascii:]]'
          OR ic."plusOneLastName" ~ '[^[:ascii:]]'
          OR EXISTS (
            SELECT 1
            FROM ${householdMemberTable} hm
            WHERE hm."invitationCodeId" = ic.id
              AND hm.role <> 'CHILD'
              AND (
                hm."fullName" ~ '[^[:ascii:]]'
                OR hm."firstName" ~ '[^[:ascii:]]'
                OR hm."lastName" ~ '[^[:ascii:]]'
              )
          )
        )
      LIMIT ${limit}
    `);

    if (Array.isArray(accentedRows)) {
      if (accentedRows.length === 0) {
        return [];
      }
      return loadFallbackCandidates(
        {
          ...ELIGIBLE_GUEST_INVITATION_WHERE,
          id: { in: accentedRows.map((row) => row.id) },
        },
        options,
        limit
      );
    }
  }

  return loadFallbackCandidates(ELIGIBLE_GUEST_INVITATION_WHERE, options, limit);
}
