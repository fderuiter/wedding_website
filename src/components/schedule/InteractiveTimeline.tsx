'use client';

import { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import Link from 'next/link';
import type { ContentNodeDTO } from '@/features/content';
import AddToCalendar from '@/components/AddToCalendar';
import EmptyState from '@/components/EmptyState';
import { useTheme } from '@/components/ThemeProvider';
import { formatScheduleEventToCalendarEvent } from '@/utils/calendar';
import { formatFriendlyTimezone } from '@/utils/dateTime';
import { subscribeGuestSessionChanged } from '@/utils/guestSessionEvents';
import {
  MAX_RSVP_PLUS_ONE_COUNT,
  normalizeMealOptions,
  normalizeCustomQuestions,
} from '@/utils/rsvpPrompts';
import type {
  MealOptionDTO,
  CustomRsvpQuestionDTO,
} from '@/features/sub-events';
import {
  useScheduleRsvpManager,
  type ScheduleHouseholdMember,
  type ScheduleMemberRsvpItem,
} from '@/hooks/useScheduleRsvpManager';
import { Button } from '@/components/ui/Button';
import {
  FormGroup,
  FormMessage,
  Input,
  Label,
  Select,
  focusFirstInvalidControl,
} from '@/components/ui/forms';
import { ToggleButtonGroup } from '@/components/ui/ToggleButtonGroup';
import { AccessibleExternalLink } from '@/components/ui/AccessibleExternalLink';
import { TableRowHeader } from '@/components/ui/Table';
import { Icon } from '@/components/ui/Icon';
import { useFocusHandoff } from '@/hooks/useFocusHandoff';
import { useGuestHelp } from '@/components/guest/GuestHelpModal';
import { joinEventLocations, resolveDirectionsUrl } from '@/utils/maps';
import {
  DEFAULT_RSVP_CLOSED_MESSAGE,
  sanitizeRsvpClosedMessage,
} from '@/utils/rsvpDeadline';
import { withBasePath } from '@/lib/basePath';
import type { HomepageScheduleSessionSnapshot } from '@/types/guestBootstrap';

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
  userRsvp?: {
    status: 'attending' | 'declined' | 'pending';
    plusOneCount: number;
    dietaryNotes: string;
    mealSelections?: string[];
    customAnswers?: Record<string, string>;
    plusOneNames?: string[];
    memberRsvps?: ScheduleMemberRsvpItem[];
  } | null;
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
  sectionId?: string;
  isPreview?: boolean;
  maxPlusOnes?: number | null;
  householdMembers?: ScheduleHouseholdMember[] | null;
  emptyStateMessage?: string;
  rsvpOpen?: boolean;
  rsvpFormattedDeadline?: string | null;
  rsvpClosedMessage?: string;
  hideStatusBanner?: boolean;
  readOnlyRsvps?: boolean;
  showAddToCalendar?: boolean;
  headerAction?: React.ReactNode;
  onRsvpStatusChange?: (_status: ScheduleRsvpStatusInfo) => void;
  onScheduleLoaded?: (_snapshot: HomepageScheduleSessionSnapshot) => void;
  onRequestInvitationCode?: () => void;
}

function formatHouseholdMemberRole(role: ScheduleHouseholdMember['role']): string {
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

/**
 * Formats an ISO start and end timestamp pair into a user-friendly time slot display string.
 */
function formatTimeSlot(isoStart: string, isoEnd?: string, timeZone?: string): string {
  if (!isoStart) return '';
  try {
    const startDate = new Date(isoStart);
    if (isNaN(startDate.getTime())) return '';

    const timeFormatter = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
      timeZone: timeZone || 'UTC',
    });

    const startStr = timeFormatter.format(startDate);

    if (isoEnd) {
      const endDate = new Date(isoEnd);
      if (!isNaN(endDate.getTime())) {
        const endStr = timeFormatter.format(endDate);
        return `${startStr} – ${endStr}`;
      }
    }
    return startStr;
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
      timeZone: timeZone || 'UTC',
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
      const timeA = a.startTime ? new Date(a.startTime).getTime() : Infinity;
      const timeB = b.startTime ? new Date(b.startTime).getTime() : Infinity;
      return timeA - timeB;
    });
}

