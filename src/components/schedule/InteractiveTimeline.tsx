'use client';

import { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import Link from 'next/link';
import type { ContentNodeDTO } from '@/features/content';
import AddToCalendar from '@/components/AddToCalendar';
import ExportScheduleDropdown from '@/components/schedule/ExportScheduleDropdown';
import EmptyState from '@/components/EmptyState';
import { useTheme } from '@/components/ThemeProvider';
import {
  formatScheduleEventToCalendarEvent,
  isValidScheduleEventWindow,
} from '@/utils/calendar';
import { formatFriendlyTimezone } from '@/utils/dateTime';
import { getZonedDateTimeParts, resolveIanaTimeZone } from '@/utils/zonedDateTime';
import { subscribeGuestSessionChanged } from '@/utils/guestSessionEvents';
import {
  normalizeMealOptions,
  normalizeCustomQuestions,
} from '@/utils/rsvpPromptsRuntime';
import type {
  MealOptionDTO,
  CustomRsvpQuestionDTO,
  ScheduleEventWithRsvp,
} from '@/features/sub-events';
import { AccessibleExternalLink } from '@/components/ui/AccessibleExternalLink';
import { Icon } from '@/components/ui/Icon';
import { useGuestHelp } from '@/components/guest/GuestHelpModal';
import { joinEventLocations, resolveDirectionsUrl } from '@/utils/maps';
import {
  DEFAULT_RSVP_CLOSED_MESSAGE,
  sanitizeRsvpClosedMessage,
} from '@/utils/rsvpDeadline';
import { useOptionalDemo } from '@/components/demo/DemoContext';
import { withBasePath } from '@/lib/basePath';
import type {
  GuestBootstrapHouseholdMember,
  HomepageScheduleSessionSnapshot,
  InitialScheduleMeta,
} from '@/types/guestBootstrap';

interface CategoryColorStyle {
  bg?: string;
  text?: string;
  border?: string;
  accent?: string;
  color?: string;
}

interface ScheduleEventItem {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  categoryTags: string[];
  categoryColors?: Record<string, CategoryColorStyle>;
  locationName?: string;
  location?: string;
  attireRules?: string;
  description?: string;
  isPrivate?: boolean;
  isReadOnly?: boolean;
  mealOptions?: MealOptionDTO[];
  customQuestions?: CustomRsvpQuestionDTO[];
  userRsvp?: ScheduleEventWithRsvp['userRsvp'];
  createdAt?: Date;
}

export interface ScheduleRsvpStatusInfo {
  rsvpOpen: boolean;
  rsvpDeadlineDate: string | null;
  rsvpFormattedDeadline: string | null;
  timezone: string;
  rsvpClosedMessage: string;
}

interface InteractiveTimelineProps {
  events: ContentNodeDTO[];
  timezone?: string;
  title?: string;
  className?: string;
  isPreview?: boolean;
  emptyStateMessage?: string;
  hideStatusBanner?: boolean;
  readOnlyRsvps?: boolean;
  showAddToCalendar?: boolean;
  headerAction?: React.ReactNode;
  initialScheduleMeta?: InitialScheduleMeta;
  onRsvpStatusChange?: (_status: ScheduleRsvpStatusInfo) => void;
  onScheduleLoaded?: (_snapshot: HomepageScheduleSessionSnapshot) => void;
  onRequestInvitationCode?: () => void;
}

function deriveSavedRsvpStatus(
  userRsvp: ScheduleEventItem['userRsvp'],
  householdMembers: GuestBootstrapHouseholdMember[] | null
): 'attending' | 'declined' | 'pending' {
  const activeMembers = Array.isArray(householdMembers) ? householdMembers : [];
  if (activeMembers.length > 0) {
    const rawMemberRsvps = Array.isArray(userRsvp?.memberRsvps) ? userRsvp.memberRsvps : null;
    if (rawMemberRsvps && rawMemberRsvps.length > 0) {
      const byMemberId = new Map<string, string>();
      for (const raw of rawMemberRsvps) {
        if (!raw || typeof raw !== 'object') continue;
        const rawObj = raw as unknown as Record<string, unknown>;
        const resolvedId =
          raw.householdMemberId ||
          (typeof rawObj.memberId === 'string' ? rawObj.memberId : '');
        if (resolvedId) {
          byMemberId.set(resolvedId, typeof raw.status === 'string' ? raw.status : 'pending');
        }
      }
      const fallbackStatus: 'declined' | 'pending' =
        userRsvp?.status === 'declined' ? 'declined' : 'pending';
      const statuses = activeMembers.map((member) => {
        const existingStatus = byMemberId.get(member.id);
        if (existingStatus === undefined) {
          return fallbackStatus;
        }
        return existingStatus === 'attending' || existingStatus === 'declined'
          ? existingStatus
          : 'pending';
      });
      if (statuses.some((st) => st === 'attending')) {
        return 'attending';
      }
      if (statuses.every((st) => st === 'declined')) {
        return 'declined';
      }
      return 'pending';
    }
    if (userRsvp?.status === 'declined') {
      return 'declined';
    }
    if (userRsvp?.status === 'attending') {
      return 'attending';
    }
    return 'pending';
  }

  return userRsvp?.status === 'attending' || userRsvp?.status === 'declined'
    ? userRsvp.status
    : 'pending';
}

/**
 * Slugifies a category name for consistent HTML element IDs.
 */
function slugifyCategory(cat: string): string {
  return cat
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

interface TimelineDayGroup {
  key: string;
  anchorId: string;
  heading: string;
  shortLabel: string;
  isUnscheduled: boolean;
  events: ScheduleEventItem[];
}

/**
 * Extracts a DST-accurate short timezone abbreviation (e.g. "CDT", "CST", "UTC")
 * for a given instant in a validated IANA timezone.
 */
function getShortTimezoneAbbreviation(date: Date, timeZone: string): string {
  const upper = timeZone.toUpperCase();
  if (upper === 'UTC' || upper === 'ETC/UTC') return 'UTC';
  if (upper === 'GMT' || upper === 'ETC/GMT') return 'GMT';
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'short',
    }).formatToParts(date);
    return parts.find((part) => part.type === 'timeZoneName')?.value?.trim() || '';
  } catch {
    return '';
  }
}

