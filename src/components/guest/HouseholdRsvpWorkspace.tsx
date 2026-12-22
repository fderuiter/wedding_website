'use client';

import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import EmptyState from '@/components/EmptyState';
import { useGuestHelp } from '@/components/guest/GuestHelpModal';
import ExportScheduleDropdown from '@/components/schedule/ExportScheduleDropdown';
import type { ScheduleRsvpStatusInfo } from '@/components/schedule/InteractiveTimeline';
import { useTheme } from '@/components/ThemeProvider';
import { Button } from '@/components/ui/Button';
import { focusFirstInvalidControl } from '@/components/ui/forms';
import { Icon } from '@/components/ui/Icon';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import type { SubEventRsvpPartyMemberUpdate } from '@/features/sub-events';
import { useFocusHandoff } from '@/hooks/useFocusHandoff';
import type {
  GuestHouseholdMemberItem,
  GuestPartyRosterMemberInput,
} from '@/hooks/useGuestAddressPortal';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import {
  useScheduleRsvpManager,
  type ScheduleHouseholdMember,
} from '@/hooks/useScheduleRsvpManager';
import { withBasePath } from '@/lib/basePath';
import type { GuestScheduleBootstrapSnapshot } from '@/types/guestBootstrap';
import { isValidScheduleEventWindow } from '@/utils/calendar';
import {
  getRsvpWorkspaceStorageKey,
  safeReadSessionJson,
  safeWriteSessionJson,
  setGuestSurfaceDirty,
  useGuestBeforeUnloadGuard,
} from '@/utils/guestDraftSync';
import { subscribeGuestSessionChanged } from '@/utils/guestSessionEvents';
import {
  DEFAULT_RSVP_CLOSED_MESSAGE,
  sanitizeRsvpClosedMessage,
} from '@/utils/rsvpDeadline';
import {
  isPlaceholderPlusOneName,
  type RsvpDraftData,
  type RsvpDraftPatchInput,
} from '@/utils/rsvpPromptsRuntime';
import {
  validateOptionalContactEmail,
  validateOptionalContactPhone,
} from '@/utils/contactValidation';
import {
  buildPartyMemberDrafts,
  cleanPlusOneNamesList,
  groupWorkspaceEventsByDay,
  hasSavedAttendingResponse,
  isPartyMemberDraftDirty,
  mapRawEventsToWorkspaceItems,
  toCleanMemberFullName,
  toScheduleHouseholdMembers,
} from './rsvp-workspace/helpers';
import type {
  PartyDraftEditableField,
  PartyMemberContactErrors,
  PartyMemberDraft,
  WorkspaceEventItem,
} from './rsvp-workspace/types';
import { RsvpConfirmationReceiptCard } from './rsvp-workspace/RsvpConfirmationReceiptCard';
import { WorkspaceEventCard } from './rsvp-workspace/WorkspaceEventCard';
import { WorkspacePartyRail } from './rsvp-workspace/WorkspacePartyRail';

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
  rosterError?: string | null;
  onClearRosterError?: () => void;
  onSubmitted?: () => void;
}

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
  rosterError = null,
  onClearRosterError,
  onSubmitted,
}: HouseholdRsvpWorkspaceProps) {
  const theme = useTheme();
  const surfaceId = useId();
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const receiptCardRef = useRef<HTMLElement | null>(null);
  const receiptHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const eventsSectionRef = useRef<HTMLElement | null>(null);
  const eventsHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const isMountedRef = useRef(true);
  const isInternalRosterSaveRef = useRef(false);
  const hasLoadedScheduleOnceRef = useRef(Boolean(initialSchedule));
  const { requestFocusHandoff } = useFocusHandoff();
  const prefersReducedMotion = useReducedMotion();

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
  const [partyContactErrors, setPartyContactErrors] = useState<
    Record<string, PartyMemberContactErrors>
  >({});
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
  const [apiShowAddToCalendar, setApiShowAddToCalendar] = useState<boolean | undefined>(() =>
    typeof initialSchedule?.showAddToCalendar === 'boolean'
      ? initialSchedule.showAddToCalendar
      : undefined
  );
  const [hasResolvedStatus, setHasResolvedStatus] = useState<boolean>(Boolean(initialSchedule));

  const [draftSyncStatus, setDraftSyncStatus] = useState<string | null>(null);
  const [validationAttemptSeq, setValidationAttemptSeq] = useState(0);
  const [isReceiptCollapsed, setIsReceiptCollapsed] = useState(false);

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
  const effectiveShowAddToCalendar =
    theme.showAddToCalendar !== false && apiShowAddToCalendar !== false;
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
            email:
              member.role !== 'CHILD' && override.email !== undefined
                ? override.email
                : member.email,
            phone:
              member.role !== 'CHILD' && override.phone !== undefined
                ? override.phone
                : member.phone,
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
      showAddToCalendar?: boolean;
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
      if (typeof params.showAddToCalendar === 'boolean') {
        setApiShowAddToCalendar(params.showAddToCalendar);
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
              partyMembers: chosenDraft.partyMembers ?? null,
              events: chosenDraft.events ?? null,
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
        showAddToCalendar:
          typeof json.showAddToCalendar === 'boolean' ? json.showAddToCalendar : undefined,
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

  const { eventsMap: rsvpEventsMap, getRsvpState } = rsvpManager;
  const hasPendingInvitedEventResponses = useMemo(() => {
    if (invitedEvents.length === 0) return false;
    return invitedEvents.some((ev) => {
      const st = rsvpEventsMap[ev.id] ?? getRsvpState(ev.id);
      if (isRelationalMode && Array.isArray(st.current.memberRsvps)) {
        return partyDrafts.some((member) => {
          const mr = st.current.memberRsvps?.find((r) => r.householdMemberId === member.id);
          return !mr || mr.status === 'pending';
        });
      }
      return st.current.status === 'pending';
    });
  }, [getRsvpState, invitedEvents, isRelationalMode, partyDrafts, rsvpEventsMap]);

  const isAllRsvpsSaved =
    effectiveRsvpOpen &&
    invitedEvents.length > 0 &&
    !isWorkspaceDirty &&
    !hasPendingInvitedEventResponses;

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
          ...(m.role !== 'CHILD' ? { email: m.email, phone: m.phone } : {}),
          dietaryNotes: m.dietaryNotes,
        }))
        : undefined;

    const hasDirtyEvents = Object.keys(dirtyEvents).length > 0;
    if (!partyMembersPatch && !hasDirtyEvents) {
      return null;
    }

    return {
      partyMembers: partyMembersPatch ?? null,
      events: hasDirtyEvents ? dirtyEvents : null,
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
      !effectiveRsvpOpen
    ) {
      if (serverDraftTimerRef.current !== null) {
        clearTimeout(serverDraftTimerRef.current);
        serverDraftTimerRef.current = null;
      }
      return;
    }

    let cancelled = false;
    const MAX_SYNC_RETRIES = 3;
    const BASE_RETRY_DELAY_MS = 1200;

    if (!currentDraftPatch) {
      if (serverDraftTimerRef.current !== null) {
        clearTimeout(serverDraftTimerRef.current);
        serverDraftTimerRef.current = null;
      }
      if (!lastServerSyncedJsonRef.current) {
        return;
      }
      const expectedEpoch = draftSyncEpochRef.current;
      const scheduleClear = (delayMs: number, retryAttempt: number) => {
        if (serverDraftTimerRef.current !== null) {
          clearTimeout(serverDraftTimerRef.current);
        }
        serverDraftTimerRef.current = setTimeout(async () => {
          serverDraftTimerRef.current = null;
          if (
            cancelled ||
            !isMountedRef.current ||
            expectedEpoch !== draftSyncEpochRef.current ||
            hydratedCodeRef.current !== normalizedInviteKey ||
            !lastServerSyncedJsonRef.current
          ) {
            return;
          }
          try {
            const res = await fetch(withBasePath('/api/rsvp/draft'), {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ clearWorkspace: true }),
            });
            if (
              cancelled ||
              !isMountedRef.current ||
              expectedEpoch !== draftSyncEpochRef.current ||
              hydratedCodeRef.current !== normalizedInviteKey
            ) {
              return;
            }
            if (res && res.ok) {
              lastServerSyncedJsonRef.current = '';
              setDraftSyncStatus(null);
              onDraftStatusChangeRef.current?.(null);
              return;
            }
            const isNonRetryableStatus =
              Boolean(res) &&
              typeof res.status === 'number' &&
              res.status >= 400 &&
              res.status < 500 &&
              res.status !== 429;
            if (!isNonRetryableStatus && retryAttempt < MAX_SYNC_RETRIES) {
              scheduleClear(BASE_RETRY_DELAY_MS * 2 ** retryAttempt, retryAttempt + 1);
            }
          } catch {
            if (
              !cancelled &&
              isMountedRef.current &&
              expectedEpoch === draftSyncEpochRef.current &&
              hydratedCodeRef.current === normalizedInviteKey &&
              retryAttempt < MAX_SYNC_RETRIES
            ) {
              scheduleClear(BASE_RETRY_DELAY_MS * 2 ** retryAttempt, retryAttempt + 1);
            }
          }
        }, delayMs);
      };

      scheduleClear(600, 0);

      return () => {
        cancelled = true;
        if (serverDraftTimerRef.current !== null) {
          clearTimeout(serverDraftTimerRef.current);
          serverDraftTimerRef.current = null;
        }
      };
    }

    const patchSnapshot = currentDraftPatch;
    const expectedEpoch = draftSyncEpochRef.current;
    const schedulePatch = (delayMs: number, retryAttempt: number) => {
      if (serverDraftTimerRef.current !== null) {
        clearTimeout(serverDraftTimerRef.current);
      }
      serverDraftTimerRef.current = setTimeout(async () => {
        serverDraftTimerRef.current = null;
        if (
          cancelled ||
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
            cancelled ||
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
            return;
          }
          setDraftSyncStatus(null);
          onDraftStatusChangeRef.current?.(null);
          const isNonRetryableStatus =
            Boolean(res) &&
            typeof res.status === 'number' &&
            res.status >= 400 &&
            res.status < 500 &&
            res.status !== 429;
          if (!isNonRetryableStatus && retryAttempt < MAX_SYNC_RETRIES) {
            schedulePatch(BASE_RETRY_DELAY_MS * 2 ** retryAttempt, retryAttempt + 1);
          }
        } catch {
          if (
            !cancelled &&
            isMountedRef.current &&
            expectedEpoch === draftSyncEpochRef.current &&
            hydratedCodeRef.current === normalizedInviteKey
          ) {
            setDraftSyncStatus(null);
            onDraftStatusChangeRef.current?.(null);
            if (retryAttempt < MAX_SYNC_RETRIES) {
              schedulePatch(BASE_RETRY_DELAY_MS * 2 ** retryAttempt, retryAttempt + 1);
            }
          }
        }
      }, delayMs);
    };

    schedulePatch(600, 0);

    return () => {
      cancelled = true;
      if (serverDraftTimerRef.current !== null) {
        clearTimeout(serverDraftTimerRef.current);
        serverDraftTimerRef.current = null;
      }
    };
  }, [currentDraftPatch, effectiveRsvpOpen, normalizedInviteKey]);

  const appliedInitialScheduleRef = useRef<GuestScheduleBootstrapSnapshot | null>(null);
  const retryRsvpButtonRef = useRef<HTMLButtonElement | null>(null);
  const errorBannerRef = useRef<HTMLDivElement | null>(null);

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
      showAddToCalendar:
        typeof initialSchedule.showAddToCalendar === 'boolean'
          ? initialSchedule.showAddToCalendar
          : undefined,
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

  // Focus first invalid control deterministically after validation error commit,
  // or hand focus to the server-error retry button / banner when no invalid control exists.
  useEffect(() => {
    if (validationAttemptSeq === 0) return;
    if (workspaceRef.current) {
      const focused = focusFirstInvalidControl(workspaceRef.current);
      if (!focused) {
        if (retryRsvpButtonRef.current && !retryRsvpButtonRef.current.disabled) {
          retryRsvpButtonRef.current.focus();
        } else if (errorBannerRef.current) {
          errorBannerRef.current.focus();
        } else {
          requestFocusHandoff(() => retryRsvpButtonRef.current ?? errorBannerRef.current);
        }
      }
    }
  }, [requestFocusHandoff, validationAttemptSeq]);

  const updatePartyDraft = useCallback(
    (memberId: string, field: PartyDraftEditableField, value: string) => {
      clearBatchFeedback();
      onClearRosterError?.();
      if (field === 'fullName') {
        setPartyFieldErrors((prev) => {
          if (!prev[memberId]) return prev;
          const next = { ...prev };
          delete next[memberId];
          return next;
        });
      } else if (field === 'email' || field === 'phone') {
        setPartyContactErrors((prev) => {
          const existing = prev[memberId];
          if (!existing || !existing[field]) return prev;
          const updated: PartyMemberContactErrors = { ...existing };
          delete updated[field];
          const next = { ...prev };
          if (updated.email || updated.phone) {
            next[memberId] = updated;
          } else {
            delete next[memberId];
          }
          return next;
        });
      }
      const nextDrafts = partyDraftsRef.current.map((m) =>
        m.id === memberId ? { ...m, [field]: value } : m
      );
      partyDraftsRef.current = nextDrafts;
      setPartyDrafts(nextDrafts);
      syncHouseholdMembers(toScheduleHouseholdMembers(nextDrafts));
    },
    [clearBatchFeedback, onClearRosterError, syncHouseholdMembers]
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
    const nextContactErrors: Record<string, PartyMemberContactErrors> = {};
    const memberIdsToExpand: string[] = [];
    for (const member of partyDrafts) {
      const trimmed = member.fullName.trim();
      if (member.role !== 'PLUS_ONE' && !trimmed) {
        nextErrors[member.id] = 'Please enter a full name for this household member.';
        memberIdsToExpand.push(member.id);
      } else if (trimmed && isPlaceholderPlusOneName(trimmed)) {
        nextErrors[member.id] =
          'Please enter a real full name instead of a placeholder like "Plus-One #1".';
        if (member.role !== 'PLUS_ONE') {
          memberIdsToExpand.push(member.id);
        }
      }
      if (member.role !== 'CHILD' && member.role !== 'PLUS_ONE') {
        const emailError = validateOptionalContactEmail(member.email);
        const phoneError = validateOptionalContactPhone(member.phone);
        if (emailError || phoneError) {
          nextContactErrors[member.id] = {
            ...(emailError ? { email: emailError } : {}),
            ...(phoneError ? { phone: phoneError } : {}),
          };
          memberIdsToExpand.push(member.id);
        }
      }
    }
    if (Object.keys(nextErrors).length > 0 || Object.keys(nextContactErrors).length > 0) {
      setPartyFieldErrors(nextErrors);
      setPartyContactErrors(nextContactErrors);
      if (memberIdsToExpand.length > 0) {
        setExpandedMemberIds((prev) => {
          const next = { ...prev };
          for (const id of memberIdsToExpand) {
            next[id] = true;
          }
          return next;
        });
      }
      setValidationAttemptSeq((s) => s + 1);
      return;
    }
    setPartyFieldErrors({});
    setPartyContactErrors({});

    const rosterPayload: GuestPartyRosterMemberInput[] = partyDrafts
      .filter(
        (m) =>
          m.role !== 'PLUS_ONE' ||
          m.fullName.trim().length > 0 ||
          m.dietaryNotes.trim() !== m.baselineDietaryNotes.trim()
      )
      .map((m) => ({
        id: m.id,
        fullName: m.fullName.trim(),
        ...(m.role === 'CHILD'
          ? { email: null, phone: null }
          : m.role !== 'PLUS_ONE'
            ? {
              email: m.email.trim() || null,
              phone: m.phone.trim() || null,
            }
            : {}),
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

  const handleSubmitSingle = useCallback(
    async (subEventId: string) => {
      if (!effectiveRsvpOpen || rsvpManager.isAnySubmitting) return;

      const nextPartyErrors: Record<string, string> = {};
      const nextContactErrors: Record<string, PartyMemberContactErrors> = {};
      const memberIdsToExpand: string[] = [];
      const externalIssues: string[] = [];

      if (isRelationalMode) {
        const targetState =
          rsvpManager.eventsMap[subEventId] ?? rsvpManager.getRsvpState(subEventId);
        for (const member of partyDrafts) {
          const trimmedName = member.fullName.trim();
          const mr = targetState.current.memberRsvps?.find(
            (r) => r.householdMemberId === member.id
          );
          const isAttendingThisEvent = mr?.status === 'attending';

          if (member.role === 'PLUS_ONE') {
            if (trimmedName && isPlaceholderPlusOneName(trimmedName)) {
              nextPartyErrors[member.id] =
                'Please enter a real full name instead of a placeholder like "Plus-One #1".';
              externalIssues.push("Plus-One companion's full name in Household Party");
            } else if (isAttendingThisEvent && !trimmedName) {
              nextPartyErrors[member.id] =
                'Please enter the full name for your attending plus-one guest.';
            }
          } else if (!trimmedName) {
            nextPartyErrors[member.id] = 'Please enter a full name for this household member.';
            externalIssues.push('household member full name in Household Party');
            memberIdsToExpand.push(member.id);
          } else if (isPlaceholderPlusOneName(trimmedName)) {
            nextPartyErrors[member.id] =
              'Please enter a real full name instead of a placeholder like "Plus-One #1".';
            externalIssues.push('household member full name in Household Party');
            memberIdsToExpand.push(member.id);
          }

          if (member.role !== 'CHILD' && member.role !== 'PLUS_ONE') {
            const emailError = validateOptionalContactEmail(member.email);
            const phoneError = validateOptionalContactPhone(member.phone);
            if (emailError || phoneError) {
              nextContactErrors[member.id] = {
                ...(emailError ? { email: emailError } : {}),
                ...(phoneError ? { phone: phoneError } : {}),
              };
              memberIdsToExpand.push(member.id);
              const memberLabel = trimmedName || 'household member';
              if (emailError) {
                externalIssues.push(`${memberLabel}'s email address in Household Party`);
              }
              if (phoneError) {
                externalIssues.push(`${memberLabel}'s phone number in Household Party`);
              }
            }
          }
        }
      }

      setPartyFieldErrors(nextPartyErrors);
      setPartyContactErrors(nextContactErrors);
      if (memberIdsToExpand.length > 0) {
        setExpandedMemberIds((prev) => {
          const next = { ...prev };
          for (const id of memberIdsToExpand) {
            next[id] = true;
          }
          return next;
        });
      }

      const partyMembersForSubmit: SubEventRsvpPartyMemberUpdate[] | undefined = isRelationalMode
        ? partyDrafts
          .filter((m) => {
            const trimmedName = m.fullName.trim();
            if (trimmedName && isPlaceholderPlusOneName(trimmedName)) {
              return false;
            }
            if (m.role === 'PLUS_ONE' && !trimmedName) {
              return m.dietaryNotes.trim() !== m.baselineDietaryNotes.trim();
            }
            if (!trimmedName) {
              return false;
            }
            return (
              isPartyMemberDraftDirty(m) || (m.role === 'PLUS_ONE' && Boolean(trimmedName))
            );
          })
          .map((m) => ({
            id: m.id,
            fullName: m.fullName.trim(),
            ...(m.role !== 'CHILD' && m.role !== 'PLUS_ONE'
              ? {
                email: m.email.trim() || null,
                phone: m.phone.trim() || null,
              }
              : {}),
            dietaryNotes: m.dietaryNotes.trim() || null,
          }))
        : undefined;

      const ok = await rsvpManager.submitSingle(subEventId, {
        partyMembers: partyMembersForSubmit,
        externalIssues,
      });

      if (!ok) {
        setValidationAttemptSeq((s) => s + 1);
        return;
      }

      const otherDirtyEventsRemain = Object.entries(rsvpManager.eventsMap).some(
        ([id, st]) => id !== subEventId && st.isDirty
      );
      if (!otherDirtyEventsRemain) {
        cancelPendingDraftTimers();
        safeWriteSessionJson(storageKey, null);
        lastServerSyncedJsonRef.current = '';
        setDraftSyncStatus(null);
        onDraftStatusChangeRef.current?.(null);
      }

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

      setIsReceiptCollapsed(false);
      const scrollBehavior: ScrollBehavior = prefersReducedMotion ? 'auto' : 'smooth';
      requestFocusHandoff(
        () => {
          receiptCardRef.current?.scrollIntoView?.({ behavior: scrollBehavior, block: 'nearest' });
          return receiptHeadingRef.current;
        },
        { preventScroll: true }
      );
      onSubmitted?.();
    },
    [
      cancelPendingDraftTimers,
      effectiveRsvpOpen,
      isRelationalMode,
      legacyStandingDietary,
      onSubmitted,
      partyDrafts,
      prefersReducedMotion,
      requestFocusHandoff,
      rsvpManager,
      storageKey,
    ]
  );

  const handleSubmitSingleClick = useCallback(
    (subEventId: string) => {
      void handleSubmitSingle(subEventId);
    },
    [handleSubmitSingle]
  );

  const handleSubmitAll = useCallback(async () => {
    if (!effectiveRsvpOpen || rsvpManager.isAnySubmitting) return;

    const nextPartyErrors: Record<string, string> = {};
    const nextContactErrors: Record<string, PartyMemberContactErrors> = {};
    const memberIdsToExpand: string[] = [];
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
          memberIdsToExpand.push(member.id);
        } else if (isPlaceholderPlusOneName(trimmedName)) {
          nextPartyErrors[member.id] =
            'Please enter a real full name instead of a placeholder like "Plus-One #1".';
          externalIssues.push('household member full name in Household Party');
          memberIdsToExpand.push(member.id);
        }

        if (member.role !== 'CHILD' && member.role !== 'PLUS_ONE') {
          const emailError = validateOptionalContactEmail(member.email);
          const phoneError = validateOptionalContactPhone(member.phone);
          if (emailError || phoneError) {
            nextContactErrors[member.id] = {
              ...(emailError ? { email: emailError } : {}),
              ...(phoneError ? { phone: phoneError } : {}),
            };
            memberIdsToExpand.push(member.id);
            const memberLabel = trimmedName || 'household member';
            if (emailError) {
              externalIssues.push(`${memberLabel}'s email address in Household Party`);
            }
            if (phoneError) {
              externalIssues.push(`${memberLabel}'s phone number in Household Party`);
            }
          }
        }
      }
    }

    setPartyFieldErrors(nextPartyErrors);
    setPartyContactErrors(nextContactErrors);
    if (memberIdsToExpand.length > 0) {
      setExpandedMemberIds((prev) => {
        const next = { ...prev };
        for (const id of memberIdsToExpand) {
          next[id] = true;
        }
        return next;
      });
    }

    const partyMembersForSubmit: SubEventRsvpPartyMemberUpdate[] | undefined = isRelationalMode
      ? partyDrafts
        .filter((m) => {
          const trimmedName = m.fullName.trim();
          if (trimmedName && isPlaceholderPlusOneName(trimmedName)) {
            return false;
          }
          if (m.role === 'PLUS_ONE' && !trimmedName) {
            return m.dietaryNotes.trim() !== m.baselineDietaryNotes.trim();
          }
          if (!trimmedName) {
            return false;
          }
          return isPartyMemberDraftDirty(m) || (m.role === 'PLUS_ONE' && Boolean(trimmedName));
        })
        .map((m) => ({
          id: m.id,
          fullName: m.fullName.trim(),
          ...(m.role !== 'CHILD' && m.role !== 'PLUS_ONE'
            ? {
              email: m.email.trim() || null,
              phone: m.phone.trim() || null,
            }
            : {}),
          dietaryNotes: m.dietaryNotes.trim() || null,
        }))
      : undefined;

    const receipt = await rsvpManager.submitAll({
      partyMembers: partyMembersForSubmit,
      externalIssues,
    });

    if (!receipt) {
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

    setIsReceiptCollapsed(false);
    const scrollBehavior: ScrollBehavior = prefersReducedMotion ? 'auto' : 'smooth';
    requestFocusHandoff(
      () => {
        receiptCardRef.current?.scrollIntoView?.({ behavior: scrollBehavior, block: 'nearest' });
        return receiptHeadingRef.current;
      },
      { preventScroll: true }
    );
    onSubmitted?.();
  }, [
    cancelPendingDraftTimers,
    effectiveRsvpOpen,
    invitedEvents,
    isRelationalMode,
    legacyStandingDietary,
    onSubmitted,
    partyDrafts,
    prefersReducedMotion,
    requestFocusHandoff,
    rsvpManager,
    storageKey,
  ]);

  const handleRetryFailedRsvp = useCallback(() => {
    const failedTarget = rsvpManager.lastFailedSubmission;
    if (failedTarget?.scope === 'single') {
      void handleSubmitSingle(failedTarget.subEventId);
      return;
    }
    void handleSubmitAll();
  }, [handleSubmitAll, handleSubmitSingle, rsvpManager.lastFailedSubmission]);

  const handleToggleReceiptCollapse = useCallback(() => {
    setIsReceiptCollapsed((prev) => !prev);
  }, []);

  const handleEditResponses = useCallback(() => {
    const scrollBehavior: ScrollBehavior = prefersReducedMotion ? 'auto' : 'smooth';
    eventsSectionRef.current?.scrollIntoView?.({ behavior: scrollBehavior, block: 'start' });
    requestFocusHandoff(() => eventsHeadingRef.current ?? eventsSectionRef.current, {
      preventScroll: true,
      fallback: () => eventsSectionRef.current,
    });
  }, [prefersReducedMotion, requestFocusHandoff]);

  const plusOneRailMeta = useMemo(() => {
    const attendingById: Record<string, boolean> = {};
    const errorById: Record<string, string | undefined> = {};
    for (const member of partyDrafts) {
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
  const hasWorkspaceStatus = Boolean(rsvpManager.liveMessage);

  const exportableEvents = useMemo(
    () => events.filter((ev) => isValidScheduleEventWindow(ev.startTime, ev.endTime)),
    [events]
  );

  const hasAttendingExportableEvent = useMemo(
    () =>
      exportableEvents.some((ev) =>
        hasSavedAttendingResponse(ev, rsvpManager.eventsMap[ev.id])
      ),
    [exportableEvents, rsvpManager.eventsMap]
  );

  const showHeaderExportDropdown =
    effectiveShowAddToCalendar && exportableEvents.length > 0;

  const dayGroups = useMemo(
    () => groupWorkspaceEventsByDay(events, effectiveTimezone, surfaceId),
    [events, effectiveTimezone, surfaceId]
  );

  const handleDayJump = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>, anchorId: string) => {
      e.preventDefault();
      const target = document.getElementById(anchorId);
      if (!target) return;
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
      if (
        mode === 'inline' &&
        typeof window !== 'undefined' &&
        typeof window.history?.replaceState === 'function'
      ) {
        window.history.replaceState(null, '', `#${anchorId}`);
      }
    },
    [mode, prefersReducedMotion]
  );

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
          ref={errorBannerRef}
          tabIndex={-1}
          role="alert"
          data-testid="rsvp-workspace-error-banner"
          className="rounded-2xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/35 p-4 sm:p-5 text-sm text-rose-900 dark:text-rose-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary,#B91C1C)] focus-visible:ring-offset-2"
        >
          <div className="flex items-start gap-3">
            <Icon
              name="AlertTriangle"
              className="h-5 w-5 text-rose-700 dark:text-rose-300 shrink-0 mt-0.5"
            />
            <div className="space-y-1">
              <p className="font-bold">
                {rsvpManager.batchErrorKind === 'server'
                  ? 'Could not save your RSVP'
                  : rsvpManager.batchErrorKind === 'closed'
                    ? 'RSVP is closed'
                    : 'Please review the highlighted RSVP fields'}
              </p>
              <p className="leading-relaxed">{rsvpManager.batchError}</p>
            </div>
          </div>
          {rsvpManager.batchErrorKind === 'server' && (
            <Button
              ref={retryRsvpButtonRef}
              type="button"
              variant="outline"
              size="sm"
              busy={rsvpManager.isAnySubmitting}
              onClick={handleRetryFailedRsvp}
              className="shrink-0 self-start sm:self-center"
            >
              Retry RSVP
            </Button>
          )}
        </div>
      )}

      {rsvpManager.lastReceipt && !rsvpManager.batchError && (
        <RsvpConfirmationReceiptCard
          surfaceId={surfaceId}
          receipt={rsvpManager.lastReceipt}
          events={events}
          effectiveTimezone={effectiveTimezone}
          showAddToCalendar={effectiveShowAddToCalendar}
          isCollapsed={isReceiptCollapsed}
          onToggleCollapse={handleToggleReceiptCollapse}
          onEditResponses={handleEditResponses}
          cardRef={receiptCardRef}
          headingRef={receiptHeadingRef}
        />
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
          partyContactErrors={partyContactErrors}
          plusOneAttendingById={plusOneRailMeta.attendingById}
          plusOneEventErrorById={plusOneRailMeta.errorById}
          effectiveRsvpOpen={effectiveRsvpOpen}
          isControlDisabled={isControlDisabled}
          hasWorkspaceAlert={hasWorkspaceAlert}
          canSaveRoster={Boolean(onSaveRoster)}
          isPartyDirty={isPartyDirty}
          isSavingRosterOnly={isSavingRosterOnly}
          rosterError={rosterError}
          resolvedGuestName={resolvedGuestName}
          legacyStandingDietary={legacyStandingDietary}
          onUpdatePartyDraft={updatePartyDraft}
          onToggleExpanded={toggleMemberExpanded}
          onSaveRosterOnly={handleSaveRosterClick}
          onLegacyStandingDietaryChange={handleLegacyStandingDietaryChange}
        />

        {/* Right Column: 2. All Invited Events (Always-mounted unfiltered checklist) */}
        <section
          ref={eventsSectionRef}
          aria-labelledby={`rsvp-workspace-events-heading-${surfaceId}`}
          data-testid="household-events-checklist"
          className="lg:col-span-8 space-y-5"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-gray-200 dark:border-zinc-700">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2
                  ref={eventsHeadingRef}
                  id={`rsvp-workspace-events-heading-${surfaceId}`}
                  tabIndex={-1}
                  className="text-lg sm:text-xl font-bold text-[var(--color-primary-text)] dark:text-red-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 rounded"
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

            {(showHeaderExportDropdown || (effectiveRsvpOpen && invitedEvents.length > 0)) && (
              <div className="flex flex-wrap items-center gap-2.5 self-start sm:self-center shrink-0">
                {showHeaderExportDropdown && (
                  <ExportScheduleDropdown
                    totalEventCount={exportableEvents.length}
                    showAttendingOption={hasAttendingExportableEvent}
                    menuAlign="responsive-right"
                  />
                )}
                {effectiveRsvpOpen && invitedEvents.length > 0 && (
                  <Button
                    type="button"
                    variant="primary"
                    busy={isControlDisabled}
                    disabled={isAllRsvpsSaved && !isControlDisabled}
                    onClick={() => void handleSubmitAll()}
                    data-testid="rsvp-workspace-submit-all"
                    className="shrink-0"
                  >
                    {rsvpManager.isAnySubmitting ? (
                      'Saving RSVPs...'
                    ) : isAllRsvpsSaved ? (
                      <span className="inline-flex items-center gap-1.5">
                        <Icon name="Check" className="h-4 w-4 shrink-0" />
                        <span>All RSVPs Saved</span>
                      </span>
                    ) : (
                      'Submit All RSVPs'
                    )}
                  </Button>
                )}
              </div>
            )}
          </div>

          {dayGroups.length > 1 && (
            <nav
              aria-label="Jump to wedding day"
              data-testid="workspace-day-jump-nav"
              className="flex flex-wrap items-center gap-2"
            >
              <span className="text-xs font-medium text-gray-600 dark:text-zinc-300 mr-1">
                Jump to wedding day:
              </span>
              {dayGroups.map((group) => (
                <a
                  key={group.key}
                  href={`#${group.anchorId}`}
                  onClick={(e) => handleDayJump(e, group.anchorId)}
                  className="inline-flex items-center gap-1.5 min-h-11 px-3.5 py-1.5 rounded-full text-xs sm:text-sm font-medium border border-gray-300 dark:border-zinc-600 bg-white dark:bg-zinc-800 text-gray-800 dark:text-zinc-100 shadow-xs hover:border-[var(--color-primary-text)] hover:text-[var(--color-primary-text)] dark:hover:border-red-300 dark:hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary transition-colors"
                >
                  <Icon name="Calendar" className="h-3.5 w-3.5 shrink-0 opacity-80" />
                  <span>{group.shortLabel}</span>
                </a>
              ))}
            </nav>
          )}

          {dayGroups.length > 1 ? (
            <div className="space-y-6">
              {dayGroups.map((group) => (
                <div
                  key={group.key}
                  id={group.anchorId}
                  data-testid={`workspace-day-group-${group.key}`}
                  className="scroll-mt-24 space-y-4"
                >
                  <div className="flex items-center gap-3">
                    <h3
                      tabIndex={-1}
                      className="text-sm sm:text-base font-bold tracking-tight text-gray-700 dark:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
                    >
                      {group.heading}
                    </h3>
                    <div
                      className="h-px flex-1 bg-gray-200 dark:bg-zinc-700"
                      aria-hidden="true"
                    />
                  </div>
                  <div className="space-y-5">
                    {group.events.map((event) => (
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
                        showAddToCalendar={effectiveShowAddToCalendar}
                        headingLevel="h4"
                        resolvedGuestName={resolvedGuestName}
                        resolvedMaxPlusOnes={resolvedMaxPlusOnes}
                        isControlDisabled={isControlDisabled}
                        hasWorkspaceAlert={hasWorkspaceAlert}
                        hasWorkspaceStatus={hasWorkspaceStatus}
                        onUpdateRsvp={rsvpManager.updateRsvp}
                        onUpdateMemberRsvp={rsvpManager.updateMemberRsvp}
                        onUpdateAllMembersRsvp={rsvpManager.updateAllMembersRsvp}
                        onSubmitSingle={effectiveRsvpOpen ? handleSubmitSingleClick : undefined}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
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
                  showAddToCalendar={effectiveShowAddToCalendar}
                  headingLevel="h3"
                  resolvedGuestName={resolvedGuestName}
                  resolvedMaxPlusOnes={resolvedMaxPlusOnes}
                  isControlDisabled={isControlDisabled}
                  hasWorkspaceAlert={hasWorkspaceAlert}
                  hasWorkspaceStatus={hasWorkspaceStatus}
                  onUpdateRsvp={rsvpManager.updateRsvp}
                  onUpdateMemberRsvp={rsvpManager.updateMemberRsvp}
                  onUpdateAllMembersRsvp={rsvpManager.updateAllMembersRsvp}
                  onSubmitSingle={effectiveRsvpOpen ? handleSubmitSingleClick : undefined}
                />
              ))}
            </div>
          )}

          {effectiveRsvpOpen && invitedEvents.length > 1 && (
            <div className="pt-3 border-t border-gray-200 dark:border-zinc-700 flex justify-end">
              <Button
                type="button"
                variant="primary"
                busy={isControlDisabled}
                disabled={isAllRsvpsSaved && !isControlDisabled}
                onClick={() => void handleSubmitAll()}
                data-testid="rsvp-workspace-submit-all-bottom"
              >
                {rsvpManager.isAnySubmitting ? (
                  'Saving RSVPs...'
                ) : isAllRsvpsSaved ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Icon name="Check" className="h-4 w-4 shrink-0" />
                    <span>All RSVPs Saved</span>
                  </span>
                ) : (
                  'Submit All RSVPs'
                )}
              </Button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

export const HouseholdRsvpWorkspace = memo(HouseholdRsvpWorkspaceComponent);