export default function InteractiveTimeline({
  events: initialNodes,
  timezone,
  title = 'Schedule of Events',
  className = '',
  sectionId = 'schedule-timeline',
  isPreview = false,
  maxPlusOnes,
  householdMembers: householdMembersProp,
  emptyStateMessage,
  rsvpOpen: rsvpOpenProp,
  rsvpFormattedDeadline: rsvpFormattedDeadlineProp,
  rsvpClosedMessage: rsvpClosedMessageProp,
  hideStatusBanner = false,
  readOnlyRsvps = false,
  showAddToCalendar: showAddToCalendarProp,
  headerAction,
  onRsvpStatusChange,
  onScheduleLoaded,
  onRequestInvitationCode,
}: InteractiveTimelineProps) {
  const theme = useTheme();
  const [subEventsFromApi, setSubEventsFromApi] = useState<ScheduleEventItem[] | null>(null);
  const [isGuest, setIsGuest] = useState(false);
  const [guestName, setGuestName] = useState<string | null>(null);
  const [apiMaxPlusOnes, setApiMaxPlusOnes] = useState<number | null | undefined>(undefined);
  const [apiSavedPlusOneNames, setApiSavedPlusOneNames] = useState<string[] | null>(null);
  const [apiHouseholdMembers, setApiHouseholdMembers] = useState<ScheduleHouseholdMember[] | null>(
    null
  );
  const [apiRsvpOpen, setApiRsvpOpen] = useState<boolean | undefined>(undefined);
  const [apiDeadlineDate, setApiDeadlineDate] = useState<string | null | undefined>(undefined);
  const [apiFormattedDeadline, setApiFormattedDeadline] = useState<string | null | undefined>(
    undefined
  );
  const [apiTimezone, setApiTimezone] = useState<string | undefined>(undefined);
  const [apiClosedMessage, setApiClosedMessage] = useState<string | undefined>(undefined);
  const [apiShowAddToCalendar, setApiShowAddToCalendar] = useState<boolean | undefined>(undefined);
  const [hasResolvedRsvpStatus, setHasResolvedRsvpStatus] = useState<boolean>(
    () =>
      rsvpOpenProp !== undefined ||
      rsvpFormattedDeadlineProp !== undefined ||
      rsvpClosedMessageProp !== undefined
  );
  const [isLoadingSchedule, setIsLoadingSchedule] = useState<boolean>(
    () => initialNodes.length === 0 && Boolean(emptyStateMessage)
  );
  const [scheduleLoadError, setScheduleLoadError] = useState<string | null>(null);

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
    rsvpOpenProp,
    rsvpFormattedDeadlineProp,
    rsvpClosedMessageProp,
    showAddToCalendarProp,
    timezone,
    themeTimezone: theme.timezone,
  });
  useEffect(() => {
    scheduleSnapshotDefaultsRef.current = {
      initialNodes,
      rsvpOpenProp,
      rsvpFormattedDeadlineProp,
      rsvpClosedMessageProp,
      showAddToCalendarProp,
      timezone,
      themeTimezone: theme.timezone,
    };
  }, [
    initialNodes,
    rsvpOpenProp,
    rsvpFormattedDeadlineProp,
    rsvpClosedMessageProp,
    showAddToCalendarProp,
    timezone,
    theme.timezone,
  ]);

  const effectiveRsvpOpen =
    apiRsvpOpen !== undefined ? apiRsvpOpen : (rsvpOpenProp ?? true);
  const effectiveFormattedDeadline =
    apiFormattedDeadline !== undefined
      ? apiFormattedDeadline
      : (rsvpFormattedDeadlineProp ?? null);
  const effectiveTimezone = apiTimezone || timezone || theme.timezone || 'UTC';
  const effectiveClosedMessage =
    sanitizeRsvpClosedMessage(apiClosedMessage ?? rsvpClosedMessageProp) ||
    DEFAULT_RSVP_CLOSED_MESSAGE;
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

  const effectiveMaxPlusOnes =
    apiMaxPlusOnes !== undefined
      ? apiMaxPlusOnes
      : maxPlusOnes === null
        ? 0
        : typeof maxPlusOnes === 'number'
          ? Math.max(0, maxPlusOnes)
          : undefined;
  const resolvedMaxPlusOnes = effectiveMaxPlusOnes === null ? 0 : effectiveMaxPlusOnes;

  const initialEvents = useMemo(() => {
    return initialNodes.map((node) => {
      const data = node.data as any;
      return {
        id: node.id,
        title: data?.title || '',
        isReadOnly: Boolean(data?.isReadOnly),
        mealOptions: normalizeMealOptions(data?.mealOptions),
        customQuestions: normalizeCustomQuestions(data?.customQuestions),
        userRsvp: data?.userRsvp || null,
      };
    });
  }, [initialNodes]);

  const batchStatusSummaryRef = useRef<HTMLSpanElement | null>(null);
  const { requestFocusHandoff } = useFocusHandoff();

  const handleRsvpClosedMidSession = useCallback(
    (closedMessage: string) => {
      setApiRsvpOpen(false);
      if (closedMessage) {
        setApiClosedMessage(closedMessage);
      }
      setHasResolvedRsvpStatus(true);
      requestFocusHandoff('[data-testid="schedule-rsvp-closed-banner"]');
    },
    [requestFocusHandoff]
  );

  const effectiveHouseholdMembers = useMemo(
    () =>
      Array.isArray(apiHouseholdMembers)
        ? apiHouseholdMembers
        : Array.isArray(householdMembersProp)
          ? householdMembersProp
          : [],
    [apiHouseholdMembers, householdMembersProp]
  );

  const rsvpManager = useScheduleRsvpManager({
    initialEvents,
    maxPlusOnes: resolvedMaxPlusOnes,
    defaultPlusOneNames: apiSavedPlusOneNames,
    householdMembers: effectiveHouseholdMembers,
    onRsvpClosed: handleRsvpClosedMidSession,
  });
  const { initializeEvents } = rsvpManager;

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
        if (typeof json.plusOneAllocations === 'number') {
          setApiMaxPlusOnes(Math.max(0, json.plusOneAllocations));
        } else if (json.plusOneAllocations === null) {
          setApiMaxPlusOnes(null);
        }
        if (json.isGuest) {
          setIsGuest(true);
          setGuestName(json.guestName || null);
        } else if ('isGuest' in json) {
          setIsGuest(false);
          setGuestName(null);
          setApiHouseholdMembers(null);
          if (json.plusOneAllocations === undefined) {
            setApiMaxPlusOnes(undefined);
          }
        }
        const resolvedHouseholdMembers: ScheduleHouseholdMember[] | null = Array.isArray(
          json.householdMembers
        )
          ? json.householdMembers
            .filter(
              (m: unknown): m is ScheduleHouseholdMember =>
                Boolean(
                  m &&
                    typeof m === 'object' &&
                    typeof (m as ScheduleHouseholdMember).id === 'string' &&
                    typeof (m as ScheduleHouseholdMember).fullName === 'string'
                )
            )
            .map((m: ScheduleHouseholdMember) => ({
              id: m.id,
              fullName: m.fullName,
              firstName: m.firstName,
              lastName: m.lastName,
              role: m.role || 'PLUS_ONE',
              email: m.email ?? null,
              phone: m.phone ?? null,
              dietaryNotes: m.dietaryNotes ?? null,
              tags: Array.isArray(m.tags) ? m.tags : [],
              displayOrder: m.displayOrder ?? 0,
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
        if (resolvedSavedNames !== null) {
          setApiSavedPlusOneNames(resolvedSavedNames);
        } else if (json.savedPlusOneNames === null || json.plusOneNames === null) {
          setApiSavedPlusOneNames(null);
        }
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
          initializeEvents(mapped, resolvedSavedNames, resolvedHouseholdMembers ?? undefined);
        }

        if (onScheduleLoadedRef.current) {
          const snapshotDefaults = scheduleSnapshotDefaultsRef.current;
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
            members: isAuthenticatedHousehold
              ? (resolvedHouseholdMembers ?? []).map((m, idx) => ({
                id: m.id,
                fullName: m.fullName,
                firstName: m.firstName ?? '',
                lastName: m.lastName ?? '',
                role: m.role,
                email: m.email ?? null,
                phone: m.phone ?? null,
                dietaryNotes: m.dietaryNotes ?? null,
                tags: Array.isArray(m.tags) ? m.tags : [],
                displayOrder: m.displayOrder ?? idx,
                seatNumber: null,
              }))
              : [],
            rsvpDraft: isAuthenticatedHousehold ? (json.rsvpDraft ?? null) : null,
            schedule: {
              events: snapshotEvents,
              plusOneAllocations:
                typeof json.plusOneAllocations === 'number'
                  ? Math.max(0, json.plusOneAllocations)
                  : null,
              savedPlusOneNames: resolvedSavedNames ?? [],
              rsvpOpen:
                typeof json.rsvpOpen === 'boolean'
                  ? json.rsvpOpen
                  : (snapshotDefaults.rsvpOpenProp ?? true),
              rsvpDeadlineDate:
                'rsvpDeadlineDate' in json ? (json.rsvpDeadlineDate ?? null) : null,
              rsvpFormattedDeadline:
                'rsvpFormattedDeadline' in json
                  ? (json.rsvpFormattedDeadline ?? null)
                  : (snapshotDefaults.rsvpFormattedDeadlineProp ?? null),
              timezone:
                (typeof json.timezone === 'string' && json.timezone.trim()) ||
                snapshotDefaults.timezone ||
                snapshotDefaults.themeTimezone ||
                'UTC',
              rsvpClosedMessage:
                typeof json.rsvpClosedMessage === 'string'
                  ? json.rsvpClosedMessage
                  : (snapshotDefaults.rsvpClosedMessageProp ?? null),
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
  }, [emptyStateMessage, initialNodes.length, initializeEvents]);

  const loadSchedule = useCallback(async () => {
    if (initialNodes.length === 0 && emptyStateMessage) {
      setIsLoadingSchedule(true);
      setScheduleLoadError(null);
    }
    await fetchAndApplySchedule();
  }, [emptyStateMessage, initialNodes.length, fetchAndApplySchedule]);

  useEffect(() => {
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
  }, [fetchAndApplySchedule]);

  useEffect(() => {
    return subscribeGuestSessionChanged(() => {
      void fetchAndApplySchedule();
    });
  }, [fetchAndApplySchedule]);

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
  const timelinePanelRef = useRef<HTMLDivElement | null>(null);
  const [invalidFocusRequest, setInvalidFocusRequest] = useState<{
    selector: string;
    tick: number;
  } | null>(null);

  useEffect(() => {
    if (!invalidFocusRequest) return;
    const scope =
      invalidFocusRequest.selector === '#timeline-events-panel'
        ? timelinePanelRef.current
        : typeof document !== 'undefined'
          ? document.querySelector(invalidFocusRequest.selector)
          : null;
    if (scope) {
      if (!focusFirstInvalidControl(scope)) {
        const pendingStatusRadio = scope.querySelector<HTMLElement>(
          '[data-rsvp-status-invalid="true"] button[role="radio"]:not([disabled])'
        );
        pendingStatusRadio?.focus();
      }
    }
  }, [invalidFocusRequest]);

  const activeCategorySlug = useMemo(() => slugifyCategory(activeCategory), [activeCategory]);

  // Filter events based on active category
  const filteredEvents = useMemo(() => {
    if (activeCategory === 'All') return normalizedEvents;
    return normalizedEvents.filter((ev) =>
      ev.categoryTags.some((tag) => tag.toLowerCase() === activeCategory.toLowerCase())
    );
  }, [normalizedEvents, activeCategory]);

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


  if (normalizedEvents.length === 0) {
    if (!emptyStateMessage) {
      return null;
    }
    return (
      <section className={`mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:px-8 ${className}`} id={sectionId}>
        <h2 className="text-center type-h2 text-[var(--color-primary-text)] mb-6">{title}</h2>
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

  const handleSingleRsvpSubmit = async (eventId: string) => {
    const ok = await rsvpManager.submitSingle(eventId);
    if (!ok) {
      setInvalidFocusRequest((prev) => ({
        selector: `[data-testid="rsvp-card-${eventId}"]`,
        tick: (prev?.tick ?? 0) + 1,
      }));
    }
  };

  const handleBatchRsvpSubmit = async () => {
    const ok = await rsvpManager.submitBatch();
    if (ok) {
      requestFocusHandoff(() => batchStatusSummaryRef.current, {
        fallback: '[data-testid="schedule-rsvp-closed-banner"]',
      });
      return;
    }
    setInvalidFocusRequest((prev) => ({
      selector: '#timeline-events-panel',
      tick: (prev?.tick ?? 0) + 1,
    }));
  };

  const firstVisibleErrorEventId = effectiveRsvpOpen
    ? filteredEvents.find((ev) => {
      const hasExplicitUserRsvp = ev.userRsvp !== undefined && ev.userRsvp !== null;
      if (ev.isReadOnly || !(isGuest || hasExplicitUserRsvp)) return false;
      return Boolean(rsvpManager.getRsvpState(ev.id).error);
    })?.id ?? null
    : null;

  return (
    <section className={`mx-auto max-w-4xl px-4 py-12 sm:px-6 lg:px-8 ${className}`} id={sectionId}>
      <div className="mb-8 flex flex-col items-center gap-4 text-center">
        <h2 className="type-h2 text-[var(--color-primary-text)]">{title}</h2>
        {headerAction && <div className="flex flex-wrap items-center justify-center gap-3">{headerAction}</div>}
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

      {/* ARIA Live Region for RSVP Notifications */}
      {rsvpManager.liveMessage && (
        <div role="status" aria-live="polite" className="sr-only" data-testid="rsvp-live-status">
          {rsvpManager.liveMessage}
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

      {/* Batch Coordination Action Bar */}
      {!readOnlyRsvps &&
        effectiveRsvpOpen &&
        (rsvpManager.dirtyCount > 0 ||
          rsvpManager.isBatchSubmitting ||
          rsvpManager.batchError ||
          rsvpManager.batchSuccessMessage) && (
        <div
          role="region"
          aria-label="RSVP batch coordination"
          className="mb-8 p-4 rounded-xl border bg-gray-50 dark:bg-gray-800/80 border-gray-200 dark:border-gray-700 shadow-sm flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4"
          data-testid="rsvp-batch-bar"
        >
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              {rsvpManager.dirtyCount > 0 ? (
                <span className="text-sm font-semibold text-[var(--color-primary-text)]">
                  {rsvpManager.dirtyCount} {rsvpManager.dirtyCount === 1 ? 'event has' : 'events have'} unsaved changes
                </span>
              ) : (
                <span
                  ref={batchStatusSummaryRef}
                  tabIndex={-1}
                  data-testid="rsvp-batch-status-summary"
                  className="text-sm font-semibold text-status-success-text rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {rsvpManager.batchSuccessMessage || 'All RSVPs up to date'}
                </span>
              )}
            </div>
            {rsvpManager.batchError && (
              <span
                role={firstVisibleErrorEventId === null ? 'alert' : undefined}
                className="text-xs text-rose-700 dark:text-rose-300"
              >
                {rsvpManager.batchError}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {rsvpManager.dirtyCount > 0 && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                busy={rsvpManager.isAnySubmitting}
                onClick={() => {
                  void handleBatchRsvpSubmit();
                }}
                className="px-4 py-2 h-auto bg-primary text-white font-semibold text-xs rounded-lg shadow hover:opacity-90 transition-opacity"
                data-testid="rsvp-save-all-button"
              >
                {rsvpManager.isBatchSubmitting ? 'Saving All...' : 'Save All modified events'}
              </Button>
            )}
            {rsvpManager.batchError && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                busy={rsvpManager.isAnySubmitting}
                onClick={() => {
                  void handleBatchRsvpSubmit();
                }}
                className="px-3 py-1.5 h-auto border border-rose-600 text-rose-700 dark:text-rose-300 font-semibold text-xs rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/20 transition-colors"
              >
                Retry Batch
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Timeline Event Cards or EmptyState */}
      <div
        ref={timelinePanelRef}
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
          <div className="relative border-l-2 border-primary/30 ml-4 sm:ml-8 pl-6 sm:pl-10 space-y-10">
            {filteredEvents.map((event) => {
              const calendarEvent =
                effectiveShowAddToCalendar && event.startTime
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
                    effectiveTimezone
                  )
                  : null;

              const fullEventLocation = joinEventLocations(event.locationName, event.location);
              const eventDirectionsUrl = fullEventLocation
                ? resolveDirectionsUrl({ directions: fullEventLocation })
                : undefined;

              const timeSlotStr = formatTimeSlot(event.startTime, event.endTime, effectiveTimezone);
              const dateHeaderStr = formatDateHeader(event.startTime, effectiveTimezone);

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
                      <div>
                        {dateHeaderStr && (
                          <p className="text-xs uppercase tracking-wider font-semibold text-[var(--color-primary-text)] dark:text-red-300 mb-1">
                            {dateHeaderStr}
                          </p>
                        )}
                        <div className="flex items-center gap-2">
                          <h3 className="text-2xl font-bold">{event.title}</h3>
                          {event.isPrivate && (
                            <span className="inline-flex items-center gap-1 text-xs font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200 border border-amber-300 dark:border-amber-700">
                              🔒 Private Event
                            </span>
                          )}
                        </div>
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
                          const tagColor = event.categoryColors?.[tag] || globalCategoryColors[tag] || globalCategoryColors[tag.toLowerCase()];
                          const tagBg = tagColor?.bg || tagColor?.accent || tagColor?.color || 'var(--schedule-tag-bg)';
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

                    {/* Inline Callout for Shared-Passcode Visitors to Unlock Household RSVPs */}
                    {(() => {
                      const hasExplicitUserRsvp =
                        event.userRsvp !== undefined && event.userRsvp !== null;
                      const canShowRsvp = !event.isReadOnly && (isGuest || hasExplicitUserRsvp);

                      if (readOnlyRsvps) {
                        if (!canShowRsvp) return null;
                        const savedRsvp = rsvpManager.getRsvpState(event.id).baseline;
                        if (savedRsvp.status === 'pending' && effectiveRsvpOpen) {
                          return null;
                        }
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

                      if (!canShowRsvp) {
                        return null;
                      }

                      const itemState = rsvpManager.getRsvpState(event.id);
                      const eventMealOptions = event.mealOptions ?? [];
                      const eventCustomQuestions = event.customQuestions ?? [];
                      const isRelationalHouseholdMode = effectiveHouseholdMembers.length > 0;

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
                        const savedPlusOnes =
                          savedRsvp.status === 'declined' ? 0 : savedRsvp.plusOneCount;
                        const savedPlusOneNames =
                          savedRsvp.status === 'declined'
                            ? []
                            : savedRsvp.plusOneNames.filter((n) => n.trim().length > 0);
                        const mealMap = new Map(eventMealOptions.map((m) => [m.id, m]));
                        const savedMealsSummary =
                          isRelationalHouseholdMode && Array.isArray(savedRsvp.memberRsvps)
                            ? effectiveHouseholdMembers
                              .map((member) => {
                                const mr = savedRsvp.memberRsvps?.find(
                                  (r) => r.householdMemberId === member.id
                                );
                                if (!mr || mr.status !== 'attending') return null;
                                const opt = mr.mealOptionId ? mealMap.get(mr.mealOptionId) : null;
                                return opt
                                  ? `${member.fullName}: ${opt.label}`
                                  : `${member.fullName}: Attending`;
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
                                      ? guestName || 'Primary Guest'
                                      : savedPlusOneNames[idx - 1] || `Plus-One #${idx}`;
                                  return `${who}: ${opt?.label || optId}`;
                                })
                                .filter(Boolean)
                                .join('; ')
                              : '';
                        const savedAnswersSummary =
                          savedRsvp.status === 'attending' && eventCustomQuestions.length > 0
                            ? eventCustomQuestions
                              .map((q) => {
                                const ans = savedRsvp.customAnswers[q.id];
                                return ans ? `${q.prompt}: ${ans}` : null;
                              })
                              .filter(Boolean)
                              .join('; ')
                            : '';

                        return (
                          <div
                            className="mb-6 p-4 rounded-xl border bg-gray-50 dark:bg-gray-800/80 border-gray-200 dark:border-gray-700 text-gray-900 dark:text-white"
                            data-testid={`rsvp-readonly-${event.id}`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                              <span className="font-bold text-sm">
                                Your Saved RSVP for {event.title}
                              </span>
                              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-gray-200 dark:bg-zinc-700 text-gray-700 dark:text-zinc-200">
                                RSVPs Closed
                              </span>
                            </div>
                            <dl className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                              <div>
                                <dt className="font-semibold text-gray-600 dark:text-gray-400 mb-1">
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
                                <dt className="font-semibold text-gray-600 dark:text-gray-400 mb-1">
                                  Plus-One Guests
                                </dt>
                                <dd className="font-medium text-gray-900 dark:text-zinc-100">
                                  {savedPlusOnes}
                                  {savedPlusOneNames.length > 0 && ` (${savedPlusOneNames.join(', ')})`}
                                </dd>
                              </div>
                              <div>
                                <dt className="font-semibold text-gray-600 dark:text-gray-400 mb-1">
                                  Dietary Notes
                                </dt>
                                <dd className="font-medium text-gray-900 dark:text-zinc-100">
                                  {savedRsvp.dietaryNotes ? savedRsvp.dietaryNotes : 'None noted'}
                                </dd>
                              </div>
                              {savedMealsSummary && (
                                <div className="sm:col-span-3">
                                  <dt className="font-semibold text-gray-600 dark:text-gray-400 mb-1">
                                    Entrée Selections
                                  </dt>
                                  <dd className="font-medium text-gray-900 dark:text-zinc-100">
                                    {savedMealsSummary}
                                  </dd>
                                </div>
                              )}
                              {savedAnswersSummary && (
                                <div className="sm:col-span-3">
                                  <dt className="font-semibold text-gray-600 dark:text-gray-400 mb-1">
                                    Additional Responses
                                  </dt>
                                  <dd className="font-medium text-gray-900 dark:text-zinc-100">
                                    {savedAnswersSummary}
                                  </dd>
                                </div>
                              )}
                            </dl>
                          </div>
                        );
                      }

                      const isControlDisabled = rsvpManager.isAnySubmitting || itemState.isSubmitting;
                      const isZeroPlusOneAllowance = resolvedMaxPlusOnes === 0;
                      const isDeclined = itemState.current.status === 'declined';
                      const isAttending = itemState.current.status === 'attending';
                      const isPlusOneNonTransientlyDisabled = isZeroPlusOneAllowance || isDeclined;
                      const plusOneMaxAttr =
                        typeof resolvedMaxPlusOnes === 'number'
                          ? Math.min(MAX_RSVP_PLUS_ONE_COUNT, Math.max(0, resolvedMaxPlusOnes))
                          : MAX_RSVP_PLUS_ONE_COUNT;
                      const attendingPlusOneCount =
                        isZeroPlusOneAllowance || !isAttending ? 0 : itemState.current.plusOneCount;
                      const attendingPartySize = isAttending ? 1 + attendingPlusOneCount : 0;
                      const hasCardOrBatchAlert = Boolean(itemState.error || rsvpManager.batchError);
                      const isPrimaryErrorAlertCard =
                        Boolean(itemState.error) && firstVisibleErrorEventId === event.id;
                      const statusFieldError = itemState.fieldErrors.status;
                      const plusOneFieldError = itemState.fieldErrors.plusOneCount;

                      if (isRelationalHouseholdMode) {
                        const memberRsvpList = Array.isArray(itemState.current.memberRsvps)
                          ? itemState.current.memberRsvps
                          : [];
                        const memberRsvpById = new Map(
                          memberRsvpList.map((mr) => [mr.householdMemberId, mr])
                        );
                        const relationalAttendingCount = effectiveHouseholdMembers.filter(
                          (m) => memberRsvpById.get(m.id)?.status === 'attending'
                        ).length;
                        const anyRelationalAttending = relationalAttendingCount > 0;

                        return (
                          <div
                            className={`mb-6 p-4 sm:p-5 rounded-xl border text-gray-900 dark:text-white transition-all ${
                              itemState.state === 'error'
                                ? 'bg-rose-50/50 dark:bg-rose-950/20 border-rose-300 dark:border-rose-800'
                                : itemState.isDirty
                                  ? 'bg-amber-50/50 dark:bg-amber-950/20 border-amber-300 dark:border-amber-700 ring-1 ring-amber-300 dark:ring-amber-700'
                                  : 'bg-gray-50 dark:bg-gray-800/80 border-gray-200 dark:border-gray-700'
                            }`}
                            data-testid={`rsvp-card-${event.id}`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  id={`rsvp-heading-${event.id}`}
                                  className="font-bold text-sm sm:text-base"
                                >
                                  Your RSVP for {event.title}
                                </span>
                                {itemState.isDirty && (
                                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200">
                                    Unsaved changes
                                  </span>
                                )}
                              </div>
                              <span
                                data-testid={`rsvp-attending-counter-${event.id}`}
                                className="inline-flex items-center rounded-full bg-white dark:bg-zinc-900 px-3 py-1 text-xs font-semibold text-gray-700 dark:text-zinc-200 border border-gray-200 dark:border-zinc-700"
                              >
                                {`${relationalAttendingCount} of ${effectiveHouseholdMembers.length} household ${
                                  effectiveHouseholdMembers.length === 1 ? 'guest' : 'guests'
                                } attending`}
                              </span>
                            </div>

                            <div className="overflow-x-auto mb-3 rounded-xl border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-900/60">
                              <table
                                className="w-full text-left border-collapse"
                                aria-labelledby={`rsvp-heading-${event.id}`}
                              >
                                <thead>
                                  <tr className="border-b border-gray-200 dark:border-zinc-700 bg-gray-100/80 dark:bg-zinc-800/80 text-[11px] font-bold uppercase tracking-wider text-gray-700 dark:text-zinc-200">
                                    <th scope="col" className="py-2.5 px-3 sm:px-4">
                                      Attendee &amp; Standing Profile
                                    </th>
                                    <th scope="col" className="py-2.5 px-3 sm:px-4">
                                      Response
                                    </th>
                                    {eventMealOptions.length > 0 && (
                                      <th scope="col" className="py-2.5 px-3 sm:px-4">
                                        Entrée Selection
                                      </th>
                                    )}
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-200/80 dark:divide-zinc-700/80">
                                  {effectiveHouseholdMembers.map((member) => {
                                    const mr = memberRsvpById.get(member.id);
                                    const memberStatus = mr?.status ?? 'pending';
                                    const memberMealId = mr?.mealOptionId ?? '';
                                    const memberStatusError =
                                      itemState.fieldErrors[`memberStatus.${member.id}`];
                                    const memberMealError =
                                      itemState.fieldErrors[`memberMeal.${member.id}`];
                                    const selectedMealObj = eventMealOptions.find(
                                      (m) => m.id === memberMealId
                                    );
                                    const mealSelectId = `rsvp-member-meal-${event.id}-${member.id}`;

                                    return (
                                      <tr
                                        key={member.id}
                                        data-testid={`rsvp-member-row-${event.id}-${member.id}`}
                                        className="align-top"
                                      >
                                        <TableRowHeader className="py-3 px-3 sm:px-4 font-normal">
                                          <div className="font-semibold text-xs sm:text-sm text-gray-900 dark:text-zinc-100">
                                            {member.fullName}
                                          </div>
                                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-gray-600 dark:text-zinc-300">
                                            <span className="font-medium">
                                              {formatHouseholdMemberRole(member.role)}
                                            </span>
                                            {member.role === 'CHILD' && (
                                              <span className="inline-flex items-center rounded bg-amber-100 dark:bg-amber-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700">
                                                Kids Meal
                                              </span>
                                            )}
                                            {member.dietaryNotes && member.dietaryNotes.trim() && (
                                              <span className="inline-flex items-center rounded bg-rose-50 dark:bg-rose-950/50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800">
                                                {member.dietaryNotes}
                                              </span>
                                            )}
                                          </div>
                                        </TableRowHeader>

                                        <td className="py-3 px-3 sm:px-4">
                                          <FormGroup
                                            state={memberStatusError ? 'error' : 'default'}
                                            busy={isControlDisabled}
                                            className="space-y-1"
                                          >
                                            <ToggleButtonGroup
                                              mode="radiogroup"
                                              aria-label={`Attendance for ${member.fullName} at ${event.title}`}
                                              aria-invalid={memberStatusError ? true : undefined}
                                              data-rsvp-status-invalid={
                                                memberStatusError ? 'true' : undefined
                                              }
                                              busy={isControlDisabled}
                                              value={
                                                memberStatus === 'pending' ? null : memberStatus
                                              }
                                              onChange={(st) =>
                                                rsvpManager.updateMemberRsvp(event.id, member.id, {
                                                  status: st,
                                                })
                                              }
                                              className="flex flex-wrap gap-1.5 bg-transparent dark:bg-transparent p-0 border-0 rounded-none"
                                              options={(['attending', 'declined'] as const).map(
                                                (st) => ({
                                                  value: st,
                                                  label: st === 'attending' ? 'Attending' : 'Declined',
                                                  className:
                                                    'px-2.5 py-1 rounded-lg text-xs font-semibold',
                                                  activeClassName:
                                                    st === 'attending'
                                                      ? 'bg-emerald-700 text-white border border-emerald-900 ring-2 ring-offset-1 ring-emerald-700 dark:ring-emerald-400 shadow-sm'
                                                      : 'bg-rose-700 text-white border border-rose-900 ring-2 ring-offset-1 ring-rose-700 dark:ring-rose-400 shadow-sm',
                                                  inactiveClassName:
                                                    'bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200 border border-gray-300 dark:border-gray-600 hover:bg-gray-100',
                                                })
                                              )}
                                            />
                                            {memberStatusError && (
                                              <FormMessage
                                                role={hasCardOrBatchAlert ? 'none' : undefined}
                                                className="mt-1"
                                              >
                                                {memberStatusError}
                                              </FormMessage>
                                            )}
                                          </FormGroup>
                                        </td>

                                        {eventMealOptions.length > 0 && (
                                          <td className="py-3 px-3 sm:px-4 min-w-[190px]">
                                            {memberStatus === 'attending' ? (
                                              <FormGroup
                                                required
                                                state={memberMealError ? 'error' : 'default'}
                                                busy={isControlDisabled}
                                                className="mb-0"
                                              >
                                                <Label htmlFor={mealSelectId} className="sr-only">
                                                  {`Entrée selection for ${member.fullName} at ${event.title}`}
                                                </Label>
                                                <Select
                                                  id={mealSelectId}
                                                  aria-label={`Entrée selection for ${member.fullName} at ${event.title}`}
                                                  busy={isControlDisabled}
                                                  value={memberMealId}
                                                  onChange={(e) => {
                                                    if (isControlDisabled) return;
                                                    rsvpManager.updateMemberRsvp(
                                                      event.id,
                                                      member.id,
                                                      { mealOptionId: e.target.value }
                                                    );
                                                  }}
                                                  style={{ borderRadius: '0.5rem' }}
                                                  className="h-auto px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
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
                                                  <p className="mt-1 text-[11px] leading-snug text-gray-600 dark:text-gray-300">
                                                    {selectedMealObj.description}
                                                  </p>
                                                )}
                                                {memberMealError && (
                                                  <FormMessage
                                                    role={hasCardOrBatchAlert ? 'none' : undefined}
                                                  >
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
                                          </td>
                                        )}
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>

                            {anyRelationalAttending && eventCustomQuestions.length > 0 && (
                              <div
                                className="mb-3 space-y-2.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900/60 p-3"
                                data-testid={`rsvp-questions-${event.id}`}
                              >
                                <p className="text-xs font-semibold text-gray-700 dark:text-gray-200">
                                  Additional RSVP Questions
                                </p>
                                <div className="space-y-2.5">
                                  {eventCustomQuestions.map((question) => {
                                    const qControlId = `rsvp-question-${event.id}-${question.id}`;
                                    const currentAnswer =
                                      itemState.current.customAnswers[question.id] ?? '';
                                    const questionFieldError =
                                      itemState.fieldErrors[`customAnswers.${question.id}`];

                                    return (
                                      <FormGroup
                                        key={question.id}
                                        required={question.required}
                                        state={questionFieldError ? 'error' : 'default'}
                                        busy={isControlDisabled}
                                      >
                                        <Label
                                          htmlFor={qControlId}
                                          className="text-xs font-medium text-gray-700 dark:text-gray-300 mb-1"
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
                                              rsvpManager.updateRsvp(event.id, {
                                                customAnswers: {
                                                  ...itemState.current.customAnswers,
                                                  [question.id]: e.target.value,
                                                },
                                              });
                                            }}
                                            style={{ borderRadius: '0.5rem' }}
                                            className="h-auto px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                                          >
                                            <option value="">Select an option...</option>
                                            {currentAnswer &&
                                              !question.options.includes(currentAnswer) && (
                                              <option value={currentAnswer}>
                                                {`${currentAnswer} (Unavailable — previously selected)`}
                                              </option>
                                            )}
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
                                              rsvpManager.updateRsvp(event.id, {
                                                customAnswers: {
                                                  ...itemState.current.customAnswers,
                                                  [question.id]: e.target.value,
                                                },
                                              });
                                            }}
                                            style={{ borderRadius: '0.5rem' }}
                                            className="h-auto px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                                          />
                                        )}
                                        {questionFieldError && (
                                          <FormMessage role={hasCardOrBatchAlert ? 'none' : undefined}>
                                            {questionFieldError}
                                          </FormMessage>
                                        )}
                                      </FormGroup>
                                    );
                                  })}
                                </div>
                              </div>
                            )}

                            <div className="mb-3">
                              <FormGroup busy={isControlDisabled}>
                                <Label
                                  htmlFor={`rsvp-dietary-notes-${event.id}`}
                                  className="text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1"
                                >
                                  Event-Specific Dietary / Catering Note (Optional)
                                </Label>
                                <Input
                                  id={`rsvp-dietary-notes-${event.id}`}
                                  type="text"
                                  sizeVariant="compact"
                                  placeholder="Standing allergies carry over automatically; add any event-specific note here"
                                  busy={isControlDisabled}
                                  value={itemState.current.dietaryNotes}
                                  onChange={(e) => {
                                    if (isControlDisabled) return;
                                    rsvpManager.updateRsvp(event.id, {
                                      dietaryNotes: e.target.value,
                                    });
                                  }}
                                  style={{ borderRadius: '0.5rem' }}
                                  className="h-auto px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                                />
                              </FormGroup>
                            </div>

                            <div className="flex flex-wrap justify-between items-center gap-2">
                              <Button
                                type="button"
                                variant="primary"
                                size="sm"
                                busy={isControlDisabled}
                                aria-label={
                                  itemState.isSubmitting
                                    ? `Submitting... Save RSVP for ${event.title}`
                                    : `Save RSVP for ${event.title}`
                                }
                                onClick={() => {
                                  void handleSingleRsvpSubmit(event.id);
                                }}
                                className="px-4 py-1.5 h-auto bg-primary text-white font-semibold text-xs rounded-lg shadow hover:opacity-90 transition-opacity"
                              >
                                {itemState.isSubmitting ? 'Submitting...' : 'Save RSVP'}
                              </Button>

                              {itemState.message && !itemState.error && (
                                <span className="text-xs font-medium text-status-success-text">
                                  {itemState.message}
                                </span>
                              )}
                            </div>

                            {itemState.error && (
                              <div
                                role={isPrimaryErrorAlertCard ? 'alert' : undefined}
                                className="mt-2 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between"
                              >
                                <span>{itemState.error}</span>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  busy={isControlDisabled}
                                  onClick={() => {
                                    void handleSingleRsvpSubmit(event.id);
                                  }}
                                  className="h-auto px-1 py-0.5 text-xs text-rose-700 dark:text-rose-300 underline font-medium hover:text-rose-800 dark:hover:text-rose-200 ml-2"
                                >
                                  Retry
                                </Button>
                              </div>
                            )}
                          </div>
                        );
                      }

                      return (
                        <div
                          className={`mb-6 p-4 rounded-xl border text-gray-900 dark:text-white transition-all ${
                            itemState.state === 'error'
                              ? 'bg-rose-50/50 dark:bg-rose-950/20 border-rose-300 dark:border-rose-800'
                              : itemState.isDirty
                                ? 'bg-amber-50/50 dark:bg-amber-950/20 border-amber-300 dark:border-amber-700 ring-1 ring-amber-300 dark:ring-amber-700'
                                : 'bg-gray-50 dark:bg-gray-800/80 border-gray-200 dark:border-gray-700'
                          }`}
                          data-testid={`rsvp-card-${event.id}`}
                        >
                          <div className="font-bold text-sm mb-2 flex justify-between items-center">
                            <div className="flex items-center gap-2">
                              <span id={`rsvp-heading-${event.id}`}>Your RSVP for {event.title}</span>
                              {itemState.isDirty && (
                                <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200">
                                  Unsaved changes
                                </span>
                              )}
                            </div>
                            {guestName && (
                              <span className="text-xs text-gray-600 dark:text-gray-300 font-normal">
                                Welcome, {guestName}
                              </span>
                            )}
                          </div>

                          <FormGroup
                            state={statusFieldError ? 'error' : 'default'}
                            busy={isControlDisabled}
                            className="mb-3"
                          >
                            <ToggleButtonGroup
                              mode="radiogroup"
                              aria-labelledby={`rsvp-heading-${event.id}`}
                              aria-invalid={statusFieldError ? true : undefined}
                              data-rsvp-status-invalid={statusFieldError ? 'true' : undefined}
                              busy={isControlDisabled}
                              value={
                                itemState.current.status === 'pending'
                                  ? null
                                  : itemState.current.status
                              }
                              onChange={(st) => rsvpManager.updateRsvp(event.id, { status: st })}
                              className="flex flex-wrap gap-2 bg-transparent dark:bg-transparent p-0 border-0 rounded-none"
                              options={(['attending', 'declined'] as const).map((st) => ({
                                value: st,
                                label: st,
                                className: 'px-3 py-1.5 rounded-lg text-xs font-semibold capitalize',
                                activeClassName:
                                  st === 'attending'
                                    ? 'bg-emerald-700 text-white border border-emerald-900 ring-2 ring-offset-1 ring-emerald-700 dark:ring-emerald-400 shadow-sm'
                                    : 'bg-rose-700 text-white border border-rose-900 ring-2 ring-offset-1 ring-rose-700 dark:ring-rose-400 shadow-sm',
                                inactiveClassName:
                                  'bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200 border border-gray-300 dark:border-gray-600 hover:bg-gray-100',
                              }))}
                            />
                            {statusFieldError && (
                              <FormMessage
                                role={hasCardOrBatchAlert ? 'none' : undefined}
                                className="mt-1"
                              >
                                {statusFieldError}
                              </FormMessage>
                            )}
                          </FormGroup>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
                            <FormGroup
                              state={plusOneFieldError ? 'error' : 'default'}
                              busy={isControlDisabled}
                            >
                              <Label
                                htmlFor={`rsvp-plus-one-${event.id}`}
                                className="text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1"
                              >
                                Plus-One Count
                                {typeof resolvedMaxPlusOnes === 'number' && (
                                  <span className="ml-1 font-normal text-gray-600 dark:text-gray-400">
                                    {resolvedMaxPlusOnes === 0
                                      ? '(No plus-ones allocated)'
                                      : `(Max ${resolvedMaxPlusOnes})`}
                                  </span>
                                )}
                              </Label>
                              <Input
                                id={`rsvp-plus-one-${event.id}`}
                                type="number"
                                sizeVariant="compact"
                                min={0}
                                max={plusOneMaxAttr}
                                disabled={isPlusOneNonTransientlyDisabled}
                                busy={isControlDisabled}
                                value={
                                  isPlusOneNonTransientlyDisabled
                                    ? 0
                                    : itemState.current.plusOneCount
                                }
                                onChange={(e) => {
                                  if (isPlusOneNonTransientlyDisabled || isControlDisabled) return;
                                  rsvpManager.updateRsvp(event.id, {
                                    ...(itemState.current.status === 'pending'
                                      ? { status: 'attending' }
                                      : {}),
                                    plusOneCount: Math.max(0, parseInt(e.target.value, 10) || 0),
                                  });
                                }}
                                style={{ borderRadius: '0.5rem' }}
                                className="h-auto px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                              />
                              {plusOneFieldError && (
                                <FormMessage role={hasCardOrBatchAlert ? 'none' : undefined}>
                                  {plusOneFieldError}
                                </FormMessage>
                              )}
                            </FormGroup>

                            <FormGroup busy={isControlDisabled}>
                              <Label
                                htmlFor={`rsvp-dietary-notes-${event.id}`}
                                className="text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1"
                              >
                                Dietary Requirements / Notes
                              </Label>
                              <Input
                                id={`rsvp-dietary-notes-${event.id}`}
                                type="text"
                                sizeVariant="compact"
                                placeholder="e.g. Vegetarian, Nut allergy"
                                busy={isControlDisabled}
                                value={itemState.current.dietaryNotes}
                                onChange={(e) => {
                                  if (isControlDisabled) return;
                                  rsvpManager.updateRsvp(event.id, {
                                    dietaryNotes: e.target.value,
                                  });
                                }}
                                style={{ borderRadius: '0.5rem' }}
                                className="h-auto px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                              />
                            </FormGroup>
                          </div>

                          {/* Conditional Plus-One Name Inputs for Attending Guests */}
                          {isAttending && attendingPlusOneCount > 0 && (
                            <div
                              className="mb-3 space-y-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white/70 dark:bg-gray-900/40 p-3"
                              data-testid={`rsvp-plus-one-names-${event.id}`}
                            >
                              <p className="text-xs font-semibold text-gray-700 dark:text-gray-200">
                                Plus-One Guest {attendingPlusOneCount === 1 ? 'Name' : 'Names'}
                              </p>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                {Array.from({ length: attendingPlusOneCount }, (_, idx) => {
                                  const nameInputId = `rsvp-plus-one-name-${event.id}-${idx}`;
                                  const nameFieldError =
                                    itemState.fieldErrors[`plusOneNames.${idx}`];
                                  return (
                                    <FormGroup
                                      key={nameInputId}
                                      state={nameFieldError ? 'error' : 'default'}
                                      busy={isControlDisabled}
                                    >
                                      <Label
                                        htmlFor={nameInputId}
                                        className="text-xs font-medium text-gray-700 dark:text-gray-300 mb-1"
                                      >
                                        {attendingPlusOneCount === 1
                                          ? 'Plus-One Full Name'
                                          : `Plus-One #${idx + 1} Full Name`}
                                      </Label>
                                      <Input
                                        id={nameInputId}
                                        type="text"
                                        sizeVariant="compact"
                                        required
                                        placeholder="e.g. Jordan Taylor"
                                        busy={isControlDisabled}
                                        value={itemState.current.plusOneNames[idx] ?? ''}
                                        onChange={(e) => {
                                          if (isControlDisabled) return;
                                          const nextNames = Array.from(
                                            { length: attendingPlusOneCount },
                                            (__, nIdx) =>
                                              nIdx === idx
                                                ? e.target.value
                                                : (itemState.current.plusOneNames[nIdx] ?? '')
                                          );
                                          rsvpManager.updateRsvp(event.id, {
                                            plusOneNames: nextNames,
                                          });
                                        }}
                                        style={{ borderRadius: '0.5rem' }}
                                        className="h-auto px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                                      />
                                      {nameFieldError && (
                                        <FormMessage role={hasCardOrBatchAlert ? 'none' : undefined}>
                                          {nameFieldError}
                                        </FormMessage>
                                      )}
                                    </FormGroup>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {/* Conditional Per-Attendee Meal Selectors for Attending Guests */}
                          {isAttending && eventMealOptions.length > 0 && (
                            <div
                              className="mb-3 space-y-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white/70 dark:bg-gray-900/40 p-3"
                              data-testid={`rsvp-meals-${event.id}`}
                            >
                              <p className="text-xs font-semibold text-gray-700 dark:text-gray-200">
                                Entrée Selections{' '}
                                <span
                                  aria-hidden="true"
                                  className="text-[var(--form-error-text,var(--color-error-text,#dc2626))]"
                                >
                                  *
                                </span>
                              </p>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                {Array.from({ length: attendingPartySize }, (_, attendeeIdx) => {
                                  const selectId = `rsvp-meal-${event.id}-${attendeeIdx}`;
                                  const attendeeLabel =
                                    attendeeIdx === 0
                                      ? guestName || 'Primary Guest'
                                      : (itemState.current.plusOneNames[attendeeIdx - 1] ?? '').trim() ||
                                        `Plus-One #${attendeeIdx}`;
                                  const selectedMealId =
                                    itemState.current.mealSelections[attendeeIdx] ?? '';
                                  const selectedMealObj = eventMealOptions.find(
                                    (m) => m.id === selectedMealId
                                  );
                                  const mealFieldError =
                                    itemState.fieldErrors[`mealSelections.${attendeeIdx}`];

                                  return (
                                    <FormGroup
                                      key={selectId}
                                      required
                                      state={mealFieldError ? 'error' : 'default'}
                                      busy={isControlDisabled}
                                    >
                                      <Label
                                        htmlFor={selectId}
                                        className="text-xs font-medium text-gray-700 dark:text-gray-300 mb-1"
                                      >
                                        {`Entrée for ${attendeeLabel}`}
                                      </Label>
                                      <Select
                                        id={selectId}
                                        busy={isControlDisabled}
                                        value={selectedMealId}
                                        onChange={(e) => {
                                          if (isControlDisabled) return;
                                          const nextMeals = Array.from(
                                            { length: attendingPartySize },
                                            (__, mIdx) =>
                                              mIdx === attendeeIdx
                                                ? e.target.value
                                                : (itemState.current.mealSelections[mIdx] ?? '')
                                          );
                                          rsvpManager.updateRsvp(event.id, {
                                            mealSelections: nextMeals,
                                          });
                                        }}
                                        style={{ borderRadius: '0.5rem' }}
                                        className="h-auto px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                                      >
                                        <option value="">Select an entrée...</option>
                                        {selectedMealId && !selectedMealObj && (
                                          <option value={selectedMealId}>
                                            {`${selectedMealId} (Unavailable — previously selected)`}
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
                                        <p className="mt-1 text-[11px] text-gray-600 dark:text-gray-400">
                                          {selectedMealObj.description}
                                        </p>
                                      )}
                                      {mealFieldError && (
                                        <FormMessage role={hasCardOrBatchAlert ? 'none' : undefined}>
                                          {mealFieldError}
                                        </FormMessage>
                                      )}
                                    </FormGroup>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {/* Conditional Custom RSVP Prompts for Attending Guests */}
                          {isAttending && eventCustomQuestions.length > 0 && (
                            <div
                              className="mb-3 space-y-2.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white/70 dark:bg-gray-900/40 p-3"
                              data-testid={`rsvp-questions-${event.id}`}
                            >
                              <p className="text-xs font-semibold text-gray-700 dark:text-gray-200">
                                Additional RSVP Questions
                              </p>
                              <div className="space-y-2.5">
                                {eventCustomQuestions.map((question) => {
                                  const qControlId = `rsvp-question-${event.id}-${question.id}`;
                                  const currentAnswer =
                                    itemState.current.customAnswers[question.id] ?? '';
                                  const questionFieldError =
                                    itemState.fieldErrors[`customAnswers.${question.id}`];

                                  return (
                                    <FormGroup
                                      key={question.id}
                                      required={question.required}
                                      state={questionFieldError ? 'error' : 'default'}
                                      busy={isControlDisabled}
                                    >
                                      <Label
                                        htmlFor={qControlId}
                                        className="text-xs font-medium text-gray-700 dark:text-gray-300 mb-1"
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
                                            rsvpManager.updateRsvp(event.id, {
                                              customAnswers: {
                                                ...itemState.current.customAnswers,
                                                [question.id]: e.target.value,
                                              },
                                            });
                                          }}
                                          style={{ borderRadius: '0.5rem' }}
                                          className="h-auto px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                                        >
                                          <option value="">Select an option...</option>
                                          {currentAnswer && !question.options.includes(currentAnswer) && (
                                            <option value={currentAnswer}>
                                              {`${currentAnswer} (Unavailable — previously selected)`}
                                            </option>
                                          )}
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
                                            rsvpManager.updateRsvp(event.id, {
                                              customAnswers: {
                                                ...itemState.current.customAnswers,
                                                [question.id]: e.target.value,
                                              },
                                            });
                                          }}
                                          style={{ borderRadius: '0.5rem' }}
                                          className="h-auto px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                                        />
                                      )}
                                      {questionFieldError && (
                                        <FormMessage role={hasCardOrBatchAlert ? 'none' : undefined}>
                                          {questionFieldError}
                                        </FormMessage>
                                      )}
                                    </FormGroup>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          <div className="flex justify-between items-center">
                            <Button
                              type="button"
                              variant="primary"
                              size="sm"
                              busy={isControlDisabled}
                              aria-label={
                                itemState.isSubmitting
                                  ? `Submitting... Save RSVP for ${event.title}`
                                  : `Save RSVP for ${event.title}`
                              }
                              onClick={() => {
                                void handleSingleRsvpSubmit(event.id);
                              }}
                              className="px-4 py-1.5 h-auto bg-primary text-white font-semibold text-xs rounded-lg shadow hover:opacity-90 transition-opacity"
                            >
                              {itemState.isSubmitting ? 'Submitting...' : 'Save RSVP'}
                            </Button>

                            {itemState.message && !itemState.error && (
                              <span className="text-xs font-medium text-status-success-text">
                                {itemState.message}
                              </span>
                            )}
                          </div>

                          {itemState.error && (
                            <div
                              role={isPrimaryErrorAlertCard ? 'alert' : undefined}
                              className="mt-2 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between"
                            >
                              <span>{itemState.error}</span>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                busy={isControlDisabled}
                                onClick={() => {
                                  void handleSingleRsvpSubmit(event.id);
                                }}
                                className="h-auto px-1 py-0.5 text-xs text-rose-700 dark:text-rose-300 underline font-medium hover:text-rose-800 dark:hover:text-rose-200 ml-2"
                              >
                                Retry
                              </Button>
                            </div>
                          )}
                        </div>
                      );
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
        )}
      </div>
    </section>
  );
}
