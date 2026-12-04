'use client';

import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import EmptyState from '@/components/EmptyState';
import { useGuestHelp } from '@/components/guest/GuestHelpModal';
import type { ScheduleRsvpStatusInfo } from '@/components/schedule/InteractiveTimeline';
import { useTheme } from '@/components/ThemeProvider';
import { Button } from '@/components/ui/Button';
import {
  FormGroup,
  FormMessage,
  Input,
  Label,
  Select,
  focusFirstInvalidControl,
} from '@/components/ui/forms';
import { Icon } from '@/components/ui/Icon';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { ToggleButtonGroup } from '@/components/ui/ToggleButtonGroup';
import type {
  CustomRsvpQuestionDTO,
  MealOptionDTO,
  SubEventRsvpPartyMemberUpdate,
} from '@/features/sub-events';
import { useFocusHandoff } from '@/hooks/useFocusHandoff';
import type {
  GuestHouseholdMemberItem,
  GuestPartyRosterMemberInput,
} from '@/hooks/useGuestAddressPortal';
import {
  useScheduleRsvpManager,
  type ScheduleHouseholdMember,
  type ScheduleMemberRsvpItem,
  type SubEventRsvpData,
  type SubEventRsvpItemState,
} from '@/hooks/useScheduleRsvpManager';
import { withBasePath } from '@/lib/basePath';
import type { GuestScheduleBootstrapSnapshot } from '@/types/guestBootstrap';
import {
  getRsvpWorkspaceStorageKey,
  safeReadSessionJson,
  safeWriteSessionJson,
  setGuestSurfaceDirty,
  useGuestBeforeUnloadGuard,
} from '@/utils/guestDraftSync';
import { subscribeGuestSessionChanged } from '@/utils/guestSessionEvents';
import { formatDate } from '@/utils/intl';
import {
  DEFAULT_RSVP_CLOSED_MESSAGE,
  sanitizeRsvpClosedMessage,
} from '@/utils/rsvpDeadline';
import {
  MAX_RSVP_PLUS_ONE_COUNT,
  isPlaceholderPlusOneName,
  normalizeCustomQuestions,
  normalizeMealOptions,
  type RsvpDraftData,
  type RsvpDraftPatchInput,
} from '@/utils/rsvpPrompts';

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

interface WorkspaceEventItem {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  category: string;
  locationName: string;
  location: string;
  attireRules: string;
  description: string;
  isPrivate: boolean;
  isReadOnly: boolean;
  mealOptions: MealOptionDTO[];
  customQuestions: CustomRsvpQuestionDTO[];
  userRsvp?: {
    status: 'attending' | 'declined' | 'pending';
    plusOneCount: number;
    dietaryNotes: string;
    mealSelections?: string[];
    customAnswers?: Record<string, string>;
    plusOneNames?: string[];
    memberRsvps?: ScheduleMemberRsvpItem[];
  } | null;
}

interface PartyMemberDraft {
  id: string;
  role: GuestHouseholdMemberItem['role'];
  fullName: string;
  baselineFullName: string;
  email: string;
  baselineEmail: string;
  phone: string;
  baselinePhone: string;
  dietaryNotes: string;
  baselineDietaryNotes: string;
  tags: string[];
  displayOrder: number;
}

type PartyDraftEditableField = 'fullName' | 'email' | 'phone' | 'dietaryNotes';

