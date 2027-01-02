'use client';

import {
  useState,
  useEffect,
  useMemo,
  useCallback,
  useContext,
  useRef,
  memo,
  Profiler,
  type ProfilerOnRenderCallback,
} from 'react';
import {
  QueryClient,
  QueryClientProvider,
  QueryClientContext,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { ADMIN_RSVP_SUMMARY_QUERY_KEY } from '@/lib/adminCacheSync';
import { useToast } from '@/components/ui/ToastProvider';
import { useTheme } from '@/components/ThemeProvider';
import { Button } from '@/components/ui/Button';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { StickyBar } from '@/components/ui/useStickyOffset';
import { Table } from '@/components/ui/Table';
import { useAdminSubEvents } from '@/hooks/admin/useAdminSubEvents';
import { useFocusHandoff } from '@/hooks/useFocusHandoff';
import {
  useBulkSubEventRevokeConfirm,
  formatEventListLabel,
} from '@/hooks/admin/useBulkSubEventRevokeConfirm';
import { BulkRevokeConfirmDialog } from '@/components/admin/BulkRevokeConfirmDialog';
import {
  SubEventEditorModal,
  SubEventDeleteConfirmModal,
  type EditableSubEvent,
} from '@/components/admin/SubEventEditorModal';
import { formatSubEventSchedule } from '@/utils/dateTime';
import type {
  SubEventDTO,
  RsvpSummaryResponse,
  SubEventRsvpSummaryItem,
  AccessMatrixGuestEventRsvp,
} from '@/features/sub-events';
import { withBasePath } from '@/lib/basePath';

type SubEvent = EditableSubEvent;

interface InvitationCode {
  id: string;
  code: string;
  guestName: string;
  householdName?: string | null;
  partyGroup?: string | null;
  partyTags?: string[];
  allowedSubEventIds?: string[];
  eventRsvps?: Record<string, AccessMatrixGuestEventRsvp>;
}

interface MatrixFilterOptions {
  partyTags: string[];
  partyGroups: string[];
  householdNames: string[];
}

interface AccessMatrixQuery {
  page: number;
  limit: number;
  searchQuery: string;
  selectedTagFilter: string;
  selectedGroupFilter: string;
  selectedHouseholdFilter: string;
  includeFilterOptions?: boolean;
  includeSubEventMetadata?: boolean;
}

interface AccessMatrixSnapshot {
  subEvents?: SubEvent[];
  invitationCodes: InvitationCode[];
  totalRecords: number;
  totalPages: number;
  filterOptions?: MatrixFilterOptions;
  accessMatrix: Record<string, string[]>;
  submittedRsvpCountsByEvent: Record<string, number> | null;
}

interface AccessMatrixSetters {
  setSubEvents: React.Dispatch<React.SetStateAction<SubEvent[]>>;
  setInvitationCodes: React.Dispatch<React.SetStateAction<InvitationCode[]>>;
  setTotalRecords: React.Dispatch<React.SetStateAction<number>>;
  setTotalPages: React.Dispatch<React.SetStateAction<number>>;
  setFilterOptions: React.Dispatch<React.SetStateAction<MatrixFilterOptions>>;
  setAccessMatrix: React.Dispatch<React.SetStateAction<Record<string, string[]>>>;
  setSubmittedRsvpCountsByEvent: React.Dispatch<React.SetStateAction<Record<string, number> | null>>;
}

interface BatchSubEventAccessRequest {
  subEventIds: string[];
  action: 'grant' | 'revoke';
  invitationCodeIds?: string[];
  search?: string;
  partyTags?: string[];
  partyGroups?: string[];
  householdName?: string[];
  dryRun?: boolean;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const candidate = (err as { message?: unknown }).message;
    if (typeof candidate === 'string' && candidate) {
      return candidate;
    }
  }
  return fallback;
}

async function requestAccessMatrix(query: AccessMatrixQuery): Promise<AccessMatrixSnapshot> {
  const includeFilterOptions = query.includeFilterOptions ?? true;
  const includeSubEventMetadata = query.includeSubEventMetadata ?? true;
  const params = new URLSearchParams();
  params.set('page', query.page.toString());
  params.set('limit', query.limit.toString());
  params.set('includeAllAllowedIds', 'false');
  params.set('includeFilterOptions', String(includeFilterOptions));
  params.set('includeSubEventMetadata', String(includeSubEventMetadata));
  if (query.searchQuery.trim()) params.set('search', query.searchQuery.trim());
  if (query.selectedTagFilter !== 'all') params.set('partyTag', query.selectedTagFilter);
  if (query.selectedGroupFilter !== 'all') params.set('partyGroup', query.selectedGroupFilter);
  if (query.selectedHouseholdFilter !== 'all') params.set('householdName', query.selectedHouseholdFilter);

  const res = await fetch(withBasePath(`/api/admin/sub-events/access?${params.toString()}`));
  if (!res.ok) throw new Error('Failed to load access matrix');
  const json = await res.json();
  const data = json.data || json;

  const events: SubEvent[] | undefined = includeSubEventMetadata
    ? Array.isArray(data.subEvents)
      ? (data.subEvents as SubEvent[])
      : []
    : undefined;
  const codes: InvitationCode[] = data.invitationCodes || [];
  const pagination = data.pagination || {
    total: codes.length,
    page: query.page,
    limit: query.limit,
    totalPages: 1,
  };
  const opts: MatrixFilterOptions | undefined = includeFilterOptions
    ? (data.filterOptions || {
      partyTags: [],
      partyGroups: [],
      householdNames: [],
    })
    : undefined;

  const matrixMap: Record<string, string[]> = {};
  codes.forEach((c) => {
    matrixMap[c.id] = c.allowedSubEventIds || [];
  });

  const rawSubmittedCounts = data.submittedRsvpCountsByEvent;
  const submittedRsvpCountsByEvent: Record<string, number> | null =
    rawSubmittedCounts && typeof rawSubmittedCounts === 'object' && !Array.isArray(rawSubmittedCounts)
      ? (rawSubmittedCounts as Record<string, number>)
      : null;

  return {
    ...(events !== undefined ? { subEvents: events } : {}),
    invitationCodes: codes,
    totalRecords: pagination.total ?? codes.length,
    totalPages: pagination.totalPages ?? 1,
    ...(opts !== undefined ? { filterOptions: opts } : {}),
    accessMatrix: matrixMap,
    submittedRsvpCountsByEvent,
  };
}

function applyAccessMatrixSnapshot(
  snapshot: AccessMatrixSnapshot,
  setters: AccessMatrixSetters
): void {
  if (snapshot.subEvents !== undefined) {
    setters.setSubEvents(snapshot.subEvents);
  }
  setters.setInvitationCodes(snapshot.invitationCodes);
  setters.setTotalRecords(snapshot.totalRecords);
  setters.setTotalPages(snapshot.totalPages);
  if (snapshot.filterOptions !== undefined) {
    setters.setFilterOptions(snapshot.filterOptions);
  }
  setters.setAccessMatrix(snapshot.accessMatrix);
  setters.setSubmittedRsvpCountsByEvent(snapshot.submittedRsvpCountsByEvent);
}

function notifyAccessMatrixError(
  err: unknown,
  addToast: ReturnType<typeof useToast>['addToast']
): void {
  let message = 'Error fetching access matrix';
  if (err instanceof Error && err.message) {
    message = err.message;
  } else if (typeof err === 'object' && err !== null && 'message' in err) {
    const candidate = (err as { message?: unknown }).message;
    if (typeof candidate === 'string' && candidate) {
      message = candidate;
    }
  }
  addToast(message, 'error');
}

function sortSubEventsBySchedule(events: SubEvent[]): SubEvent[] {
  return [...events].sort((a, b) => {
    const aTime = a.startTime ? new Date(a.startTime).getTime() : NaN;
    const bTime = b.startTime ? new Date(b.startTime).getTime() : NaN;
    const aValid = !Number.isNaN(aTime);
    const bValid = !Number.isNaN(bTime);
    if (aValid && bValid) return aTime - bTime;
    if (aValid && !bValid) return -1;
    if (!aValid && bValid) return 1;
    return 0;
  });
}

async function fetchRsvpSummaryResponse(): Promise<RsvpSummaryResponse | null> {
  if (typeof fetch !== 'function') return null;
  try {
    const res = await fetch(withBasePath('/api/admin/sub-events/rsvp-summary'));
    if (!res || !res.ok) return null;
    const json = await res.json();
    return (json?.data ?? json ?? null) as RsvpSummaryResponse | null;
  } catch {
    return null;
  }
}

