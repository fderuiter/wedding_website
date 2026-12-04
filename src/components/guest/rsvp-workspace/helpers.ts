import type { GuestHouseholdMemberItem } from '@/hooks/useGuestAddressPortal';
import type { ScheduleHouseholdMember } from '@/hooks/useScheduleRsvpManager';
import { formatDate } from '@/utils/intl';
import {
  isPlaceholderPlusOneName,
  normalizeCustomQuestions,
  normalizeMealOptions,
} from '@/utils/rsvpPrompts';
import type { PartyMemberDraft, WorkspaceEventItem } from './types';

export function deriveMemberDietaryBadges(
  tags: string[] | undefined,
  dietaryNotes: string | null | undefined,
  role: GuestHouseholdMemberItem['role']
): string[] {
  const badges: string[] = [];
  const seen = new Set<string>();
  const addBadge = (label: string) => {
    const trimmed = label.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (key === 'other') return;
    if (role === 'CHILD' && (key === 'kids meal' || key === 'kids-meal')) return;
    if (!seen.has(key)) {
      seen.add(key);
      badges.push(trimmed);
    }
  };

  if (Array.isArray(tags)) {
    for (const tag of tags) {
      if (typeof tag === 'string') {
        addBadge(tag);
      }
    }
  }

  const notes = (dietaryNotes || '').toLowerCase();
  if (notes) {
    if (/\b(peanut|tree\s*nut|nut[- ]?free|nut\s+allergy|nuts?)\b/.test(notes)) {
      addBadge('Nut-Free');
    }
    if (/\b(dairy[- ]?free|lactose|dairy\s+allergy)\b/.test(notes)) {
      addBadge('Dairy-Free');
    }
    if (/\b(gluten[- ]?free|celiac|coeliac)\b/.test(notes)) {
      addBadge('Gluten-Free');
    }
    if (/\bvegan\b/.test(notes)) {
      addBadge('Vegan');
    } else if (/\bvegetarian\b/.test(notes)) {
      addBadge('Vegetarian');
    }
    if (/\bshellfish\b/.test(notes)) {
      addBadge('Shellfish-Free');
    }
  }

  return badges;
}

export function formatRoleLabel(role: GuestHouseholdMemberItem['role']): string {
  switch (role) {
    case 'PRIMARY':
      return 'Primary Adult';
    case 'PARTNER':
      return 'Partner';
    case 'CHILD':
      return 'Child';
    case 'PLUS_ONE':
    default:
      return 'Plus-One';
  }
}

interface CachedTimezoneDateTimeOptions {
  date: Intl.DateTimeFormatOptions;
  time: Intl.DateTimeFormatOptions;
}

const MAX_WORKSPACE_TZ_CACHE_SIZE = 50;
const WORKSPACE_DATETIME_OPTIONS_CACHE = new Map<string, CachedTimezoneDateTimeOptions>();

function getWorkspaceDateTimeOptions(timeZone: string): CachedTimezoneDateTimeOptions {
  const tzKey = timeZone || 'UTC';
  let cached = WORKSPACE_DATETIME_OPTIONS_CACHE.get(tzKey);
  if (!cached) {
    if (WORKSPACE_DATETIME_OPTIONS_CACHE.size >= MAX_WORKSPACE_TZ_CACHE_SIZE) {
      const oldestKey = WORKSPACE_DATETIME_OPTIONS_CACHE.keys().next().value;
      if (oldestKey !== undefined) {
        WORKSPACE_DATETIME_OPTIONS_CACHE.delete(oldestKey);
      }
    }
    cached = {
      date: {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        timeZone: tzKey,
      },
      time: {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
        timeZone: tzKey,
      },
    };
    WORKSPACE_DATETIME_OPTIONS_CACHE.set(tzKey, cached);
  }
  return cached;
}