/**
 * Formats an ISO start and end timestamp pair into a user-friendly time slot display string
 * with a single DST-accurate short timezone abbreviation appended at the end.
 */
function formatTimeSlot(isoStart: string, isoEnd?: string, timeZone?: string): string {
  if (!isoStart) return '';
  try {
    const startDate = new Date(isoStart);
    if (isNaN(startDate.getTime())) return '';

    const safeTimeZone = resolveIanaTimeZone(timeZone, 'UTC');
    const timeFormatter = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
      timeZone: safeTimeZone,
    });

    const startStr = timeFormatter.format(startDate);
    const tzAbbr = getShortTimezoneAbbreviation(startDate, safeTimeZone);

    if (isoEnd) {
      const endDate = new Date(isoEnd);
      if (!isNaN(endDate.getTime())) {
        const endStr = timeFormatter.format(endDate);
        return tzAbbr ? `${startStr} – ${endStr} ${tzAbbr}` : `${startStr} – ${endStr}`;
      }
    }
    return tzAbbr ? `${startStr} ${tzAbbr}` : startStr;
  } catch {
    return isoStart;
  }
}

/**
 * Formats an ISO start date into a readable date header string (e.g. "Saturday, June 20, 2026").
 */
function formatDateHeader(isoStart: string, timeZone?: string): string {
  if (!isoStart) return '';
  try {
    const date = new Date(isoStart);
    if (isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone: resolveIanaTimeZone(timeZone, 'UTC'),
    }).format(date);
  } catch {
    return '';
  }
}

/**
 * Formats an ISO start date into a compact day label for jump pills (e.g. "Sat, Jun 20").
 */
function formatShortDayLabel(isoStart: string, timeZone?: string): string {
  if (!isoStart) return '';
  try {
    const date = new Date(isoStart);
    if (isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      timeZone: resolveIanaTimeZone(timeZone, 'UTC'),
    }).format(date);
  } catch {
    return '';
  }
}

/**
 * Normalizes content nodes into structured ScheduleEventItems.
 */
function normalizeEvents(nodes: ContentNodeDTO[]): ScheduleEventItem[] {
  return nodes
    .filter((node) => {
      const data = node.data as any;
      return (
        node.type === 'Schedule' ||
        (node.type === 'Logistics' && data?.startTime) ||
        data?.startTime
      );
    })
    .map((node) => {
      const data = node.data as any;
      const rawCategoryTags = Array.isArray(data?.categoryTags)
        ? data.categoryTags
        : data?.category
          ? [data.category]
          : ['General'];

      const categoryTags: string[] = [];
      const eventCategoryColors: Record<string, CategoryColorStyle> = {
        ...(data?.categoryColors || {}),
      };

      for (const item of rawCategoryTags) {
        if (typeof item === 'string') {
          if (item.trim()) categoryTags.push(item.trim());
        } else if (item && typeof item === 'object' && item.name) {
          const tagName = item.name.trim();
          if (tagName) {
            categoryTags.push(tagName);
            const { name: _name, ...colorAttrs } = item;
            eventCategoryColors[tagName] = {
              ...eventCategoryColors[tagName],
              ...colorAttrs,
            };
          }
        }
      }

      return {
        id: node.id,
        title: data?.title || data?.ceremonyTitle || data?.receptionTitle || 'Wedding Event',
        startTime: data?.startTime || '',
        endTime: data?.endTime || '',
        categoryTags: categoryTags.length > 0 ? categoryTags : ['General'],
        categoryColors: Object.keys(eventCategoryColors).length > 0 ? eventCategoryColors : undefined,
        locationName: data?.locationName || '',
        location: data?.location || '',
        attireRules: data?.attireRules || data?.attire || data?.receptionAttire || '',
        description: data?.description || data?.receptionDetails || '',
        isPrivate: Boolean(data?.isPrivate),
        isReadOnly: Boolean(data?.isReadOnly),
        mealOptions: normalizeMealOptions(data?.mealOptions),
        customQuestions: normalizeCustomQuestions(data?.customQuestions),
        userRsvp: data?.userRsvp !== undefined ? data.userRsvp : undefined,
        createdAt: node.createdAt,
      };
    })
    .sort((a, b) => {
      const parsedA = a.startTime ? new Date(a.startTime).getTime() : Infinity;
      const parsedB = b.startTime ? new Date(b.startTime).getTime() : Infinity;
      const timeA = Number.isNaN(parsedA) ? Infinity : parsedA;
      const timeB = Number.isNaN(parsedB) ? Infinity : parsedB;
      return timeA - timeB;
    });
}