async function executeAccessMatrixFetch(params: {
  query: AccessMatrixQuery;
  setters: AccessMatrixSetters;
  setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
  setHasLoadedOnce: React.Dispatch<React.SetStateAction<boolean>>;
  addToast: ReturnType<typeof useToast>['addToast'];
  isCancelled?: () => boolean;
  onMetadataLoaded?: () => void;
}): Promise<void> {
  const { query, setters, setIsLoading, setHasLoadedOnce, addToast, isCancelled, onMetadataLoaded } = params;
  try {
    const snapshot = await requestAccessMatrix(query);
    if (isCancelled?.()) return;
    applyAccessMatrixSnapshot(snapshot, setters);
    if (snapshot.subEvents !== undefined && snapshot.filterOptions !== undefined) {
      onMetadataLoaded?.();
    }
  } catch (err: unknown) {
    if (!isCancelled?.()) {
      notifyAccessMatrixError(err, addToast);
    }
  } finally {
    if (!isCancelled?.()) {
      setIsLoading(false);
      setHasLoadedOnce(true);
    }
  }
}

const SEARCH_DEBOUNCE_MS = 250;
const EMPTY_ALLOWED_IDS: string[] = [];

interface MatrixTableHeaderProps {
  subEvents: SubEvent[];
  scheduleLabelsByEventId: Record<string, string | null>;
  rsvpSummaryByEvent: Record<string, SubEventRsvpSummaryItem>;
  totalRecords: number;
  isAllPaginatedSelected: boolean;
  selectAllCheckboxRef: React.RefObject<HTMLInputElement | null>;
  onToggleSelectAll: (checked: boolean) => void;
  onEditSubEvent: (evt: SubEvent) => void;
  onDeleteSubEvent: (evt: SubEvent) => void;
  onColumnToggle: (
    subEventId: string,
    action: 'grant' | 'revoke',
    triggerEl?: HTMLElement | null
  ) => void;
  setHeaderRef: (subEventId: string, el: HTMLTableCellElement | null) => void;
  onProfilerRender?: ProfilerOnRenderCallback;
}