export function formatWorkspaceEventDateTime(
  isoStart: string,
  isoEnd: string,
  timeZone: string
): string {
  if (!isoStart) return '';
  try {
    const start = new Date(isoStart);
    if (Number.isNaN(start.getTime())) return '';
    const { date: dateOptions, time: timeOptions } = getWorkspaceDateTimeOptions(timeZone);
    const datePart = formatDate(start, dateOptions, 'en-US');
    const startTime = formatDate(start, timeOptions, 'en-US');
    if (isoEnd) {
      const end = new Date(isoEnd);
      if (!Number.isNaN(end.getTime())) {
        return `${datePart} · ${startTime} – ${formatDate(end, timeOptions, 'en-US')}`;
      }
    }
    return `${datePart} · ${startTime}`;
  } catch {
    return '';
  }
}

export const RELATIONAL_ATTENDANCE_OPTIONS = [
  {
    value: 'attending' as const,
    label: 'Attending',
    className: 'px-3 py-1.5 rounded-lg text-xs font-semibold',
    activeClassName:
      'bg-emerald-700 text-white border border-emerald-900 ring-2 ring-offset-1 ring-emerald-700 dark:ring-emerald-400 shadow-sm',
    inactiveClassName:
      'bg-white dark:bg-zinc-700 text-gray-700 dark:text-zinc-200 border border-gray-300 dark:border-zinc-600 hover:bg-gray-100',
  },
  {
    value: 'declined' as const,
    label: 'Declined',
    className: 'px-3 py-1.5 rounded-lg text-xs font-semibold',
    activeClassName:
      'bg-rose-700 text-white border border-rose-900 ring-2 ring-offset-1 ring-rose-700 dark:ring-rose-400 shadow-sm',
    inactiveClassName:
      'bg-white dark:bg-zinc-700 text-gray-700 dark:text-zinc-200 border border-gray-300 dark:border-zinc-600 hover:bg-gray-100',
  },
];

export const LEGACY_ATTENDANCE_OPTIONS = [
  {
    value: 'attending' as const,
    label: 'Attending',
    className: 'px-3 py-1.5 rounded-lg text-xs font-semibold',
    activeClassName:
      'bg-emerald-700 text-white border border-emerald-900 ring-2 ring-offset-1 ring-emerald-700',
    inactiveClassName:
      'bg-white dark:bg-zinc-700 text-gray-700 dark:text-zinc-200 border border-gray-300 dark:border-zinc-600',
  },
  {
    value: 'declined' as const,
    label: 'Declined',
    className: 'px-3 py-1.5 rounded-lg text-xs font-semibold',
    activeClassName:
      'bg-rose-700 text-white border border-rose-900 ring-2 ring-offset-1 ring-rose-700',
    inactiveClassName:
      'bg-white dark:bg-zinc-700 text-gray-700 dark:text-zinc-200 border border-gray-300 dark:border-zinc-600',
  },
];

export function toCleanMemberFullName(
  rawFullName: string | undefined | null,
  role: GuestHouseholdMemberItem['role']
): string {
  const trimmed = (rawFullName ?? '').trim();
  if (role === 'PLUS_ONE' && isPlaceholderPlusOneName(trimmed)) {
    return '';
  }
  return trimmed;
}

export function buildPartyMemberDrafts(
  sourceMembers: Array<ScheduleHouseholdMember | GuestHouseholdMemberItem>
): PartyMemberDraft[] {
  return sourceMembers.map((member, index) => {
    const cleanName = toCleanMemberFullName(member.fullName, member.role);
    const cleanEmail = (member.email ?? '').trim();
    const cleanPhone = (member.phone ?? '').trim();
    const cleanDietary = member.dietaryNotes ?? '';
    return {
      id: member.id,
      role: member.role,
      fullName: cleanName,
      baselineFullName: cleanName,
      email: cleanEmail,
      baselineEmail: cleanEmail,
      phone: cleanPhone,
      baselinePhone: cleanPhone,
      dietaryNotes: cleanDietary,
      baselineDietaryNotes: cleanDietary,
      tags: Array.isArray(member.tags) ? member.tags : [],
      displayOrder: member.displayOrder ?? index,
    };
  });
}

