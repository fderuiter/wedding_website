import type { HouseholdMemberDTO, HouseholdMemberRole } from '../schemas';
import { hasAddressCollectionTag } from '@/utils/addressCollectionTag';
import { splitMemberFullName } from '@/utils/invitationValidation';
import { OPEN_PLUS_ONE_PLACEHOLDER, isPlaceholderPlusOneName } from '@/utils/rsvpPrompts';

export { OPEN_PLUS_ONE_PLACEHOLDER, hasAddressCollectionTag, isPlaceholderPlusOneName };

export type AttendanceStatus = 'attending' | 'declined' | 'pending';

export interface AttendanceStatusItem {
  used?: boolean | null;
  isAttending?: boolean | null;
  extraFields?: Record<string, any> | string | null;
}

export interface AddressItem {
  addressLine1?: string | null;
  city?: string | null;
  state?: string | null;
  zipCode?: string | null;
}

const STANDARD_DIETARY_TAG_SET = new Set([
  'gluten-free',
  'gf',
  'vegetarian',
  'vegan',
  'dairy-free',
  'df',
  'nut-free',
]);

function parseExtraFieldsObject(raw: unknown): Record<string, any> | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, any>)
        : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, any>;
  }
  return null;
}

/**
 * Extracts normalized lowercase dietary tags from a tag array, InvitationCode.extraFields,
 * or an item containing extraFields / mealSelections.
 */
export function extractDietaryTags(source?: unknown): string[] {
  if (!source) return [];

  const collected: string[] = [];
  const pushTag = (val: unknown) => {
    if (typeof val !== 'string') return;
    const normalized = val.trim().toLowerCase();
    if (normalized && !collected.includes(normalized)) {
      collected.push(normalized);
    }
  };

  if (Array.isArray(source)) {
    source.forEach(pushTag);
    return collected;
  }

  const record = parseExtraFieldsObject(source);
  if (!record) return [];

  const extra =
    record.extraFields !== undefined ? parseExtraFieldsObject(record.extraFields) ?? record : record;

  if (Array.isArray(extra.dietaryTags)) {
    extra.dietaryTags.forEach(pushTag);
  }

  if (Array.isArray(extra.mealSelections)) {
    for (const entry of extra.mealSelections) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      if (Array.isArray(obj.dietaryTags)) {
        obj.dietaryTags.forEach(pushTag);
      }
      if (Array.isArray(obj.selections)) {
        for (const sel of obj.selections) {
          if (
            sel &&
            typeof sel === 'object' &&
            Array.isArray((sel as Record<string, unknown>).dietaryTags)
          ) {
            ((sel as Record<string, unknown>).dietaryTags as unknown[]).forEach(pushTag);
          }
        }
      }
    }
  }

  return collected;
}

/**
 * Evaluates whether guest dietary notes or structured meal dietary tags match a given category filter.
 * An empty or 'all' category returns true immediately before inspecting notes or tags.
 */
export function matchDietaryCategory(
  notes: string | null | undefined,
  category?: string | null,
  structuredSource?: unknown
): boolean {
  if (!category || category === 'all') return true;

  const normalizedCategory = category.trim().toLowerCase();
  const hasNotes = Boolean(notes && notes.trim());
  const lower = hasNotes ? notes!.trim().toLowerCase() : '';
  const allTags = extractDietaryTags(structuredSource);
  const restrictionTags = allTags.filter((tag) => tag !== 'kids');

  if (normalizedCategory === 'kids') {
    return allTags.includes('kids') || /\b(kid|kids|child|children)\b/i.test(lower);
  }

  if (!hasNotes && restrictionTags.length === 0) return false;

  const notesGlutenFree = hasNotes && /\b(gf|gluten[- ]free|gluten)\b/i.test(lower);
  const notesVegan = hasNotes && /\b(vegan)\b/i.test(lower);
  const notesVegetarian = hasNotes && /\b(vegetarian|veg)\b/i.test(lower) && !notesVegan;
  const notesDairyFree = hasNotes && /\b(df|dairy[- ]free|dairy|lactose)\b/i.test(lower);
  const notesNutFree = hasNotes && /\b(nut[- ]free|nut|nuts|peanut|allergy|allergies)\b/i.test(lower);
  const notesOther =
    hasNotes &&
    !notesGlutenFree &&
    !notesVegan &&
    !notesVegetarian &&
    !notesDairyFree &&
    !notesNutFree;

  const tagGlutenFree =
    restrictionTags.includes('gluten-free') || restrictionTags.includes('gf');
  const tagVegan = restrictionTags.includes('vegan');
  const tagVegetarian = restrictionTags.includes('vegetarian');
  const tagDairyFree =
    restrictionTags.includes('dairy-free') || restrictionTags.includes('df');
  const tagNutFree = restrictionTags.includes('nut-free');
  const tagOther = restrictionTags.some((tag) => !STANDARD_DIETARY_TAG_SET.has(tag));

  switch (normalizedCategory) {
    case 'gluten-free':
      return notesGlutenFree || tagGlutenFree;
    case 'vegetarian':
      return notesVegetarian || tagVegetarian;
    case 'vegan':
      return notesVegan || tagVegan;
    case 'dairy-free':
      return notesDairyFree || tagDairyFree;
    case 'nut-free':
      return notesNutFree || tagNutFree;
    case 'other':
      return notesOther || tagOther;
    case 'has_restriction':
      return hasNotes || restrictionTags.length > 0;
    default:
      return restrictionTags.includes(normalizedCategory) || hasNotes;
  }
}

