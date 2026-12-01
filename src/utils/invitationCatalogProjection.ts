import { z } from 'zod';
import { INVITATION_MAX_CATALOG_LIMIT } from '@/utils/invitationPagination';
import type {
  InvitationCatalogSeatingFilter,
  InvitationCatalogView,
} from '@/features/registry';

const CATALOG_VIEWS = [
  'full',
  'codes',
  'address',
  'roster',
  'seating',
] as const satisfies readonly InvitationCatalogView[];

const CATALOG_SEATING_FILTERS = [
  'all',
  'unassigned',
] as const satisfies readonly InvitationCatalogSeatingFilter[];

const PureInvitationCatalogQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(
      INVITATION_MAX_CATALOG_LIMIT,
      `Limit cannot exceed ${INVITATION_MAX_CATALOG_LIMIT}.`,
    )
    .default(INVITATION_MAX_CATALOG_LIMIT),
  search: z.string().trim().max(200).optional(),
  orderBy: z
    .enum([
      'createdAt',
      'guestName',
      'code',
      'householdName',
      'partyGroup',
      'usedAt',
      'id',
    ])
    .default('createdAt'),
  orderDir: z.enum(['asc', 'desc']).default('desc'),
  view: z.enum(CATALOG_VIEWS).optional(),
  seatingFilter: z.enum(CATALOG_SEATING_FILTERS).optional(),
});

export interface ParsedCatalogQuery {
  page: number;
  limit: number;
  search?: string;
  orderBy:
    | 'createdAt'
    | 'guestName'
    | 'code'
    | 'householdName'
    | 'partyGroup'
    | 'usedAt'
    | 'id';
  orderDir: 'asc' | 'desc';
  view: InvitationCatalogView;
  seatingFilter: InvitationCatalogSeatingFilter;
}

export function parseDemoCatalogQueryParams(
  searchParams: URLSearchParams,
): { ok: true; data: ParsedCatalogQuery } | { ok: false; error: string } {
  const rawPage = searchParams.get('page');
  const rawLimit = searchParams.get('limit');
  const rawSearch = searchParams.get('search') ?? searchParams.get('q');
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

  const parsed = PureInvitationCatalogQuerySchema.safeParse(queryInput);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => issue.message).join(', ');
    return { ok: false, error: `Invalid query parameters: ${details}` };
  }

  return {
    ok: true,
    data: {
      page: parsed.data.page,
      limit: parsed.data.limit,
      search: parsed.data.search,
      orderBy: parsed.data.orderBy,
      orderDir: parsed.data.orderDir,
      view: parsed.data.view ?? 'full',
      seatingFilter: parsed.data.seatingFilter ?? 'all',
    },
  };
}

function normalizeExtraObject(extraFields: unknown): Record<string, unknown> | null {
  if (!extraFields) return null;
  if (typeof extraFields === 'string') {
    try {
      const parsed: unknown = JSON.parse(extraFields);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      return null;
    } catch {
      return null;
    }
  }
  if (typeof extraFields === 'object' && !Array.isArray(extraFields)) {
    return extraFields as Record<string, unknown>;
  }
  return null;
}

function deriveCatalogAttendanceStatus(
  guest: { used?: boolean | null; extraFields?: unknown },
): 'attending' | 'declined' | 'pending' {
  const extra = normalizeExtraObject(guest.extraFields);
  const rawVal =
    extra?.attendanceStatus ??
    extra?.rsvpStatus ??
    extra?.attendance ??
    extra?.rsvp ??
    extra?.attending ??
    extra?.status;

  if (rawVal !== undefined && rawVal !== null) {
    if (typeof rawVal === 'boolean') {
      return rawVal ? 'attending' : 'declined';
    }
    if (typeof rawVal === 'string') {
      const val = rawVal.trim().toLowerCase();
      if (['attending', 'accepted', 'yes', 'confirmed', 'true'].includes(val)) {
        return 'attending';
      }
      if (['declined', 'no', 'rejected', 'false'].includes(val)) {
        return 'declined';
      }
      if (val === 'pending') {
        return 'pending';
      }
    }
  }

  return guest.used === true ? 'attending' : 'pending';
}

