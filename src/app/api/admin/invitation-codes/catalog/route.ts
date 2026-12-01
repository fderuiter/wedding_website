import { NextRequest, NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import {
  INVITATION_MAX_CATALOG_LIMIT,
  clampInvitationPageSize,
} from '@/utils/invitationPagination';
import {
  InvitationCatalogQuerySchema,
  type InvitationCatalogView,
  type InvitationSubEventRsvpSummaryDTO,
} from '@/features/registry';
import { ADDRESS_COLLECTION_TAG } from '@/features/seating';
import {
  normalizeMealSelections,
  normalizeCustomAnswers,
  normalizePlusOneNames,
} from '@/utils/rsvpPrompts';

const CODES_SELECT = {
  id: true,
  code: true,
  isSample: true,
  partyTags: true,
} satisfies Prisma.InvitationCodeSelect;

const ADDRESS_SELECT = {
  id: true,
  code: true,
  guestName: true,
  email: true,
  householdName: true,
  partyGroup: true,
  partyTags: true,
  isSample: true,
  addressLine1: true,
  addressLine2: true,
  city: true,
  state: true,
  zipCode: true,
  country: true,
} satisfies Prisma.InvitationCodeSelect;

const ROSTER_SELECT = {
  id: true,
  code: true,
  guestName: true,
  email: true,
  addressLine1: true,
  addressLine2: true,
  city: true,
  state: true,
  zipCode: true,
  country: true,
  dietaryNotes: true,
  plusOneAllocations: true,
  plusOneFirstName: true,
  plusOneLastName: true,
  householdName: true,
  partyGroup: true,
  partyTags: true,
  extraFields: true,
  used: true,
  usedAt: true,
  tableId: true,
  seatNumber: true,
  plusOneSeatNumbers: true,
  isSample: true,
  createdAt: true,
  updatedAt: true,
  members: {
    orderBy: { displayOrder: 'asc' },
  },
} satisfies Prisma.InvitationCodeSelect;

const SEATING_SELECT = {
  id: true,
  code: true,
  guestName: true,
  householdName: true,
  partyGroup: true,
  partyTags: true,
  dietaryNotes: true,
  plusOneAllocations: true,
  plusOneFirstName: true,
  plusOneLastName: true,
  extraFields: true,
  used: true,
  tableId: true,
  seatNumber: true,
  plusOneSeatNumbers: true,
  isSample: true,
  members: {
    orderBy: { displayOrder: 'asc' },
    select: {
      id: true,
      invitationCodeId: true,
      fullName: true,
      firstName: true,
      lastName: true,
      role: true,
      dietaryNotes: true,
      tags: true,
      displayOrder: true,
      seatNumber: true,
    },
  },
  subEventRsvps: {
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      subEventId: true,
      status: true,
      plusOneCount: true,
      plusOneNames: true,
      mealSelections: true,
      dietaryNotes: true,
      memberRsvps: {
        select: {
          id: true,
          householdMemberId: true,
          status: true,
          mealOptionId: true,
          dietaryNotes: true,
        },
      },
    },
  },
} satisfies Prisma.InvitationCodeSelect;

const FULL_INCLUDE = {
  members: {
    orderBy: { displayOrder: 'asc' },
  },
  subEventRsvps: {
    include: {
      memberRsvps: true,
      subEvent: {
        select: { id: true, title: true },
      },
    },
    orderBy: { createdAt: 'asc' },
  },
} satisfies Prisma.InvitationCodeInclude;

function buildSearchWhere(search: string): Prisma.InvitationCodeWhereInput {
  return {
    OR: [
      { guestName: { contains: search, mode: 'insensitive' } },
      { code: { contains: search, mode: 'insensitive' } },
      { email: { contains: search, mode: 'insensitive' } },
      { householdName: { contains: search, mode: 'insensitive' } },
      { partyGroup: { contains: search, mode: 'insensitive' } },
      { dietaryNotes: { contains: search, mode: 'insensitive' } },
      {
        members: {
          some: {
            OR: [
              { fullName: { contains: search, mode: 'insensitive' } },
              { email: { contains: search, mode: 'insensitive' } },
              { phone: { contains: search, mode: 'insensitive' } },
              { dietaryNotes: { contains: search, mode: 'insensitive' } },
            ],
          },
        },
      },
    ],
  };
}