const ATTENDING_STATUS_VALUES = new Set(['attending', 'accepted', 'yes', 'confirmed', 'true']);
const DECLINED_STATUS_VALUES = new Set(['declined', 'no', 'rejected', 'false']);

function pickRawAttendanceValue(extra: Record<string, unknown>): unknown {
  if (extra.attendanceStatus !== undefined && extra.attendanceStatus !== null) {
    return extra.attendanceStatus;
  }
  if (extra.rsvpStatus !== undefined && extra.rsvpStatus !== null) {
    return extra.rsvpStatus;
  }
  if (extra.attendance !== undefined && extra.attendance !== null) {
    return extra.attendance;
  }
  if (extra.rsvp !== undefined && extra.rsvp !== null) {
    return extra.rsvp;
  }
  if (extra.attending !== undefined && extra.attending !== null) {
    return extra.attending;
  }
  return extra.status;
}

/**
 * Derives guest RSVP attendance status ('attending', 'declined', or 'pending').
 * Checks extraFields values first; falls back to item.used (or legacy isAttending) flag.
 */
export function getAttendanceStatus(item: AttendanceStatusItem): AttendanceStatus {
  const rawExtra = item.extraFields;
  if (rawExtra) {
    if (typeof rawExtra === 'object' && !Array.isArray(rawExtra)) {
      const directObjectStatus = (rawExtra as Record<string, unknown>).attendanceStatus;
      if (
        directObjectStatus === 'attending' ||
        directObjectStatus === 'declined' ||
        directObjectStatus === 'pending'
      ) {
        return directObjectStatus;
      }
    }

    const extra = parseExtraFieldsObject(rawExtra);
    if (extra) {
      const directStatus = extra.attendanceStatus;
      if (
        directStatus === 'attending' ||
        directStatus === 'declined' ||
        directStatus === 'pending'
      ) {
        return directStatus;
      }

      const rawVal = pickRawAttendanceValue(extra);
      if (rawVal !== undefined && rawVal !== null) {
        if (typeof rawVal === 'boolean') {
          return rawVal ? 'attending' : 'declined';
        }
        if (typeof rawVal === 'string') {
          const val = rawVal.trim().toLowerCase();
          if (ATTENDING_STATUS_VALUES.has(val)) {
            return 'attending';
          }
          if (DECLINED_STATUS_VALUES.has(val)) {
            return 'declined';
          }
          if (val === 'pending') {
            return 'pending';
          }
        }
      }
    }
  }

  if (typeof item.used === 'boolean') {
    return item.used ? 'attending' : 'pending';
  }
  if (typeof item.isAttending === 'boolean') {
    return item.isAttending ? 'attending' : 'declined';
  }

  return 'pending';
}

/**
 * Formats guest attendance status as a human-readable CSV label.
 */
export function formatAttendanceLabel(item: AttendanceStatusItem): string {
  const status = getAttendanceStatus(item);
  if (status === 'attending') return 'Attending';
  if (status === 'declined') return 'Declined';
  return 'Pending';
}

