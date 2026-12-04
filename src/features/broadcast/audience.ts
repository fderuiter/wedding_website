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
    return records.filter(
      (item) =>
        (!excludeSampleGuests || item?.isSample !== true) &&
        (item?.partyTags === undefined || !hasAddressCollectionTag(item.partyTags))
    );
  }

  const hasSelectedIds = Boolean(filters.selectedIds && filters.selectedIds.length > 0);
  const selectedIdSet = hasSelectedIds ? new Set(filters.selectedIds) : null;

  const explicitlyIncludesAddressCollection = hasAddressCollectionTag(filters.partyTags);

  const checkRedeemed = !hasSelectedIds && filters.status === 'redeemed';
  const checkUnused = !hasSelectedIds && filters.status === 'unused';
  const effectiveAddressStatus = !hasSelectedIds
    ? (filters.addressStatus ?? filters.addressFilter)
    : undefined;
  const checkAddress = Boolean(effectiveAddressStatus && effectiveAddressStatus !== 'all');
  const effectiveDietary = !hasSelectedIds
    ? (filters.dietaryCategory ?? filters.dietaryFilter)
    : undefined;
  const checkDietary = Boolean(effectiveDietary && effectiveDietary !== 'all');
  const targetPartyGroup =
    !hasSelectedIds && filters.partyGroup && filters.partyGroup !== 'all'
      ? filters.partyGroup
      : null;
  const partyTagsFilter =
    !hasSelectedIds && applyDbPredicates && filters.partyTags && filters.partyTags.length > 0
      ? filters.partyTags
      : null;
  const targetHousehold =
    !hasSelectedIds && applyDbPredicates && filters.householdName && filters.householdName.trim()
      ? filters.householdName.trim().toLowerCase()
      : '';
  const normalizedSearchQuery =
    !hasSelectedIds && filters.searchQuery && filters.searchQuery.trim()
      ? filters.searchQuery.trim().toLowerCase()
      : '';
  const targetSubEventId = !hasSelectedIds && filters.subEventId ? filters.subEventId : '';
  const subEventRsvpStatus = targetSubEventId ? filters.subEventRsvpStatus || 'all' : 'all';
  const hasNonSelectedFilters =
    checkRedeemed ||
    checkUnused ||
    checkAddress ||
    checkDietary ||
    targetPartyGroup !== null ||
    partyTagsFilter !== null ||
    Boolean(targetHousehold) ||
    Boolean(normalizedSearchQuery) ||
    Boolean(targetSubEventId);

  const targetAttendance =
    filters.attendanceStatus && filters.attendanceStatus !== 'all'
      ? filters.attendanceStatus
      : null;
  const resolveAttendance = targetAttendance !== null ? getAttendanceStatus : null;
  const resolveAddressComplete = checkAddress ? isAddressComplete : null;
  const resolveDietary = checkDietary ? matchDietaryCategory : null;

  return records.filter((item) => {
    if (excludeSampleGuests && item?.isSample === true) {
      return false;
    }

    if (selectedIdSet && applyDbPredicates && !selectedIdSet.has(item.id)) {
      return false;
    }

    if (
      !explicitlyIncludesAddressCollection &&
      item.partyTags !== undefined &&
      hasAddressCollectionTag(item.partyTags)
    ) {
      if (!selectedIdSet || !selectedIdSet.has(item.id)) {
        return false;
      }
    }

    if (hasNonSelectedFilters) {
      if (checkRedeemed && !item.used) return false;
      if (checkUnused && item.used) return false;

      if (resolveAddressComplete !== null) {
        const complete = resolveAddressComplete(item);
        if (effectiveAddressStatus === 'complete' && !complete) return false;
        if (effectiveAddressStatus === 'missing' && complete) return false;
      }

      if (resolveDietary !== null) {
        const matchesPrimaryDietary = resolveDietary(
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
              resolveDietary(m.dietaryNotes, effectiveDietary)
          );
        if (!matchesPrimaryDietary && !matchesMemberDietary) {
          return false;
        }
      }

      if (targetPartyGroup !== null && (item.partyGroup || '') !== targetPartyGroup) {
        return false;
      }

      if (partyTagsFilter !== null) {
        const itemTags = Array.isArray(item.partyTags) ? item.partyTags : [];
        if (!partyTagsFilter.some((tag) => itemTags.includes(tag))) {
          return false;
        }
      }

      if (targetHousehold) {
        const itemHh = item.householdName ? String(item.householdName).toLowerCase() : '';
        if (!itemHh.includes(targetHousehold)) return false;
      }

      if (normalizedSearchQuery && !matchesNormalizedGuestSearchQuery(item, normalizedSearchQuery)) {
        return false;
      }

      if (targetSubEventId) {
        if (!isPublicSubEvent && Array.isArray(item.subEventAccesses)) {
          const hasAccess = item.subEventAccesses.some(
            (acc: any) => acc.subEventId === targetSubEventId
          );
          if (!hasAccess) return false;
        }
        if (Array.isArray(item.subEventRsvps)) {
          const matchingRsvp = item.subEventRsvps.find(
            (r: any) => r.subEventId === targetSubEventId
          );
          if (subEventRsvpStatus === 'pending') {
            if (matchingRsvp && matchingRsvp.status !== 'pending') return false;
          } else if (subEventRsvpStatus !== 'all') {
            if (!matchingRsvp || matchingRsvp.status !== subEventRsvpStatus) return false;
          }
        }
      }
    }

    if (resolveAttendance !== null && resolveAttendance(item as any) !== targetAttendance) {
      return false;
    }

    return true;
  });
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