export function toScheduleHouseholdMembers(drafts: PartyMemberDraft[]): ScheduleHouseholdMember[] {
  return drafts.map((m) => ({
    id: m.id,
    fullName: m.fullName.trim(),
    role: m.role,
    email: m.email || null,
    phone: m.phone || null,
    dietaryNotes: m.dietaryNotes || null,
    tags: m.tags,
    displayOrder: m.displayOrder,
  }));
}

export function isPartyMemberDraftDirty(draft: PartyMemberDraft): boolean {
  return (
    draft.fullName.trim() !== draft.baselineFullName.trim() ||
    draft.email.trim() !== draft.baselineEmail.trim() ||
    draft.phone.trim() !== draft.baselinePhone.trim() ||
    draft.dietaryNotes.trim() !== draft.baselineDietaryNotes.trim()
  );
}

export function cleanPlusOneNamesList(rawSavedNames: unknown): string[] | null {
  if (!Array.isArray(rawSavedNames)) return null;
  return rawSavedNames.filter(
    (n: unknown): n is string =>
      typeof n === 'string' && n.trim().length > 0 && !isPlaceholderPlusOneName(n)
  );
}

export function mapRawEventsToWorkspaceItems(rawData: unknown[]): WorkspaceEventItem[] {
  return rawData
    .filter(
      (item: unknown): item is Record<string, unknown> =>
        Boolean(item && typeof item === 'object')
    )
    .map((item: Record<string, unknown>) => ({
      id: String(item.id || ''),
      title: String(item.title || ''),
      startTime: String(item.startTime || ''),
      endTime: String(item.endTime || ''),
      category: String(item.category || 'Events'),
      locationName: String(item.locationName || ''),
      location: String(item.location || ''),
      attireRules: String(item.attireRules || ''),
      description: String(item.description || ''),
      isPrivate: Boolean(item.isPrivate),
      isReadOnly: Boolean(item.isReadOnly),
      mealOptions: normalizeMealOptions(item.mealOptions),
      customQuestions: normalizeCustomQuestions(item.customQuestions),
      userRsvp:
        item.userRsvp !== undefined
          ? (item.userRsvp as WorkspaceEventItem['userRsvp'])
          : null,
    }))
    .filter((ev: WorkspaceEventItem) => Boolean(ev.id))
    .sort((a: WorkspaceEventItem, b: WorkspaceEventItem) => {
      const timeA = a.startTime ? new Date(a.startTime).getTime() : Infinity;
      const timeB = b.startTime ? new Date(b.startTime).getTime() : Infinity;
      return timeA - timeB;
    });
}

export function areRecordValuesEqual<T>(
  prevRecord: Record<string, T>,
  nextRecord: Record<string, T>
): boolean {
  if (prevRecord === nextRecord) return true;
  const prevKeys = Object.keys(prevRecord);
  const nextKeys = Object.keys(nextRecord);
  if (prevKeys.length !== nextKeys.length) return false;
  for (let i = 0; i < prevKeys.length; i += 1) {
    const key = prevKeys[i];
    if (!Object.prototype.hasOwnProperty.call(nextRecord, key)) return false;
    if (!Object.is(prevRecord[key], nextRecord[key])) return false;
  }
  return true;
}

export function arePartyDisplayFieldsEqual(
  prevDrafts: PartyMemberDraft[],
  nextDrafts: PartyMemberDraft[]
): boolean {
  if (prevDrafts === nextDrafts) return true;
  if (prevDrafts.length !== nextDrafts.length) return false;
  for (let i = 0; i < prevDrafts.length; i += 1) {
    const a = prevDrafts[i];
    const b = nextDrafts[i];
    if (
      a.id !== b.id ||
      a.role !== b.role ||
      a.fullName.trim() !== b.fullName.trim() ||
      a.dietaryNotes.trim() !== b.dietaryNotes.trim()
    ) {
      return false;
    }
  }
  return true;
}