/**
 * Derives an ordered list of relational HouseholdMemberDTO objects from an InvitationCode-like record.
 * Reconciles persisted `item.members` (sorted by `displayOrder`) with `plusOneAllocations` and legacy
 * companion fields so households with open or scalar-allocated plus-ones are never locked into 1-member mode.
 */
export function deriveHouseholdMembersFromInvitation(item: {
  id?: string | null;
  guestName?: string | null;
  email?: string | null;
  dietaryNotes?: string | null;
  partyTags?: string[] | null;
  plusOneAllocations?: number | null;
  plusOneFirstName?: string | null;
  plusOneLastName?: string | null;
  seatNumber?: number | null;
  plusOneSeatNumbers?: number[] | null;
  extraFields?: unknown;
  members?: ReadonlyArray<Partial<HouseholdMemberDTO>> | null;
}): HouseholdMemberDTO[] {
  const inviteId = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : 'inv';
  const extra = parseExtraFieldsObject(item.extraFields);
  const extraNames =
    extra && Array.isArray(extra.plusOneNames)
      ? extra.plusOneNames
        .filter((v): v is string => typeof v === 'string')
        .map((v) => v.trim())
      : [];
  const legacyFirstComp = [item.plusOneFirstName, item.plusOneLastName]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim())
    .join(' ');
  const seatNumbers = Array.isArray(item.plusOneSeatNumbers) ? item.plusOneSeatNumbers : [];

  if (Array.isArray(item.members) && item.members.length > 0) {
    const sorted = [...item.members].sort((a, b) => {
      const aPrimary = a.role === 'PRIMARY' ? 0 : 1;
      const bPrimary = b.role === 'PRIMARY' ? 0 : 1;
      if (aPrimary !== bPrimary) return aPrimary - bPrimary;
      return (a.displayOrder ?? 0) - (b.displayOrder ?? 0);
    });

    const normalized: HouseholdMemberDTO[] = sorted.map((m, idx) => {
      const rawName = (m.fullName || '').trim();
      const fullName =
        rawName ||
        (idx === 0 ? (item.guestName || '').trim() || 'Primary Guest' : OPEN_PLUS_ONE_PLACEHOLDER);
      const isPlaceholder = idx > 0 && isPlaceholderPlusOneName(fullName);
      const split = isPlaceholder
        ? { firstName: null, lastName: null }
        : splitMemberFullName(fullName);
      const role: HouseholdMemberRole =
        idx === 0
          ? 'PRIMARY'
          : m.role === 'PARTNER' || m.role === 'CHILD' || m.role === 'PLUS_ONE'
            ? m.role
            : isPlaceholder
              ? 'PLUS_ONE'
              : 'PARTNER';
      return {
        id: m.id && m.id.trim() ? m.id.trim() : `${inviteId}-member-${idx}`,
        invitationCodeId: m.invitationCodeId ?? inviteId,
        fullName,
        firstName: isPlaceholder ? null : (m.firstName ?? split.firstName),
        lastName: isPlaceholder ? null : (m.lastName ?? split.lastName),
        role,
        email: m.email ?? null,
        phone: m.phone ?? null,
        dietaryNotes: m.dietaryNotes ?? null,
        tags: Array.isArray(m.tags)
          ? m.tags.filter((t: unknown): t is string => typeof t === 'string')
          : [],
        displayOrder: idx,
        seatNumber: typeof m.seatNumber === 'number' && m.seatNumber > 0 ? m.seatNumber : null,
      };
    });

    const existingCompanions = Math.max(0, normalized.length - 1);
    const targetCompanions = Math.max(existingCompanions, item.plusOneAllocations ?? 0);

    const usedIds = new Set(normalized.map((m) => m.id));
    for (let c = existingCompanions; c < targetCompanions; c++) {
      let syntheticId = `${inviteId}-member-${c + 1}`;
      let suffix = 1;
      while (usedIds.has(syntheticId)) {
        syntheticId = `${inviteId}-member-${c + 1}-${suffix++}`;
      }
      usedIds.add(syntheticId);

      normalized.push({
        id: syntheticId,
        invitationCodeId: inviteId,
        fullName: OPEN_PLUS_ONE_PLACEHOLDER,
        firstName: null,
        lastName: null,
        role: 'PLUS_ONE',
        email: null,
        phone: null,
        dietaryNotes: null,
        tags: [],
        displayOrder: c + 1,
        seatNumber: null,
      });
    }

    return normalized;
  }

  const primaryName = (item.guestName || '').trim() || 'Primary Guest';
  const primarySplit = splitMemberFullName(primaryName);
  const primaryPhone =
    extra && typeof extra.phone === 'string' && extra.phone.trim() ? extra.phone.trim() : null;

  const result: HouseholdMemberDTO[] = [
    {
      id: `${inviteId}-member-0`,
      invitationCodeId: inviteId,
      fullName: primaryName,
      firstName: primarySplit.firstName,
      lastName: primarySplit.lastName,
      role: 'PRIMARY',
      email: item.email?.trim() || null,
      phone: primaryPhone,
      dietaryNotes: item.dietaryNotes?.trim() || null,
      tags: Array.isArray(item.partyTags) ? [...item.partyTags] : [],
      displayOrder: 0,
      seatNumber: typeof item.seatNumber === 'number' && item.seatNumber > 0 ? item.seatNumber : null,
    },
  ];

  const companionCount = Math.max(
    item.plusOneAllocations ?? 0,
    extraNames.filter(Boolean).length,
    legacyFirstComp ? 1 : 0,
    seatNumbers.length
  );

  for (let c = 0; c < companionCount; c++) {
    const rawCandidate = extraNames[c] || (c === 0 ? legacyFirstComp : '') || '';
    const explicitName = isPlaceholderPlusOneName(rawCandidate) ? '' : rawCandidate;
    const fullName = explicitName || OPEN_PLUS_ONE_PLACEHOLDER;
    const split = explicitName ? splitMemberFullName(explicitName) : { firstName: null, lastName: null };
    const isChild = Boolean(explicitName && /\b(kid|kids|child|children|infant|toddler)\b/i.test(explicitName));
    const role: HouseholdMemberRole = isChild
      ? 'CHILD'
      : c === 0 && explicitName
        ? 'PARTNER'
        : 'PLUS_ONE';
    const seatNum = seatNumbers[c];

    result.push({
      id: `${inviteId}-member-${c + 1}`,
      invitationCodeId: inviteId,
      fullName,
      firstName: split.firstName,
      lastName: split.lastName,
      role,
      email: null,
      phone: null,
      dietaryNotes: null,
      tags: isChild ? ['kids'] : [],
      displayOrder: c + 1,
      seatNumber: typeof seatNum === 'number' && seatNum > 0 ? seatNum : null,
    });
  }

  return result;
}