async function findIneligibleUnseatedInvitationIds(): Promise<string[]> {
  if (typeof prisma.$queryRaw !== 'function') {
    return [];
  }
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT ic."id"
    FROM "InvitationCode" ic
    WHERE ic."tableId" IS NULL
      AND ic."isSample" = false
      AND (
        (
          EXISTS (SELECT 1 FROM "HouseholdMember" hm WHERE hm."invitationCodeId" = ic."id")
          AND EXISTS (
            SELECT 1 FROM "SubEventRsvp" ser
            JOIN "SubEventMemberRsvp" semr ON semr."subEventRsvpId" = ser."id"
            WHERE ser."invitationCodeId" = ic."id"
              AND LOWER(TRIM(semr."status")) IN ('attending', 'declined')
          )
          AND NOT EXISTS (
            SELECT 1 FROM "SubEventRsvp" ser
            JOIN "SubEventMemberRsvp" semr ON semr."subEventRsvpId" = ser."id"
            WHERE ser."invitationCodeId" = ic."id"
              AND LOWER(TRIM(semr."status")) = 'attending'
          )
        )
        OR (
          NOT (
            EXISTS (SELECT 1 FROM "HouseholdMember" hm WHERE hm."invitationCodeId" = ic."id")
            AND EXISTS (
              SELECT 1 FROM "SubEventRsvp" ser
              JOIN "SubEventMemberRsvp" semr ON semr."subEventRsvpId" = ser."id"
              WHERE ser."invitationCodeId" = ic."id"
                AND LOWER(TRIM(semr."status")) IN ('attending', 'declined')
            )
          )
          AND LOWER(TRIM(COALESCE(
            ic."extraFields"->>'attendanceStatus',
            ic."extraFields"->>'rsvpStatus',
            ic."extraFields"->>'attendance',
            ic."extraFields"->>'rsvp',
            ic."extraFields"->>'attending',
            ic."extraFields"->>'status',
            ''
          ))) IN ('declined', 'no', 'rejected', 'false')
        )
      )
  `;
  return Array.isArray(rows) ? rows.map((r) => r.id) : [];
}

function buildUnassignedSeatingWhere(
  ineligibleIds: string[],
): Prisma.InvitationCodeWhereInput {
  return {
    tableId: null,
    isSample: false,
    NOT: { partyTags: { has: ADDRESS_COLLECTION_TAG } },
    ...(ineligibleIds.length > 0 ? { id: { notIn: ineligibleIds } } : {}),
  };
}

interface RawCatalogMemberRsvpRecord {
  id: string;
  householdMemberId: string;
  status: string;
  mealOptionId: string | null;
  dietaryNotes: string | null;
}

interface RawCatalogSubEventRsvpRecord {
  id: string;
  subEventId: string;
  subEvent?: { id: string; title: string } | null;
  status: string;
  plusOneCount: number | null;
  plusOneNames: unknown;
  mealSelections: unknown;
  dietaryNotes: string | null;
  customAnswers?: unknown;
  memberRsvps?: RawCatalogMemberRsvpRecord[];
  updatedAt?: Date;
}

function mapFullSubEventRsvps(
  subEventRsvps: ReadonlyArray<RawCatalogSubEventRsvpRecord> | undefined,
): InvitationSubEventRsvpSummaryDTO[] {
  return (subEventRsvps || []).map((rsvp) => ({
    id: rsvp.id,
    subEventId: rsvp.subEventId,
    subEventTitle: rsvp.subEvent?.title || 'Event',
    status:
      rsvp.status === 'attending' || rsvp.status === 'declined' ? rsvp.status : 'pending',
    plusOneCount: rsvp.plusOneCount ?? 0,
    plusOneNames: normalizePlusOneNames(rsvp.plusOneNames),
    mealSelections: normalizeMealSelections(rsvp.mealSelections),
    dietaryNotes: rsvp.dietaryNotes ?? null,
    customAnswers: normalizeCustomAnswers(rsvp.customAnswers),
    memberRsvps: Array.isArray(rsvp.memberRsvps)
      ? rsvp.memberRsvps.map((mr) => ({
        id: mr.id,
        householdMemberId: mr.householdMemberId,
        status:
          mr.status === 'attending' || mr.status === 'declined' ? mr.status : 'pending',
        mealOptionId: mr.mealOptionId ?? null,
        dietaryNotes: mr.dietaryNotes ?? null,
      }))
      : [],
    updatedAt: rsvp.updatedAt instanceof Date ? rsvp.updatedAt.toISOString() : undefined,
  }));
}

function mapSeatingSubEventRsvps(
  subEventRsvps: ReadonlyArray<RawCatalogSubEventRsvpRecord> | undefined,
) {
  return (subEventRsvps || []).map((rsvp) => ({
    id: rsvp.id,
    subEventId: rsvp.subEventId,
    status:
      rsvp.status === 'attending' || rsvp.status === 'declined' ? rsvp.status : 'pending',
    plusOneCount: rsvp.plusOneCount ?? 0,
    plusOneNames: normalizePlusOneNames(rsvp.plusOneNames),
    mealSelections: normalizeMealSelections(rsvp.mealSelections),
    dietaryNotes: rsvp.dietaryNotes ?? null,
    memberRsvps: Array.isArray(rsvp.memberRsvps)
      ? rsvp.memberRsvps.map((mr) => ({
        id: mr.id,
        householdMemberId: mr.householdMemberId,
        status:
          mr.status === 'attending' || mr.status === 'declined' ? mr.status : 'pending',
        mealOptionId: mr.mealOptionId ?? null,
        dietaryNotes: mr.dietaryNotes ?? null,
      }))
      : [],
  }));
}

async function fetchProjectedCatalogRecords(params: {
  view: InvitationCatalogView;
  where: Prisma.InvitationCodeWhereInput | undefined;
  skip: number;
  limit: number;
  orderByClause: Prisma.InvitationCodeOrderByWithRelationInput[];
}): Promise<Array<Record<string, unknown>>> {
  const { view, where, skip, limit, orderByClause } = params;

  if (view === 'codes') {
    return prisma.invitationCode.findMany({
      where,
      skip,
      take: limit,
      orderBy: orderByClause,
      select: CODES_SELECT,
    });
  }

  if (view === 'address') {
    return prisma.invitationCode.findMany({
      where,
      skip,
      take: limit,
      orderBy: orderByClause,
      select: ADDRESS_SELECT,
    });
  }

  if (view === 'roster') {
    const records = await prisma.invitationCode.findMany({
      where,
      skip,
      take: limit,
      orderBy: orderByClause,
      select: ROSTER_SELECT,
    });

    const missingEventRsvpIds: string[] = [];
    for (const record of records) {
      const extra =
        record.extraFields && typeof record.extraFields === 'object' && !Array.isArray(record.extraFields)
          ? (record.extraFields as Record<string, unknown>)
          : null;
      const hasRespondedHint =
        record.used === true ||
        typeof extra?.attendanceStatus === 'string' ||
        typeof extra?.rsvpStatus === 'string';
      if (hasRespondedHint && !Array.isArray(extra?.eventRsvps)) {
        missingEventRsvpIds.push(record.id);
      }
    }

    if (
      missingEventRsvpIds.length > 0 &&
      typeof prisma.subEventRsvp?.findMany === 'function'
    ) {
      const legacyRsvps = await prisma.subEventRsvp.findMany({
        where: { invitationCodeId: { in: missingEventRsvpIds } },
        select: {
          invitationCodeId: true,
          subEventId: true,
          status: true,
          plusOneCount: true,
          subEvent: { select: { title: true } },
        },
        orderBy: { createdAt: 'asc' },
      });

      if (legacyRsvps.length > 0) {
        const byInviteId = new Map<
          string,
          Array<{
            subEventId: string;
            subEventTitle: string;
            status: 'attending' | 'declined' | 'pending';
            plusOneCount: number;
          }>
        >();
        for (const rsvp of legacyRsvps) {
          const list = byInviteId.get(rsvp.invitationCodeId) ?? [];
          list.push({
            subEventId: rsvp.subEventId,
            subEventTitle: rsvp.subEvent?.title || 'Event',
            status:
              rsvp.status === 'attending' || rsvp.status === 'declined'
                ? rsvp.status
                : 'pending',
            plusOneCount: rsvp.plusOneCount ?? 0,
          });
          byInviteId.set(rsvp.invitationCodeId, list);
        }

        return records.map((record) => {
          const backfilled = byInviteId.get(record.id);
          if (!backfilled) return record;
          const existingExtra =
            record.extraFields &&
              typeof record.extraFields === 'object' &&
              !Array.isArray(record.extraFields)
              ? (record.extraFields as Record<string, unknown>)
              : {};
          return {
            ...record,
            extraFields: {
              ...existingExtra,
              eventRsvps: backfilled,
            },
          };
        });
      }
    }

    return records;
  }

  if (view === 'seating') {
    const records = await prisma.invitationCode.findMany({
      where,
      skip,
      take: limit,
      orderBy: orderByClause,
      select: SEATING_SELECT,
    });
    return records.map((record) => {
      const { subEventRsvps, ...rest } = record;
      return {
        ...rest,
        subEventRsvps: mapSeatingSubEventRsvps(subEventRsvps),
      };
    });
  }

  const records = await prisma.invitationCode.findMany({
    where,
    skip,
    take: limit,
    orderBy: orderByClause,
    include: FULL_INCLUDE,
  });

  return records.map((record) => {
    const { subEventRsvps, ...rest } = record;
    return {
      ...rest,
      subEventRsvps: mapFullSubEventRsvps(subEventRsvps),
    };
  });
}

export const GET = withApiMiddleware(async (request: NextRequest) => {
  const { searchParams } = new URL(request.url);
  const rawPage = searchParams.get('page');
  const rawLimit = searchParams.get('limit');
  const rawSearch = searchParams.get('search');
  const rawOrderBy = searchParams.get('orderBy');
  const rawOrderDir = searchParams.get('orderDir');
  const rawView = searchParams.get('view');
  const rawSeatingFilter = searchParams.get('seatingFilter');

  const queryInput: Record<string, unknown> = {};
  if (rawPage !== null) queryInput.page = rawPage;
  if (rawLimit !== null) queryInput.limit = rawLimit;
  if (rawSearch !== null && rawSearch.trim() !== '') queryInput.search = rawSearch;
  if (rawOrderBy !== null && rawOrderBy !== '') queryInput.orderBy = rawOrderBy;
  if (rawOrderDir !== null && rawOrderDir !== '') queryInput.orderDir = rawOrderDir;
  if (rawView !== null) queryInput.view = rawView.trim();
  if (rawSeatingFilter !== null) queryInput.seatingFilter = rawSeatingFilter.trim();

  const parsed = InvitationCatalogQuerySchema.safeParse(queryInput);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => issue.message).join(', ');
    throw new ApiError(400, `Invalid query parameters: ${details}`);
  }

  const page = parsed.data.page;
  const limit = clampInvitationPageSize(parsed.data.limit, INVITATION_MAX_CATALOG_LIMIT);
  const skip = (page - 1) * limit;
  const { search, orderBy, orderDir } = parsed.data;
  const view: InvitationCatalogView = parsed.data.view ?? 'full';
  const seatingFilter = parsed.data.seatingFilter ?? 'all';

  const shouldReportHiddenSamples = seatingFilter === 'unassigned';
  const [ineligibleIds, hiddenSampleCount] = shouldReportHiddenSamples
    ? await Promise.all([
      findIneligibleUnseatedInvitationIds(),
      prisma.invitationCode.count({ where: { isSample: true } }),
    ])
    : [[], undefined];

  const whereParts: Prisma.InvitationCodeWhereInput[] = [];
  if (search) {
    whereParts.push(buildSearchWhere(search));
  }
  if (seatingFilter === 'unassigned') {
    whereParts.push(buildUnassignedSeatingWhere(ineligibleIds));
  }
  const where: Prisma.InvitationCodeWhereInput | undefined =
    whereParts.length === 0
      ? undefined
      : whereParts.length === 1
        ? whereParts[0]
        : { AND: whereParts };

  const orderByClause: Prisma.InvitationCodeOrderByWithRelationInput[] =
    orderBy === 'id' ? [{ id: orderDir }] : [{ [orderBy]: orderDir }, { id: 'asc' }];

  const [total, items] = await Promise.all([
    prisma.invitationCode.count({ where }),
    fetchProjectedCatalogRecords({ view, where, skip, limit, orderByClause }),
  ]);

  const totalPages = limit > 0 ? Math.max(1, Math.ceil(total / limit)) : 1;
  const response = NextResponse.json({
    items,
    total,
    page,
    limit,
    totalPages,
    ...(typeof hiddenSampleCount === 'number' ? { hiddenSampleCount } : {}),
  });

  response.headers.set('X-Total-Count', String(total));
  response.headers.set('X-Page', String(page));
  response.headers.set('X-Limit', String(limit));
  response.headers.set('X-Total-Pages', String(totalPages));
  if (typeof hiddenSampleCount === 'number') {
    response.headers.set('X-Hidden-Sample-Count', String(hiddenSampleCount));
  }

  return response;
});
