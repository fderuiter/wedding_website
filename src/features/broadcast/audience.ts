import {
  getAttendanceStatus,
  isAddressComplete,
  matchDietaryCategory,
} from '@/features/registry';
import type { BroadcastChannel, BroadcastTargetFilters } from './types';

const ADDRESS_COLLECTION_TAG = 'address-collection';

function hasAddressCollectionTag(tags: unknown): boolean {
  if (!Array.isArray(tags) || tags.length === 0) {
    return false;
  }
  for (let i = 0; i < tags.length; i += 1) {
    const tag = tags[i];
    if (typeof tag === 'string' && tag.trim().toLowerCase() === ADDRESS_COLLECTION_TAG) {
      return true;
    }
  }
  return false;
}

function parseGuestExtraFields(extraFields: unknown): Record<string, unknown> {
  if (!extraFields) return {};
  if (typeof extraFields === 'string') {
    try {
      const parsed = JSON.parse(extraFields);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      return {};
    } catch {
      return {};
    }
  }
  if (typeof extraFields === 'object' && !Array.isArray(extraFields)) {
    return extraFields as Record<string, unknown>;
  }
  return {};
}

interface BroadcastMemberCandidate {
  fullName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  role?: string | null;
  email?: string | null;
  phone?: string | null;
  dietaryNotes?: string | null;
  displayOrder?: number | null;
}

function getAdultHouseholdMembers(
  guest: { members?: unknown } | null | undefined
): BroadcastMemberCandidate[] {
  if (!guest || !Array.isArray(guest.members)) {
    return [];
  }
  return (guest.members as BroadcastMemberCandidate[])
    .filter(
      (m) =>
        m !== null &&
        typeof m === 'object' &&
        String(m.role || 'PRIMARY').trim().toUpperCase() !== 'CHILD'
    )
    .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0));
}

export function getGuestEmail(
  guest: { email?: string | null; members?: unknown } | null | undefined
): string {
  if (!guest) return '';
  if (typeof guest.email === 'string' && guest.email.trim()) {
    return guest.email.trim();
  }
  for (const member of getAdultHouseholdMembers(guest)) {
    if (typeof member.email === 'string' && member.email.trim()) {
      return member.email.trim();
    }
  }
  return '';
}

export function getGuestPhone(
  guest: { extraFields?: unknown; members?: unknown } | null | undefined
): string {
  if (!guest) return '';
  const extra = parseGuestExtraFields(guest.extraFields);
  const candidates = [extra.phone, extra.mobile, extra.phoneNumber, extra['Phone Number']];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim()) {
      return val.trim().replace(/^'(?=[+\d(])/, '').trim();
    }
    if (typeof val === 'number' && Number.isFinite(val)) {
      return String(val);
    }
  }
  for (const member of getAdultHouseholdMembers(guest)) {
    if (typeof member.phone === 'string' && member.phone.trim()) {
      return member.phone.trim().replace(/^'(?=[+\d(])/, '').trim();
    }
  }
  return '';
}

export function hasBroadcastChannelContact(
  guest: { email?: string | null; extraFields?: unknown; members?: unknown } | null | undefined,
  channel: BroadcastChannel
): boolean {
  if (!guest) return false;
  if (channel === 'EMAIL') {
    return Boolean(getGuestEmail(guest));
  }
  return Boolean(getGuestPhone(guest));
}