/**
 * Formats guest plus-one names from relational members, synced JSONB extraFields, or legacy first/last name columns.
 */
export function formatGuestPlusOneNames(item: {
  plusOneFirstName?: string | null;
  plusOneLastName?: string | null;
  extraFields?: unknown;
  members?: ReadonlyArray<{
    role?: string | null;
    displayOrder?: number | null;
    fullName?: string | null;
  }> | null;
  subEventRsvps?: Array<{
    status?: string | null;
    plusOneNames?: unknown;
  }> | null;
}): string {
  if (Array.isArray(item.members) && item.members.length > 0) {
    const sortedCompanions = [...item.members]
      .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0))
      .filter((m, idx) => (m.role ? m.role !== 'PRIMARY' : idx > 0))
      .map((m) => (typeof m.fullName === 'string' ? m.fullName.trim() : ''))
      .filter((name) => name.length > 0 && !isPlaceholderPlusOneName(name));
    if (sortedCompanions.length > 0) {
      return sortedCompanions.join(', ');
    }
  }
  const extra = parseExtraFieldsObject(item.extraFields);
  if (extra && Array.isArray(extra.plusOneNames)) {
    const names = extra.plusOneNames
      .filter((val): val is string => typeof val === 'string')
      .map((val) => val.trim())
      .filter(Boolean);
    if (names.length > 0) {
      return names.join(', ');
    }
  }
  if (Array.isArray(item.subEventRsvps)) {
    const rsvpNames: string[] = [];
    for (const rsvp of item.subEventRsvps) {
      if (rsvp?.status !== 'attending' || !Array.isArray(rsvp.plusOneNames)) continue;
      for (const rawName of rsvp.plusOneNames) {
        if (typeof rawName === 'string') {
          const trimmed = rawName.trim();
          if (trimmed && !rsvpNames.includes(trimmed)) {
            rsvpNames.push(trimmed);
          }
        }
      }
    }
    if (rsvpNames.length > 0) {
      return rsvpNames.join(', ');
    }
  }
  return [item.plusOneFirstName, item.plusOneLastName].filter(Boolean).join(' ').trim();
}