export interface CatalogSeatingEligibilityCandidate {
  isSample?: boolean | null;
  partyTags?: unknown;
  used?: boolean | null;
  extraFields?: unknown;
  members?: ReadonlyArray<{ id?: string }> | null;
  subEventRsvps?: ReadonlyArray<{
    memberRsvps?: ReadonlyArray<{
      householdMemberId?: string;
      status?: string | null;
    }> | null;
  }> | null;
}

/**
 * Pure, client-bundle-safe seating eligibility check matching `isGuestEligibleForSeating`.
 */
export function isCatalogGuestEligibleForSeating(
  guest: CatalogSeatingEligibilityCandidate | null | undefined,
): boolean {
  if (!guest || guest.isSample === true) {
    return false;
  }
  if (
    Array.isArray(guest.partyTags) &&
    guest.partyTags.some(
      (tag) => typeof tag === 'string' && tag.trim().toLowerCase() === 'address-collection',
    )
  ) {
    return false;
  }
  if (Array.isArray(guest.members) && guest.members.length > 0 && Array.isArray(guest.subEventRsvps)) {
    const attendingMemberIds = new Set<string>();
    let hasDecidedMemberRsvps = false;
    for (const rsvp of guest.subEventRsvps) {
      if (!rsvp || !Array.isArray(rsvp.memberRsvps)) continue;
      for (const mr of rsvp.memberRsvps) {
        if (!mr || typeof mr.householdMemberId !== 'string' || !mr.householdMemberId) continue;
        const normalized = typeof mr.status === 'string' ? mr.status.trim().toLowerCase() : '';
        if (normalized === 'attending') {
          hasDecidedMemberRsvps = true;
          attendingMemberIds.add(mr.householdMemberId);
        } else if (normalized === 'declined') {
          hasDecidedMemberRsvps = true;
        }
      }
    }
    if (hasDecidedMemberRsvps) {
      return attendingMemberIds.size > 0;
    }
  }
  return deriveCatalogAttendanceStatus(guest) !== 'declined';
}

export function sortCatalogItemsDeterministically<T extends object>(
  items: T[],
  orderBy: ParsedCatalogQuery['orderBy'],
  orderDir: ParsedCatalogQuery['orderDir'],
): T[] {
  return [...items].sort((a, b) => {
    const recA = a as Record<string, unknown>;
    const recB = b as Record<string, unknown>;
    const rawA = recA[orderBy] ?? '';
    const rawB = recB[orderBy] ?? '';
    const strA = rawA instanceof Date ? rawA.toISOString() : String(rawA);
    const strB = rawB instanceof Date ? rawB.toISOString() : String(rawB);
    const primaryCmp = strA.localeCompare(strB);
    if (primaryCmp !== 0) {
      return orderDir === 'asc' ? primaryCmp : -primaryCmp;
    }
    return String(recA.id ?? '').localeCompare(String(recB.id ?? ''));
  });
}

function ensureRosterEventRsvpsInExtraFields(
  extraFields: unknown,
  subEventRsvps: unknown,
): unknown {
  if (!Array.isArray(subEventRsvps) || subEventRsvps.length === 0) {
    return extraFields ?? null;
  }
  const baseExtra = normalizeExtraObject(extraFields) ?? {};
  if (Array.isArray(baseExtra.eventRsvps) && baseExtra.eventRsvps.length > 0) {
    return baseExtra;
  }

  const synthesized = subEventRsvps
    .filter((rsvp): rsvp is Record<string, unknown> => Boolean(rsvp && typeof rsvp === 'object'))
    .map((rsvp) => ({
      subEventId: typeof rsvp.subEventId === 'string' ? rsvp.subEventId : '',
      subEventTitle: typeof rsvp.subEventTitle === 'string' ? rsvp.subEventTitle : 'Event',
      status:
        rsvp.status === 'attending' || rsvp.status === 'declined' ? rsvp.status : 'pending',
      plusOneCount: typeof rsvp.plusOneCount === 'number' ? rsvp.plusOneCount : 0,
    }));

  return {
    ...baseExtra,
    eventRsvps: synthesized,
  };
}

function isRecordObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