const MatrixTableHeader = memo(function MatrixTableHeader({
  subEvents,
  scheduleLabelsByEventId,
  rsvpSummaryByEvent,
  totalRecords,
  isAllPaginatedSelected,
  selectAllCheckboxRef,
  onToggleSelectAll,
  onEditSubEvent,
  onDeleteSubEvent,
  onColumnToggle,
  setHeaderRef,
  onProfilerRender,
}: MatrixTableHeaderProps) {
  const headerContent = (
    <thead>
      <tr className="bg-gray-100 dark:bg-gray-700/60 border-b border-gray-200 dark:border-gray-700">
        {/* Select All Checkbox */}
        <th
          scope="col"
          className="md:sticky md:left-0 md:z-20 p-3 w-12 min-w-[3rem] max-w-[3rem] text-center bg-gray-100 dark:bg-gray-800 border-r border-gray-200 dark:border-gray-700"
        >
          <input
            ref={selectAllCheckboxRef}
            type="checkbox"
            aria-label="Select all page guests"
            checked={isAllPaginatedSelected}
            onChange={(e) => onToggleSelectAll(e.target.checked)}
            className="rounded border-gray-300 text-primary focus:ring-primary h-4 w-4"
          />
        </th>

        {/* Guest Header */}
        <th
          scope="col"
          className="md:sticky md:left-12 md:z-20 p-3 font-semibold text-gray-900 dark:text-white min-w-[11rem] md:w-64 md:min-w-[16rem] md:max-w-[16rem] bg-gray-100 dark:bg-gray-800 border-r border-gray-200 dark:border-gray-700 md:shadow-[4px_0_12px_-2px_rgba(11,28,48,0.08)] md:dark:shadow-[4px_0_12px_-2px_rgba(0,0,0,0.35)]"
        >
          Guest / Code Details
        </th>

        {/* Sub-Events Column Headers */}
        {subEvents.map((evt) => {
          const scheduleLabel = scheduleLabelsByEventId[evt.id] ?? null;
          const eventSummary = rsvpSummaryByEvent[evt.id];
          return (
            <th
              key={evt.id}
              ref={(el) => {
                setHeaderRef(evt.id, el);
              }}
              scope="col"
              className="p-3 font-semibold text-gray-900 dark:text-white min-w-[220px] border-l border-gray-200 dark:border-gray-700 align-top"
            >
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate font-bold" title={evt.title}>
                    {evt.title}
                  </span>
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded uppercase font-bold ${
                      evt.isPrivate
                        ? 'bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200 border border-amber-300 dark:border-amber-700'
                        : 'bg-green-100 dark:bg-green-900/50 text-green-800 dark:text-green-200 border border-green-300 dark:border-green-700'
                    }`}
                  >
                    {evt.isPrivate ? 'Private' : 'Public'}
                  </span>
                </div>

                {scheduleLabel && (
                  <span
                    className="text-[11px] font-normal text-gray-700 dark:text-gray-200"
                    data-testid={`sub-event-schedule-${evt.id}`}
                  >
                    {scheduleLabel}
                  </span>
                )}

                {eventSummary && (
                  <div
                    className="flex flex-wrap gap-1 mt-1"
                    data-testid={`sub-event-rsvp-badges-${evt.id}`}
                  >
                    <span
                      className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200 border border-emerald-300 dark:border-emerald-700"
                      title={
                        eventSummary.attendingPlusOnes > 0
                          ? `${eventSummary.attendingCount} household(s) + ${eventSummary.attendingPlusOnes} plus-one(s)`
                          : `${eventSummary.attendingCount} attending`
                      }
                    >
                      Attending: {eventSummary.attendingHeadcount}
                    </span>
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200 border border-rose-300 dark:border-rose-700">
                      Declined: {eventSummary.declinedCount}
                    </span>
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-600">
                      Pending: {eventSummary.pendingCount}
                    </span>
                    {eventSummary.mealCounts.map((meal) => (
                      <span
                        key={meal.optionId}
                        data-testid={`sub-event-meal-badge-${evt.id}-${meal.optionId}`}
                        className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-50 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200 border border-amber-200 dark:border-amber-800"
                      >
                        {meal.label}: {meal.count}
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex items-center gap-2 text-xs font-normal mt-0.5">
                  <button
                    type="button"
                    aria-label={`Edit sub-event ${evt.title}`}
                    onClick={() => onEditSubEvent(evt)}
                    className="inline-flex items-center justify-center min-h-[24px] min-w-[24px] px-1 text-gray-600 dark:text-gray-300 hover:text-primary dark:hover:text-red-300 hover:underline font-medium"
                  >
                    Edit
                  </button>
                  <span aria-hidden="true" className="text-muted-text">|</span>
                  <button
                    type="button"
                    aria-label={`Delete sub-event ${evt.title}`}
                    onClick={() => onDeleteSubEvent(evt)}
                    className="inline-flex items-center justify-center min-h-[24px] min-w-[24px] px-1 text-red-800 dark:text-red-200 hover:underline font-medium"
                  >
                    Delete
                  </button>
                </div>

                {evt.isPrivate ? (
                  <div className="flex items-center gap-2 text-xs font-normal text-gray-700 dark:text-gray-200 mt-0.5">
                    <span>Bulk:</span>
                    <button
                      type="button"
                      aria-label={`Grant All for ${evt.title}`}
                      className="inline-flex items-center justify-center min-h-[24px] min-w-[24px] px-1 text-primary hover:underline font-semibold"
                      onClick={(e) => onColumnToggle(evt.id, 'grant', e.currentTarget)}
                      title={`Grant ${evt.title} access to all ${totalRecords} matching guests`}
                    >
                      Grant All
                    </button>
                    <span>|</span>
                    <button
                      type="button"
                      aria-label={`Revoke All for ${evt.title}`}
                      className="inline-flex items-center justify-center min-h-[24px] min-w-[24px] px-1 text-red-800 dark:text-red-200 hover:underline font-semibold"
                      onClick={(e) => onColumnToggle(evt.id, 'revoke', e.currentTarget)}
                      title={`Revoke ${evt.title} access from all ${totalRecords} matching guests`}
                    >
                      Revoke All
                    </button>
                  </div>
                ) : (
                  <span className="text-[11px] text-muted-text italic mt-0.5">
                    Accessible to all guests
                  </span>
                )}
              </div>
            </th>
          );
        })}
      </tr>
    </thead>
  );

  return onProfilerRender ? (
    <Profiler id="matrix-header" onRender={onProfilerRender}>
      {headerContent}
    </Profiler>
  ) : (
    headerContent
  );
});

interface MatrixAccessCellProps {
  invitationCodeId: string;
  guestName: string;
  subEventId: string;
  subEventTitle: string;
  isPrivate: boolean;
  isAllowed: boolean;
  guestEventRsvp?: AccessMatrixGuestEventRsvp;
  onToggleCell: (invitationCodeId: string, subEventId: string, willAllow: boolean) => void;
  onProfilerRender?: ProfilerOnRenderCallback;
}

const MatrixAccessCell = memo(function MatrixAccessCell({
  invitationCodeId,
  guestName,
  subEventId,
  subEventTitle,
  isPrivate,
  isAllowed,
  guestEventRsvp,
  onToggleCell,
  onProfilerRender,
}: MatrixAccessCellProps) {
  const rsvpStatusBadgeClasses =
    guestEventRsvp?.status === 'attending'
      ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-200 dark:border-emerald-800'
      : guestEventRsvp?.status === 'declined'
        ? 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/50 dark:text-rose-200 dark:border-rose-800'
        : 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-800';

  const rsvpDetailsBlock = guestEventRsvp ? (
    <div
      className="mt-1.5 space-y-1 text-left text-[11px]"
      data-testid={`matrix-cell-rsvp-${invitationCodeId}-${subEventId}`}
    >
      <div className="flex flex-wrap items-center justify-center gap-1">
        <span
          className={`inline-flex items-center px-1.5 py-0.5 rounded font-semibold border ${rsvpStatusBadgeClasses}`}
        >
          {guestEventRsvp.status.charAt(0).toUpperCase() + guestEventRsvp.status.slice(1)}
          {guestEventRsvp.status === 'attending' && guestEventRsvp.plusOneCount > 0
            ? ` (+${guestEventRsvp.plusOneCount})`
            : ''}
        </span>
      </div>
      {guestEventRsvp.plusOneNames.length > 0 && (
        <div className="text-gray-600 dark:text-gray-300 text-center">
          +1: {guestEventRsvp.plusOneNames.join(', ')}
        </div>
      )}
      {guestEventRsvp.meals.length > 0 && (
        <div className="text-indigo-800 dark:text-indigo-200 bg-indigo-50/70 dark:bg-indigo-950/40 px-1.5 py-0.5 rounded border border-indigo-200 dark:border-indigo-800/60">
          {guestEventRsvp.meals
            .map((sel) => {
              const tags = sel.dietaryTags.length > 0 ? ` (${sel.dietaryTags.join(', ')})` : '';
              return `${sel.attendee}: ${sel.label}${tags}`;
            })
            .join('; ')}
        </div>
      )}
      {guestEventRsvp.answers.length > 0 && (
        <div className="text-sky-800 dark:text-sky-200 bg-sky-50/70 dark:bg-sky-950/40 px-1.5 py-0.5 rounded border border-sky-200 dark:border-sky-800/60">
          {guestEventRsvp.answers.map((ans) => `${ans.prompt}: ${ans.answer}`).join('; ')}
        </div>
      )}
      {guestEventRsvp.dietaryNotes && (
        <div className="text-amber-800 dark:text-amber-200 bg-amber-50/70 dark:bg-amber-950/40 px-1.5 py-0.5 rounded border border-amber-200 dark:border-amber-800/60">
          Dietary: {guestEventRsvp.dietaryNotes}
        </div>
      )}
    </div>
  ) : null;

  const cellContent = !isPrivate ? (
    <td className="p-3 border-l border-gray-200 dark:border-gray-700 text-center bg-gray-50/50 dark:bg-gray-800/50 align-middle">
      <span className="inline-flex items-center gap-1 text-xs text-green-700 dark:text-green-400 font-medium">
        ✓ Public
      </span>
      {rsvpDetailsBlock}
    </td>
  ) : (
    <td className="p-3 border-l border-gray-200 dark:border-gray-700 text-center align-middle">
      <label className="inline-flex items-center justify-center p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-700 cursor-pointer">
        <input
          type="checkbox"
          checked={isAllowed}
          aria-label={`Toggle access for ${subEventTitle} on ${guestName}`}
          onChange={(e) => onToggleCell(invitationCodeId, subEventId, e.target.checked)}
          className="rounded border-gray-300 text-primary focus:ring-primary h-4 w-4 cursor-pointer"
        />
      </label>
      {rsvpDetailsBlock}
    </td>
  );

  return onProfilerRender ? (
    <Profiler id={`matrix-cell-${invitationCodeId}-${subEventId}`} onRender={onProfilerRender}>
      {cellContent}
    </Profiler>
  ) : (
    cellContent
  );
});

interface MatrixGuestRowProps {
  code: InvitationCode;
  subEvents: SubEvent[];
  hasPrivateSubEvents: boolean;
  allowedIds: string[];
  isSelectedRow: boolean;
  onToggleSelectRow: (invitationCodeId: string, checked: boolean) => void;
  onRowToggle: (
    invitationCodeId: string,
    action: 'grant' | 'revoke',
    triggerEl?: HTMLElement | null
  ) => void;
  onToggleCell: (invitationCodeId: string, subEventId: string, willAllow: boolean) => void;
  onProfilerRender?: ProfilerOnRenderCallback;
}

const MatrixGuestRow = memo(function MatrixGuestRow({
  code,
  subEvents,
  hasPrivateSubEvents,
  allowedIds,
  isSelectedRow,
  onToggleSelectRow,
  onRowToggle,
  onToggleCell,
  onProfilerRender,
}: MatrixGuestRowProps) {
  const allowedIdSet = useMemo(() => new Set(allowedIds), [allowedIds]);

  const rowContent = (
    <tr
      className={`hover:bg-gray-50 dark:hover:bg-gray-750 transition-colors ${
        isSelectedRow ? 'bg-amber-50/50 dark:bg-amber-950/20' : ''
      }`}
    >
      {/* Row Checkbox */}
      <td
        className={`md:sticky md:left-0 md:z-10 p-3 w-12 min-w-[3rem] max-w-[3rem] text-center border-r border-gray-200 dark:border-gray-700 ${
          isSelectedRow ? 'bg-amber-50 dark:bg-amber-950' : 'bg-white dark:bg-gray-800'
        }`}
      >
        <input
          type="checkbox"
          aria-label={`Select row for ${code.guestName}`}
          checked={isSelectedRow}
          onChange={(e) => onToggleSelectRow(code.id, e.target.checked)}
          className="rounded border-gray-300 text-primary focus:ring-primary h-4 w-4"
        />
      </td>

      {/* Guest Info Header Cell */}
      <td
        className={`md:sticky md:left-12 md:z-10 p-3 font-medium text-gray-900 dark:text-white min-w-[11rem] md:w-64 md:min-w-[16rem] md:max-w-[16rem] border-r border-gray-200 dark:border-gray-700 md:shadow-[4px_0_12px_-2px_rgba(11,28,48,0.08)] md:dark:shadow-[4px_0_12px_-2px_rgba(0,0,0,0.35)] ${
          isSelectedRow ? 'bg-amber-50 dark:bg-amber-950' : 'bg-white dark:bg-gray-800'
        }`}
      >
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <span className="font-bold text-gray-900 dark:text-white">{code.guestName}</span>
            <span className="text-xs px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 font-mono">
              {code.code}
            </span>
          </div>

          {(code.householdName ||
            code.partyGroup ||
            (code.partyTags && code.partyTags.length > 0)) && (
            <div className="flex flex-wrap gap-1 text-[11px] text-gray-500 dark:text-gray-400">
              {code.householdName && (
                <span className="bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 px-1.5 py-0.5 rounded border border-blue-200 dark:border-blue-800">
                  H: {code.householdName}
                </span>
              )}
              {code.partyGroup && (
                <span className="bg-purple-50 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300 px-1.5 py-0.5 rounded border border-purple-200 dark:border-purple-800">
                  G: {code.partyGroup}
                </span>
              )}
              {code.partyTags?.map((tag) => (
                <span
                  key={tag}
                  className="bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 px-1.5 py-0.5 rounded"
                >
                  #{tag}
                </span>
              ))}
            </div>
          )}

          {/* Row Bulk Toggle Controls */}
          {hasPrivateSubEvents && (
            <div className="flex items-center gap-2 text-xs font-normal text-gray-500 dark:text-gray-400 mt-1">
              <span>Row:</span>
              <button
                type="button"
                aria-label={`Grant All private events for ${code.guestName}`}
                className="inline-flex items-center justify-center min-h-[24px] min-w-[24px] px-1 text-primary hover:underline font-semibold"
                onClick={(e) => onRowToggle(code.id, 'grant', e.currentTarget)}
              >
                Grant All
              </button>
              <span>|</span>
              <button
                type="button"
                aria-label={`Revoke All private events for ${code.guestName}`}
                className="inline-flex items-center justify-center min-h-[24px] min-w-[24px] px-1 text-red-600 dark:text-red-400 hover:underline font-semibold"
                onClick={(e) => onRowToggle(code.id, 'revoke', e.currentTarget)}
              >
                Revoke All
              </button>
            </div>
          )}
        </div>
      </td>

      {/* Sub-Event Access Matrix Cells */}
      {subEvents.map((evt) => (
        <MatrixAccessCell
          key={evt.id}
          invitationCodeId={code.id}
          guestName={code.guestName}
          subEventId={evt.id}
          subEventTitle={evt.title}
          isPrivate={Boolean(evt.isPrivate)}
          isAllowed={allowedIdSet.has(evt.id)}
          guestEventRsvp={code.eventRsvps?.[evt.id]}
          onToggleCell={onToggleCell}
          onProfilerRender={onProfilerRender}
        />
      ))}
    </tr>
  );

  return onProfilerRender ? (
    <Profiler id={`matrix-row-${code.id}`} onRender={onProfilerRender}>
      {rowContent}
    </Profiler>
  ) : (
    rowContent
  );
});

interface SubEventsMatrixPageProps {
  onProfilerRender?: ProfilerOnRenderCallback;
}

function SubEventsMatrixPageContent({ onProfilerRender }: SubEventsMatrixPageProps) {
  const { addToast } = useToast();
  const { timezone } = useTheme();
  const effectiveTimezone = timezone || undefined;
  const {
    create: createSubEvent,
    update: updateSubEvent,
    remove: removeSubEvent,
  } = useAdminSubEvents({ enabled: false });
  const queryClient = useQueryClient();
  const [subEvents, setSubEvents] = useState<SubEvent[]>([]);
  const [invitationCodes, setInvitationCodes] = useState<InvitationCode[]>([]);
  const [accessMatrix, setAccessMatrix] = useState<Record<string, string[]>>({});
  const [submittedRsvpCountsByEvent, setSubmittedRsvpCountsByEvent] = useState<Record<
    string,
    number
  > | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [hasLoadedOnce, setHasLoadedOnce] = useState<boolean>(false);
  const { requestFocusHandoff } = useFocusHandoff();
  const selectAllCheckboxRef = useRef<HTMLInputElement | null>(null);
  const revokeTriggerRef = useRef<HTMLElement | null>(null);
  const captureRevokeTrigger = useCallback((triggerEl?: HTMLElement | null) => {
    if (triggerEl) {
      revokeTriggerRef.current = triggerEl;
    } else if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      revokeTriggerRef.current = document.activeElement;
    }
  }, []);

  const { data: rsvpSummaryData } = useQuery<RsvpSummaryResponse | null>({
    queryKey: ADMIN_RSVP_SUMMARY_QUERY_KEY,
    queryFn: fetchRsvpSummaryResponse,
    staleTime: 15_000,
  });

  const rsvpSummaryByEvent = useMemo<Record<string, SubEventRsvpSummaryItem>>(() => {
    if (!rsvpSummaryData || !Array.isArray(rsvpSummaryData.subEvents)) {
      return {};
    }
    const byId: Record<string, SubEventRsvpSummaryItem> = {};
    for (const item of rsvpSummaryData.subEvents) {
      if (item && item.subEventId) {
        byId[item.subEventId] = item;
      }
    }
    return byId;
  }, [rsvpSummaryData]);

  // Filters & Search
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState<string>('');
  const [selectedTagFilter, setSelectedTagFilter] = useState<string>('all');
  const [selectedGroupFilter, setSelectedGroupFilter] = useState<string>('all');
  const [selectedHouseholdFilter, setSelectedHouseholdFilter] = useState<string>('all');

  // Pagination
  const [pageSize, setPageSize] = useState<number>(25);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [totalRecords, setTotalRecords] = useState<number>(0);
  const [totalPages, setTotalPages] = useState<number>(1);

  // Available Filter Options
  const [filterOptions, setFilterOptions] = useState<MatrixFilterOptions>({
    partyTags: [],
    partyGroups: [],
    householdNames: [],
  });

  // Multi-row selection & floating bar target-event picker
  const [selectedRowIds, setSelectedRowIds] = useState<string[]>([]);
  const [customTargetSubEventIds, setCustomTargetSubEventIds] = useState<string[] | null>(null);
  const [isTargetPickerOpen, setIsTargetPickerOpen] = useState<boolean>(false);
  const targetPickerRef = useRef<HTMLDivElement | null>(null);
  const targetPickerTriggerRef = useRef<HTMLButtonElement | null>(null);

  // Bulk revocation confirmation dialog state (WCAG 3.3.4)
  const {
    pendingRevoke,
    isPreviewingRevoke,
    isConfirmingRevoke,
    openRevokeConfirmation,
    requestDryRunRevokeConfirmation,
    confirmRevoke,
    cancelRevoke,
  } = useBulkSubEventRevokeConfirm();

  // Mobile quick-jump event pill state & column header refs
  const [activeJumpEventId, setActiveJumpEventId] = useState<string | null>(null);
  const subEventHeaderRefs = useRef<Record<string, HTMLTableCellElement | null>>({});
  const setSubEventHeaderRef = useCallback(
    (subEventId: string, el: HTMLTableCellElement | null) => {
      subEventHeaderRefs.current[subEventId] = el;
    },
    []
  );

  // Latest searchQuery ref so bulk column actions read pending input without invalidating header callbacks
  const searchQueryRef = useRef<string>(searchQuery);
  useEffect(() => {
    searchQueryRef.current = searchQuery;
  }, [searchQuery]);

  // Per-cell versioned mutation tracking for targeted rollbacks
  const accessMatrixRef = useRef<Record<string, string[]>>({});
  const cellMutationSeqRef = useRef<number>(0);
  const latestCellRequestRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    accessMatrixRef.current = accessMatrix;
  }, [accessMatrix]);

  // Create / Edit / Delete Sub-Event Modals
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [editingSubEvent, setEditingSubEvent] = useState<SubEvent | null>(null);
  const [deletingSubEvent, setDeletingSubEvent] = useState<SubEvent | null>(null);

  const latestRequestIdRef = useRef<number>(0);
  const hasLoadedMetadataRef = useRef<boolean>(false);

  const invalidateRsvpSummary = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ADMIN_RSVP_SUMMARY_QUERY_KEY });
  }, [queryClient]);

  useEffect(() => {
    if (searchQuery === debouncedSearchQuery) {
      return;
    }
    const timer = setTimeout(() => {
      setIsLoading(true);
      setDebouncedSearchQuery(searchQuery);
      setCurrentPage(1);
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [searchQuery, debouncedSearchQuery]);

  const matrixSetters = useMemo<AccessMatrixSetters>(
    () => ({
      setSubEvents,
      setInvitationCodes,
      setTotalRecords,
      setTotalPages,
      setFilterOptions,
      setAccessMatrix,
      setSubmittedRsvpCountsByEvent,
    }),
    []
  );

  const fetchMatrix = useCallback(
    async (overrides?: Partial<AccessMatrixQuery>) => {
      const requestId = ++latestRequestIdRef.current;
      const includeFilterOptions =
        overrides?.includeFilterOptions ?? !hasLoadedMetadataRef.current;
      const includeSubEventMetadata =
        overrides?.includeSubEventMetadata ?? !hasLoadedMetadataRef.current;
      setIsLoading(true);
      await executeAccessMatrixFetch({
        query: {
          page: overrides?.page ?? currentPage,
          limit: overrides?.limit ?? pageSize,
          searchQuery: overrides?.searchQuery ?? debouncedSearchQuery,
          selectedTagFilter: overrides?.selectedTagFilter ?? selectedTagFilter,
          selectedGroupFilter: overrides?.selectedGroupFilter ?? selectedGroupFilter,
          selectedHouseholdFilter: overrides?.selectedHouseholdFilter ?? selectedHouseholdFilter,
          includeFilterOptions,
          includeSubEventMetadata,
        },
        setters: matrixSetters,
        setIsLoading,
        setHasLoadedOnce,
        addToast,
        isCancelled: () => latestRequestIdRef.current !== requestId,
        onMetadataLoaded: () => {
          hasLoadedMetadataRef.current = true;
        },
      });
    },
    [
      currentPage,
      pageSize,
      debouncedSearchQuery,
      selectedTagFilter,
      selectedGroupFilter,
      selectedHouseholdFilter,
      matrixSetters,
      addToast,
    ]
  );

  // Fetch matrix when page, debounced search, filters, or pageSize change
  useEffect(() => {
    const requestId = ++latestRequestIdRef.current;
    const needsFullMetadata = !hasLoadedMetadataRef.current;
    void executeAccessMatrixFetch({
      query: {
        page: currentPage,
        limit: pageSize,
        searchQuery: debouncedSearchQuery,
        selectedTagFilter,
        selectedGroupFilter,
        selectedHouseholdFilter,
        includeFilterOptions: needsFullMetadata,
        includeSubEventMetadata: needsFullMetadata,
      },
      setters: matrixSetters,
      setIsLoading,
      setHasLoadedOnce,
      addToast,
      isCancelled: () => latestRequestIdRef.current !== requestId,
      onMetadataLoaded: () => {
        hasLoadedMetadataRef.current = true;
      },
    });

    return () => {
      latestRequestIdRef.current += 1;
    };
  }, [
    currentPage,
    pageSize,
    debouncedSearchQuery,
    selectedTagFilter,
    selectedGroupFilter,
    selectedHouseholdFilter,
    matrixSetters,
    addToast,
  ]);

  // Unique filter values
  const allTags = useMemo(() => {
    const set = new Set<string>(filterOptions.partyTags || []);
    invitationCodes.forEach((c) => {
      (c.partyTags || []).forEach((t) => {
        if (t?.trim()) set.add(t.trim());
      });
    });
    return Array.from(set).sort();
  }, [filterOptions.partyTags, invitationCodes]);

  const allGroups = useMemo(() => {
    const set = new Set<string>(filterOptions.partyGroups || []);
    invitationCodes.forEach((c) => {
      if (c.partyGroup?.trim()) set.add(c.partyGroup.trim());
    });
    return Array.from(set).sort();
  }, [filterOptions.partyGroups, invitationCodes]);

  const allHouseholds = useMemo(() => {
    const set = new Set<string>(filterOptions.householdNames || []);
    invitationCodes.forEach((c) => {
      if (c.householdName?.trim()) set.add(c.householdName.trim());
    });
    return Array.from(set).sort();
  }, [filterOptions.householdNames, invitationCodes]);

  const privateSubEvents = useMemo(() => {
    return subEvents.filter((s) => s.isPrivate);
  }, [subEvents]);

  const scheduleLabelsByEventId = useMemo<Record<string, string | null>>(() => {
    const labels: Record<string, string | null> = {};
    for (const evt of subEvents) {
      labels[evt.id] = formatSubEventSchedule(evt.startTime, evt.endTime, effectiveTimezone);
    }
    return labels;
  }, [subEvents, effectiveTimezone]);

  const selectedTargetSubEventIds = useMemo(() => {
    const privateIds = privateSubEvents.map((s) => s.id);
    if (customTargetSubEventIds === null) {
      return privateIds;
    }
    const privateSet = new Set(privateIds);
    return customTargetSubEventIds.filter((id) => privateSet.has(id));
  }, [privateSubEvents, customTargetSubEventIds]);

  useEffect(() => {
    if (!isTargetPickerOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        targetPickerRef.current &&
        !targetPickerRef.current.contains(event.target as Node)
      ) {
        setIsTargetPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [isTargetPickerOpen]);

  // Paginated Codes are directly returned from the API
  const paginatedCodes = invitationCodes;

  const applyOptimisticCellMutation = useCallback(
    (entries: Array<{ invitationCodeId: string; subEventId: string; allow: boolean }>) => {
      const requestId = ++cellMutationSeqRef.current;
      const previousStates = new Map<string, boolean>();

      for (const { invitationCodeId, subEventId } of entries) {
        const cellKey = `${invitationCodeId}:${subEventId}`;
        latestCellRequestRef.current.set(cellKey, requestId);
        previousStates.set(
          cellKey,
          (accessMatrixRef.current[invitationCodeId] || []).includes(subEventId)
        );
      }

      setAccessMatrix((prev) => {
        const next = { ...prev };
        let changed = false;

        for (const { invitationCodeId, subEventId, allow } of entries) {
          const cellKey = `${invitationCodeId}:${subEventId}`;
          const currentList = next[invitationCodeId] || [];
          const currentlyAllowed = currentList.includes(subEventId);
          previousStates.set(cellKey, currentlyAllowed);

          if (currentlyAllowed === allow) {
            continue;
          }
          changed = true;
          next[invitationCodeId] = allow
            ? Array.from(new Set([...currentList, subEventId]))
            : currentList.filter((id) => id !== subEventId);
        }

        return changed ? next : prev;
      });

      const rollback = () => {
        setAccessMatrix((prev) => {
          const next = { ...prev };
          let changed = false;

          for (const { invitationCodeId, subEventId } of entries) {
            const cellKey = `${invitationCodeId}:${subEventId}`;
            if (latestCellRequestRef.current.get(cellKey) !== requestId) {
              continue;
            }
            const previousAllowed = previousStates.get(cellKey) ?? false;
            const currentList = next[invitationCodeId] || [];
            const currentlyAllowed = currentList.includes(subEventId);
            if (currentlyAllowed === previousAllowed) {
              continue;
            }
            changed = true;
            next[invitationCodeId] = previousAllowed
              ? Array.from(new Set([...currentList, subEventId]))
              : currentList.filter((id) => id !== subEventId);
          }

          return changed ? next : prev;
        });
      };

      return { rollback };
    },
    []
  );

  // Optimistic Atomic Single Cell Toggle
  const handleToggleCell = useCallback(
    async (invitationCodeId: string, subEventId: string, willAllow: boolean) => {
      const { rollback } = applyOptimisticCellMutation([
        { invitationCodeId, subEventId, allow: willAllow },
      ]);

      try {
        const res = await fetch(withBasePath('/api/admin/sub-events/access/batch'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            invitationCodeIds: [invitationCodeId],
            subEventIds: [subEventId],
            action: willAllow ? 'grant' : 'revoke',
          }),
        });

        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson.error || 'Failed to update access');
        }
        addToast('Sub-event access updated.', 'success');
        invalidateRsvpSummary();
      } catch (e: unknown) {
        rollback();
        addToast(getErrorMessage(e, 'Failed to update access. Reverted changes.'), 'error');
      }
    },
    [applyOptimisticCellMutation, addToast, invalidateRsvpSummary]
  );

  // Bulk Column Toggle (for all currently filtered guests)
  const executeColumnToggle = useCallback(
    async (subEventId: string, action: 'grant' | 'revoke') => {
      const latestSearchQuery = searchQueryRef.current;
      const body: BatchSubEventAccessRequest = {
        subEventIds: [subEventId],
        action,
      };

      if (latestSearchQuery.trim()) body.search = latestSearchQuery.trim();
      if (selectedTagFilter !== 'all') body.partyTags = [selectedTagFilter];
      if (selectedGroupFilter !== 'all') body.partyGroups = [selectedGroupFilter];
      if (selectedHouseholdFilter !== 'all') body.householdName = [selectedHouseholdFilter];

      try {
        const res = await fetch(withBasePath('/api/admin/sub-events/access/batch'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });

        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson.error || 'Batch column update failed');
        }
        addToast(
          `Access ${action === 'grant' ? 'granted' : 'revoked'} for column across matching guests.`,
          'success'
        );
        invalidateRsvpSummary();
        if (debouncedSearchQuery !== latestSearchQuery) {
          setIsLoading(true);
          setDebouncedSearchQuery(latestSearchQuery);
          setCurrentPage(1);
        } else {
          void fetchMatrix({ searchQuery: latestSearchQuery });
        }
      } catch (e: unknown) {
        addToast(getErrorMessage(e, 'Batch update failed.'), 'error');
      }
    },
    [
      selectedTagFilter,
      selectedGroupFilter,
      selectedHouseholdFilter,
      addToast,
      invalidateRsvpSummary,
      debouncedSearchQuery,
      fetchMatrix,
    ]
  );

  const handleColumnToggle = useCallback(
    async (subEventId: string, action: 'grant' | 'revoke', triggerEl?: HTMLElement | null) => {
      if (action === 'grant') {
        await executeColumnToggle(subEventId, action);
        return;
      }

      captureRevokeTrigger(triggerEl);

      const evt = subEvents.find((s) => s.id === subEventId);
      const eventTitle = evt?.title || 'this sub-event';
      const guestCount = totalRecords;
      const hasActiveFilters = Boolean(
        debouncedSearchQuery.trim() ||
          selectedTagFilter !== 'all' ||
          selectedGroupFilter !== 'all' ||
          selectedHouseholdFilter !== 'all'
      );
      const isSinglePageScope = totalPages <= 1 && totalRecords <= invitationCodes.length;
      const summaryItem = !hasActiveFilters ? rsvpSummaryByEvent[subEventId] : undefined;

      let submittedRsvpCount: number | null;
      if (submittedRsvpCountsByEvent !== null) {
        submittedRsvpCount = submittedRsvpCountsByEvent[subEventId] ?? 0;
      } else if (summaryItem) {
        submittedRsvpCount = (summaryItem.attendingCount ?? 0) + (summaryItem.declinedCount ?? 0);
      } else if (isSinglePageScope) {
        submittedRsvpCount = invitationCodes.filter((c) => {
          const st = c.eventRsvps?.[subEventId]?.status;
          return st === 'attending' || st === 'declined';
        }).length;
      } else {
        submittedRsvpCount = null;
      }

      openRevokeConfirmation({
        title: 'Confirm Bulk Revocation',
        summary: `Revoke ${eventTitle} access (1 event) for ${guestCount} matching ${guestCount === 1 ? 'guest' : 'guests'}?`,
        guestCount,
        eventCount: 1,
        submittedRsvpCount,
        unavailableScope: 'matching',
        execute: () => executeColumnToggle(subEventId, 'revoke'),
      });
    },
    [
      executeColumnToggle,
      openRevokeConfirmation,
      subEvents,
      totalRecords,
      debouncedSearchQuery,
      selectedTagFilter,
      selectedGroupFilter,
      selectedHouseholdFilter,
      totalPages,
      invitationCodes,
      rsvpSummaryByEvent,
      submittedRsvpCountsByEvent,
      captureRevokeTrigger,
    ]
  );

  // Bulk Row Toggle (for all private sub-events for a single guest)
  const executeRowToggle = useCallback(
    async (invitationCodeId: string, action: 'grant' | 'revoke') => {
      const privateIds = privateSubEvents.map((s) => s.id);
      if (privateIds.length === 0) return;

      const { rollback } = applyOptimisticCellMutation(
        privateIds.map((subEventId) => ({
          invitationCodeId,
          subEventId,
          allow: action === 'grant',
        }))
      );

      try {
        const res = await fetch(withBasePath('/api/admin/sub-events/access/batch'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            invitationCodeIds: [invitationCodeId],
            subEventIds: privateIds,
            action,
          }),
        });

        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson.error || 'Batch row update failed');
        }
        addToast(`Row permissions ${action === 'grant' ? 'granted' : 'revoked'}.`, 'success');
        invalidateRsvpSummary();
      } catch (e: unknown) {
        rollback();
        addToast(getErrorMessage(e, 'Failed to update row access. Reverted changes.'), 'error');
      }
    },
    [privateSubEvents, applyOptimisticCellMutation, addToast, invalidateRsvpSummary]
  );

  const handleRowToggle = useCallback(
    async (
      invitationCodeId: string,
      action: 'grant' | 'revoke',
      triggerEl?: HTMLElement | null
    ) => {
      const privateIds = privateSubEvents.map((s) => s.id);
      if (privateIds.length === 0) return;

      if (action === 'grant') {
        await executeRowToggle(invitationCodeId, action);
        return;
      }

      captureRevokeTrigger(triggerEl);

      const code = invitationCodes.find((c) => c.id === invitationCodeId);
      const guestLabel = code?.guestName || 'this guest';
      const submittedRsvpCount = privateIds.filter((evtId) => {
        const st = code?.eventRsvps?.[evtId]?.status;
        return st === 'attending' || st === 'declined';
      }).length;
      openRevokeConfirmation({
        title: 'Confirm Bulk Revocation',
        summary: `Revoke access to ${privateIds.length} private ${privateIds.length === 1 ? 'event' : 'events'} for 1 guest (${guestLabel})?`,
        guestCount: 1,
        eventCount: privateIds.length,
        submittedRsvpCount,
        singleGuest: true,
        execute: () => executeRowToggle(invitationCodeId, 'revoke'),
      });
    },
    [
      privateSubEvents,
      executeRowToggle,
      openRevokeConfirmation,
      invitationCodes,
      captureRevokeTrigger,
    ]
  );

  // Batch action for multi-selected rows
  const executeBatchSelectedRows = async (
    action: 'grant' | 'revoke',
    targetSubEventIds: string[],
    targetRowIds: string[]
  ) => {
    if (targetRowIds.length === 0 || targetSubEventIds.length === 0) return;

    const { rollback } = applyOptimisticCellMutation(
      targetRowIds.flatMap((invitationCodeId) =>
        targetSubEventIds.map((subEventId) => ({
          invitationCodeId,
          subEventId,
          allow: action === 'grant',
        }))
      )
    );

    try {
      const res = await fetch(withBasePath('/api/admin/sub-events/access/batch'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invitationCodeIds: targetRowIds,
          subEventIds: targetSubEventIds,
          action,
        }),
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'Batch update failed');
      }

      addToast(`Batch ${action} completed for ${targetRowIds.length} selected guests.`, 'success');
      invalidateRsvpSummary();
    } catch (e: unknown) {
      rollback();
      addToast(getErrorMessage(e, 'Batch update failed. Reverted changes.'), 'error');
    }
  };

  const handleBatchSelectedRows = async (
    action: 'grant' | 'revoke',
    subEventIdsToApply?: string[],
    triggerEl?: HTMLElement | null
  ) => {
    if (selectedRowIds.length === 0) return;
    const targetSubEventIds = subEventIdsToApply || privateSubEvents.map((s) => s.id);
    if (targetSubEventIds.length === 0) return;

    const targetRowIdsSnapshot = [...selectedRowIds];
    const targetEventIdsSnapshot = [...targetSubEventIds];

    if (action === 'grant') {
      await executeBatchSelectedRows('grant', targetEventIdsSnapshot, targetRowIdsSnapshot);
      return;
    }

    if (isPreviewingRevoke) return;

    captureRevokeTrigger(triggerEl);

    const eventTitles = targetEventIdsSnapshot
      .map((id) => subEvents.find((s) => s.id === id)?.title)
      .filter((t): t is string => Boolean(t));
    const eventSummaryLabel = formatEventListLabel(eventTitles);
    const currentPageIds = new Set(invitationCodes.map((c) => c.id));
    const hasCrossPageSelection = targetRowIdsSnapshot.some((id) => !currentPageIds.has(id));
    const summary = `Revoke ${eventSummaryLabel} access (${targetEventIdsSnapshot.length} ${targetEventIdsSnapshot.length === 1 ? 'event' : 'events'}) for ${targetRowIdsSnapshot.length} selected ${targetRowIdsSnapshot.length === 1 ? 'guest' : 'guests'}?`;

    if (!hasCrossPageSelection) {
      const selectedSet = new Set(targetRowIdsSnapshot);
      const submittedRsvpCount = invitationCodes.filter((c) => {
        if (!selectedSet.has(c.id)) return false;
        return targetEventIdsSnapshot.some((evtId) => {
          const st = c.eventRsvps?.[evtId]?.status;
          return st === 'attending' || st === 'declined';
        });
      }).length;

      openRevokeConfirmation({
        title: 'Confirm Bulk Revocation',
        summary,
        guestCount: targetRowIdsSnapshot.length,
        eventCount: targetEventIdsSnapshot.length,
        submittedRsvpCount,
        unavailableScope: 'selected',
        onBeforeOpen: () => setIsTargetPickerOpen(false),
        execute: () =>
          executeBatchSelectedRows('revoke', targetEventIdsSnapshot, targetRowIdsSnapshot),
      });
      return;
    }

    await requestDryRunRevokeConfirmation({
      title: 'Confirm Bulk Revocation',
      summary,
      guestCount: targetRowIdsSnapshot.length,
      eventCount: targetEventIdsSnapshot.length,
      invitationCodeIds: targetRowIdsSnapshot,
      subEventIds: targetEventIdsSnapshot,
      unavailableScope: 'selected',
      onBeforeOpen: () => setIsTargetPickerOpen(false),
      execute: () =>
        executeBatchSelectedRows('revoke', targetEventIdsSnapshot, targetRowIdsSnapshot),
    });
  };

  // Create or Update Sub-Event
  const handleSaveSubEvent = async (payload: Partial<SubEventDTO>, editingId?: string) => {
    try {
      if (editingId) {
        const updated = await updateSubEvent(editingId, payload);
        invalidateRsvpSummary();
        await fetchMatrix({ includeFilterOptions: true, includeSubEventMetadata: true });
        setSubEvents((prev) =>
          sortSubEventsBySchedule(
            prev.map((evt) =>
              evt.id === editingId
                ? {
                  ...evt,
                  ...payload,
                  ...(updated || {}),
                }
                : evt
            )
          )
        );
        setEditingSubEvent(null);
        addToast('Sub-event updated successfully.', 'success');
      } else {
        const created = await createSubEvent(payload);
        invalidateRsvpSummary();
        addToast('Sub-event created successfully!', 'success');
        await fetchMatrix({ includeFilterOptions: true, includeSubEventMetadata: true });
        if (created && created.id) {
          setSubEvents((prev) =>
            prev.some((evt) => evt.id === created.id)
              ? prev
              : sortSubEventsBySchedule([
                ...prev,
                {
                  ...payload,
                  ...created,
                  isPrivate: Boolean(created.isPrivate ?? payload.isPrivate),
                } as SubEvent,
              ])
          );
        }
      }
    } catch (err: unknown) {
      addToast(
        err instanceof Error && err.message
          ? err.message
          : editingId
            ? 'Error updating sub-event'
            : 'Error creating sub-event',
        'error'
      );
      throw err;
    }
  };

  // Delete Sub-Event after confirmation
  const handleConfirmDeleteSubEvent = async (target: SubEvent) => {
    try {
      await removeSubEvent(target.id);
      invalidateRsvpSummary();
      await fetchMatrix({ includeFilterOptions: true, includeSubEventMetadata: true });
      setSubEvents((prev) => prev.filter((evt) => evt.id !== target.id));
      setAccessMatrix((prev) => {
        const next: Record<string, string[]> = {};
        Object.entries(prev).forEach(([invId, ids]) => {
          next[invId] = ids.filter((id) => id !== target.id);
        });
        return next;
      });
      if (editingSubEvent?.id === target.id) {
        setEditingSubEvent(null);
      }
      addToast('Sub-event deleted successfully.', 'success');
    } catch (err: unknown) {
      addToast(
        err instanceof Error && err.message ? err.message : 'Error deleting sub-event',
        'error'
      );
      throw err;
    }
  };

  // Stable header action callbacks
  const handleEditSubEvent = useCallback((evt: SubEvent) => {
    setEditingSubEvent(evt);
    setIsModalOpen(true);
  }, []);

  const handleDeleteSubEvent = useCallback((evt: SubEvent) => {
    setDeletingSubEvent(evt);
  }, []);

  // Row selection helpers
  const selectedRowIdSet = useMemo(() => new Set(selectedRowIds), [selectedRowIds]);

  const handleToggleSelectRow = useCallback((invitationCodeId: string, checked: boolean) => {
    if (checked) {
      setSelectedRowIds((prev) =>
        prev.includes(invitationCodeId) ? prev : [...prev, invitationCodeId]
      );
    } else {
      setSelectedRowIds((prev) => prev.filter((id) => id !== invitationCodeId));
    }
  }, []);

  const handleToggleSelectAllPaginated = useCallback(
    (checked: boolean) => {
      if (checked) {
        const currentIds = paginatedCodes.map((c) => c.id);
        setSelectedRowIds((prev) => Array.from(new Set([...prev, ...currentIds])));
      } else {
        const currentIds = new Set(paginatedCodes.map((c) => c.id));
        setSelectedRowIds((prev) => prev.filter((id) => !currentIds.has(id)));
      }
    },
    [paginatedCodes]
  );

  const isAllPaginatedSelected = useMemo(
    () => paginatedCodes.length > 0 && paginatedCodes.every((c) => selectedRowIdSet.has(c.id)),
    [paginatedCodes, selectedRowIdSet]
  );

  return (
    <div className="py-6 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-extrabold text-primary tracking-tight">Sub-Events Access Matrix</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
            Manage private sub-event permissions across guest invitation codes in bulk.
          </p>
        </div>
        <Button onClick={() => {
          setEditingSubEvent(null);
          setIsModalOpen(true);
        }}>
          + Create New Sub-Event
        </Button>
      </div>

      {/* Filter and Search Bar */}
      <div className="bg-white dark:bg-gray-800 p-4 rounded-xl shadow border border-gray-200 dark:border-gray-700 flex flex-wrap gap-4 items-center justify-between">
        <div className="flex flex-wrap gap-3 items-center flex-1">
          {/* Search Input */}
          <div className="min-w-[200px] flex-1">
            <label htmlFor="matrix-search" className="sr-only">
              Search guests or households
            </label>
            <input
              id="matrix-search"
              type="text"
              placeholder="Search guest, code, household..."
              value={searchQuery}
              onChange={(e) => {
                const nextValue = e.target.value;
                searchQueryRef.current = nextValue;
                setSearchQuery(nextValue);
                setSelectedRowIds((prev) => (prev.length === 0 ? prev : []));
              }}
              className="w-full px-3 py-2 border rounded-lg text-sm bg-gray-50 dark:bg-gray-900 border-gray-300 dark:border-gray-600 focus:ring-primary focus:border-primary text-gray-900 dark:text-white"
            />
          </div>

          {/* Party Tag Filter */}
          <div>
            <select
              aria-label="Filter by Party Tag"
              value={selectedTagFilter}
              onChange={(e) => {
                setSelectedTagFilter(e.target.value);
                setDebouncedSearchQuery(searchQuery);
                setCurrentPage(1);
                setSelectedRowIds([]);
                setIsLoading(true);
              }}
              className="px-3 py-2 border rounded-lg text-sm bg-gray-50 dark:bg-gray-900 border-gray-300 dark:border-gray-600 text-gray-900 dark:text-white"
            >
              <option value="all">All Party Tags ({allTags.length})</option>
              {allTags.map((tag) => (
                <option key={tag} value={tag}>
                  Tag: {tag}
                </option>
              ))}
            </select>
          </div>

          {/* Party Group Filter */}
          <div>
            <select
              aria-label="Filter by Party Group"
              value={selectedGroupFilter}
              onChange={(e) => {
                setSelectedGroupFilter(e.target.value);
                setDebouncedSearchQuery(searchQuery);
                setCurrentPage(1);
                setSelectedRowIds([]);
                setIsLoading(true);
              }}
              className="px-3 py-2 border rounded-lg text-sm bg-gray-50 dark:bg-gray-900 border-gray-300 dark:border-gray-600 text-gray-900 dark:text-white"
            >
              <option value="all">All Party Groups ({allGroups.length})</option>
              {allGroups.map((grp) => (
                <option key={grp} value={grp}>
                  Group: {grp}
                </option>
              ))}
            </select>
          </div>

          {/* Household Filter */}
          <div>
            <select
              aria-label="Filter by Household"
              value={selectedHouseholdFilter}
              onChange={(e) => {
                setSelectedHouseholdFilter(e.target.value);
                setDebouncedSearchQuery(searchQuery);
                setCurrentPage(1);
                setSelectedRowIds([]);
                setIsLoading(true);
              }}
              className="px-3 py-2 border rounded-lg text-sm bg-gray-50 dark:bg-gray-900 border-gray-300 dark:border-gray-600 text-gray-900 dark:text-white"
            >
              <option value="all">All Households ({allHouseholds.length})</option>
              {allHouseholds.map((h) => (
                <option key={h} value={h}>
                  Household: {h}
                </option>
              ))}
            </select>
          </div>

          {/* Clear Filters */}
          {(searchQuery ||
            selectedTagFilter !== 'all' ||
            selectedGroupFilter !== 'all' ||
            selectedHouseholdFilter !== 'all') && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                const willTriggerEffectFetch =
                  debouncedSearchQuery !== '' ||
                  selectedTagFilter !== 'all' ||
                  selectedGroupFilter !== 'all' ||
                  selectedHouseholdFilter !== 'all' ||
                  currentPage !== 1;

                requestFocusHandoff('#matrix-search');

                searchQueryRef.current = '';
                setSearchQuery('');
                setDebouncedSearchQuery('');
                setSelectedTagFilter('all');
                setSelectedGroupFilter('all');
                setSelectedHouseholdFilter('all');
                setCurrentPage(1);
                setSelectedRowIds((prev) => (prev.length === 0 ? prev : []));

                if (willTriggerEffectFetch) {
                  setIsLoading(true);
                } else {
                  void fetchMatrix({
                    page: 1,
                    searchQuery: '',
                    selectedTagFilter: 'all',
                    selectedGroupFilter: 'all',
                    selectedHouseholdFilter: 'all',
                  });
                }
              }}
            >
              Clear Filters
            </Button>
          )}
        </div>

        {/* Page size selector */}
        <div className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-300">
          <span>Per page:</span>
          <select
            aria-label="Rows per page"
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setDebouncedSearchQuery(searchQuery);
              setCurrentPage(1);
              setIsLoading(true);
            }}
            className="px-2 py-1 border rounded text-sm bg-gray-50 dark:bg-gray-900 border-gray-300 dark:border-gray-600"
          >
            <option value={10}>10</option>
            <option value={25}>25</option>
            <option value={50}>50</option>
            <option value={100}>100</option>
          </select>
        </div>
      </div>

      {/* Access Matrix Table Container */}
      <div
        aria-busy={isLoading}
        className="bg-white dark:bg-gray-800 rounded-xl shadow border border-gray-200 dark:border-gray-700 overflow-hidden"
      >
        {isLoading && !hasLoadedOnce ? (
          <LiveStatusRegion
            visuallyHidden={false}
            className="p-12 text-center text-gray-500 dark:text-gray-400"
          >
            Loading sub-event access matrix...
          </LiveStatusRegion>
        ) : (
          <>
            <LiveStatusRegion
              visuallyHidden={!isLoading}
              className={
                isLoading
                  ? 'px-4 py-2 border-b border-gray-200 dark:border-gray-700 bg-rose-50/80 dark:bg-rose-950/40 text-xs font-medium text-primary dark:text-rose-200 flex items-center gap-2'
                  : undefined
              }
            >
              {isLoading ? (
                <>
                  <span
                    aria-hidden="true"
                    className="inline-block h-3.5 w-3.5 rounded-full border-2 border-current border-t-transparent animate-spin shrink-0"
                  />
                  <span>Updating sub-event access matrix...</span>
                </>
              ) : null}
            </LiveStatusRegion>

            {subEvents.length === 0 ? (
              <div className="p-12 text-center text-gray-500 dark:text-gray-400">
                No sub-events created yet. Click &quot;+ Create New Sub-Event&quot; to get started.
              </div>
            ) : (
              <>
                {/* Mobile-only Quick-Jump Event Pill Strip */}
                <div
                  role="navigation"
                  aria-label="Jump to sub-event column"
                  data-testid="mobile-event-jump-strip"
                  className="md:hidden px-3 py-2.5 border-b border-gray-200 dark:border-gray-700 bg-gray-50/70 dark:bg-gray-900/40 flex items-center gap-2 overflow-x-auto"
                >
                  <span className="text-xs font-medium text-gray-600 dark:text-gray-300 whitespace-nowrap">
                    Jump to event:
                  </span>
                  {subEvents.map((evt) => {
                    const isActive = activeJumpEventId === evt.id;
                    return (
                      <button
                        key={evt.id}
                        type="button"
                        aria-pressed={isActive}
                        onClick={() => {
                          setActiveJumpEventId(evt.id);
                          const headerEl = subEventHeaderRefs.current[evt.id];
                          if (headerEl && typeof headerEl.scrollIntoView === 'function') {
                            headerEl.scrollIntoView({
                              behavior: 'smooth',
                              block: 'nearest',
                              inline: 'start',
                            });
                          }
                        }}
                        className={`px-2.5 py-1 rounded-full text-xs whitespace-nowrap border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                          isActive
                            ? 'font-semibold bg-red-50 dark:bg-red-950/50 border-primary text-primary dark:text-red-200'
                            : 'font-medium bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-gray-300 dark:hover:border-gray-600'
                        }`}
                      >
                        {evt.title}
                      </button>
                    );
                  })}
                </div>

                <Table
                  containerAriaLabel="Sub-events access matrix"
                  containerClassName="focus-visible:ring-inset"
                  scrollPaddingLeft="19.5rem"
                  className="text-left border-collapse"
                >
                  <MatrixTableHeader
                    subEvents={subEvents}
                    scheduleLabelsByEventId={scheduleLabelsByEventId}
                    rsvpSummaryByEvent={rsvpSummaryByEvent}
                    totalRecords={totalRecords}
                    isAllPaginatedSelected={isAllPaginatedSelected}
                    selectAllCheckboxRef={selectAllCheckboxRef}
                    onToggleSelectAll={handleToggleSelectAllPaginated}
                    onEditSubEvent={handleEditSubEvent}
                    onDeleteSubEvent={handleDeleteSubEvent}
                    onColumnToggle={handleColumnToggle}
                    setHeaderRef={setSubEventHeaderRef}
                    onProfilerRender={onProfilerRender}
                  />

                  <tbody
                    className={`divide-y divide-gray-200 dark:divide-gray-700 transition-opacity duration-200 ${
                      isLoading ? 'opacity-60' : ''
                    }`}
                  >
                    {paginatedCodes.length === 0 ? (
                      <tr>
                        <td
                          colSpan={2 + subEvents.length}
                          className="p-12 text-center text-gray-500 dark:text-gray-400"
                        >
                          No invitation codes match your filter criteria.
                        </td>
                      </tr>
                    ) : (
                      paginatedCodes.map((code) => (
                        <MatrixGuestRow
                          key={code.id}
                          code={code}
                          subEvents={subEvents}
                          hasPrivateSubEvents={privateSubEvents.length > 0}
                          allowedIds={accessMatrix[code.id] ?? EMPTY_ALLOWED_IDS}
                          isSelectedRow={selectedRowIdSet.has(code.id)}
                          onToggleSelectRow={handleToggleSelectRow}
                          onRowToggle={handleRowToggle}
                          onToggleCell={handleToggleCell}
                          onProfilerRender={onProfilerRender}
                        />
                      ))
                    )}
                  </tbody>
                </Table>
              </>
            )}
          </>
        )}

        {/* Pagination Footer */}
        {totalRecords > 0 && (
          <div className="p-4 border-t border-gray-200 dark:border-gray-700 flex flex-col sm:flex-row items-center justify-between gap-3 text-sm text-gray-600 dark:text-gray-300">
            <div>
              Showing {totalRecords === 0 ? 0 : (currentPage - 1) * pageSize + 1} to{' '}
              {Math.min(currentPage * pageSize, totalRecords)} of {totalRecords} guests
            </div>

            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={currentPage <= 1}
                onClick={() => {
                  setIsLoading(true);
                  setCurrentPage((p) => Math.max(1, p - 1));
                }}
              >
                Previous
              </Button>
              <span className="px-2 font-medium">
                Page {currentPage} of {totalPages}
              </span>
              <Button
                variant="secondary"
                size="sm"
                disabled={currentPage >= totalPages}
                onClick={() => {
                  setIsLoading(true);
                  setCurrentPage((p) => Math.min(totalPages, p + 1));
                }}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Floating Multi-Guest Action Bar */}
      {selectedRowIds.length > 0 && (
        <StickyBar
          edge="bottom"
          scope="document"
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 w-11/12 max-w-3xl bg-gray-900 text-white dark:bg-gray-800 p-4 rounded-2xl shadow-2xl border border-gray-700 flex flex-wrap items-center justify-between gap-3 animate-fade-in"
        >
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-bold px-2.5 py-1 bg-primary text-white rounded-lg text-xs tracking-wide uppercase">
              {selectedRowIds.length} Guests Selected
            </span>

            {privateSubEvents.length > 0 && (
              <div
                ref={targetPickerRef}
                className="relative"
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && isTargetPickerOpen) {
                    e.preventDefault();
                    e.stopPropagation();
                    setIsTargetPickerOpen(false);
                    targetPickerTriggerRef.current?.focus();
                  }
                }}
              >
                <button
                  ref={targetPickerTriggerRef}
                  type="button"
                  aria-expanded={isTargetPickerOpen}
                  aria-controls="sticky-bar-target-events-popover"
                  onClick={() => setIsTargetPickerOpen((prev) => !prev)}
                  className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  <span>Target Events ({selectedTargetSubEventIds.length} selected)</span>
                  <span aria-hidden="true">{isTargetPickerOpen ? '▾' : '▴'}</span>
                </button>

                {isTargetPickerOpen && (
                  <div
                    id="sticky-bar-target-events-popover"
                    role="group"
                    aria-label="Select target private events"
                    className="absolute bottom-full mb-2.5 left-0 w-64 bg-white dark:bg-gray-900 text-gray-900 dark:text-white rounded-xl border border-gray-200 dark:border-gray-700 shadow-xl p-3 space-y-2 z-50"
                  >
                    <div className="flex items-center justify-between gap-2 pb-1 border-b border-gray-200 dark:border-gray-700">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                        Select Target Events
                      </span>
                      <div className="flex items-center gap-2 text-[11px]">
                        <button
                          type="button"
                          onClick={() =>
                            setCustomTargetSubEventIds(privateSubEvents.map((evt) => evt.id))
                          }
                          className="text-primary hover:underline font-medium"
                        >
                          All
                        </button>
                        <span aria-hidden="true" className="text-muted-text">
                          |
                        </span>
                        <button
                          type="button"
                          onClick={() => setCustomTargetSubEventIds([])}
                          className="text-gray-600 dark:text-gray-300 hover:underline font-medium"
                        >
                          None
                        </button>
                      </div>
                    </div>

                    <div className="max-h-48 overflow-y-auto space-y-1">
                      {privateSubEvents.map((evt) => {
                        const isChecked = selectedTargetSubEventIds.includes(evt.id);
                        return (
                          <label
                            key={evt.id}
                            className="flex items-center gap-2.5 cursor-pointer py-1 px-1 rounded hover:bg-gray-100 dark:hover:bg-gray-800"
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setCustomTargetSubEventIds(
                                    Array.from(new Set([...selectedTargetSubEventIds, evt.id]))
                                  );
                                } else {
                                  setCustomTargetSubEventIds(
                                    selectedTargetSubEventIds.filter((id) => id !== evt.id)
                                  );
                                }
                              }}
                              className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
                            />
                            <span className="text-sm text-gray-900 dark:text-gray-100 truncate">
                              {evt.title}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={selectedTargetSubEventIds.length === 0}
              onClick={() => handleBatchSelectedRows('grant', selectedTargetSubEventIds)}
            >
              Grant Selected Events
            </Button>
            <Button
              size="sm"
              variant="danger"
              busy={isPreviewingRevoke}
              disabled={selectedTargetSubEventIds.length === 0 || isPreviewingRevoke}
              onClick={(e) =>
                handleBatchSelectedRows('revoke', selectedTargetSubEventIds, e.currentTarget)
              }
            >
              Revoke Selected Events
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                requestFocusHandoff(() => selectAllCheckboxRef.current, {
                  fallback: '#matrix-search',
                  timeoutMs: 0,
                });
                setSelectedRowIds([]);
                setIsTargetPickerOpen(false);
                setCustomTargetSubEventIds(null);
              }}
            >
              Clear Selection
            </Button>
          </div>
        </StickyBar>
      )}

      <BulkRevokeConfirmDialog
        pendingRevoke={pendingRevoke}
        isConfirming={isConfirmingRevoke}
        onCancel={cancelRevoke}
        onConfirm={confirmRevoke}
        returnFocusRef={revokeTriggerRef}
      />

      <SubEventEditorModal
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false);
          setEditingSubEvent(null);
        }}
        editingEvent={editingSubEvent}
        onSave={handleSaveSubEvent}
        timezone={effectiveTimezone}
        existingSubEvents={subEvents}
        onSelectEdit={(evt) => setEditingSubEvent(evt)}
        onRequestDelete={(evt) => setDeletingSubEvent(evt)}
      />

      <SubEventDeleteConfirmModal
        subEvent={deletingSubEvent}
        onClose={() => setDeletingSubEvent(null)}
        onConfirm={handleConfirmDeleteSubEvent}
      />
    </div>
  );
}

export default function SubEventsMatrixPage({
  onProfilerRender,
}: SubEventsMatrixPageProps = {}) {
  const existingQueryClient = useContext(QueryClientContext);
  const [fallbackQueryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      })
  );

  if (existingQueryClient) {
    return <SubEventsMatrixPageContent onProfilerRender={onProfilerRender} />;
  }

  return (
    <QueryClientProvider client={fallbackQueryClient}>
      <SubEventsMatrixPageContent onProfilerRender={onProfilerRender} />
    </QueryClientProvider>
  );
}