export interface HouseholdRsvpWorkspaceProps {
  invitationCode?: string;
  guestName?: string;
  householdName?: string;
  initialMembers?: GuestHouseholdMemberItem[];
  initialDraft?: RsvpDraftData | null;
  initialSchedule?: GuestScheduleBootstrapSnapshot | null;
  timezone?: string;
  mode?: 'inline' | 'drawer';
  onRsvpStatusChange?: (_status: ScheduleRsvpStatusInfo) => void;
  onDraftStatusChange?: (_label: string | null) => void;
  onDirtyChange?: (_isDirty: boolean) => void;
  onSaveRoster?: (_members: GuestPartyRosterMemberInput[]) => Promise<boolean>;
  onSubmitted?: () => void;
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

function formatWorkspaceEventDateTime(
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

const RELATIONAL_ATTENDANCE_OPTIONS = [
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

const LEGACY_ATTENDANCE_OPTIONS = [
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

function toCleanMemberFullName(
  rawFullName: string | undefined | null,
  role: GuestHouseholdMemberItem['role']
): string {
  const trimmed = (rawFullName ?? '').trim();
  if (role === 'PLUS_ONE' && isPlaceholderPlusOneName(trimmed)) {
    return '';
  }
  return trimmed;
}

function buildPartyMemberDrafts(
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

function toScheduleHouseholdMembers(drafts: PartyMemberDraft[]): ScheduleHouseholdMember[] {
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

function isPartyMemberDraftDirty(draft: PartyMemberDraft): boolean {
  return (
    draft.fullName.trim() !== draft.baselineFullName.trim() ||
    draft.email.trim() !== draft.baselineEmail.trim() ||
    draft.phone.trim() !== draft.baselinePhone.trim() ||
    draft.dietaryNotes.trim() !== draft.baselineDietaryNotes.trim()
  );
}

function cleanPlusOneNamesList(rawSavedNames: unknown): string[] | null {
  if (!Array.isArray(rawSavedNames)) return null;
  return rawSavedNames.filter(
    (n: unknown): n is string =>
      typeof n === 'string' && n.trim().length > 0 && !isPlaceholderPlusOneName(n)
  );
}

function mapRawEventsToWorkspaceItems(rawData: unknown[]): WorkspaceEventItem[] {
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

function areRecordValuesEqual<T>(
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

function arePartyDisplayFieldsEqual(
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

interface WorkspacePartyMemberCardProps {
  member: PartyMemberDraft;
  isExpanded: boolean;
  isAttendingAny: boolean;
  memberError?: string;
  effectiveRsvpOpen: boolean;
  isControlDisabled: boolean;
  hasWorkspaceAlert: boolean;
  onUpdatePartyDraft: (
    _memberId: string,
    _field: PartyDraftEditableField,
    _value: string
  ) => void;
  onToggleExpanded: (_memberId: string) => void;
}

const WorkspacePartyMemberCard = memo(function WorkspacePartyMemberCard({
  member,
  isExpanded,
  isAttendingAny,
  memberError,
  effectiveRsvpOpen,
  isControlDisabled,
  hasWorkspaceAlert,
  onUpdatePartyDraft,
  onToggleExpanded,
}: WorkspacePartyMemberCardProps) {
  const isPlusOne = member.role === 'PLUS_ONE';
  const dietaryBadges = useMemo(
    () => deriveMemberDietaryBadges(member.tags, member.dietaryNotes, member.role),
    [member.dietaryNotes, member.role, member.tags]
  );

  if (isPlusOne) {
    return (
      <div
        data-testid={`household-member-card-${member.id}`}
        className={`rounded-xl border p-4 space-y-3 transition-colors ${
          memberError
            ? 'border-rose-300 dark:border-rose-800 bg-rose-50/50 dark:bg-rose-950/20'
            : 'border-amber-200 dark:border-amber-800/70 bg-amber-50/40 dark:bg-amber-950/20'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-gray-900 dark:text-zinc-100">
            {member.fullName.trim() || 'Plus-One Companion'}
          </span>
          <span className="inline-flex items-center rounded-md bg-amber-100 dark:bg-amber-900/60 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-amber-900 dark:text-amber-100 border border-amber-300 dark:border-amber-700">
            Plus-One Guest
          </span>
        </div>

        {effectiveRsvpOpen ? (
          <>
            <FormGroup
              required={isAttendingAny}
              state={memberError ? 'error' : 'default'}
              busy={isControlDisabled}
            >
              <Label
                htmlFor={`party-companion-name-${member.id}`}
                className="text-xs font-semibold text-gray-800 dark:text-zinc-200"
              >
                Companion Full Name
              </Label>
              <Input
                id={`party-companion-name-${member.id}`}
                type="text"
                sizeVariant="compact"
                maxLength={120}
                busy={isControlDisabled}
                value={member.fullName}
                onChange={(e) => onUpdatePartyDraft(member.id, 'fullName', e.target.value)}
                placeholder="e.g. Jordan Taylor"
              />
              {memberError && (
                <FormMessage role={hasWorkspaceAlert ? 'none' : undefined}>
                  {memberError}
                </FormMessage>
              )}
            </FormGroup>

            <FormGroup busy={isControlDisabled}>
              <Label
                htmlFor={`party-dietary-${member.id}`}
                className="text-xs font-semibold text-gray-800 dark:text-zinc-200"
              >
                Standing Allergies &amp; Dietary Notes
              </Label>
              <Input
                id={`party-dietary-${member.id}`}
                type="text"
                sizeVariant="compact"
                maxLength={500}
                busy={isControlDisabled}
                value={member.dietaryNotes}
                onChange={(e) => onUpdatePartyDraft(member.id, 'dietaryNotes', e.target.value)}
                placeholder="e.g. Vegetarian, Nut-Free"
              />
            </FormGroup>
          </>
        ) : (
          <p className="text-xs text-gray-600 dark:text-zinc-300">
            Standing Note: {member.dietaryNotes.trim() || 'No dietary restrictions'}
          </p>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid={`household-member-card-${member.id}`}
      className="rounded-xl border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 p-4 space-y-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-bold text-sm text-gray-900 dark:text-zinc-100 break-words">
            {member.fullName || 'Household Member'}
          </p>
          {(member.email || member.phone) && !isExpanded && (
            <p className="text-xs text-gray-600 dark:text-zinc-300 break-all mt-0.5">
              {member.email || member.phone}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center rounded-md bg-gray-100 dark:bg-zinc-700 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-gray-800 dark:text-zinc-100 border border-gray-200 dark:border-zinc-600">
            {formatRoleLabel(member.role)}
          </span>
          {member.role === 'CHILD' && (
            <span className="inline-flex items-center rounded-md bg-amber-100 dark:bg-amber-950/60 px-2 py-0.5 text-[11px] font-semibold text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700">
              Kids Meal
            </span>
          )}
          {dietaryBadges.map((badge) => (
            <span
              key={badge}
              className="inline-flex items-center rounded-md bg-rose-50 dark:bg-rose-950/50 px-2 py-0.5 text-[11px] font-semibold text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800"
            >
              {badge}
            </span>
          ))}
        </div>
      </div>

      {effectiveRsvpOpen ? (
        <>
          {isExpanded && (
            <div className="space-y-2.5 pt-1 border-t border-gray-100 dark:border-zinc-700">
              <FormGroup
                required
                state={memberError ? 'error' : 'default'}
                busy={isControlDisabled}
              >
                <Label
                  htmlFor={`party-member-name-${member.id}`}
                  className="text-xs font-semibold"
                >
                  Full Name
                </Label>
                <Input
                  id={`party-member-name-${member.id}`}
                  type="text"
                  sizeVariant="compact"
                  maxLength={120}
                  busy={isControlDisabled}
                  value={member.fullName}
                  onChange={(e) => onUpdatePartyDraft(member.id, 'fullName', e.target.value)}
                />
                {memberError && (
                  <FormMessage role={hasWorkspaceAlert ? 'none' : undefined}>
                    {memberError}
                  </FormMessage>
                )}
              </FormGroup>

              {member.role !== 'CHILD' && (
                <div className="grid grid-cols-1 gap-2.5">
                  <FormGroup busy={isControlDisabled}>
                    <Label
                      htmlFor={`party-member-email-${member.id}`}
                      className="text-xs font-semibold"
                    >
                      Email (Optional)
                    </Label>
                    <Input
                      id={`party-member-email-${member.id}`}
                      type="email"
                      sizeVariant="compact"
                      busy={isControlDisabled}
                      value={member.email}
                      onChange={(e) => onUpdatePartyDraft(member.id, 'email', e.target.value)}
                      placeholder="guest@example.com"
                    />
                  </FormGroup>
                  <FormGroup busy={isControlDisabled}>
                    <Label
                      htmlFor={`party-member-phone-${member.id}`}
                      className="text-xs font-semibold"
                    >
                      Phone (Optional)
                    </Label>
                    <Input
                      id={`party-member-phone-${member.id}`}
                      type="tel"
                      sizeVariant="compact"
                      maxLength={30}
                      busy={isControlDisabled}
                      value={member.phone}
                      onChange={(e) => onUpdatePartyDraft(member.id, 'phone', e.target.value)}
                      placeholder="+1 555-0100"
                    />
                  </FormGroup>
                </div>
              )}
            </div>
          )}

          <FormGroup busy={isControlDisabled}>
            <div className="flex items-center justify-between gap-2 mb-1">
              <Label
                htmlFor={`party-dietary-${member.id}`}
                className="text-xs font-semibold text-gray-700 dark:text-zinc-200 mb-0"
              >
                Standing Allergies &amp; Dietary Notes
              </Label>
              <button
                type="button"
                onClick={() => onToggleExpanded(member.id)}
                className="text-[11px] font-semibold text-[var(--color-primary-text)] dark:text-red-300 underline hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] rounded"
              >
                {isExpanded ? 'Hide Details' : 'Edit Contact'}
              </button>
            </div>
            <Input
              id={`party-dietary-${member.id}`}
              type="text"
              sizeVariant="compact"
              maxLength={500}
              busy={isControlDisabled}
              value={member.dietaryNotes}
              onChange={(e) => onUpdatePartyDraft(member.id, 'dietaryNotes', e.target.value)}
              placeholder="e.g. Severe tree nut allergy, Gluten-Free"
            />
          </FormGroup>
        </>
      ) : (
        <p className="text-xs text-gray-600 dark:text-zinc-300 pt-1 border-t border-gray-100 dark:border-zinc-700">
          Standing Note: {member.dietaryNotes.trim() || 'No dietary restrictions'}
        </p>
      )}
    </div>
  );
});

interface WorkspacePartyRailProps {
  surfaceId: string;
  mode: 'inline' | 'drawer';
  householdName: string;
  isRelationalMode: boolean;
  partyDrafts: PartyMemberDraft[];
  expandedMemberIds: Record<string, boolean>;
  partyFieldErrors: Record<string, string>;
  plusOneAttendingById: Record<string, boolean>;
  plusOneEventErrorById: Record<string, string | undefined>;
  effectiveRsvpOpen: boolean;
  isControlDisabled: boolean;
  hasWorkspaceAlert: boolean;
  canSaveRoster: boolean;
  isPartyDirty: boolean;
  isSavingRosterOnly: boolean;
  resolvedGuestName: string;
  legacyStandingDietary: string;
  onUpdatePartyDraft: (
    _memberId: string,
    _field: PartyDraftEditableField,
    _value: string
  ) => void;
  onToggleExpanded: (_memberId: string) => void;
  onSaveRosterOnly: () => void;
  onLegacyStandingDietaryChange: (_value: string) => void;
}

function areWorkspacePartyRailPropsEqual(
  prev: WorkspacePartyRailProps,
  next: WorkspacePartyRailProps
): boolean {
  return (
    prev.surfaceId === next.surfaceId &&
    prev.mode === next.mode &&
    prev.householdName === next.householdName &&
    prev.isRelationalMode === next.isRelationalMode &&
    prev.partyDrafts === next.partyDrafts &&
    prev.expandedMemberIds === next.expandedMemberIds &&
    prev.partyFieldErrors === next.partyFieldErrors &&
    areRecordValuesEqual(prev.plusOneAttendingById, next.plusOneAttendingById) &&
    areRecordValuesEqual(prev.plusOneEventErrorById, next.plusOneEventErrorById) &&
    prev.effectiveRsvpOpen === next.effectiveRsvpOpen &&
    prev.isControlDisabled === next.isControlDisabled &&
    prev.hasWorkspaceAlert === next.hasWorkspaceAlert &&
    prev.canSaveRoster === next.canSaveRoster &&
    prev.isPartyDirty === next.isPartyDirty &&
    prev.isSavingRosterOnly === next.isSavingRosterOnly &&
    prev.resolvedGuestName === next.resolvedGuestName &&
    prev.legacyStandingDietary === next.legacyStandingDietary &&
    prev.onUpdatePartyDraft === next.onUpdatePartyDraft &&
    prev.onToggleExpanded === next.onToggleExpanded &&
    prev.onSaveRosterOnly === next.onSaveRosterOnly &&
    prev.onLegacyStandingDietaryChange === next.onLegacyStandingDietaryChange
  );
}

const WorkspacePartyRail = memo(function WorkspacePartyRail({
  surfaceId,
  mode,
  householdName,
  isRelationalMode,
  partyDrafts,
  expandedMemberIds,
  partyFieldErrors,
  plusOneAttendingById,
  plusOneEventErrorById,
  effectiveRsvpOpen,
  isControlDisabled,
  hasWorkspaceAlert,
  canSaveRoster,
  isPartyDirty,
  isSavingRosterOnly,
  resolvedGuestName,
  legacyStandingDietary,
  onUpdatePartyDraft,
  onToggleExpanded,
  onSaveRosterOnly,
  onLegacyStandingDietaryChange,
}: WorkspacePartyRailProps) {
  return (
    <section
      aria-labelledby={`rsvp-workspace-party-heading-${surfaceId}`}
      data-testid="household-party-rail"
      className={`lg:col-span-4 rounded-2xl border border-gray-200 dark:border-zinc-700 bg-gray-50/70 dark:bg-zinc-900/50 p-5 space-y-4 ${
        mode === 'inline' ? 'lg:sticky lg:top-24' : ''
      }`}
    >
      <div className="space-y-1.5 border-b border-gray-200/80 dark:border-zinc-700 pb-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            id={`rsvp-workspace-party-heading-${surfaceId}`}
            className="text-base sm:text-lg font-bold text-[var(--color-primary-text)] dark:text-red-300"
          >
            1. Household Party &amp; Standing Allergies
          </h2>
          {householdName && (
            <span className="inline-flex items-center rounded-full bg-white dark:bg-zinc-800 px-2.5 py-0.5 text-xs font-semibold text-gray-800 dark:text-zinc-100 border border-gray-200 dark:border-zinc-700">
              {householdName}
            </span>
          )}
        </div>
        <p className="text-xs leading-relaxed text-gray-600 dark:text-zinc-300">
          Companion full names and standing allergies entered here carry across every invited
          wedding event automatically.
        </p>
      </div>

      {isRelationalMode ? (
        <div className="space-y-3.5">
          {partyDrafts.map((member) => {
            const memberError =
              member.role === 'PLUS_ONE'
                ? partyFieldErrors[member.id] || plusOneEventErrorById[member.id]
                : partyFieldErrors[member.id];
            return (
              <WorkspacePartyMemberCard
                key={member.id}
                member={member}
                isExpanded={Boolean(expandedMemberIds[member.id])}
                isAttendingAny={Boolean(plusOneAttendingById[member.id])}
                memberError={memberError}
                effectiveRsvpOpen={effectiveRsvpOpen}
                isControlDisabled={isControlDisabled}
                hasWorkspaceAlert={hasWorkspaceAlert}
                onUpdatePartyDraft={onUpdatePartyDraft}
                onToggleExpanded={onToggleExpanded}
              />
            );
          })}

          {effectiveRsvpOpen && canSaveRoster && isPartyDirty && (
            <div className="pt-1 flex justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                busy={isSavingRosterOnly}
                onClick={onSaveRosterOnly}
                data-testid="save-party-roster-button"
              >
                {isSavingRosterOnly ? 'Saving Party...' : 'Save Party Details'}
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-sm text-gray-900 dark:text-zinc-100">
              {resolvedGuestName || 'Primary Guest'}
            </span>
            <span className="inline-flex items-center rounded-md bg-gray-100 dark:bg-zinc-700 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-gray-800 dark:text-zinc-100">
              Household
            </span>
          </div>
          {effectiveRsvpOpen ? (
            <FormGroup busy={isControlDisabled}>
              <Label
                htmlFor={`legacy-standing-dietary-${surfaceId}`}
                className="text-xs font-semibold text-gray-700 dark:text-zinc-200"
              >
                Standing Allergies &amp; Dietary Notes
              </Label>
              <Input
                id={`legacy-standing-dietary-${surfaceId}`}
                type="text"
                sizeVariant="compact"
                maxLength={500}
                busy={isControlDisabled}
                value={legacyStandingDietary}
                onChange={(e) => onLegacyStandingDietaryChange(e.target.value)}
                placeholder="Applies to all non-declined events"
              />
            </FormGroup>
          ) : (
            <p className="text-xs text-gray-600 dark:text-zinc-300">
              Standing Note: {legacyStandingDietary.trim() || 'None noted'}
            </p>
          )}
        </div>
      )}
    </section>
  );
}, areWorkspacePartyRailPropsEqual);

interface WorkspaceEventMemberRowProps {
  surfaceId: string;
  eventId: string;
  eventTitle: string;
  memberId: string;
  memberRole: GuestHouseholdMemberItem['role'];
  memberTrimmedName: string;
  memberTrimmedDietaryNotes: string;
  memberStatus: 'attending' | 'declined' | 'pending';
  memberMealId: string;
  memberStatusError?: string;
  memberMealError?: string;
  eventMealOptions: MealOptionDTO[];
  isControlDisabled: boolean;
  hasWorkspaceAlert: boolean;
  onUpdateMemberRsvp: (
    _subEventId: string,
    _householdMemberId: string,
    _patch: Partial<Omit<ScheduleMemberRsvpItem, 'householdMemberId'>>
  ) => void;
}

const WorkspaceEventMemberRow = memo(function WorkspaceEventMemberRow({
  surfaceId,
  eventId,
  eventTitle,
  memberId,
  memberRole,
  memberTrimmedName,
  memberTrimmedDietaryNotes,
  memberStatus,
  memberMealId,
  memberStatusError,
  memberMealError,
  eventMealOptions,
  isControlDisabled,
  hasWorkspaceAlert,
  onUpdateMemberRsvp,
}: WorkspaceEventMemberRowProps) {
  const selectedMealObj = eventMealOptions.find((m) => m.id === memberMealId);
  const mealSelectId = `workspace-meal-${surfaceId}-${eventId}-${memberId}`;
  const displayMemberName =
    memberTrimmedName || (memberRole === 'PLUS_ONE' ? 'Plus-One Guest' : 'Household Member');

  return (
    <div
      data-testid={`rsvp-member-row-${eventId}-${memberId}`}
      className="py-3.5 first:pt-0 last:pb-0 grid grid-cols-1 md:grid-cols-12 gap-3 items-start"
    >
      <div className="md:col-span-4 space-y-1">
        <div className="font-semibold text-sm text-gray-900 dark:text-zinc-100">
          {displayMemberName}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-gray-600 dark:text-zinc-300">
          <span>{formatRoleLabel(memberRole)}</span>
          {memberRole === 'CHILD' && (
            <span className="inline-flex items-center rounded bg-amber-100 dark:bg-amber-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700">
              Kids Meal
            </span>
          )}
          {memberTrimmedDietaryNotes && (
            <span className="inline-flex items-center rounded bg-rose-50 dark:bg-rose-950/50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800">
              {memberTrimmedDietaryNotes}
            </span>
          )}
        </div>
      </div>

      <div className={eventMealOptions.length > 0 ? 'md:col-span-4' : 'md:col-span-8'}>
        <FormGroup
          state={memberStatusError ? 'error' : 'default'}
          busy={isControlDisabled}
          className="space-y-1"
        >
          <ToggleButtonGroup
            mode="radiogroup"
            aria-label={`Attendance for ${displayMemberName} at ${eventTitle}`}
            aria-invalid={memberStatusError ? true : undefined}
            data-rsvp-status-invalid={memberStatusError ? 'true' : undefined}
            busy={isControlDisabled}
            value={memberStatus === 'pending' ? null : memberStatus}
            onChange={(st) =>
              onUpdateMemberRsvp(eventId, memberId, {
                status: st,
              })
            }
            className="flex flex-wrap gap-1.5 bg-transparent dark:bg-transparent p-0 border-0 rounded-none"
            options={RELATIONAL_ATTENDANCE_OPTIONS}
          />
          {memberStatusError && (
            <FormMessage role={hasWorkspaceAlert ? 'none' : undefined} className="mt-1">
              {memberStatusError}
            </FormMessage>
          )}
        </FormGroup>
      </div>

      {eventMealOptions.length > 0 && (
        <div className="md:col-span-4">
          {memberStatus === 'attending' ? (
            <FormGroup
              required
              state={memberMealError ? 'error' : 'default'}
              busy={isControlDisabled}
              className="mb-0"
            >
              <Label htmlFor={mealSelectId} className="sr-only">
                {`Entrée selection for ${displayMemberName} at ${eventTitle}`}
              </Label>
              <Select
                id={mealSelectId}
                aria-label={`Entrée selection for ${displayMemberName} at ${eventTitle}`}
                busy={isControlDisabled}
                value={memberMealId}
                onChange={(e) => {
                  if (isControlDisabled) return;
                  onUpdateMemberRsvp(eventId, memberId, {
                    mealOptionId: e.target.value,
                  });
                }}
                style={{ borderRadius: '0.5rem' }}
                className="h-auto px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-zinc-700 text-gray-900 dark:text-white"
              >
                <option value="">Select an entrée...</option>
                {memberMealId && !selectedMealObj && (
                  <option value={memberMealId}>
                    {`${memberMealId} (Unavailable — previously selected)`}
                  </option>
                )}
                {eventMealOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.dietaryTags.length > 0
                      ? `${opt.label} (${opt.dietaryTags.join(', ')})`
                      : opt.label}
                  </option>
                ))}
              </Select>
              {selectedMealObj?.description && (
                <p
                  data-testid={`rsvp-meal-description-${eventId}-${memberId}`}
                  className="mt-1.5 text-xs leading-snug text-gray-600 dark:text-zinc-300"
                >
                  {selectedMealObj.description}
                </p>
              )}
              {memberMealError && (
                <FormMessage role={hasWorkspaceAlert ? 'none' : undefined}>
                  {memberMealError}
                </FormMessage>
              )}
            </FormGroup>
          ) : memberStatus === 'declined' ? (
            <span className="inline-flex items-center px-2.5 py-1 rounded-md text-xs font-medium bg-gray-100 dark:bg-zinc-800 text-gray-600 dark:text-zinc-300 border border-gray-200 dark:border-zinc-700">
              Not attending
            </span>
          ) : (
            <span className="text-xs text-gray-600 dark:text-zinc-300 italic">
              Select attendance first
            </span>
          )}
        </div>
      )}
    </div>
  );
});

interface WorkspaceEventCardProps {
  surfaceId: string;
  event: WorkspaceEventItem;
  itemState?: SubEventRsvpItemState;
  partyDrafts: PartyMemberDraft[];
  isRelationalMode: boolean;
  effectiveRsvpOpen: boolean;
  effectiveTimezone: string;
  resolvedGuestName: string;
  resolvedMaxPlusOnes: number | undefined;
  isControlDisabled: boolean;
  hasWorkspaceAlert: boolean;
  onUpdateRsvp: (_subEventId: string, _updates: Partial<SubEventRsvpData>) => void;
  onUpdateMemberRsvp: (
    _subEventId: string,
    _householdMemberId: string,
    _patch: Partial<Omit<ScheduleMemberRsvpItem, 'householdMemberId'>>
  ) => void;
}

function areWorkspaceEventCardPropsEqual(
  prev: WorkspaceEventCardProps,
  next: WorkspaceEventCardProps
): boolean {
  return (
    prev.surfaceId === next.surfaceId &&
    prev.event === next.event &&
    prev.itemState === next.itemState &&
    arePartyDisplayFieldsEqual(prev.partyDrafts, next.partyDrafts) &&
    prev.isRelationalMode === next.isRelationalMode &&
    prev.effectiveRsvpOpen === next.effectiveRsvpOpen &&
    prev.effectiveTimezone === next.effectiveTimezone &&
    prev.resolvedGuestName === next.resolvedGuestName &&
    prev.resolvedMaxPlusOnes === next.resolvedMaxPlusOnes &&
    prev.isControlDisabled === next.isControlDisabled &&
    prev.hasWorkspaceAlert === next.hasWorkspaceAlert &&
    prev.onUpdateRsvp === next.onUpdateRsvp &&
    prev.onUpdateMemberRsvp === next.onUpdateMemberRsvp
  );
}

const WorkspaceEventCard = memo(function WorkspaceEventCard({
  surfaceId,
  event,
  itemState,
  partyDrafts,
  isRelationalMode,
  effectiveRsvpOpen,
  effectiveTimezone,
  resolvedGuestName,
  resolvedMaxPlusOnes,
  isControlDisabled,
  hasWorkspaceAlert,
  onUpdateRsvp,
  onUpdateMemberRsvp,
}: WorkspaceEventCardProps) {
  const dateTimeLabel = formatWorkspaceEventDateTime(
    event.startTime,
    event.endTime,
    effectiveTimezone
  );
  const locationDisplay = [event.locationName, event.location]
    .map((p) => p.trim())
    .filter(Boolean)
    .join(' — ');

  if (event.isReadOnly || !itemState) {
    return (
      <article
        data-testid={`rsvp-info-only-${event.id}`}
        className="rounded-2xl border border-gray-200 dark:border-zinc-700 bg-gray-50/70 dark:bg-zinc-900/50 p-5 space-y-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-bold text-gray-900 dark:text-zinc-100">{event.title}</h3>
          <span className="inline-flex items-center rounded-full bg-gray-200 dark:bg-zinc-700 px-2.5 py-0.5 text-xs font-semibold text-gray-700 dark:text-zinc-200">
            No RSVP Needed
          </span>
        </div>
        {dateTimeLabel && (
          <p className="text-xs font-medium text-gray-600 dark:text-zinc-300">{dateTimeLabel}</p>
        )}
        {locationDisplay && (
          <p className="text-xs text-gray-600 dark:text-zinc-300">{locationDisplay}</p>
        )}
      </article>
    );
  }

  const eventMealOptions = event.mealOptions;
  const eventCustomQuestions = event.customQuestions;

  if (!effectiveRsvpOpen) {
    const savedRsvp = itemState.baseline;
    const statusLabel =
      savedRsvp.status === 'attending'
        ? 'Attending'
        : savedRsvp.status === 'declined'
          ? 'Declined'
          : 'Pending';
    const statusBadgeClass =
      savedRsvp.status === 'attending'
        ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-200 border-emerald-300 dark:border-emerald-700'
        : savedRsvp.status === 'declined'
          ? 'bg-rose-100 text-rose-900 dark:bg-rose-900/50 dark:text-rose-200 border-rose-300 dark:border-rose-700'
          : 'bg-gray-200 text-gray-800 dark:bg-zinc-700 dark:text-zinc-200 border-gray-300 dark:border-zinc-600';
    const savedPlusOnes = savedRsvp.status === 'declined' ? 0 : savedRsvp.plusOneCount;
    const savedPlusOneNames =
      savedRsvp.status === 'declined'
        ? []
        : savedRsvp.plusOneNames.filter(
          (n) => n.trim().length > 0 && !isPlaceholderPlusOneName(n)
        );
    const mealMap = new Map(eventMealOptions.map((m) => [m.id, m]));
    const savedMealsSummary =
      isRelationalMode && Array.isArray(savedRsvp.memberRsvps)
        ? partyDrafts
          .map((member) => {
            const mr = savedRsvp.memberRsvps?.find((r) => r.householdMemberId === member.id);
            if (!mr || mr.status !== 'attending') return null;
            const opt = mr.mealOptionId ? mealMap.get(mr.mealOptionId) : null;
            const labelName = member.fullName.trim() || 'Plus-One Guest';
            return opt ? `${labelName}: ${opt.label}` : `${labelName}: Attending`;
          })
          .filter(Boolean)
          .join('; ')
        : savedRsvp.status === 'attending' && eventMealOptions.length > 0
          ? savedRsvp.mealSelections
            .map((optId, idx) => {
              if (!optId) return null;
              const opt = mealMap.get(optId);
              const who =
                idx === 0
                  ? resolvedGuestName || 'Primary Guest'
                  : savedPlusOneNames[idx - 1] || 'Companion';
              return `${who}: ${opt?.label || optId}`;
            })
            .filter(Boolean)
            .join('; ')
          : '';

    return (
      <article
        data-testid={`rsvp-readonly-${event.id}`}
        className="rounded-2xl border border-gray-200 dark:border-zinc-700 bg-gray-50 dark:bg-zinc-800/80 p-5 space-y-3 text-gray-900 dark:text-white"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-bold text-base">{event.title}</h3>
            {dateTimeLabel && (
              <p className="text-xs text-gray-600 dark:text-zinc-300 mt-0.5">{dateTimeLabel}</p>
            )}
          </div>
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-gray-200 dark:bg-zinc-700 text-gray-700 dark:text-zinc-200">
            RSVPs Closed
          </span>
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs pt-2 border-t border-gray-200 dark:border-zinc-700">
          <div>
            <dt className="font-semibold text-gray-600 dark:text-zinc-400 mb-1">
              Attendance Status
            </dt>
            <dd>
              <span
                className={`inline-flex items-center px-2.5 py-0.5 rounded-md font-semibold border ${statusBadgeClass}`}
              >
                {statusLabel}
              </span>
            </dd>
          </div>
          <div>
            <dt className="font-semibold text-gray-600 dark:text-zinc-400 mb-1">Plus-One Guests</dt>
            <dd className="font-medium text-gray-900 dark:text-zinc-100">
              {savedPlusOnes}
              {savedPlusOneNames.length > 0 && ` (${savedPlusOneNames.join(', ')})`}
            </dd>
          </div>
          <div>
            <dt className="font-semibold text-gray-600 dark:text-zinc-400 mb-1">Dietary Notes</dt>
            <dd className="font-medium text-gray-900 dark:text-zinc-100">
              {savedRsvp.dietaryNotes ? savedRsvp.dietaryNotes : 'None noted'}
            </dd>
          </div>
          {savedMealsSummary && (
            <div className="sm:col-span-3">
              <dt className="font-semibold text-gray-600 dark:text-zinc-400 mb-1">
                Entrée Selections
              </dt>
              <dd className="font-medium text-gray-900 dark:text-zinc-100">{savedMealsSummary}</dd>
            </div>
          )}
        </dl>
      </article>
    );
  }

  if (isRelationalMode) {
    const memberRsvpList = Array.isArray(itemState.current.memberRsvps)
      ? itemState.current.memberRsvps
      : [];
    const memberRsvpById = new Map(memberRsvpList.map((mr) => [mr.householdMemberId, mr]));
    const attendingCount = partyDrafts.filter(
      (m) => memberRsvpById.get(m.id)?.status === 'attending'
    ).length;
    const anyAttending = attendingCount > 0;

    return (
      <article
        data-testid={`rsvp-card-${event.id}`}
        aria-labelledby={`workspace-event-heading-${surfaceId}-${event.id}`}
        className={`rounded-2xl border p-5 space-y-4 transition-colors ${
          itemState.state === 'error'
            ? 'border-rose-300 dark:border-rose-800 bg-rose-50/40 dark:bg-rose-950/20'
            : itemState.isDirty
              ? 'border-amber-300 dark:border-amber-700 bg-amber-50/30 dark:bg-amber-950/15'
              : 'border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-800/90'
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-gray-100 dark:border-zinc-700">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3
                id={`workspace-event-heading-${surfaceId}-${event.id}`}
                className="text-base sm:text-lg font-bold text-gray-900 dark:text-zinc-100"
              >
                {event.title}
              </h3>
              {event.isPrivate && (
                <span className="inline-flex items-center rounded-full bg-amber-100 dark:bg-amber-900/60 px-2 py-0.5 text-[11px] font-semibold text-amber-900 dark:text-amber-100 border border-amber-300 dark:border-amber-700">
                  Private Invite
                </span>
              )}
              {itemState.isDirty && (
                <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-100 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200">
                  Unsaved
                </span>
              )}
            </div>
            {(dateTimeLabel || locationDisplay || event.attireRules) && (
              <p className="text-xs text-gray-600 dark:text-zinc-300">
                {[dateTimeLabel, locationDisplay, event.attireRules].filter(Boolean).join(' · ')}
              </p>
            )}
          </div>

          <span
            data-testid={`rsvp-attending-counter-${event.id}`}
            className="inline-flex items-center rounded-full bg-gray-100 dark:bg-zinc-900 px-3 py-1 text-xs font-semibold text-gray-800 dark:text-zinc-200 border border-gray-200 dark:border-zinc-700"
          >
            {`${attendingCount} of ${partyDrafts.length} Attending`}
          </span>
        </div>

        <div className="divide-y divide-gray-100 dark:divide-zinc-700/80">
          {partyDrafts.map((member) => {
            const mr = memberRsvpById.get(member.id);
            return (
              <WorkspaceEventMemberRow
                key={member.id}
                surfaceId={surfaceId}
                eventId={event.id}
                eventTitle={event.title}
                memberId={member.id}
                memberRole={member.role}
                memberTrimmedName={member.fullName.trim()}
                memberTrimmedDietaryNotes={member.dietaryNotes.trim()}
                memberStatus={mr?.status ?? 'pending'}
                memberMealId={mr?.mealOptionId ?? ''}
                memberStatusError={itemState.fieldErrors[`memberStatus.${member.id}`]}
                memberMealError={itemState.fieldErrors[`memberMeal.${member.id}`]}
                eventMealOptions={eventMealOptions}
                isControlDisabled={isControlDisabled}
                hasWorkspaceAlert={hasWorkspaceAlert}
                onUpdateMemberRsvp={onUpdateMemberRsvp}
              />
            );
          })}
        </div>

        {anyAttending && eventCustomQuestions.length > 0 && (
          <div
            data-testid={`rsvp-questions-${event.id}`}
            className="rounded-xl border border-gray-200 dark:border-zinc-700 bg-gray-50/80 dark:bg-zinc-900/60 p-3.5 space-y-2.5"
          >
            <p className="text-xs font-semibold text-gray-800 dark:text-zinc-200">
              Additional RSVP Questions
            </p>
            <div className="space-y-2.5">
              {eventCustomQuestions.map((question) => {
                const qControlId = `workspace-q-${surfaceId}-${event.id}-${question.id}`;
                const currentAnswer = itemState.current.customAnswers[question.id] ?? '';
                const questionError = itemState.fieldErrors[`customAnswers.${question.id}`];

                return (
                  <FormGroup
                    key={question.id}
                    required={question.required}
                    state={questionError ? 'error' : 'default'}
                    busy={isControlDisabled}
                  >
                    <Label
                      htmlFor={qControlId}
                      className="text-xs font-medium text-gray-700 dark:text-zinc-300 mb-1"
                    >
                      {question.prompt}
                    </Label>
                    {question.type === 'choice' ? (
                      <Select
                        id={qControlId}
                        busy={isControlDisabled}
                        value={currentAnswer}
                        onChange={(e) => {
                          if (isControlDisabled) return;
                          onUpdateRsvp(event.id, {
                            customAnswers: {
                              ...itemState.current.customAnswers,
                              [question.id]: e.target.value,
                            },
                          });
                        }}
                        style={{ borderRadius: '0.5rem' }}
                        className="h-auto px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-zinc-700 text-gray-900 dark:text-white"
                      >
                        <option value="">Select an option...</option>
                        {question.options.map((choice) => (
                          <option key={choice} value={choice}>
                            {choice}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <Input
                        id={qControlId}
                        type="text"
                        sizeVariant="compact"
                        busy={isControlDisabled}
                        value={currentAnswer}
                        onChange={(e) => {
                          if (isControlDisabled) return;
                          onUpdateRsvp(event.id, {
                            customAnswers: {
                              ...itemState.current.customAnswers,
                              [question.id]: e.target.value,
                            },
                          });
                        }}
                        style={{ borderRadius: '0.5rem' }}
                        className="h-auto px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-zinc-700 text-gray-900 dark:text-white"
                      />
                    )}
                    {questionError && (
                      <FormMessage role={hasWorkspaceAlert ? 'none' : undefined}>
                        {questionError}
                      </FormMessage>
                    )}
                  </FormGroup>
                );
              })}
            </div>
          </div>
        )}

        <FormGroup busy={isControlDisabled}>
          <Label
            htmlFor={`workspace-event-dietary-${surfaceId}-${event.id}`}
            className="text-xs font-semibold text-gray-700 dark:text-zinc-300 mb-1"
          >
            Event-Specific Catering Note (Optional)
          </Label>
          <Input
            id={`workspace-event-dietary-${surfaceId}-${event.id}`}
            type="text"
            sizeVariant="compact"
            busy={isControlDisabled}
            value={itemState.current.dietaryNotes}
            onChange={(e) => onUpdateRsvp(event.id, { dietaryNotes: e.target.value })}
            placeholder="Standing allergies carry over automatically; add any event-specific note here"
            style={{ borderRadius: '0.5rem' }}
            className="h-auto px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-zinc-700 text-gray-900 dark:text-white"
          />
        </FormGroup>
      </article>
    );
  }

  // Legacy non-relational fallback card (when householdMembers is empty)
  const statusFieldError = itemState.fieldErrors.status;
  const plusOneFieldError = itemState.fieldErrors.plusOneCount;
  const isAttending = itemState.current.status === 'attending';
  const isDeclined = itemState.current.status === 'declined';
  const plusOneMaxAttr =
    typeof resolvedMaxPlusOnes === 'number'
      ? Math.min(MAX_RSVP_PLUS_ONE_COUNT, Math.max(0, resolvedMaxPlusOnes))
      : MAX_RSVP_PLUS_ONE_COUNT;
  const attendingPlusOneCount =
    resolvedMaxPlusOnes === 0 || !isAttending ? 0 : itemState.current.plusOneCount;
  const attendingPartySize = isAttending ? 1 + attendingPlusOneCount : 0;

  return (
    <article
      data-testid={`rsvp-card-${event.id}`}
      aria-labelledby={`workspace-event-heading-${surfaceId}-${event.id}`}
      className={`rounded-2xl border p-5 space-y-4 transition-colors ${
        itemState.state === 'error'
          ? 'border-rose-300 dark:border-rose-800 bg-rose-50/40 dark:bg-rose-950/20'
          : itemState.isDirty
            ? 'border-amber-300 dark:border-amber-700 bg-amber-50/30 dark:bg-amber-950/15'
            : 'border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-800/90'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3
          id={`workspace-event-heading-${surfaceId}-${event.id}`}
          className="text-base font-bold text-gray-900 dark:text-zinc-100"
        >
          {event.title}
        </h3>
        {dateTimeLabel && (
          <span className="text-xs text-gray-600 dark:text-zinc-300">{dateTimeLabel}</span>
        )}
      </div>

      <FormGroup state={statusFieldError ? 'error' : 'default'} busy={isControlDisabled}>
        <ToggleButtonGroup
          mode="radiogroup"
          aria-labelledby={`workspace-event-heading-${surfaceId}-${event.id}`}
          aria-invalid={statusFieldError ? true : undefined}
          busy={isControlDisabled}
          value={itemState.current.status === 'pending' ? null : itemState.current.status}
          onChange={(st) => onUpdateRsvp(event.id, { status: st })}
          className="flex flex-wrap gap-2 bg-transparent dark:bg-transparent p-0 border-0 rounded-none"
          options={LEGACY_ATTENDANCE_OPTIONS}
        />
        {statusFieldError && (
          <FormMessage role={hasWorkspaceAlert ? 'none' : undefined}>
            {statusFieldError}
          </FormMessage>
        )}
      </FormGroup>

      {resolvedMaxPlusOnes !== 0 && !isDeclined && (
        <FormGroup state={plusOneFieldError ? 'error' : 'default'} busy={isControlDisabled}>
          <Label
            htmlFor={`workspace-plusone-${surfaceId}-${event.id}`}
            className="text-xs font-semibold"
          >
            Additional Guests (Plus-Ones)
          </Label>
          <Input
            id={`workspace-plusone-${surfaceId}-${event.id}`}
            type="number"
            min={0}
            max={plusOneMaxAttr}
            sizeVariant="compact"
            busy={isControlDisabled}
            value={itemState.current.plusOneCount}
            onChange={(e) =>
              onUpdateRsvp(event.id, {
                plusOneCount: Math.max(0, parseInt(e.target.value, 10) || 0),
              })
            }
            className="w-24"
          />
          {plusOneFieldError && (
            <FormMessage role={hasWorkspaceAlert ? 'none' : undefined}>
              {plusOneFieldError}
            </FormMessage>
          )}
        </FormGroup>
      )}

      {isAttending && attendingPlusOneCount > 0 && (
        <div className="space-y-2.5">
          {Array.from({ length: attendingPlusOneCount }).map((_, pIdx) => {
            const nameErr = itemState.fieldErrors[`plusOneNames.${pIdx}`];
            const companionId = `workspace-companion-${surfaceId}-${event.id}-${pIdx}`;
            return (
              <FormGroup
                key={companionId}
                required
                state={nameErr ? 'error' : 'default'}
                busy={isControlDisabled}
              >
                <Label htmlFor={companionId} className="text-xs font-semibold">
                  {`Companion #${pIdx + 1} Full Name`}
                </Label>
                <Input
                  id={companionId}
                  type="text"
                  sizeVariant="compact"
                  busy={isControlDisabled}
                  value={itemState.current.plusOneNames[pIdx] ?? ''}
                  onChange={(e) => {
                    const nextNames = [...itemState.current.plusOneNames];
                    while (nextNames.length <= pIdx) nextNames.push('');
                    nextNames[pIdx] = e.target.value;
                    onUpdateRsvp(event.id, { plusOneNames: nextNames });
                  }}
                  placeholder="e.g. Jordan Taylor"
                />
                {nameErr && (
                  <FormMessage role={hasWorkspaceAlert ? 'none' : undefined}>{nameErr}</FormMessage>
                )}
              </FormGroup>
            );
          })}
        </div>
      )}

      {isAttending && eventMealOptions.length > 0 && (
        <div className="space-y-2.5">
          {Array.from({ length: attendingPartySize }).map((_, idx) => {
            const mealErr = itemState.fieldErrors[`mealSelections.${idx}`];
            const selectedId = itemState.current.mealSelections[idx] ?? '';
            const selectedMealObj = eventMealOptions.find((m) => m.id === selectedId);
            const mealId = `workspace-legacy-meal-${surfaceId}-${event.id}-${idx}`;
            const guestLabel =
              idx === 0
                ? resolvedGuestName || 'Primary Guest'
                : itemState.current.plusOneNames[idx - 1]?.trim() || `Companion #${idx}`;
            return (
              <FormGroup
                key={mealId}
                required
                state={mealErr ? 'error' : 'default'}
                busy={isControlDisabled}
              >
                <Label htmlFor={mealId} className="text-xs font-semibold">
                  {`Entrée Choice for ${guestLabel}`}
                </Label>
                <Select
                  id={mealId}
                  busy={isControlDisabled}
                  value={selectedId}
                  onChange={(e) => {
                    const nextMeals = [...itemState.current.mealSelections];
                    while (nextMeals.length < attendingPartySize) nextMeals.push('');
                    nextMeals[idx] = e.target.value;
                    onUpdateRsvp(event.id, { mealSelections: nextMeals });
                  }}
                >
                  <option value="">Select an entrée...</option>
                  {eventMealOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </Select>
                {selectedMealObj?.description && (
                  <p className="mt-1 text-xs text-gray-600 dark:text-zinc-300">
                    {selectedMealObj.description}
                  </p>
                )}
                {mealErr && (
                  <FormMessage role={hasWorkspaceAlert ? 'none' : undefined}>{mealErr}</FormMessage>
                )}
              </FormGroup>
            );
          })}
        </div>
      )}

      <FormGroup busy={isControlDisabled}>
        <Label
          htmlFor={`workspace-legacy-dietary-${surfaceId}-${event.id}`}
          className="text-xs font-semibold"
        >
          Dietary Notes (Optional)
        </Label>
        <Input
          id={`workspace-legacy-dietary-${surfaceId}-${event.id}`}
          type="text"
          sizeVariant="compact"
          busy={isControlDisabled}
          value={itemState.current.dietaryNotes}
          onChange={(e) => onUpdateRsvp(event.id, { dietaryNotes: e.target.value })}
        />
      </FormGroup>
    </article>
  );
}, areWorkspaceEventCardPropsEqual);

function HouseholdRsvpWorkspaceComponent({
  invitationCode = '',
  guestName: guestNameProp = '',
  householdName = '',
  initialMembers = [],
  initialDraft = null,
  initialSchedule,
  timezone,
  mode = 'inline',
  onRsvpStatusChange,
  onDraftStatusChange,
  onDirtyChange,
  onSaveRoster,
  onSubmitted,
}: HouseholdRsvpWorkspaceProps) {
  const theme = useTheme();
  const surfaceId = useId();
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const isMountedRef = useRef(true);
  const isInternalRosterSaveRef = useRef(false);
  const hasLoadedScheduleOnceRef = useRef(Boolean(initialSchedule));
  const { requestFocusHandoff } = useFocusHandoff();

  const initialMappedEvents = useMemo(
    () =>
      initialSchedule && Array.isArray(initialSchedule.events)
        ? mapRawEventsToWorkspaceItems(initialSchedule.events)
        : [],
    // Only used for synchronous mount initialization; prop updates are synced via applySchedulePayload
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const [events, setEvents] = useState<WorkspaceEventItem[]>(() => initialMappedEvents);
  const [isLoadingSchedule, setIsLoadingSchedule] = useState<boolean>(!initialSchedule);
  const [scheduleLoadError, setScheduleLoadError] = useState<string | null>(null);
  const [apiGuestName, setApiGuestName] = useState('');
  const resolvedGuestName = apiGuestName || guestNameProp;
  const [apiMaxPlusOnes, setApiMaxPlusOnes] = useState<number | null | undefined>(() =>
    initialSchedule
      ? typeof initialSchedule.plusOneAllocations === 'number'
        ? Math.max(0, initialSchedule.plusOneAllocations)
        : initialSchedule.plusOneAllocations === null
          ? null
          : undefined
      : undefined
  );
  const [apiSavedPlusOneNames, setApiSavedPlusOneNames] = useState<string[] | null>(() =>
    initialSchedule ? cleanPlusOneNamesList(initialSchedule.savedPlusOneNames) : null
  );
  const [partyDrafts, setPartyDrafts] = useState<PartyMemberDraft[]>(() =>
    buildPartyMemberDrafts(initialMembers)
  );
  const partyDraftsRef = useRef<PartyMemberDraft[]>(partyDrafts);
  useEffect(() => {
    partyDraftsRef.current = partyDrafts;
  }, [partyDrafts]);

  const [expandedMemberIds, setExpandedMemberIds] = useState<Record<string, boolean>>({});
  const [partyFieldErrors, setPartyFieldErrors] = useState<Record<string, string>>({});
  const [isSavingRosterOnly, setIsSavingRosterOnly] = useState(false);

  const [legacyStandingDietary, setLegacyStandingDietary] = useState(() => {
    if (initialMembers.length > 0 || initialMappedEvents.length === 0) return '';
    return (
      initialMappedEvents.find((ev) => ev.userRsvp?.dietaryNotes?.trim())?.userRsvp?.dietaryNotes ??
      ''
    );
  });
  const [legacyBaselineStandingDietary, setLegacyBaselineStandingDietary] = useState(() => {
    if (initialMembers.length > 0 || initialMappedEvents.length === 0) return '';
    return (
      initialMappedEvents.find((ev) => ev.userRsvp?.dietaryNotes?.trim())?.userRsvp?.dietaryNotes ??
      ''
    );
  });

  const [apiRsvpOpen, setApiRsvpOpen] = useState<boolean | undefined>(() =>
    initialSchedule ? initialSchedule.rsvpOpen : undefined
  );
  const [apiDeadlineDate, setApiDeadlineDate] = useState<string | null>(() =>
    initialSchedule ? (initialSchedule.rsvpDeadlineDate ?? null) : null
  );
  const [apiFormattedDeadline, setApiFormattedDeadline] = useState<string | null>(() =>
    initialSchedule ? (initialSchedule.rsvpFormattedDeadline ?? null) : null
  );
  const [apiTimezone, setApiTimezone] = useState<string | undefined>(() =>
    initialSchedule?.timezone?.trim() ? initialSchedule.timezone.trim() : undefined
  );
  const [apiClosedMessage, setApiClosedMessage] = useState<string | undefined>(() =>
    typeof initialSchedule?.rsvpClosedMessage === 'string'
      ? initialSchedule.rsvpClosedMessage
      : undefined
  );
  const [hasResolvedStatus, setHasResolvedStatus] = useState<boolean>(Boolean(initialSchedule));

  const [draftSyncStatus, setDraftSyncStatus] = useState<string | null>(null);
  const [validationAttemptSeq, setValidationAttemptSeq] = useState(0);

  const normalizedInviteKey = useMemo(
    () => (invitationCode || 'SESSION').trim().toUpperCase(),
    [invitationCode]
  );

  const storageKey = useMemo(
    () => getRsvpWorkspaceStorageKey(invitationCode || 'SESSION'),
    [invitationCode]
  );

  const initialSessionDraft = useMemo(
    () => safeReadSessionJson<RsvpDraftData>(storageKey),
    [storageKey]
  );
  const initialPersistedDraftRef = useRef<RsvpDraftData | null>(initialSessionDraft);
  useEffect(() => {
    initialPersistedDraftRef.current = initialSessionDraft;
  }, [initialSessionDraft]);

  const sessionDraftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const serverDraftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftSyncEpochRef = useRef(0);
  const hasHydratedDraftRef = useRef(false);
  const lastServerSyncedJsonRef = useRef<string>('');

  const cancelPendingDraftTimers = useCallback(() => {
    draftSyncEpochRef.current += 1;
    if (sessionDraftTimerRef.current !== null) {
      clearTimeout(sessionDraftTimerRef.current);
      sessionDraftTimerRef.current = null;
    }
    if (serverDraftTimerRef.current !== null) {
      clearTimeout(serverDraftTimerRef.current);
      serverDraftTimerRef.current = null;
    }
  }, []);

  const guestHelp = useGuestHelp();
  const syncLiveHelpRef = useRef(guestHelp.syncLiveConfig);
  useEffect(() => {
    syncLiveHelpRef.current = guestHelp.syncLiveConfig;
  }, [guestHelp.syncLiveConfig]);

  const onRsvpStatusChangeRef = useRef(onRsvpStatusChange);
  useEffect(() => {
    onRsvpStatusChangeRef.current = onRsvpStatusChange;
  }, [onRsvpStatusChange]);

  const onDraftStatusChangeRef = useRef(onDraftStatusChange);
  useEffect(() => {
    onDraftStatusChangeRef.current = onDraftStatusChange;
  }, [onDraftStatusChange]);

  const onDirtyChangeRef = useRef(onDirtyChange);
  useEffect(() => {
    onDirtyChangeRef.current = onDirtyChange;
  }, [onDirtyChange]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      cancelPendingDraftTimers();
      setGuestSurfaceDirty(`rsvp-workspace-${surfaceId}`, false);
    };
  }, [cancelPendingDraftTimers, surfaceId]);

  const effectiveRsvpOpen = apiRsvpOpen ?? true;
  const effectiveTimezone = apiTimezone || timezone || theme.timezone || 'UTC';
  const effectiveClosedMessage =
    sanitizeRsvpClosedMessage(apiClosedMessage) || DEFAULT_RSVP_CLOSED_MESSAGE;

  useEffect(() => {
    if (!hasResolvedStatus) return;
    onRsvpStatusChangeRef.current?.({
      rsvpOpen: effectiveRsvpOpen,
      rsvpDeadlineDate: apiDeadlineDate,
      rsvpFormattedDeadline: apiFormattedDeadline,
      timezone: effectiveTimezone,
      rsvpClosedMessage: effectiveClosedMessage,
    });
    syncLiveHelpRef.current?.({
      isRsvpOpen: effectiveRsvpOpen,
      rsvpOpen: effectiveRsvpOpen,
      rsvpDeadlineDate: apiDeadlineDate ?? '',
      rsvpClosedMessage: effectiveClosedMessage,
      timezone: effectiveTimezone,
    });
  }, [
    hasResolvedStatus,
    effectiveRsvpOpen,
    apiDeadlineDate,
    apiFormattedDeadline,
    effectiveTimezone,
    effectiveClosedMessage,
  ]);

  const scheduleMembersForManager = useMemo<ScheduleHouseholdMember[]>(
    () => toScheduleHouseholdMembers(partyDrafts),
    [partyDrafts]
  );

  const resolvedMaxPlusOnes =
    apiMaxPlusOnes === null
      ? 0
      : typeof apiMaxPlusOnes === 'number'
        ? Math.max(0, apiMaxPlusOnes)
        : undefined;

  const handleRsvpClosedMidSession = useCallback((closedMsg: string) => {
    setApiRsvpOpen(false);
    if (closedMsg) {
      setApiClosedMessage(closedMsg);
    }
    setHasResolvedStatus(true);
  }, []);

  const rsvpManager = useScheduleRsvpManager({
    initialEvents: initialMappedEvents,
    maxPlusOnes: resolvedMaxPlusOnes,
    defaultPlusOneNames: apiSavedPlusOneNames,
    householdMembers: scheduleMembersForManager,
    onRsvpClosed: handleRsvpClosedMidSession,
  });
  const {
    initializeEvents,
    hydrateDraftEvents,
    syncHouseholdMembers,
    clearBatchFeedback,
  } = rsvpManager;

  const applyDraftSnapshot = useCallback(
    (
      draft: RsvpDraftData | null | undefined,
      baseDrafts: PartyMemberDraft[]
    ): PartyMemberDraft[] => {
      if (!draft) return baseDrafts;
      let nextParty = baseDrafts;
      if (Array.isArray(draft.partyMembers) && draft.partyMembers.length > 0) {
        const draftPartyMap = new Map(draft.partyMembers.map((pm) => [pm.id, pm]));
        nextParty = baseDrafts.map((member) => {
          const override = draftPartyMap.get(member.id);
          if (!override) return member;
          return {
            ...member,
            fullName:
              override.fullName !== undefined
                ? toCleanMemberFullName(override.fullName, member.role)
                : member.fullName,
            dietaryNotes:
              override.dietaryNotes !== undefined ? override.dietaryNotes : member.dietaryNotes,
          };
        });
      }
      if (draft.events && Object.keys(draft.events).length > 0) {
        hydrateDraftEvents(draft.events);
      }
      return nextParty;
    },
    [hydrateDraftEvents]
  );

  const initialMembersRef = useRef(initialMembers);
  useEffect(() => {
    initialMembersRef.current = initialMembers;
  }, [initialMembers]);

  const initialDraftRef = useRef(initialDraft);
  useEffect(() => {
    initialDraftRef.current = initialDraft;
  }, [initialDraft]);

  const hydratedCodeRef = useRef<string | null>(null);
  const pendingServerDraftSyncLatchRef = useRef(false);

  const applySchedulePayload = useCallback(
    (params: {
      rawEvents: unknown[];
      guestName?: string | null;
      plusOneAllocations?: number | null;
      savedPlusOneNames?: unknown;
      rsvpOpen?: boolean;
      hasDeadlineDate?: boolean;
      rsvpDeadlineDate?: string | null;
      hasFormattedDeadline?: boolean;
      rsvpFormattedDeadline?: string | null;
      timezone?: string | null;
      rsvpClosedMessage?: string | null;
      members?: Array<ScheduleHouseholdMember | GuestHouseholdMemberItem>;
      serverDraft?: RsvpDraftData | null;
    }) => {
      if (typeof params.guestName === 'string' && params.guestName.trim()) {
        setApiGuestName(params.guestName.trim());
      }
      if (typeof params.plusOneAllocations === 'number') {
        setApiMaxPlusOnes(Math.max(0, params.plusOneAllocations));
      } else if (params.plusOneAllocations === null) {
        setApiMaxPlusOnes(null);
      }

      const cleanSavedNames = cleanPlusOneNamesList(params.savedPlusOneNames);
      setApiSavedPlusOneNames(cleanSavedNames);

      if (typeof params.rsvpOpen === 'boolean') {
        setApiRsvpOpen(params.rsvpOpen);
        setHasResolvedStatus(true);
      }
      if (params.hasDeadlineDate) {
        setApiDeadlineDate(params.rsvpDeadlineDate ?? null);
      }
      if (params.hasFormattedDeadline) {
        setApiFormattedDeadline(params.rsvpFormattedDeadline ?? null);
        setHasResolvedStatus(true);
      }
      if (typeof params.timezone === 'string' && params.timezone.trim()) {
        setApiTimezone(params.timezone.trim());
      }
      if (typeof params.rsvpClosedMessage === 'string') {
        setApiClosedMessage(params.rsvpClosedMessage);
      }

      const sourceMembers = params.members ?? initialMembersRef.current;
      const mappedEvents = mapRawEventsToWorkspaceItems(params.rawEvents);

      const baseDrafts = buildPartyMemberDrafts(sourceMembers);
      const managerMembers = toScheduleHouseholdMembers(baseDrafts);

      setEvents(mappedEvents);
      initializeEvents(
        mappedEvents,
        cleanSavedNames,
        managerMembers.length > 0 ? managerMembers : undefined
      );

      if (managerMembers.length === 0) {
        const firstNote =
          mappedEvents.find((ev) => ev.userRsvp?.dietaryNotes?.trim())?.userRsvp?.dietaryNotes ??
          '';
        setLegacyStandingDietary(firstNote);
        setLegacyBaselineStandingDietary(firstNote);
      }

      const normalizedInviteKey = (invitationCode || 'SESSION').trim().toUpperCase();
      if (hydratedCodeRef.current !== null && hydratedCodeRef.current !== normalizedInviteKey) {
        cancelPendingDraftTimers();
        hasHydratedDraftRef.current = false;
        lastServerSyncedJsonRef.current = '';
        pendingServerDraftSyncLatchRef.current = false;
        setDraftSyncStatus(null);
        onDraftStatusChangeRef.current?.(null);
      }

      let finalPartyDrafts = baseDrafts;
      if (!hasHydratedDraftRef.current) {
        const isFirstHydrationOnMount = hydratedCodeRef.current === null;
        hasHydratedDraftRef.current = true;
        hydratedCodeRef.current = normalizedInviteKey;
        const serverDraft: RsvpDraftData | null =
          params.serverDraft ?? initialDraftRef.current ?? null;
        const freshSessionDraft = safeReadSessionJson<RsvpDraftData>(
          getRsvpWorkspaceStorageKey(invitationCode || 'SESSION')
        );
        const clientDraft =
          freshSessionDraft ??
          (isFirstHydrationOnMount ? initialPersistedDraftRef.current : null);

        let chosenDraft: RsvpDraftData | null = null;
        let chosenFromServer = false;
        if (clientDraft && serverDraft) {
          const clientTs = Date.parse(clientDraft.updatedAt || '') || 0;
          const serverTs = Date.parse(serverDraft.updatedAt || '') || 0;
          if (clientTs >= serverTs) {
            chosenDraft = clientDraft;
          } else {
            chosenDraft = serverDraft;
            chosenFromServer = true;
          }
        } else if (clientDraft) {
          chosenDraft = clientDraft;
        } else if (serverDraft) {
          chosenDraft = serverDraft;
          chosenFromServer = true;
        }

        if (chosenDraft) {
          finalPartyDrafts = applyDraftSnapshot(chosenDraft, baseDrafts);
          const syncedMembers = toScheduleHouseholdMembers(finalPartyDrafts);
          if (syncedMembers.length > 0) {
            syncHouseholdMembers(syncedMembers);
            if (chosenDraft.events) {
              hydrateDraftEvents(chosenDraft.events);
            }
          }
          if (chosenFromServer) {
            const hydratedPatch: RsvpDraftPatchInput = {
              ...(chosenDraft.partyMembers ? { partyMembers: chosenDraft.partyMembers } : {}),
              ...(chosenDraft.events ? { events: chosenDraft.events } : {}),
            };
            lastServerSyncedJsonRef.current = JSON.stringify(hydratedPatch);
            pendingServerDraftSyncLatchRef.current = true;
            setDraftSyncStatus('Draft restored');
            onDraftStatusChangeRef.current?.('Draft restored');
          }
        }
      }

      hasLoadedScheduleOnceRef.current = true;
      setScheduleLoadError(null);
      setIsLoadingSchedule(false);
      partyDraftsRef.current = finalPartyDrafts;
      setPartyDrafts(finalPartyDrafts);
    },
    [
      applyDraftSnapshot,
      cancelPendingDraftTimers,
      hydrateDraftEvents,
      initializeEvents,
      invitationCode,
      syncHouseholdMembers,
    ]
  );

  const fetchSchedule = useCallback(async () => {
    if (!hasLoadedScheduleOnceRef.current) {
      setIsLoadingSchedule(true);
    }
    setScheduleLoadError(null);
    try {
      const res = await fetch(withBasePath('/api/schedule'));
      if (!isMountedRef.current) return;
      if (!res) {
        setIsLoadingSchedule(false);
        return;
      }
      if (!res.ok) {
        if (res.status >= 500) {
          const errJson = await res.json().catch(() => null);
          if (isMountedRef.current) {
            setScheduleLoadError(
              errJson?.error || 'Unable to load your wedding schedule right now. Please try again.'
            );
          }
        }
        setIsLoadingSchedule(false);
        return;
      }

      const json = await res.json().catch(() => null);
      if (!isMountedRef.current || !json) {
        setIsLoadingSchedule(false);
        return;
      }

      const rawData = Array.isArray(json.data)
        ? json.data
        : Array.isArray(json)
          ? json
          : [];

      const rawSavedNames = Array.isArray(json.savedPlusOneNames)
        ? json.savedPlusOneNames
        : Array.isArray(json.plusOneNames)
          ? json.plusOneNames
          : null;

      const apiMembers: ScheduleHouseholdMember[] = Array.isArray(json.householdMembers)
        ? json.householdMembers
          .filter(
            (m: unknown): m is ScheduleHouseholdMember =>
              Boolean(
                m &&
                    typeof m === 'object' &&
                    typeof (m as ScheduleHouseholdMember).id === 'string'
              )
          )
          .map((m: ScheduleHouseholdMember, idx: number) => ({
            id: m.id,
            fullName: m.fullName || '',
            firstName: m.firstName,
            lastName: m.lastName,
            role: m.role || 'PLUS_ONE',
            email: m.email ?? null,
            phone: m.phone ?? null,
            dietaryNotes: m.dietaryNotes ?? null,
            tags: Array.isArray(m.tags) ? m.tags : [],
            displayOrder: m.displayOrder ?? idx,
          }))
        : initialMembersRef.current;

      applySchedulePayload({
        rawEvents: rawData,
        guestName: typeof json.guestName === 'string' ? json.guestName : null,
        plusOneAllocations:
          typeof json.plusOneAllocations === 'number' || json.plusOneAllocations === null
            ? json.plusOneAllocations
            : undefined,
        savedPlusOneNames: rawSavedNames,
        rsvpOpen: typeof json.rsvpOpen === 'boolean' ? json.rsvpOpen : undefined,
        hasDeadlineDate: 'rsvpDeadlineDate' in json,
        rsvpDeadlineDate: json.rsvpDeadlineDate ?? null,
        hasFormattedDeadline: 'rsvpFormattedDeadline' in json,
        rsvpFormattedDeadline: json.rsvpFormattedDeadline ?? null,
        timezone: typeof json.timezone === 'string' ? json.timezone : null,
        rsvpClosedMessage:
          typeof json.rsvpClosedMessage === 'string' ? json.rsvpClosedMessage : null,
        members: apiMembers,
        serverDraft: (json.rsvpDraft as RsvpDraftData | null | undefined) ?? null,
      });
    } catch (err) {
      if (isMountedRef.current) {
        setScheduleLoadError(
          err instanceof Error && err.message
            ? err.message
            : 'Unable to load your wedding schedule right now. Please try again.'
        );
      }
    } finally {
      if (isMountedRef.current) {
        setIsLoadingSchedule(false);
      }
    }
  }, [applySchedulePayload]);

  const invitedEvents = useMemo(
    () => events.filter((ev) => !ev.isReadOnly),
    [events]
  );

  const isRelationalMode = partyDrafts.length > 0;

  const isPartyDirty = useMemo(() => {
    if (isRelationalMode) {
      return partyDrafts.some(isPartyMemberDraftDirty);
    }
    return legacyStandingDietary.trim() !== legacyBaselineStandingDietary.trim();
  }, [
    isRelationalMode,
    legacyBaselineStandingDietary,
    legacyStandingDietary,
    partyDrafts,
  ]);

  const isWorkspaceDirty = effectiveRsvpOpen && (isPartyDirty || rsvpManager.dirtyCount > 0);

  useEffect(() => {
    setGuestSurfaceDirty(`rsvp-workspace-${surfaceId}`, isWorkspaceDirty);
    onDirtyChangeRef.current?.(isWorkspaceDirty);
  }, [isWorkspaceDirty, surfaceId]);

  useGuestBeforeUnloadGuard(isWorkspaceDirty);

  // Build draft payload whenever dirty state changes and persist via non-rendering timers
  const currentDraftPatch = useMemo<RsvpDraftPatchInput | null>(() => {
    if (!isWorkspaceDirty) return null;

    const dirtyEvents: NonNullable<RsvpDraftPatchInput['events']> = {};
    for (const ev of invitedEvents) {
      const st = rsvpManager.eventsMap[ev.id];
      if (!st || !st.isDirty) continue;
      dirtyEvents[ev.id] = {
        status: st.current.status,
        plusOneCount: st.current.plusOneCount,
        dietaryNotes: st.current.dietaryNotes,
        mealSelections: st.current.mealSelections,
        customAnswers: st.current.customAnswers,
        plusOneNames: st.current.plusOneNames,
        ...(Array.isArray(st.current.memberRsvps)
          ? {
            memberRsvps: st.current.memberRsvps.map((mr) => ({
              householdMemberId: mr.householdMemberId,
              status: mr.status,
              mealOptionId: mr.mealOptionId || null,
              dietaryNotes: mr.dietaryNotes || null,
            })),
          }
          : {}),
      };
    }

    const partyMembersPatch =
      isRelationalMode && isPartyDirty
        ? partyDrafts.map((m) => ({
          id: m.id,
          fullName: m.fullName,
          dietaryNotes: m.dietaryNotes,
        }))
        : undefined;

    if (!partyMembersPatch && Object.keys(dirtyEvents).length === 0) {
      return null;
    }

    return {
      ...(partyMembersPatch ? { partyMembers: partyMembersPatch } : {}),
      ...(Object.keys(dirtyEvents).length > 0 ? { events: dirtyEvents } : {}),
    };
  }, [
    invitedEvents,
    isPartyDirty,
    isRelationalMode,
    isWorkspaceDirty,
    partyDrafts,
    rsvpManager.eventsMap,
  ]);

  useEffect(() => {
    if (!hasHydratedDraftRef.current || hydratedCodeRef.current !== normalizedInviteKey) {
      if (sessionDraftTimerRef.current !== null) {
        clearTimeout(sessionDraftTimerRef.current);
        sessionDraftTimerRef.current = null;
      }
      return;
    }
    if (!currentDraftPatch) {
      if (sessionDraftTimerRef.current !== null) {
        clearTimeout(sessionDraftTimerRef.current);
        sessionDraftTimerRef.current = null;
      }
      safeWriteSessionJson(storageKey, null);
      return;
    }

    if (sessionDraftTimerRef.current !== null) {
      clearTimeout(sessionDraftTimerRef.current);
    }
    const patchSnapshot = currentDraftPatch;
    const expectedEpoch = draftSyncEpochRef.current;
    sessionDraftTimerRef.current = setTimeout(() => {
      sessionDraftTimerRef.current = null;
      if (
        !isMountedRef.current ||
        expectedEpoch !== draftSyncEpochRef.current ||
        hydratedCodeRef.current !== normalizedInviteKey
      ) {
        return;
      }
      safeWriteSessionJson<RsvpDraftData>(storageKey, {
        updatedAt: new Date().toISOString(),
        ...(patchSnapshot.partyMembers ? { partyMembers: patchSnapshot.partyMembers } : {}),
        ...(patchSnapshot.events ? { events: patchSnapshot.events } : {}),
      });
    }, 120);

    return () => {
      if (sessionDraftTimerRef.current !== null) {
        clearTimeout(sessionDraftTimerRef.current);
        sessionDraftTimerRef.current = null;
      }
    };
  }, [currentDraftPatch, normalizedInviteKey, storageKey]);

  useEffect(() => {
    if (!pendingServerDraftSyncLatchRef.current) return;
    pendingServerDraftSyncLatchRef.current = false;
    lastServerSyncedJsonRef.current = currentDraftPatch ? JSON.stringify(currentDraftPatch) : '';
  });

  useEffect(() => {
    if (
      !hasHydratedDraftRef.current ||
      hydratedCodeRef.current !== normalizedInviteKey ||
      !effectiveRsvpOpen ||
      !currentDraftPatch
    ) {
      if (serverDraftTimerRef.current !== null) {
        clearTimeout(serverDraftTimerRef.current);
        serverDraftTimerRef.current = null;
      }
      return;
    }

    if (serverDraftTimerRef.current !== null) {
      clearTimeout(serverDraftTimerRef.current);
    }
    const patchSnapshot = currentDraftPatch;
    const expectedEpoch = draftSyncEpochRef.current;
    serverDraftTimerRef.current = setTimeout(async () => {
      serverDraftTimerRef.current = null;
      if (
        !isMountedRef.current ||
        expectedEpoch !== draftSyncEpochRef.current ||
        hydratedCodeRef.current !== normalizedInviteKey
      ) {
        return;
      }
      const patchJson = JSON.stringify(patchSnapshot);
      if (patchJson === lastServerSyncedJsonRef.current) return;
      try {
        setDraftSyncStatus('Saving draft...');
        onDraftStatusChangeRef.current?.('Saving draft...');
        const res = await fetch(withBasePath('/api/rsvp/draft'), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: patchJson,
        });
        if (
          !isMountedRef.current ||
          expectedEpoch !== draftSyncEpochRef.current ||
          hydratedCodeRef.current !== normalizedInviteKey
        ) {
          return;
        }
        if (res && res.ok) {
          lastServerSyncedJsonRef.current = patchJson;
          setDraftSyncStatus('Draft auto-saved');
          onDraftStatusChangeRef.current?.('Draft auto-saved');
        } else {
          setDraftSyncStatus(null);
          onDraftStatusChangeRef.current?.(null);
        }
      } catch {
        if (
          isMountedRef.current &&
          expectedEpoch === draftSyncEpochRef.current &&
          hydratedCodeRef.current === normalizedInviteKey
        ) {
          setDraftSyncStatus(null);
          onDraftStatusChangeRef.current?.(null);
        }
      }
    }, 600);

    return () => {
      if (serverDraftTimerRef.current !== null) {
        clearTimeout(serverDraftTimerRef.current);
        serverDraftTimerRef.current = null;
      }
    };
  }, [currentDraftPatch, effectiveRsvpOpen, normalizedInviteKey]);

  const appliedInitialScheduleRef = useRef<GuestScheduleBootstrapSnapshot | null>(null);

  useEffect(() => {
    if (!initialSchedule) {
      return;
    }
    if (appliedInitialScheduleRef.current === initialSchedule && hasHydratedDraftRef.current) {
      return;
    }
    appliedInitialScheduleRef.current = initialSchedule;
    applySchedulePayload({
      rawEvents: Array.isArray(initialSchedule.events) ? initialSchedule.events : [],
      plusOneAllocations: initialSchedule.plusOneAllocations,
      savedPlusOneNames: initialSchedule.savedPlusOneNames,
      rsvpOpen: initialSchedule.rsvpOpen,
      hasDeadlineDate: true,
      rsvpDeadlineDate: initialSchedule.rsvpDeadlineDate,
      hasFormattedDeadline: true,
      rsvpFormattedDeadline: initialSchedule.rsvpFormattedDeadline,
      timezone: initialSchedule.timezone,
      rsvpClosedMessage: initialSchedule.rsvpClosedMessage,
      members: initialMembersRef.current,
      serverDraft: initialDraftRef.current ?? null,
    });
  }, [applySchedulePayload, initialSchedule]);

  useEffect(() => {
    if (initialSchedule) {
      return;
    }
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        void fetchSchedule();
      }
    });
    const unsubscribe = subscribeGuestSessionChanged(() => {
      if (isInternalRosterSaveRef.current) {
        return;
      }
      void fetchSchedule();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [fetchSchedule, initialSchedule]);

  // Focus first invalid control deterministically after validation error commit
  useEffect(() => {
    if (validationAttemptSeq === 0) return;
    if (workspaceRef.current) {
      focusFirstInvalidControl(workspaceRef.current);
    }
  }, [validationAttemptSeq]);

  const updatePartyDraft = useCallback(
    (memberId: string, field: PartyDraftEditableField, value: string) => {
      clearBatchFeedback();
      setPartyFieldErrors((prev) => {
        if (!prev[memberId]) return prev;
        const next = { ...prev };
        delete next[memberId];
        return next;
      });
      const nextDrafts = partyDraftsRef.current.map((m) =>
        m.id === memberId ? { ...m, [field]: value } : m
      );
      partyDraftsRef.current = nextDrafts;
      setPartyDrafts(nextDrafts);
      syncHouseholdMembers(toScheduleHouseholdMembers(nextDrafts));
    },
    [clearBatchFeedback, syncHouseholdMembers]
  );

  const toggleMemberExpanded = useCallback((memberId: string) => {
    setExpandedMemberIds((prev) => ({
      ...prev,
      [memberId]: !prev[memberId],
    }));
  }, []);

  const handleLegacyStandingDietaryChange = useCallback(
    (value: string) => {
      setLegacyStandingDietary(value);
      // Sync dietaryNotes across non-declined events without flipping pending attendance
      for (const ev of invitedEvents) {
        const st = rsvpManager.eventsMap[ev.id] ?? rsvpManager.getRsvpState(ev.id);
        if (st.current.status !== 'declined') {
          rsvpManager.updateRsvp(ev.id, { dietaryNotes: value });
        }
      }
    },
    [invitedEvents, rsvpManager]
  );

  const handleSaveRosterOnly = useCallback(async () => {
    if (!onSaveRoster || isSavingRosterOnly || !isRelationalMode) return;
    const nextErrors: Record<string, string> = {};
    for (const member of partyDrafts) {
      const trimmed = member.fullName.trim();
      if (member.role !== 'PLUS_ONE' && !trimmed) {
        nextErrors[member.id] = 'Please enter a full name for this household member.';
      } else if (trimmed && member.role === 'PLUS_ONE' && isPlaceholderPlusOneName(trimmed)) {
        nextErrors[member.id] =
          'Please enter a real full name instead of a placeholder like "Plus-One #1".';
      }
    }
    if (Object.keys(nextErrors).length > 0) {
      setPartyFieldErrors(nextErrors);
      setValidationAttemptSeq((s) => s + 1);
      return;
    }

    const rosterPayload: GuestPartyRosterMemberInput[] = partyDrafts
      .filter((m) => m.role !== 'PLUS_ONE' || m.fullName.trim().length > 0)
      .map((m) => ({
        id: m.id,
        fullName: m.fullName.trim(),
        email: m.role === 'CHILD' ? null : m.email.trim() || null,
        phone: m.role === 'CHILD' ? null : m.phone.trim() || null,
        dietaryNotes: m.dietaryNotes.trim() || null,
      }));

    setIsSavingRosterOnly(true);
    isInternalRosterSaveRef.current = true;
    let savedOk = false;
    try {
      savedOk = await onSaveRoster(rosterPayload);
    } finally {
      isInternalRosterSaveRef.current = false;
      if (isMountedRef.current) {
        setIsSavingRosterOnly(false);
        if (savedOk) {
          lastServerSyncedJsonRef.current = '';
          if (rsvpManager.dirtyCount === 0) {
            cancelPendingDraftTimers();
            safeWriteSessionJson(storageKey, null);
            setDraftSyncStatus(null);
            onDraftStatusChangeRef.current?.(null);
          }
          const updatedDrafts = partyDraftsRef.current.map((m) => ({
            ...m,
            baselineFullName: m.fullName.trim(),
            baselineEmail: m.email.trim(),
            baselinePhone: m.phone.trim(),
            baselineDietaryNotes: m.dietaryNotes,
          }));
          partyDraftsRef.current = updatedDrafts;
          setPartyDrafts(updatedDrafts);
          setExpandedMemberIds({});
          requestFocusHandoff(
            () =>
              workspaceRef.current?.querySelector<HTMLElement>(
                '[data-testid="household-party-rail"] input:not([disabled])'
              ) ?? null
          );
        }
      }
    }
  }, [
    cancelPendingDraftTimers,
    isRelationalMode,
    isSavingRosterOnly,
    onSaveRoster,
    partyDrafts,
    requestFocusHandoff,
    rsvpManager.dirtyCount,
    storageKey,
  ]);

  const handleSaveRosterClick = useCallback(() => {
    void handleSaveRosterOnly();
  }, [handleSaveRosterOnly]);

  const handleSubmitAll = useCallback(async () => {
    if (!effectiveRsvpOpen || rsvpManager.isAnySubmitting) return;

    const nextPartyErrors: Record<string, string> = {};
    const externalIssues: string[] = [];

    if (isRelationalMode) {
      for (const member of partyDrafts) {
        const trimmedName = member.fullName.trim();
        const isAttendingAny = invitedEvents.some((ev) => {
          const st = rsvpManager.eventsMap[ev.id] ?? rsvpManager.getRsvpState(ev.id);
          const mr = st.current.memberRsvps?.find((r) => r.householdMemberId === member.id);
          return mr?.status === 'attending';
        });

        if (member.role === 'PLUS_ONE') {
          if (trimmedName && isPlaceholderPlusOneName(trimmedName)) {
            nextPartyErrors[member.id] =
              'Please enter a real full name instead of a placeholder like "Plus-One #1".';
            externalIssues.push("Plus-One companion's full name in Household Party");
          } else if (isAttendingAny && !trimmedName) {
            nextPartyErrors[member.id] =
              'Please enter the full name for your attending plus-one guest.';
          }
        } else if (!trimmedName) {
          nextPartyErrors[member.id] = 'Please enter a full name for this household member.';
          externalIssues.push('household member full name in Household Party');
        }
      }
    }

    setPartyFieldErrors(nextPartyErrors);

    const partyMembersForSubmit: SubEventRsvpPartyMemberUpdate[] | undefined = isRelationalMode
      ? partyDrafts
        .filter((m) => {
          if (m.role === 'PLUS_ONE' && !m.fullName.trim()) {
            return Boolean(m.dietaryNotes.trim() !== m.baselineDietaryNotes.trim());
          }
          return isPartyMemberDraftDirty(m) || (m.role === 'PLUS_ONE' && Boolean(m.fullName.trim()));
        })
        .filter((m) => Boolean(m.fullName.trim()) && !isPlaceholderPlusOneName(m.fullName))
        .map((m) => ({
          id: m.id,
          fullName: m.fullName.trim(),
          dietaryNotes: m.dietaryNotes.trim() || null,
        }))
      : undefined;

    const ok = await rsvpManager.submitAll({
      partyMembers: partyMembersForSubmit,
      externalIssues,
    });

    if (!ok) {
      setValidationAttemptSeq((s) => s + 1);
      return;
    }

    cancelPendingDraftTimers();
    safeWriteSessionJson(storageKey, null);
    lastServerSyncedJsonRef.current = '';
    setDraftSyncStatus(null);
    onDraftStatusChangeRef.current?.(null);

    if (isRelationalMode) {
      const resetDrafts = partyDraftsRef.current.map((m) => ({
        ...m,
        baselineFullName: m.fullName.trim(),
        baselineEmail: m.email.trim(),
        baselinePhone: m.phone.trim(),
        baselineDietaryNotes: m.dietaryNotes,
      }));
      partyDraftsRef.current = resetDrafts;
      setPartyDrafts(resetDrafts);
    } else {
      setLegacyBaselineStandingDietary(legacyStandingDietary);
    }
    onSubmitted?.();
  }, [
    cancelPendingDraftTimers,
    effectiveRsvpOpen,
    invitedEvents,
    isRelationalMode,
    legacyStandingDietary,
    onSubmitted,
    partyDrafts,
    rsvpManager,
    storageKey,
  ]);

  const plusOneRailMeta = useMemo(() => {
    const attendingById: Record<string, boolean> = {};
    const errorById: Record<string, string | undefined> = {};
    for (const member of partyDrafts) {
      if (member.role !== 'PLUS_ONE') continue;
      let isAttendingAny = false;
      let firstError: string | undefined;
      for (const ev of invitedEvents) {
        const st = rsvpManager.eventsMap[ev.id];
        if (!st) continue;
        if (!isAttendingAny) {
          const mr = st.current.memberRsvps?.find((r) => r.householdMemberId === member.id);
          if (mr?.status === 'attending') {
            isAttendingAny = true;
          }
        }
        if (!firstError) {
          const err = st.fieldErrors[`memberCompanionName.${member.id}`];
          if (err) {
            firstError = err;
          }
        }
      }
      attendingById[member.id] = isAttendingAny;
      errorById[member.id] = firstError;
    }
    return { attendingById, errorById };
  }, [invitedEvents, partyDrafts, rsvpManager.eventsMap]);

  const isControlDisabled = rsvpManager.isAnySubmitting || isSavingRosterOnly;
  const hasWorkspaceAlert = Boolean(rsvpManager.batchError);

  if (isLoadingSchedule) {
    return (
      <div
        className="py-12 flex flex-col items-center justify-center gap-3"
        role="status"
        aria-live="polite"
        data-testid="rsvp-workspace-loading"
      >
        <Icon
          name="Loader2"
          className="animate-spin h-7 w-7 text-[var(--color-primary-text)] dark:text-red-300"
        />
        <p className="text-sm font-medium text-gray-600 dark:text-zinc-300">
          Loading your invited events and RSVP workspace...
        </p>
      </div>
    );
  }

  if (scheduleLoadError) {
    return (
      <div
        role="alert"
        data-testid="rsvp-workspace-load-error"
        className="rounded-2xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-5 text-sm text-rose-900 dark:text-rose-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4"
      >
        <div className="flex items-start gap-2.5">
          <Icon
            name="AlertTriangle"
            className="h-5 w-5 text-rose-700 dark:text-rose-300 shrink-0 mt-0.5"
          />
          <p className="font-medium">{scheduleLoadError}</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void fetchSchedule()}>
          Retry
        </Button>
      </div>
    );
  }

  if (events.length === 0) {
    return (
      <EmptyState message="Wedding schedule events will appear here as soon as they are published." />
    );
  }

  return (
    <div
      ref={workspaceRef}
      data-testid="household-rsvp-workspace"
      className="space-y-6"
    >
      <LiveStatusRegion>{rsvpManager.liveMessage ?? ''}</LiveStatusRegion>

      {rsvpManager.batchError && (
        <div
          role="alert"
          data-testid="rsvp-workspace-error-banner"
          className="rounded-2xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/35 p-4 sm:p-5 text-sm text-rose-900 dark:text-rose-100 flex items-start gap-3 shadow-sm"
        >
          <Icon
            name="AlertTriangle"
            className="h-5 w-5 text-rose-700 dark:text-rose-300 shrink-0 mt-0.5"
          />
          <div className="space-y-1">
            <p className="font-bold">Please review the highlighted RSVP fields</p>
            <p className="leading-relaxed">{rsvpManager.batchError}</p>
          </div>
        </div>
      )}

      {rsvpManager.batchSuccessMessage && !rsvpManager.batchError && (
        <div
          role="status"
          data-testid="rsvp-workspace-success-banner"
          className="rounded-2xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/35 p-4 text-sm font-medium text-emerald-900 dark:text-emerald-100 flex items-center gap-2.5"
        >
          <Icon
            name="Check"
            className="h-5 w-5 text-emerald-700 dark:text-emerald-300 shrink-0"
          />
          <span>{rsvpManager.batchSuccessMessage}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
        {/* Left Column: 1. Household Party & Standing Allergies */}
        <WorkspacePartyRail
          surfaceId={surfaceId}
          mode={mode}
          householdName={householdName}
          isRelationalMode={isRelationalMode}
          partyDrafts={partyDrafts}
          expandedMemberIds={expandedMemberIds}
          partyFieldErrors={partyFieldErrors}
          plusOneAttendingById={plusOneRailMeta.attendingById}
          plusOneEventErrorById={plusOneRailMeta.errorById}
          effectiveRsvpOpen={effectiveRsvpOpen}
          isControlDisabled={isControlDisabled}
          hasWorkspaceAlert={hasWorkspaceAlert}
          canSaveRoster={Boolean(onSaveRoster)}
          isPartyDirty={isPartyDirty}
          isSavingRosterOnly={isSavingRosterOnly}
          resolvedGuestName={resolvedGuestName}
          legacyStandingDietary={legacyStandingDietary}
          onUpdatePartyDraft={updatePartyDraft}
          onToggleExpanded={toggleMemberExpanded}
          onSaveRosterOnly={handleSaveRosterClick}
          onLegacyStandingDietaryChange={handleLegacyStandingDietaryChange}
        />

        {/* Right Column: 2. All Invited Events (Always-mounted unfiltered checklist) */}
        <section
          aria-labelledby={`rsvp-workspace-events-heading-${surfaceId}`}
          data-testid="household-events-checklist"
          className="lg:col-span-8 space-y-5"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-gray-200 dark:border-zinc-700">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2
                  id={`rsvp-workspace-events-heading-${surfaceId}`}
                  className="text-lg sm:text-xl font-bold text-[var(--color-primary-text)] dark:text-red-300"
                >
                  2. All Invited Events
                </h2>
                <span className="inline-flex items-center rounded-full bg-gray-100 dark:bg-zinc-700 px-3 py-0.5 text-xs font-semibold text-gray-800 dark:text-zinc-200 border border-gray-200 dark:border-zinc-600">
                  {`${invitedEvents.length} ${invitedEvents.length === 1 ? 'Event' : 'Events'}`}
                </span>
                {draftSyncStatus && effectiveRsvpOpen && (
                  <span
                    data-testid="rsvp-draft-sync-badge"
                    className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 px-2.5 py-0.5 text-xs font-medium text-emerald-800 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800"
                  >
                    <Icon name="Check" className="h-3.5 w-3.5 shrink-0" />
                    <span>{draftSyncStatus}</span>
                  </span>
                )}
              </div>
              <p className="text-xs sm:text-sm text-gray-600 dark:text-zinc-300">
                {effectiveRsvpOpen
                  ? 'Every event you are invited to is listed below in one place—no hidden tabs.'
                  : 'Online RSVPs are closed. Your saved responses are shown below in read-only mode.'}
              </p>
            </div>

            {effectiveRsvpOpen && invitedEvents.length > 0 && (
              <Button
                type="button"
                variant="primary"
                busy={isControlDisabled}
                onClick={() => void handleSubmitAll()}
                data-testid="rsvp-workspace-submit-all"
                className="self-start sm:self-center shrink-0"
              >
                {rsvpManager.isAnySubmitting ? 'Submitting RSVPs...' : 'Submit All RSVPs'}
              </Button>
            )}
          </div>

          <div className="space-y-5">
            {events.map((event) => (
              <WorkspaceEventCard
                key={event.id}
                surfaceId={surfaceId}
                event={event}
                itemState={
                  event.isReadOnly
                    ? undefined
                    : (rsvpManager.eventsMap[event.id] ?? rsvpManager.getRsvpState(event.id))
                }
                partyDrafts={partyDrafts}
                isRelationalMode={isRelationalMode}
                effectiveRsvpOpen={effectiveRsvpOpen}
                effectiveTimezone={effectiveTimezone}
                resolvedGuestName={resolvedGuestName}
                resolvedMaxPlusOnes={resolvedMaxPlusOnes}
                isControlDisabled={isControlDisabled}
                hasWorkspaceAlert={hasWorkspaceAlert}
                onUpdateRsvp={rsvpManager.updateRsvp}
                onUpdateMemberRsvp={rsvpManager.updateMemberRsvp}
              />
            ))}
          </div>

          {effectiveRsvpOpen && invitedEvents.length > 1 && (
            <div className="pt-3 border-t border-gray-200 dark:border-zinc-700 flex justify-end">
              <Button
                type="button"
                variant="primary"
                busy={isControlDisabled}
                onClick={() => void handleSubmitAll()}
                data-testid="rsvp-workspace-submit-all-bottom"
              >
                {rsvpManager.isAnySubmitting ? 'Submitting RSVPs...' : 'Submit All RSVPs'}
              </Button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

export const HouseholdRsvpWorkspace = memo(HouseholdRsvpWorkspaceComponent);
