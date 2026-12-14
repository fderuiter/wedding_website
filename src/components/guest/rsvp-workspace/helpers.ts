import type { GuestHouseholdMemberItem } from '@/hooks/useGuestAddressPortal';
import type {
  ScheduleHouseholdMember,
  SubEventRsvpItemState,
} from '@/hooks/useScheduleRsvpManager';
import type { CalendarEvent } from '@/utils/calendar';
import { joinEventLocations } from '@/utils/maps';
import {
  isPlaceholderPlusOneName,
  normalizeCustomQuestions,
  normalizeMealOptions,
} from '@/utils/rsvpPromptsRuntime';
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

interface WorkspaceZonedParts {
  year: string;
  monthLong: string;
  monthShort: string;
  monthNum: string;
  day: string;
  dayPadded: string;
  weekdayLong: string;
  weekdayShort: string;
  hour12: string;
  hour24: string;
  minute: string;
  dayPeriod: string;
}

const MONTH_NAME_TO_NUM: Record<string, string> = {
  January: '01',
  February: '02',
  March: '03',
  April: '04',
  May: '05',
  June: '06',
  July: '07',
  August: '08',
  September: '09',
  October: '10',
  November: '11',
  December: '12',
};

const MAX_WORKSPACE_TZ_CACHE_SIZE = 50;
const WORKSPACE_DATETIME_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat | null>();

function getWorkspaceDateTimeFormatter(timeZone: string): Intl.DateTimeFormat | null {
  const tzKey = timeZone.trim() || 'UTC';
  if (WORKSPACE_DATETIME_FORMATTER_CACHE.has(tzKey)) {
    return WORKSPACE_DATETIME_FORMATTER_CACHE.get(tzKey) ?? null;
  }
  if (WORKSPACE_DATETIME_FORMATTER_CACHE.size >= MAX_WORKSPACE_TZ_CACHE_SIZE) {
    const oldestKey = WORKSPACE_DATETIME_FORMATTER_CACHE.keys().next().value;
    if (oldestKey !== undefined) {
      WORKSPACE_DATETIME_FORMATTER_CACHE.delete(oldestKey);
    }
  }
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
      timeZone: tzKey,
    });
    WORKSPACE_DATETIME_FORMATTER_CACHE.set(tzKey, formatter);
    return formatter;
  } catch {
    WORKSPACE_DATETIME_FORMATTER_CACHE.set(tzKey, null);
    return null;
  }
}

function getWorkspaceZonedParts(date: Date, timeZone: string): WorkspaceZonedParts | null {
  const formatter = getWorkspaceDateTimeFormatter(timeZone);
  if (!formatter) return null;
  const rawParts = formatter.formatToParts(date);
  let year = '';
  let monthLong = '';
  let day = '';
  let weekdayLong = '';
  let hour12 = '';
  let minute = '';
  let dayPeriod = '';

  for (let i = 0; i < rawParts.length; i += 1) {
    const part = rawParts[i];
    switch (part.type) {
      case 'year':
        year = part.value;
        break;
      case 'month':
        monthLong = part.value;
        break;
      case 'day':
        day = part.value;
        break;
      case 'weekday':
        weekdayLong = part.value;
        break;
      case 'hour':
        hour12 = part.value;
        break;
      case 'minute':
        minute = part.value;
        break;
      case 'dayPeriod':
        dayPeriod = part.value;
        break;
      default:
        break;
    }
  }

  const monthNum = MONTH_NAME_TO_NUM[monthLong];
  if (!year || !monthNum || !day || !weekdayLong || !hour12 || !minute) {
    return null;
  }

  const hourNum = Number(hour12);
  const isPm = dayPeriod.toUpperCase() === 'PM';
  const hour24Num = isPm
    ? (hourNum === 12 ? 12 : hourNum + 12)
    : (hourNum === 12 ? 0 : hourNum);

  return {
    year,
    monthLong,
    monthShort: monthLong.slice(0, 3),
    monthNum,
    day,
    dayPadded: day.padStart(2, '0'),
    weekdayLong,
    weekdayShort: weekdayLong.slice(0, 3),
    hour12,
    hour24: String(hour24Num).padStart(2, '0'),
    minute: minute.padStart(2, '0'),
    dayPeriod,
  };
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
    const startParts = getWorkspaceZonedParts(start, timeZone);
    if (!startParts) return '';
    const datePart = `${startParts.weekdayShort}, ${startParts.monthShort} ${startParts.day}`;
    const startTime = `${startParts.hour12}:${startParts.minute} ${startParts.dayPeriod}`.trim();
    if (isoEnd) {
      const end = new Date(isoEnd);
      if (!Number.isNaN(end.getTime())) {
        const endParts = getWorkspaceZonedParts(end, timeZone);
        if (endParts) {
          const endTime = `${endParts.hour12}:${endParts.minute} ${endParts.dayPeriod}`.trim();
          return `${datePart} · ${startTime} – ${endTime}`;
        }
      }
    }
    return `${datePart} · ${startTime}`;
  } catch {
    return '';
  }
}