/**
 * Formats guest entrée selections across attending sub-events for CSV exports.
 */
export function formatGuestMealSelections(item: { extraFields?: unknown }): string {
  const extra = parseExtraFieldsObject(item.extraFields);
  if (!extra) return '';

  if (typeof extra.mealSummary === 'string' && extra.mealSummary.trim()) {
    return extra.mealSummary.trim();
  }

  if (Array.isArray(extra.mealSelections)) {
    const multipleEvents = extra.mealSelections.length > 1;
    const segments: string[] = [];
    const flatParts: string[] = [];
    for (const entry of extra.mealSelections) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      const eventTitle = typeof obj.subEventTitle === 'string' ? obj.subEventTitle.trim() : '';
      if (Array.isArray(obj.selections)) {
        const selParts = obj.selections
          .map((sel) => {
            if (!sel || typeof sel !== 'object') return '';
            const s = sel as Record<string, unknown>;
            const attendee = typeof s.attendee === 'string' ? s.attendee.trim() : '';
            const label = typeof s.label === 'string' ? s.label.trim() : '';
            const tags = Array.isArray(s.dietaryTags)
              ? s.dietaryTags.filter((t): t is string => typeof t === 'string' && Boolean(t.trim()))
              : [];
            if (!label) return '';
            const tagSuffix = tags.length > 0 ? ` (${tags.join(', ')})` : '';
            return attendee ? `${attendee}: ${label}${tagSuffix}` : `${label}${tagSuffix}`;
          })
          .filter(Boolean);
        if (selParts.length > 0) {
          const joined = selParts.join('; ');
          segments.push(multipleEvents && eventTitle ? `${eventTitle} - ${joined}` : joined);
        }
      } else if (typeof obj.label === 'string' && obj.label.trim()) {
        const attendee = typeof obj.attendee === 'string' ? obj.attendee.trim() : '';
        const label = obj.label.trim();
        const tags = Array.isArray(obj.dietaryTags)
          ? obj.dietaryTags.filter((t): t is string => typeof t === 'string' && Boolean(t.trim()))
          : [];
        const tagSuffix = tags.length > 0 ? ` (${tags.join(', ')})` : '';
        flatParts.push(attendee ? `${attendee}: ${label}${tagSuffix}` : `${label}${tagSuffix}`);
      }
    }
    if (flatParts.length > 0) {
      segments.push(flatParts.join('; '));
    }
    return segments.join(' | ');
  }

  return '';
}

/**
 * Formats guest custom RSVP question answers across attending sub-events for CSV exports.
 */
export function formatGuestCustomAnswers(item: { extraFields?: unknown }): string {
  const extra = parseExtraFieldsObject(item.extraFields);
  if (!extra) return '';

  if (typeof extra.customAnswersSummary === 'string' && extra.customAnswersSummary.trim()) {
    return extra.customAnswersSummary.trim();
  }

  if (Array.isArray(extra.customAnswers)) {
    const multipleEvents = extra.customAnswers.length > 1;
    const segments: string[] = [];
    const flatParts: string[] = [];
    for (const entry of extra.customAnswers) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      const eventTitle = typeof obj.subEventTitle === 'string' ? obj.subEventTitle.trim() : '';
      if (Array.isArray(obj.answers)) {
        const ansParts = obj.answers
          .map((ans) => {
            if (!ans || typeof ans !== 'object') return '';
            const a = ans as Record<string, unknown>;
            const prompt = typeof a.prompt === 'string' ? a.prompt.trim() : '';
            const answer = typeof a.answer === 'string' ? a.answer.trim() : '';
            if (!answer) return '';
            return prompt ? `${prompt}: ${answer}` : answer;
          })
          .filter(Boolean);
        if (ansParts.length > 0) {
          const joined = ansParts.join('; ');
          segments.push(multipleEvents && eventTitle ? `${eventTitle} - ${joined}` : joined);
        }
      } else if (typeof obj.answer === 'string' && obj.answer.trim()) {
        const prompt = typeof obj.prompt === 'string' ? obj.prompt.trim() : '';
        const answer = obj.answer.trim();
        flatParts.push(prompt ? `${prompt}: ${answer}` : answer);
      }
    }
    if (flatParts.length > 0) {
      segments.push(flatParts.join('; '));
    }
    return segments.join(' | ');
  }

  return '';
}