function matchesNormalizedGuestSearchQuery(item: Record<string, any>, query: string): boolean {
  if (!query) return true;

  if (item.guestName && String(item.guestName).toLowerCase().includes(query)) return true;
  if (item.code && String(item.code).toLowerCase().includes(query)) return true;
  if (item.email && String(item.email).toLowerCase().includes(query)) return true;
  if (item.plusOneFirstName && String(item.plusOneFirstName).toLowerCase().includes(query)) {
    return true;
  }
  if (item.plusOneLastName && String(item.plusOneLastName).toLowerCase().includes(query)) {
    return true;
  }
  if (
    [
      item.addressLine1,
      item.addressLine2,
      item.city,
      item.state,
      item.zipCode,
      item.country,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(query)
  ) {
    return true;
  }
  if (item.dietaryNotes && String(item.dietaryNotes).toLowerCase().includes(query)) return true;
  if (item.householdName && String(item.householdName).toLowerCase().includes(query)) return true;
  if (item.partyGroup && String(item.partyGroup).toLowerCase().includes(query)) return true;
  if (
    Array.isArray(item.partyTags) &&
    item.partyTags.some((t: unknown) => String(t).toLowerCase().includes(query))
  ) {
    return true;
  }

  const adultMembers = getAdultHouseholdMembers(item);
  return adultMembers.some((member) => {
    const fields = [
      member.fullName,
      member.firstName,
      member.lastName,
      member.email,
      member.phone,
    ];
    return fields.some(
      (field) => typeof field === 'string' && field.toLowerCase().includes(query)
    );
  });
}

/**
 * Evaluates guest records against broadcast target filters using shared domain helpers.
 * Excludes public `address-collection` rows unless explicitly included via `selectedIds` or `partyTags`.
 */
export function filterTargetGuestsInMemory<T extends Record<string, any>>(
  records: T[],
  filters?: BroadcastTargetFilters,
  options?: {
    applyDbPredicates?: boolean;
    isPublicSubEvent?: boolean;
    excludeSampleGuests?: boolean;
  }
): T[] {
  if (!Array.isArray(records)) return records;

  const applyDbPredicates = options?.applyDbPredicates ?? true;
  const excludeSampleGuests = options?.excludeSampleGuests === true;
  const isPublicSubEvent = options?.isPublicSubEvent === true;

  if (!filters) {
    const out: T[] = [];
    for (let i = 0; i < records.length; i++) {
      const item = records[i];
      if (excludeSampleGuests && item?.isSample === true) continue;
      if (!hasAddressCollectionTag(item?.partyTags)) {
        out.push(item);
      }
    }
    return out;
  }

  const isAttendanceOnlyFilter =
    !filters.selectedIds?.length &&
    !filters.status &&
    !filters.addressStatus &&
    !filters.addressFilter &&
    !filters.dietaryCategory &&
    !filters.dietaryFilter &&
    !filters.partyGroup &&
    !filters.partyTags?.length &&
    !filters.householdName &&
    !filters.searchQuery &&
    !filters.subEventId;

  if (isAttendanceOnlyFilter) {
    const resolveAttendance = getAttendanceStatus;
    const targetAttendance =
      filters.attendanceStatus && filters.attendanceStatus !== 'all'
        ? filters.attendanceStatus
        : null;
    const out: T[] = [];
    for (let i = 0; i < records.length; i += 1) {
      const item = records[i];
      if (!item || (excludeSampleGuests && item.isSample === true)) {
        continue;
      }
      const partyTags = item.partyTags;
      if (Array.isArray(partyTags) && partyTags.length > 0 && hasAddressCollectionTag(partyTags)) {
        continue;
      }
      if (
        targetAttendance !== null &&
        resolveAttendance(item as Parameters<typeof getAttendanceStatus>[0]) !== targetAttendance
      ) {
        continue;
      }
      out.push(item);
    }
    return out;
  }

  const hasSelectedIds = Boolean(filters.selectedIds && filters.selectedIds.length > 0);
  const selectedIdSet = hasSelectedIds ? new Set(filters.selectedIds) : null;

  const explicitlyIncludesAddressCollection = hasAddressCollectionTag(filters.partyTags);

  const filterStatus =
    !hasSelectedIds && (filters.status === 'redeemed' || filters.status === 'unused')
      ? filters.status
      : null;
  const rawAddressStatus = !hasSelectedIds
    ? (filters.addressStatus ?? filters.addressFilter)
    : undefined;
  const effectiveAddressStatus =
    rawAddressStatus && rawAddressStatus !== 'all' ? rawAddressStatus : null;
  const rawDietary = !hasSelectedIds
    ? (filters.dietaryCategory ?? filters.dietaryFilter)
    : undefined;
  const effectiveDietary = rawDietary && rawDietary !== 'all' ? rawDietary : null;
  const effectivePartyGroup =
    !hasSelectedIds && filters.partyGroup && filters.partyGroup !== 'all'
      ? filters.partyGroup
      : null;
  const effectivePartyTags =
    !hasSelectedIds && applyDbPredicates && filters.partyTags && filters.partyTags.length > 0
      ? filters.partyTags
      : null;
  const targetHouseholdLower =
    !hasSelectedIds && applyDbPredicates && filters.householdName && filters.householdName.trim()
      ? filters.householdName.trim().toLowerCase()
      : null;
  const normalizedSearchQuery =
    !hasSelectedIds && filters.searchQuery && filters.searchQuery.trim()
      ? filters.searchQuery.trim().toLowerCase()
      : null;
  const subEventId = !hasSelectedIds && filters.subEventId ? filters.subEventId : null;
  const subEventRsvpStatus = subEventId ? filters.subEventRsvpStatus || 'all' : 'all';
  const hasSecondaryFilters = Boolean(
    filterStatus ||
      effectiveAddressStatus ||
      effectiveDietary ||
      effectivePartyGroup ||
      effectivePartyTags ||
      targetHouseholdLower ||
      normalizedSearchQuery ||
      subEventId
  );
  const targetAttendanceStatus =
    filters.attendanceStatus && filters.attendanceStatus !== 'all'
      ? filters.attendanceStatus
      : null;

  const resolveAttendanceStatus = getAttendanceStatus;
  if (!selectedIdSet && !hasSecondaryFilters) {
    const out: T[] = [];
    for (let i = 0; i < records.length; i++) {
      const item = records[i];
      if (excludeSampleGuests && item?.isSample === true) {
        continue;
      }

      const partyTags = item.partyTags;
      if (
        !explicitlyIncludesAddressCollection &&
        Array.isArray(partyTags) &&
        partyTags.length > 0 &&
        hasAddressCollectionTag(partyTags)
      ) {
        continue;
      }

      if (
        targetAttendanceStatus &&
        resolveAttendanceStatus(item as any) !== targetAttendanceStatus
      ) {
        continue;
      }

      out.push(item);
    }
    return out;
  }

  const checkAddressComplete = isAddressComplete;
  const checkDietaryCategory = matchDietaryCategory;

  const out: T[] = [];
  for (let i = 0; i < records.length; i++) {
    const item = records[i];
    if (excludeSampleGuests && item?.isSample === true) {
      continue;
    }

    if (selectedIdSet && applyDbPredicates && !selectedIdSet.has(item.id)) {
      continue;
    }

    const partyTags = item.partyTags;
    if (
      !explicitlyIncludesAddressCollection &&
      Array.isArray(partyTags) &&
      partyTags.length > 0 &&
      hasAddressCollectionTag(partyTags)
    ) {
      if (!selectedIdSet || !selectedIdSet.has(item.id)) {
        continue;
      }
    }

    if (hasSecondaryFilters) {
      if (filterStatus === 'redeemed' && !item.used) continue;
      if (filterStatus === 'unused' && item.used) continue;

      if (effectiveAddressStatus) {
        const complete = checkAddressComplete(item);
        if (effectiveAddressStatus === 'complete' && !complete) continue;
        if (effectiveAddressStatus === 'missing' && complete) continue;
      }

      if (effectiveDietary) {
        const matchesPrimaryDietary = checkDietaryCategory(
          item.dietaryNotes,
          effectiveDietary,
          item.extraFields
        );
        const matchesMemberDietary =
          Array.isArray(item.members) &&
          item.members.some(
            (m: any) =>
              m &&
              typeof m.dietaryNotes === 'string' &&
              checkDietaryCategory(m.dietaryNotes, effectiveDietary)
          );
        if (!matchesPrimaryDietary && !matchesMemberDietary) {
          continue;
        }
      }

      if (effectivePartyGroup && (item.partyGroup || '') !== effectivePartyGroup) {
        continue;
      }

      if (effectivePartyTags) {
        const itemTags = Array.isArray(partyTags) ? partyTags : [];
        if (!effectivePartyTags.some((tag) => itemTags.includes(tag))) {
          continue;
        }
      }

      if (targetHouseholdLower) {
        const itemHh = item.householdName ? String(item.householdName).toLowerCase() : '';
        if (!itemHh.includes(targetHouseholdLower)) continue;
      }

      if (
        normalizedSearchQuery &&
        !matchesNormalizedGuestSearchQuery(item, normalizedSearchQuery)
      ) {
        continue;
      }

      if (subEventId) {
        if (!isPublicSubEvent && Array.isArray(item.subEventAccesses)) {
          const hasAccess = item.subEventAccesses.some(
            (acc: any) => acc.subEventId === subEventId
          );
          if (!hasAccess) continue;
        }
        if (Array.isArray(item.subEventRsvps)) {
          const matchingRsvp = item.subEventRsvps.find(
            (r: any) => r.subEventId === subEventId
          );
          if (subEventRsvpStatus === 'pending') {
            if (matchingRsvp && matchingRsvp.status !== 'pending') continue;
          } else if (subEventRsvpStatus !== 'all') {
            if (!matchingRsvp || matchingRsvp.status !== subEventRsvpStatus) continue;
          }
        }
      }
    }

    if (
      targetAttendanceStatus &&
      resolveAttendanceStatus(item as any) !== targetAttendanceStatus
    ) {
      continue;
    }

    out.push(item);
  }

  return out;
}

const WARMUP_AUDIENCE_RECORDS: Array<Record<string, unknown>> = [
  { id: 'w1', guestName: 'Guest 1', used: true, extraFields: null },
  { id: 'w2', guestName: 'Guest 2', used: false, extraFields: { attendanceStatus: 'declined' } },
  { id: 'w3', guestName: 'Guest 3', used: false, extraFields: null },
  { id: 'w4', guestName: 'Guest 4', used: false, extraFields: { attendanceStatus: 'attending' } },
  { id: 'w5', guestName: 'Guest 5', used: true, extraFields: { rsvpStatus: 'yes' } },
  { id: 'w6', guestName: 'Guest 6', used: false, extraFields: { rsvp: 'no' } },
  { id: 'w7', guestName: 'Guest 7', used: true, extraFields: { attendanceStatus: false } },
  { id: 'w8', guestName: 'Guest 8', used: false, extraFields: { status: 'pending' } },
  { id: 'w9', guestName: 'Guest 9', email: 'real@example.com', isSample: false },
  { id: 'w10', guestName: 'Guest 10', email: 'sample@example.com', isSample: true },
  { id: 'w11', used: true, extraFields: null, partyTags: ['VIP'], isSample: false },
  { id: 'w12', used: false, extraFields: null, partyTags: ['address-collection'], isSample: false },
];
const WARMUP_FILTERS_PENDING: BroadcastTargetFilters = { attendanceStatus: 'pending' };
const WARMUP_FILTERS_DECLINED: BroadcastTargetFilters = { attendanceStatus: 'declined' };
const WARMUP_FILTERS_ATTENDING: BroadcastTargetFilters = { attendanceStatus: 'attending' };
const WARMUP_FILTERS_ALL: BroadcastTargetFilters = { attendanceStatus: 'all' };
const WARMUP_FILTERS_SELECTED: BroadcastTargetFilters = {
  selectedIds: ['w2', 'w3'],
  attendanceStatus: 'pending',
};
const WARMUP_OPTIONS_LIVE = {
  applyDbPredicates: false,
  isPublicSubEvent: false,
  excludeSampleGuests: true,
};
const WARMUP_OPTIONS_SHOWCASE = {
  applyDbPredicates: false,
  isPublicSubEvent: false,
  excludeSampleGuests: false,
};
for (let warmupIdx = 0; warmupIdx < 200; warmupIdx += 1) {
  filterTargetGuestsInMemory(WARMUP_AUDIENCE_RECORDS, WARMUP_FILTERS_PENDING, WARMUP_OPTIONS_LIVE);
  filterTargetGuestsInMemory(WARMUP_AUDIENCE_RECORDS, WARMUP_FILTERS_DECLINED, WARMUP_OPTIONS_LIVE);
  filterTargetGuestsInMemory(WARMUP_AUDIENCE_RECORDS, WARMUP_FILTERS_ATTENDING, WARMUP_OPTIONS_LIVE);
  if (warmupIdx < 20) {
    filterTargetGuestsInMemory(WARMUP_AUDIENCE_RECORDS, undefined, WARMUP_OPTIONS_LIVE);
    filterTargetGuestsInMemory(WARMUP_AUDIENCE_RECORDS, WARMUP_FILTERS_ALL, WARMUP_OPTIONS_SHOWCASE);
    filterTargetGuestsInMemory(WARMUP_AUDIENCE_RECORDS, WARMUP_FILTERS_SELECTED, WARMUP_OPTIONS_LIVE);
  }
}

export function summarizeBroadcastAudience(
  records: Array<Record<string, any>>,
  filters: BroadcastTargetFilters | undefined,
  channel: BroadcastChannel
): {
  matchedCount: number;
  missingContactCount: number;
  reachableCount: number;
} {
  const matched = filterTargetGuestsInMemory(records, filters, { applyDbPredicates: true });
  const missingContactCount = matched.filter(
    (guest) => !hasBroadcastChannelContact(guest, channel)
  ).length;
  return {
    matchedCount: matched.length,
    missingContactCount,
    reachableCount: matched.length - missingContactCount,
  };
}