interface WorkspaceDayGroup {
  key: string;
  anchorId: string;
  heading: string;
  shortLabel: string;
  isUnscheduled: boolean;
  events: WorkspaceEventItem[];
}

export function groupWorkspaceEventsByDay(
  events: WorkspaceEventItem[],
  timeZone: string,
  surfaceId: string
): WorkspaceDayGroup[] {
  const cleanSurfaceId = surfaceId.replace(/[^a-zA-Z0-9_-]/g, '') || 'workspace';
  const resolvedTz = getWorkspaceDateTimeFormatter(timeZone) ? (timeZone.trim() || 'UTC') : 'UTC';
  const scheduledByKey = new Map<string, WorkspaceDayGroup>();
  const unscheduledEvents: WorkspaceEventItem[] = [];

  for (const event of events) {
    const parsedStart = event.startTime ? new Date(event.startTime) : null;
    if (!parsedStart || Number.isNaN(parsedStart.getTime())) {
      unscheduledEvents.push(event);
      continue;
    }

    const parts = getWorkspaceZonedParts(parsedStart, resolvedTz);
    if (!parts) {
      unscheduledEvents.push(event);
      continue;
    }

    const dayKey = `${parts.year}-${parts.monthNum}-${parts.dayPadded}`;
    let existing = scheduledByKey.get(dayKey);
    if (!existing) {
      existing = {
        key: dayKey,
        anchorId: `workspace-day-${cleanSurfaceId}-${dayKey}`,
        heading: `${parts.weekdayLong}, ${parts.monthLong} ${parts.day}, ${parts.year}`,
        shortLabel: `${parts.weekdayShort}, ${parts.monthShort} ${parts.day}`,
        isUnscheduled: false,
        events: [],
      };
      scheduledByKey.set(dayKey, existing);
    }
    existing.events.push(event);
  }

  const sortedScheduled = Array.from(scheduledByKey.values())
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((group) => ({
      ...group,
      events: [...group.events].sort(
        (a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime()
      ),
    }));

  if (unscheduledEvents.length > 0) {
    sortedScheduled.push({
      key: 'tba',
      anchorId: `workspace-day-${cleanSurfaceId}-tba`,
      heading: 'Date To Be Announced',
      shortLabel: 'TBA',
      isUnscheduled: true,
      events: unscheduledEvents,
    });
  }

  return sortedScheduled;
}

export function buildWorkspaceCalendarEvent(
  event: WorkspaceEventItem,
  timeZone: string
): CalendarEvent | null {
  const trimmedStart = event.startTime.trim();
  const parsedStart = trimmedStart ? new Date(trimmedStart) : null;
  if (!parsedStart || Number.isNaN(parsedStart.getTime())) {
    return null;
  }

  const resolvedTz = getWorkspaceDateTimeFormatter(timeZone) ? (timeZone.trim() || 'UTC') : 'UTC';
  const startParts = getWorkspaceZonedParts(parsedStart, resolvedTz);
  if (!startParts) {
    return null;
  }

  const trimmedEnd = event.endTime.trim();
  const parsedEnd = trimmedEnd ? new Date(trimmedEnd) : null;
  const effectiveEnd =
    parsedEnd && !Number.isNaN(parsedEnd.getTime())
      ? parsedEnd
      : new Date(parsedStart.getTime() + 60 * 60 * 1000);
  const endParts = getWorkspaceZonedParts(effectiveEnd, resolvedTz) ?? startParts;

  const location = joinEventLocations(event.locationName, event.location);
  const attire = event.attireRules.trim();
  const rawDesc = event.description.trim();
  const description = attire ? `${rawDesc}${rawDesc ? ' | ' : ''}Attire: ${attire}` : rawDesc;

  return {
    id: event.id,
    name: event.title || 'Wedding Event',
    startDate: `${startParts.year}-${startParts.monthNum}-${startParts.dayPadded}`,
    startTime: `${startParts.hour24}:${startParts.minute}`,
    endDate: `${endParts.year}-${endParts.monthNum}-${endParts.dayPadded}`,
    endTime: `${endParts.hour24}:${endParts.minute}`,
    timeZone: resolvedTz,
    location,
    description,
  };
}

export function hasSavedAttendingResponse(
  event: WorkspaceEventItem,
  itemState?: SubEventRsvpItemState
): boolean {
  if (event.isReadOnly) return false;
  const saved = itemState?.baseline;
  if (saved) {
    if (Array.isArray(saved.memberRsvps) && saved.memberRsvps.length > 0) {
      return saved.memberRsvps.some((mr) => mr.status === 'attending');
    }
    return saved.status === 'attending';
  }
  const userRsvp = event.userRsvp;
  if (!userRsvp) return false;
  if (Array.isArray(userRsvp.memberRsvps) && userRsvp.memberRsvps.length > 0) {
    return userRsvp.memberRsvps.some((mr) => mr.status === 'attending');
  }
  return userRsvp.status === 'attending';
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