export function projectDemoCatalogItem(
  rawItem: object,
  view: InvitationCatalogView,
): Record<string, unknown> {
  const fullItem = rawItem as Record<string, unknown>;

  if (view === 'codes') {
    return {
      id: fullItem.id,
      code: fullItem.code,
      isSample: Boolean(fullItem.isSample),
      partyTags: Array.isArray(fullItem.partyTags) ? fullItem.partyTags : [],
    };
  }

  if (view === 'address') {
    return {
      id: fullItem.id,
      code: fullItem.code,
      guestName: fullItem.guestName,
      email: fullItem.email ?? null,
      householdName: fullItem.householdName ?? null,
      partyGroup: fullItem.partyGroup ?? null,
      partyTags: Array.isArray(fullItem.partyTags) ? fullItem.partyTags : [],
      isSample: Boolean(fullItem.isSample),
      addressLine1: fullItem.addressLine1 ?? null,
      addressLine2: fullItem.addressLine2 ?? null,
      city: fullItem.city ?? null,
      state: fullItem.state ?? null,
      zipCode: fullItem.zipCode ?? null,
      country: fullItem.country ?? null,
    };
  }

  if (view === 'roster') {
    const { subEventRsvps, ...rest } = fullItem;
    return {
      ...rest,
      extraFields: ensureRosterEventRsvpsInExtraFields(rest.extraFields, subEventRsvps),
    };
  }

  if (view === 'seating') {
    const members = Array.isArray(fullItem.members)
      ? fullItem.members.filter(isRecordObject).map((m) => ({
        id: m.id,
        invitationCodeId: m.invitationCodeId,
        fullName: m.fullName,
        firstName: m.firstName ?? null,
        lastName: m.lastName ?? null,
        role: m.role,
        dietaryNotes: m.dietaryNotes ?? null,
        tags: Array.isArray(m.tags) ? m.tags : [],
        displayOrder: m.displayOrder ?? 0,
        seatNumber: m.seatNumber ?? null,
      }))
      : [];
    const subEventRsvps = Array.isArray(fullItem.subEventRsvps)
      ? fullItem.subEventRsvps.filter(isRecordObject).map((rsvp) => ({
        id: rsvp.id,
        subEventId: rsvp.subEventId,
        status:
          rsvp.status === 'attending' || rsvp.status === 'declined' ? rsvp.status : 'pending',
        plusOneCount: rsvp.plusOneCount ?? 0,
        plusOneNames: Array.isArray(rsvp.plusOneNames) ? rsvp.plusOneNames : [],
        mealSelections: Array.isArray(rsvp.mealSelections) ? rsvp.mealSelections : [],
        dietaryNotes: rsvp.dietaryNotes ?? null,
        memberRsvps: Array.isArray(rsvp.memberRsvps)
          ? rsvp.memberRsvps.filter(isRecordObject).map((mr) => ({
            id: mr.id,
            householdMemberId: mr.householdMemberId,
            status:
              mr.status === 'attending' || mr.status === 'declined' ? mr.status : 'pending',
            mealOptionId: mr.mealOptionId ?? null,
            dietaryNotes: mr.dietaryNotes ?? null,
          }))
          : [],
      }))
      : [];

    return {
      id: fullItem.id,
      code: fullItem.code,
      guestName: fullItem.guestName,
      householdName: fullItem.householdName ?? null,
      partyGroup: fullItem.partyGroup ?? null,
      partyTags: Array.isArray(fullItem.partyTags) ? fullItem.partyTags : [],
      dietaryNotes: fullItem.dietaryNotes ?? null,
      plusOneAllocations: fullItem.plusOneAllocations ?? 0,
      plusOneFirstName: fullItem.plusOneFirstName ?? null,
      plusOneLastName: fullItem.plusOneLastName ?? null,
      extraFields: fullItem.extraFields ?? null,
      used: Boolean(fullItem.used),
      tableId: fullItem.tableId ?? null,
      seatNumber: fullItem.seatNumber ?? null,
      plusOneSeatNumbers: Array.isArray(fullItem.plusOneSeatNumbers)
        ? fullItem.plusOneSeatNumbers
        : [],
      isSample: Boolean(fullItem.isSample),
      members,
      subEventRsvps,
    };
  }

  return fullItem;
}