export default function InteractiveTimeline({
  events: initialNodes,
  timezone,
  title = 'Schedule of Events',
  className = '',
  isPreview = false,
  emptyStateMessage,
  hideStatusBanner = false,
  readOnlyRsvps = false,
  showAddToCalendar: showAddToCalendarProp,
  headerAction,
  initialScheduleMeta,
  onRsvpStatusChange,
  onScheduleLoaded,
  onRequestInvitationCode,
}: InteractiveTimelineProps) {
  const theme = useTheme();
  const demo = useOptionalDemo();
  const isDemoMode = Boolean(demo?.isDemoMode);
  const [subEventsFromApi, setSubEventsFromApi] = useState<ScheduleEventItem[] | null>(null);
  const [isGuest, setIsGuest] = useState<boolean>(() => Boolean(initialScheduleMeta?.isGuest));
  const [isAuthenticatedGuest, setIsAuthenticatedGuest] = useState<boolean>(() =>
    Boolean(initialScheduleMeta?.isGuest)
  );
  const [apiHouseholdMembers, setApiHouseholdMembers] = useState<
    GuestBootstrapHouseholdMember[] | null
  >(null);
  const [apiRsvpOpen, setApiRsvpOpen] = useState<boolean | undefined>(
    () => initialScheduleMeta?.rsvpOpen
  );
  const [apiDeadlineDate, setApiDeadlineDate] = useState<string | null | undefined>(
    () => initialScheduleMeta?.rsvpDeadlineDate
  );
  const [apiFormattedDeadline, setApiFormattedDeadline] = useState<string | null | undefined>(
    () => initialScheduleMeta?.rsvpFormattedDeadline
  );
  const [apiTimezone, setApiTimezone] = useState<string | undefined>(
    () => initialScheduleMeta?.timezone
  );
  const [apiClosedMessage, setApiClosedMessage] = useState<string | undefined>(
    () => initialScheduleMeta?.rsvpClosedMessage
  );
  const [apiShowAddToCalendar, setApiShowAddToCalendar] = useState<boolean | undefined>(
    () => initialScheduleMeta?.showAddToCalendar
  );
  const [hasResolvedRsvpStatus, setHasResolvedRsvpStatus] = useState<boolean>(() =>
    Boolean(initialScheduleMeta)
  );
  const [isLoadingSchedule, setIsLoadingSchedule] = useState<boolean>(
    () => initialNodes.length === 0 && Boolean(emptyStateMessage)
  );
  const [scheduleLoadError, setScheduleLoadError] = useState<string | null>(null);

  const initialScheduleMetaKey = initialScheduleMeta ? JSON.stringify(initialScheduleMeta) : null;
  const [prevInitialScheduleMetaKey, setPrevInitialScheduleMetaKey] = useState<string | null>(
    initialScheduleMetaKey
  );
  if (prevInitialScheduleMetaKey !== initialScheduleMetaKey) {
    setPrevInitialScheduleMetaKey(initialScheduleMetaKey);
    if (initialScheduleMeta) {
      setIsGuest(Boolean(initialScheduleMeta.isGuest));
      setIsAuthenticatedGuest(Boolean(initialScheduleMeta.isGuest));
      setApiRsvpOpen(initialScheduleMeta.rsvpOpen);
      setApiDeadlineDate(initialScheduleMeta.rsvpDeadlineDate);
      setApiFormattedDeadline(initialScheduleMeta.rsvpFormattedDeadline);
      setApiTimezone(initialScheduleMeta.timezone);
      setApiClosedMessage(initialScheduleMeta.rsvpClosedMessage);
      setApiShowAddToCalendar(initialScheduleMeta.showAddToCalendar);
      setHasResolvedRsvpStatus(true);
    }
  }

  const guestHelp = useGuestHelp();
  const syncLiveHelpRef = useRef(guestHelp.syncLiveConfig);
  useEffect(() => {
    syncLiveHelpRef.current = guestHelp.syncLiveConfig;
  }, [guestHelp.syncLiveConfig]);

  const onRsvpStatusChangeRef = useRef(onRsvpStatusChange);
  useEffect(() => {
    onRsvpStatusChangeRef.current = onRsvpStatusChange;
  }, [onRsvpStatusChange]);

  const onScheduleLoadedRef = useRef(onScheduleLoaded);
  useEffect(() => {
    onScheduleLoadedRef.current = onScheduleLoaded;
  }, [onScheduleLoaded]);

  const scheduleSnapshotDefaultsRef = useRef({
    initialNodes,
    showAddToCalendarProp,
    timezone,
    themeTimezone: theme.timezone,
  });
  useEffect(() => {
    scheduleSnapshotDefaultsRef.current = {
      initialNodes,
      showAddToCalendarProp,
      timezone,
      themeTimezone: theme.timezone,
    };
  }, [initialNodes, showAddToCalendarProp, timezone, theme.timezone]);

  const effectiveRsvpOpen = apiRsvpOpen !== undefined ? apiRsvpOpen : true;
  const effectiveFormattedDeadline =
    apiFormattedDeadline !== undefined ? apiFormattedDeadline : null;
  const effectiveTimezone = apiTimezone || timezone || theme.timezone || 'UTC';
  const safeTimezone = resolveIanaTimeZone(effectiveTimezone, 'UTC');
  const friendlyTimezone = useMemo(
    () => formatFriendlyTimezone(safeTimezone),
    [safeTimezone]
  );
  const effectiveClosedMessage =
    sanitizeRsvpClosedMessage(apiClosedMessage) || DEFAULT_RSVP_CLOSED_MESSAGE;
  const effectiveShowAddToCalendar =
    isPreview && showAddToCalendarProp !== undefined
      ? showAddToCalendarProp
      : showAddToCalendarProp !== false &&
        theme.showAddToCalendar !== false &&
        apiShowAddToCalendar !== false;

  useEffect(() => {
    if (!hasResolvedRsvpStatus) return;
    onRsvpStatusChangeRef.current?.({
      rsvpOpen: effectiveRsvpOpen,
      rsvpDeadlineDate: apiDeadlineDate ?? null,
      rsvpFormattedDeadline: effectiveFormattedDeadline,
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
    hasResolvedRsvpStatus,
    effectiveRsvpOpen,
    apiDeadlineDate,
    effectiveFormattedDeadline,
    effectiveTimezone,
    effectiveClosedMessage,
  ]);

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const fetchAndApplySchedule = useCallback(async () => {
    try {
      const res = await fetch(withBasePath('/api/schedule'));
      if (!isMountedRef.current) return;
      if (!res) {
        setIsLoadingSchedule(false);
        return;
      }
      if (res.ok) {
        const json = await res.json();
        if (!isMountedRef.current) return;
        const data = json.data || json;

        const hasExplicitInviteField = 'invitationCode' in json;
        const resolvedInvitationCode =
          typeof json.invitationCode === 'string' && json.invitationCode.trim()
            ? json.invitationCode.trim()
            : null;
        const isAuthenticatedHousehold = hasExplicitInviteField
          ? Boolean(json.isGuest && resolvedInvitationCode)
          : typeof json.isGuest === 'boolean'
            ? json.isGuest
            : Boolean(json.guestName);

        setIsAuthenticatedGuest(isAuthenticatedHousehold);

        if (json.isGuest) {
          setIsGuest(true);
        } else if ('isGuest' in json) {
          setIsGuest(false);
          setApiHouseholdMembers(null);
        }

        const resolvedHouseholdMembers: GuestBootstrapHouseholdMember[] | null = Array.isArray(
          json.householdMembers
        )
          ? (json.householdMembers as unknown[])
            .filter(
              (m: unknown): m is Record<string, unknown> & { id: string; fullName: string } =>
                Boolean(
                  m &&
                    typeof m === 'object' &&
                    typeof (m as Record<string, unknown>).id === 'string' &&
                    typeof (m as Record<string, unknown>).fullName === 'string'
                )
            )
            .map((m, idx) => ({
              id: m.id,
              fullName: m.fullName,
              firstName: typeof m.firstName === 'string' ? m.firstName : '',
              lastName: typeof m.lastName === 'string' ? m.lastName : '',
              role:
                m.role === 'PRIMARY' ||
                m.role === 'PARTNER' ||
                m.role === 'CHILD' ||
                m.role === 'PLUS_ONE'
                  ? m.role
                  : 'PLUS_ONE',
              email: typeof m.email === 'string' ? m.email : null,
              phone: typeof m.phone === 'string' ? m.phone : null,
              dietaryNotes: typeof m.dietaryNotes === 'string' ? m.dietaryNotes : null,
              tags: Array.isArray(m.tags)
                ? m.tags.filter((t: unknown): t is string => typeof t === 'string')
                : [],
              displayOrder: typeof m.displayOrder === 'number' ? m.displayOrder : idx,
              seatNumber: typeof m.seatNumber === 'number' ? m.seatNumber : null,
            }))
          : null;
        if (resolvedHouseholdMembers !== null) {
          setApiHouseholdMembers(resolvedHouseholdMembers);
        } else if (json.householdMembers === null) {
          setApiHouseholdMembers(null);
        }

        const rawSavedNames = Array.isArray(json.savedPlusOneNames)
          ? json.savedPlusOneNames
          : Array.isArray(json.plusOneNames)
            ? json.plusOneNames
            : null;
        const resolvedSavedNames = Array.isArray(rawSavedNames)
          ? rawSavedNames.filter(
            (n: unknown): n is string => typeof n === 'string' && n.trim().length > 0
          )
          : null;

        if (typeof json.rsvpOpen === 'boolean') {
          setApiRsvpOpen(json.rsvpOpen);
          setHasResolvedRsvpStatus(true);
        }
        if ('rsvpDeadlineDate' in json) {
          setApiDeadlineDate(json.rsvpDeadlineDate ?? null);
        }
        if ('rsvpFormattedDeadline' in json) {
          setApiFormattedDeadline(json.rsvpFormattedDeadline ?? null);
          setHasResolvedRsvpStatus(true);
        }
        if (typeof json.timezone === 'string' && json.timezone.trim()) {
          setApiTimezone(json.timezone.trim());
        }
        if (typeof json.rsvpClosedMessage === 'string') {
          setApiClosedMessage(json.rsvpClosedMessage);
        }
        if (typeof json.showAddToCalendar === 'boolean') {
          setApiShowAddToCalendar(json.showAddToCalendar);
        }
        if (Array.isArray(data) && (data.length > 0 || initialNodes.length === 0)) {
          const mapped: ScheduleEventItem[] = data.map((item: any) => ({
            id: item.id,
            title: item.title,
            startTime: item.startTime || '',
            endTime: item.endTime || '',
            categoryTags: item.category ? [item.category] : ['Events'],
            locationName: item.locationName || '',
            location: item.location || '',
            attireRules: item.attireRules || '',
            description: item.description || '',
            isPrivate: Boolean(item.isPrivate),
            isReadOnly: Boolean(item.isReadOnly),
            mealOptions: normalizeMealOptions(item.mealOptions),
            customQuestions: normalizeCustomQuestions(item.customQuestions),
            userRsvp: item.userRsvp !== undefined ? item.userRsvp : null,
          }));
          setSubEventsFromApi(mapped);
        }

        if (onScheduleLoadedRef.current) {
          const snapshotDefaults = scheduleSnapshotDefaultsRef.current;
          const snapshotEvents =
            Array.isArray(data) && (data.length > 0 || snapshotDefaults.initialNodes.length === 0)
              ? data
              : normalizeEvents(snapshotDefaults.initialNodes).map((ev) => ({
                id: ev.id,
                title: ev.title,
                startTime: ev.startTime,
                endTime: ev.endTime || '',
                category: ev.categoryTags[0] || 'Events',
                locationName: ev.locationName || '',
                location: ev.location || '',
                attireRules: ev.attireRules || null,
                description: ev.description || '',
                isPrivate: Boolean(ev.isPrivate),
                isReadOnly: Boolean(ev.isReadOnly),
                mealOptions: ev.mealOptions ?? [],
                customQuestions: ev.customQuestions ?? [],
                userRsvp: ev.userRsvp ?? null,
              }));

          onScheduleLoadedRef.current({
            isGuest: isAuthenticatedHousehold,
            invitationCode: isAuthenticatedHousehold ? resolvedInvitationCode : null,
            guestName: isAuthenticatedHousehold ? (json.guestName || null) : null,
            householdName: isAuthenticatedHousehold ? (json.householdName ?? null) : null,
            members: isAuthenticatedHousehold ? (resolvedHouseholdMembers ?? []) : [],
            rsvpDraft: isAuthenticatedHousehold ? (json.rsvpDraft ?? null) : null,
            schedule: {
              events: snapshotEvents,
              plusOneAllocations:
                typeof json.plusOneAllocations === 'number'
                  ? Math.max(0, json.plusOneAllocations)
                  : null,
              savedPlusOneNames: resolvedSavedNames ?? [],
              rsvpOpen: typeof json.rsvpOpen === 'boolean' ? json.rsvpOpen : true,
              rsvpDeadlineDate:
                'rsvpDeadlineDate' in json ? (json.rsvpDeadlineDate ?? null) : null,
              rsvpFormattedDeadline:
                'rsvpFormattedDeadline' in json ? (json.rsvpFormattedDeadline ?? null) : null,
              timezone:
                (typeof json.timezone === 'string' && json.timezone.trim()) ||
                snapshotDefaults.timezone ||
                snapshotDefaults.themeTimezone ||
                'UTC',
              rsvpClosedMessage:
                typeof json.rsvpClosedMessage === 'string' ? json.rsvpClosedMessage : null,
              showAddToCalendar:
                typeof json.showAddToCalendar === 'boolean'
                  ? json.showAddToCalendar
                  : Boolean(snapshotDefaults.showAddToCalendarProp),
            },
          });
        }
        setScheduleLoadError(null);
      } else if (res.status >= 500 && initialNodes.length === 0 && emptyStateMessage) {
        const errJson = await res.json().catch(() => null);
        if (!isMountedRef.current) return;
        setScheduleLoadError(
          errJson?.error || 'Unable to load your wedding schedule right now. Please try again.'
        );
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      if (initialNodes.length === 0 && emptyStateMessage) {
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
  }, [emptyStateMessage, initialNodes.length]);

  const loadSchedule = useCallback(async () => {
    if (initialNodes.length === 0 && emptyStateMessage) {
      setIsLoadingSchedule(true);
      setScheduleLoadError(null);
    }
    await fetchAndApplySchedule();
  }, [emptyStateMessage, initialNodes.length, fetchAndApplySchedule]);

  const shouldSkipMountFetch =
    isPreview || (Boolean(initialScheduleMeta) && !isDemoMode);

  useEffect(() => {
    if (shouldSkipMountFetch) return;
    let cancelled = false;
    const runInitialFetch = async () => {
      await Promise.resolve();
      if (!cancelled) {
        await fetchAndApplySchedule();
      }
    };
    void runInitialFetch();
    return () => {
      cancelled = true;
    };
  }, [fetchAndApplySchedule, shouldSkipMountFetch]);

  useEffect(() => {
    if (isPreview) return;
    return subscribeGuestSessionChanged(() => {
      void fetchAndApplySchedule();
    });
  }, [fetchAndApplySchedule, isPreview]);

  const normalizedEvents = useMemo(() => {
    if (isPreview) {
      return normalizeEvents(initialNodes);
    }
    if (subEventsFromApi && (subEventsFromApi.length > 0 || initialNodes.length === 0)) {
      return subEventsFromApi;
    }
    return normalizeEvents(initialNodes);
  }, [initialNodes, isPreview, subEventsFromApi]);

  // Consolidate category color schemas across all events
  const globalCategoryColors = useMemo(() => {
    const map: Record<string, CategoryColorStyle> = {};
    normalizedEvents.forEach((ev) => {
      if (ev.categoryColors) {
        Object.entries(ev.categoryColors).forEach(([catName, colorStyle]) => {
          map[catName] = { ...map[catName], ...colorStyle };
          map[catName.toLowerCase()] = { ...map[catName.toLowerCase()], ...colorStyle };
        });
      }
    });
    return map;
  }, [normalizedEvents]);

  // Extract all unique categories across events
  const categories = useMemo(() => {
    const set = new Set<string>();
    normalizedEvents.forEach((ev) => {
      ev.categoryTags.forEach((tag) => {
        if (tag.trim()) set.add(tag.trim());
      });
    });
    return set.size > 1 ? ['All', ...Array.from(set)] : ['All'];
  }, [normalizedEvents]);

  const [activeCategory, setActiveCategory] = useState<string>('All');
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const activeCategorySlug = useMemo(() => slugifyCategory(activeCategory), [activeCategory]);

  // Filter events based on active category
  const filteredEvents = useMemo(() => {
    if (activeCategory === 'All') return normalizedEvents;
    return normalizedEvents.filter((ev) =>
      ev.categoryTags.some((tag) => tag.toLowerCase() === activeCategory.toLowerCase())
    );
  }, [normalizedEvents, activeCategory]);

  // Group filtered events chronologically by calendar day in the resolved wedding timezone
  const dayGroups = useMemo<TimelineDayGroup[]>(() => {
    const scheduledByKey = new Map<string, TimelineDayGroup>();
    const unscheduledEvents: ScheduleEventItem[] = [];

    for (const event of filteredEvents) {
      const parsedStart = event.startTime ? new Date(event.startTime) : null;
      if (!parsedStart || Number.isNaN(parsedStart.getTime())) {
        unscheduledEvents.push(event);
        continue;
      }

      const parts = getZonedDateTimeParts(parsedStart, safeTimezone);
      const dayKey = `${parts.year}-${parts.month}-${parts.day}`;
      let existing = scheduledByKey.get(dayKey);
      if (!existing) {
        existing = {
          key: dayKey,
          anchorId: `timeline-day-${dayKey}`,
          heading: formatDateHeader(event.startTime, safeTimezone) || dayKey,
          shortLabel: formatShortDayLabel(event.startTime, safeTimezone) || dayKey,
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
        anchorId: 'timeline-day-tba',
        heading: 'Date To Be Announced',
        shortLabel: 'TBA',
        isUnscheduled: true,
        events: unscheduledEvents,
      });
    }

    return sortedScheduled;
  }, [filteredEvents, safeTimezone]);

  const handleDayJump = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>, anchorId: string) => {
      e.preventDefault();
      const target = document.getElementById(anchorId);
      if (!target) return;
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      target.scrollIntoView?.({
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'start',
      });
      const heading = target.querySelector<HTMLElement>('h3[tabindex="-1"]');
      if (heading) {
        heading.focus({ preventScroll: true });
      } else {
        target.focus({ preventScroll: true });
      }
      if (typeof window !== 'undefined' && typeof window.history?.replaceState === 'function') {
        window.history.replaceState(null, '', `#${anchorId}`);
      }
    },
    []
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      nextIndex = (index + 1) % categories.length;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      nextIndex = (index - 1 + categories.length) % categories.length;
    } else if (e.key === 'Home') {
      e.preventDefault();
      nextIndex = 0;
    } else if (e.key === 'End') {
      e.preventDefault();
      nextIndex = categories.length - 1;
    }

    if (nextIndex !== null) {
      setActiveCategory(categories[nextIndex]);
      tabRefs.current[nextIndex]?.focus();
    }
  };

  const exportableEvents = useMemo(
    () =>
      normalizedEvents.filter((ev) =>
        isValidScheduleEventWindow(ev.startTime, ev.endTime)
      ),
    [normalizedEvents]
  );

  const hasAttendingExportableEvent = useMemo(() => {
    if (!isAuthenticatedGuest) return false;
    return exportableEvents.some(
      (ev) => deriveSavedRsvpStatus(ev.userRsvp, apiHouseholdMembers) === 'attending'
    );
  }, [apiHouseholdMembers, exportableEvents, isAuthenticatedGuest]);

  const showHeaderExportDropdown =
    effectiveShowAddToCalendar && exportableEvents.length > 0 && !isPreview;

  if (normalizedEvents.length === 0) {
    if (!emptyStateMessage) {
      return null;
    }
    return (
      <section
        className={`mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:px-8 ${className}`}
        id="schedule-timeline"
      >
        <div className="mb-6 flex flex-col items-center gap-2 text-center">
          <h2 className="type-h2 text-[var(--color-primary-text)]">{title}</h2>
          <p
            data-testid="timeline-timezone-context"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-gray-600 dark:text-zinc-300"
          >
            <Icon
              name="Globe"
              className="h-4 w-4 shrink-0 text-[var(--color-primary-text)] dark:text-red-300"
            />
            <span>
              All times in{' '}
              <strong className="font-semibold text-gray-800 dark:text-zinc-100">
                {friendlyTimezone}
              </strong>
            </span>
          </p>
        </div>
        {isLoadingSchedule ? (
          <p className="text-center text-sm text-gray-600 dark:text-zinc-300" role="status">
            Loading your wedding schedule...
          </p>
        ) : scheduleLoadError ? (
          <div
            role="alert"
            className="rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-4 text-sm text-rose-800 dark:text-rose-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
          >
            <span>{scheduleLoadError}</span>
            <button
              type="button"
              onClick={() => loadSchedule()}
              className="px-4 py-1.5 rounded-lg bg-rose-700 text-white text-xs font-semibold hover:bg-rose-800 transition-colors self-start sm:self-auto"
            >
              Retry Schedule
            </button>
          </div>
        ) : (
          <EmptyState message={emptyStateMessage} headingLevel="h3" />
        )}
      </section>
    );
  }

  const categoryLabelText = activeCategory.toLowerCase() === 'all' ? 'All categories' : activeCategory;

  return (
    <section
      className={`mx-auto max-w-4xl px-4 py-12 sm:px-6 lg:px-8 ${className}`}
      id="schedule-timeline"
    >
      <div className="mb-8 flex flex-col items-center gap-3 text-center">
        <h2 className="type-h2 text-[var(--color-primary-text)]">{title}</h2>
        <p
          data-testid="timeline-timezone-context"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-gray-600 dark:text-zinc-300"
        >
          <Icon
            name="Globe"
            className="h-4 w-4 shrink-0 text-[var(--color-primary-text)] dark:text-red-300"
          />
          <span>
            All times in{' '}
            <strong className="font-semibold text-gray-800 dark:text-zinc-100">
              {friendlyTimezone}
            </strong>
          </span>
        </p>
        {(headerAction || showHeaderExportDropdown) && (
          <div className="flex flex-wrap items-center justify-center gap-3">
            {headerAction}
            {showHeaderExportDropdown && (
              <ExportScheduleDropdown
                totalEventCount={exportableEvents.length}
                showAttendingOption={hasAttendingExportableEvent}
              />
            )}
          </div>
        )}
      </div>

      {/* ARIA Live Status Region for Filter Updates */}
      {categories.length > 1 && (
        <div role="status" aria-live="polite" className="sr-only">
          {`Showing ${filteredEvents.length} event${filteredEvents.length === 1 ? '' : 's'} for ${categoryLabelText}`}
        </div>
      )}

      {/* Category Filter Tabs */}
      {categories.length > 1 && (
        <div className="flex flex-wrap justify-center gap-2 mb-10" role="tablist" aria-label="Schedule category filters">
          {categories.map((cat, index) => {
            const isActive = activeCategory.toLowerCase() === cat.toLowerCase();
            const catSlug = slugifyCategory(cat);
            const catColor = globalCategoryColors[cat] || globalCategoryColors[cat.toLowerCase()];

            let tabStyle: React.CSSProperties;
            if (isActive) {
              const bg = catColor?.bg || catColor?.accent || catColor?.color || 'var(--schedule-filter-active-bg)';
              const text = catColor?.text || 'var(--schedule-filter-active-text)';
              tabStyle = {
                backgroundColor: bg,
                color: text,
                border: catColor?.border ? `1px solid ${catColor.border}` : '1px solid transparent',
              };
            } else {
              tabStyle = {
                backgroundColor: 'var(--schedule-filter-bg)',
                color: 'var(--schedule-filter-text)',
                border: '1px solid transparent',
              };
            }

            return (
              <button
                key={cat}
                ref={(el) => {
                  tabRefs.current[index] = el;
                }}
                id={`timeline-tab-${catSlug}`}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-controls="timeline-events-panel"
                tabIndex={isActive ? 0 : -1}
                style={tabStyle}
                className="px-5 py-2 rounded-full text-sm font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-primary shadow-[var(--shadow-sm)] hover:opacity-90"
                onClick={() => setActiveCategory(cat)}
                onKeyDown={(e) => handleKeyDown(e, index)}
              >
                {cat}
              </button>
            );
          })}
        </div>
      )}

      {/* Schedule RSVP Deadline or Closed Notice (when not hoisted by parent portal) */}
      {!hideStatusBanner && effectiveRsvpOpen && effectiveFormattedDeadline && (
        <div
          role="note"
          aria-label="RSVP deadline"
          data-testid="schedule-rsvp-deadline-banner"
          className="mb-8 rounded-2xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30 px-5 py-4 text-sm text-amber-950 dark:text-amber-100"
        >
          <p className="font-medium">
            Please submit or update your RSVPs by{' '}
            <strong className="font-bold">{effectiveFormattedDeadline}</strong> (midnight in{' '}
            <span className="font-semibold">{formatFriendlyTimezone(effectiveTimezone)}</span>).
          </p>
        </div>
      )}

      {!hideStatusBanner &&
        !effectiveRsvpOpen &&
        (isGuest ||
          normalizedEvents.some(
            (ev) => ev.userRsvp !== undefined && ev.userRsvp !== null
          )) && (
        <div
          role="status"
          data-testid="schedule-rsvp-closed-banner"
          className="mb-8 rounded-2xl border border-gray-300 dark:border-zinc-700 bg-gray-100/90 dark:bg-zinc-800/90 px-5 py-4 text-sm text-gray-800 dark:text-zinc-100"
        >
          <p className="font-semibold">{effectiveClosedMessage}</p>
        </div>
      )}

      {/* Timeline Event Cards or EmptyState */}
      <div
        id="timeline-events-panel"
        role="tabpanel"
        aria-labelledby={`timeline-tab-${activeCategorySlug}`}
        tabIndex={0}
      >
        {filteredEvents.length === 0 ? (
          <EmptyState
            message={`No schedule events found for "${activeCategory}".`}
            onAction={() => setActiveCategory('All')}
            actionLabel="Clear filter"
            headingLevel="h3"
          />
        ) : (
          <div className="space-y-12">
            {/* Multi-Day Quick Jump Links */}
            {dayGroups.length > 1 && (
              <nav
                aria-label="Jump to wedding day"
                data-testid="timeline-day-jump-nav"
                className="flex flex-wrap items-center justify-center gap-2"
              >
                {dayGroups.map((group) => (
                  <a
                    key={group.key}
                    href={`#${group.anchorId}`}
                    onClick={(e) => handleDayJump(e, group.anchorId)}
                    className="inline-flex items-center gap-1.5 min-h-9 px-3.5 py-1.5 rounded-full text-xs sm:text-sm font-medium border border-gray-300 dark:border-zinc-600 bg-white dark:bg-zinc-800 text-gray-800 dark:text-zinc-100 shadow-xs hover:border-[var(--color-primary-text)] hover:text-[var(--color-primary-text)] dark:hover:border-red-300 dark:hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary transition-colors"
                  >
                    <Icon name="Calendar" className="h-3.5 w-3.5 shrink-0 opacity-80" />
                    <span>{group.shortLabel}</span>
                  </a>
                ))}
              </nav>
            )}

            {dayGroups.map((group) => (
              <div
                key={group.key}
                id={group.anchorId}
                data-testid={`timeline-day-group-${group.key}`}
                className="scroll-mt-24 space-y-6"
              >
                {/* Prominent Day Section Heading */}
                <div className="flex items-center gap-3">
                  <h3
                    tabIndex={-1}
                    className="text-xl sm:text-2xl font-bold tracking-tight text-[var(--color-primary-text)] dark:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
                  >
                    {group.heading}
                  </h3>
                  <div className="h-px flex-1 bg-primary/20" aria-hidden="true" />
                </div>

                <div className="relative border-l-2 border-primary/30 ml-4 sm:ml-8 pl-6 sm:pl-10 space-y-8">
                  {group.events.map((event) => {
                    const hasValidStartTime = Boolean(
                      event.startTime && !Number.isNaN(new Date(event.startTime).getTime())
                    );
                    const calendarEvent =
                      effectiveShowAddToCalendar && hasValidStartTime
                        ? formatScheduleEventToCalendarEvent(
                          {
                            id: event.id,
                            title: event.title,
                            startTime: event.startTime,
                            endTime: event.endTime,
                            locationName: event.locationName,
                            location: event.location,
                            attireRules: event.attireRules,
                            description: event.description,
                          },
                          undefined,
                          safeTimezone
                        )
                        : null;

                    const fullEventLocation = joinEventLocations(event.locationName, event.location);
                    const eventDirectionsUrl = fullEventLocation
                      ? resolveDirectionsUrl({ directions: fullEventLocation })
                      : undefined;

                    const timeSlotStr = formatTimeSlot(event.startTime, event.endTime, safeTimezone);

                    return (
                      <div key={event.id} className="relative group">
                        {/* Timeline Visual Time-Slot Node/Badge */}
                        <div
                          className="absolute -left-[31px] sm:-left-[47px] top-1.5 h-5 w-5 rounded-full border-4 shadow"
                          style={{
                            backgroundColor: 'var(--schedule-node-bg)',
                            borderColor: 'var(--schedule-node-border)',
                          }}
                          aria-hidden="true"
                        />

                        <div
                          className="p-6 shadow-[var(--shadow-md)] transition-shadow hover:shadow-[var(--shadow-lg)] border"
                          style={{
                            backgroundColor: 'var(--schedule-card-bg)',
                            borderColor: 'var(--schedule-card-border)',
                            borderRadius: 'var(--schedule-card-radius)',
                            boxShadow: 'var(--shadow-md)',
                          }}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-4 mb-3">
                            <div className="flex items-center gap-2">
                              <h4 className="text-xl sm:text-2xl font-bold">{event.title}</h4>
                              {event.isPrivate && (
                                <span className="inline-flex items-center gap-1 text-xs font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200 border border-amber-300 dark:border-amber-700">
                                  🔒 Private Event
                                </span>
                              )}
                            </div>

                            {/* Time-Slot Indicator */}
                            {timeSlotStr && (
                              <span
                                className="inline-flex items-center rounded-full px-3 py-1 text-sm font-semibold"
                                style={{
                                  backgroundColor: 'var(--schedule-tag-bg)',
                                  color: 'var(--schedule-tag-text)',
                                }}
                              >
                                <time dateTime={event.startTime}>{timeSlotStr}</time>
                              </span>
                            )}
                          </div>

                          {/* Category Tags */}
                          {event.categoryTags.length > 0 && (
                            <div className="flex flex-wrap gap-2 mb-4">
                              {event.categoryTags.map((tag) => {
                                const tagColor =
                                  event.categoryColors?.[tag] ||
                            globalCategoryColors[tag] ||
                            globalCategoryColors[tag.toLowerCase()];
                                const tagBg =
                                  tagColor?.bg ||
                            tagColor?.accent ||
                            tagColor?.color ||
                            'var(--schedule-tag-bg)';
                                const tagText = tagColor?.text || 'var(--schedule-tag-text)';
                                const tagBorder = tagColor?.border ? `1px solid ${tagColor.border}` : undefined;

                                return (
                                  <span
                                    key={tag}
                                    className="inline-block px-2.5 py-0.5 text-xs font-medium rounded border border-transparent"
                                    style={{
                                      backgroundColor: tagBg,
                                      color: tagText,
                                      border: tagBorder,
                                    }}
                                  >
                                    {tag}
                                  </span>
                                );
                              })}
                            </div>
                          )}

                          {/* Event Details */}
                          <div className="space-y-2 text-sm opacity-90 mb-6">
                            {fullEventLocation && (
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                <div className="flex items-center gap-2">
                                  <span className="font-semibold">Location:</span>
                                  <span>{fullEventLocation}</span>
                                </div>
                                {eventDirectionsUrl && (
                                  <AccessibleExternalLink
                                    href={eventDirectionsUrl}
                                    srContext={`to ${fullEventLocation}`}
                                    className="inline-flex items-center gap-1.5 min-h-11 min-w-11 px-2.5 py-1 rounded-md font-semibold text-[var(--color-primary-text)] dark:text-red-300 underline underline-offset-2 hover:opacity-80 transition-opacity"
                                  >
                                    <Icon name="MapPin" size={16} />
                                    <span>Get Directions</span>
                                  </AccessibleExternalLink>
                                )}
                              </div>
                            )}

                            {event.attireRules && (
                              <div className="flex items-center gap-2">
                                <span className="font-semibold">Attire:</span>
                                <span>{event.attireRules}</span>
                              </div>
                            )}

                            {event.description && <p className="pt-2 opacity-80">{event.description}</p>}
                          </div>

                          {/* Saved RSVP Summary Badge or Shared-Passcode Invite Prompt */}
                          {(() => {
                            const hasExplicitUserRsvp =
                              event.userRsvp !== undefined && event.userRsvp !== null;
                            const canShowRsvp = !event.isReadOnly && (isGuest || hasExplicitUserRsvp);

                            if (readOnlyRsvps) {
                              if (!canShowRsvp) return null;
                              const savedStatus = deriveSavedRsvpStatus(
                                event.userRsvp,
                                apiHouseholdMembers
                              );
                              if (savedStatus === 'pending' && effectiveRsvpOpen) {
                                return null;
                              }
                              const statusLabel =
                                savedStatus === 'attending'
                                  ? 'Attending'
                                  : savedStatus === 'declined'
                                    ? 'Declined'
                                    : 'Pending';
                              const statusBadgeClass =
                                savedStatus === 'attending'
                                  ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-200 border-emerald-300 dark:border-emerald-700'
                                  : savedStatus === 'declined'
                                    ? 'bg-rose-100 text-rose-900 dark:bg-rose-900/50 dark:text-rose-200 border-rose-300 dark:border-rose-700'
                                    : 'bg-gray-200 text-gray-800 dark:bg-zinc-700 dark:text-zinc-200 border-gray-300 dark:border-zinc-600';
                              return (
                                <div
                                  data-testid={`rsvp-readonly-summary-${event.id}`}
                                  className="mb-4 inline-flex flex-wrap items-center gap-2 rounded-xl border border-gray-200 dark:border-zinc-700 bg-gray-50 dark:bg-zinc-800/80 px-3.5 py-2 text-xs"
                                >
                                  <span className="font-semibold text-gray-700 dark:text-zinc-200">
                                    Saved RSVP:
                                  </span>
                                  <span
                                    className={`inline-flex items-center rounded-full border px-2.5 py-0.5 font-bold ${statusBadgeClass}`}
                                  >
                                    {statusLabel}
                                  </span>
                                </div>
                              );
                            }

                            if (!event.isReadOnly && effectiveRsvpOpen && !canShowRsvp) {
                              return (
                                <div
                                  data-testid={`rsvp-invite-prompt-${event.id}`}
                                  className="mb-6 p-4 rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/25 text-gray-900 dark:text-zinc-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                                >
                                  <div className="space-y-0.5 text-xs sm:text-sm">
                                    <p className="font-semibold text-amber-950 dark:text-amber-100">
                                      Have a household invitation code?
                                    </p>
                                    <p className="text-amber-900/90 dark:text-amber-200/90">
                                      Enter your personal invitation code to RSVP, choose entrées, and share dietary notes for {event.title}.
                                    </p>
                                  </div>
                                  {onRequestInvitationCode ? (
                                    <button
                                      type="button"
                                      onClick={onRequestInvitationCode}
                                      className="px-4 py-2 rounded-lg bg-primary text-white text-xs font-semibold shadow-sm hover:opacity-90 transition-opacity shrink-0 self-start sm:self-center"
                                    >
                                      Enter Invitation Code
                                    </button>
                                  ) : (
                                    <Link
                                      href="/guest"
                                      className="inline-flex items-center justify-center px-4 py-2 rounded-lg bg-primary text-white text-xs font-semibold shadow-sm hover:opacity-90 transition-opacity shrink-0 self-start sm:self-center"
                                    >
                                      Enter Invitation Code
                                    </Link>
                                  )}
                                </div>
                              );
                            }

                            return null;
                          })()}

                          {/* Per-Event Calendar Export Dropdown */}
                          {effectiveShowAddToCalendar && calendarEvent && (
                            <div
                              className="pt-2 border-t"
                              style={{
                                borderColor: 'var(--schedule-card-border)',
                              }}
                            >
                              <AddToCalendar
                                event={calendarEvent}
                                eventId={event.id}
                                downloadUrl={`/api/schedule/${event.id}/ics`}
                              />
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