/**
 * Extracts household notes stored in InvitationCode.extraFields.householdNotes without mixing with dietaryNotes.
 */
export function extractHouseholdNotes(source?: unknown): string {
  if (!source) return '';
  const record = parseExtraFieldsObject(source);
  if (!record) return '';
  const extra =
    record.extraFields !== undefined ? parseExtraFieldsObject(record.extraFields) ?? record : record;
  return typeof extra.householdNotes === 'string' ? extra.householdNotes.trim() : '';
}

interface InvitationSearchTextItem {
  guestName?: string | null;
  code?: string | null;
  email?: string | null;
  plusOneFirstName?: string | null;
  plusOneLastName?: string | null;
  extraFields?: unknown;
  members?: ReadonlyArray<{
    role?: string | null;
    displayOrder?: number | null;
    fullName?: string | null;
  }> | null;
  subEventRsvps?: Array<{
    status?: string | null;
    plusOneNames?: unknown;
  }> | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  zipCode?: string | null;
  country?: string | null;
  dietaryNotes?: string | null;
  householdName?: string | null;
  partyGroup?: string | null;
  partyTags?: ReadonlyArray<string> | null;
}

/**
 * Precomputes a lowercased searchable string across all 14 guest search fields.
 * Independent fields and individual party tags are separated by '\0' to prevent
 * accidental cross-field matches, while address components are joined with ' '.
 */
export function buildInvitationSearchText(item: InvitationSearchTextItem): string {
  const addressText = [
    item.addressLine1,
    item.addressLine2,
    item.city,
    item.state,
    item.zipCode,
    item.country,
  ]
    .filter(Boolean)
    .join(' ');

  const parts: string[] = [];
  const pushPart = (value?: string | null) => {
    if (value) {
      parts.push(value);
    }
  };

  pushPart(item.guestName);
  pushPart(item.code);
  pushPart(item.email);
  pushPart(item.plusOneFirstName);
  pushPart(item.plusOneLastName);
  pushPart(formatGuestPlusOneNames(item));
  pushPart(formatGuestMealSelections(item));
  pushPart(formatGuestCustomAnswers(item));
  pushPart(addressText);
  pushPart(item.dietaryNotes);
  pushPart(extractHouseholdNotes(item.extraFields));
  pushPart(item.householdName);
  pushPart(item.partyGroup);

  if (Array.isArray(item.partyTags)) {
    for (const tag of item.partyTags) {
      if (typeof tag === 'string' && tag) {
        parts.push(tag);
      }
    }
  }

  return parts.join('\0').toLowerCase();
}

/**
 * Checks whether address contains all standard required fields
 * (addressLine1, city, state, zipCode).
 */
export function isAddressComplete(item?: AddressItem | null): boolean {
  return Boolean(
    item?.addressLine1?.trim() &&
      item?.city?.trim() &&
      item?.state?.trim() &&
      item?.zipCode?.trim()
  );
}

const INVITATION_CODE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const INVITATION_CODE_LENGTH = 8;
const INVITATION_CODE_MAX_UNBIASED_BYTE = 252;

/**
 * Generates an eight-character cryptographically random alphanumeric string using uppercase characters and numbers.
 */
export function generateRandomCode(): string {
  let result = '';
  const randomBytes = new Uint8Array(16);

  while (result.length < INVITATION_CODE_LENGTH) {
    globalThis.crypto.getRandomValues(randomBytes);
    for (let i = 0; i < randomBytes.length && result.length < INVITATION_CODE_LENGTH; i++) {
      const byte = randomBytes[i];
      if (byte < INVITATION_CODE_MAX_UNBIASED_BYTE) {
        result += INVITATION_CODE_CHARS.charAt(byte % INVITATION_CODE_CHARS.length);
      }
    }
  }

  return result;
}

