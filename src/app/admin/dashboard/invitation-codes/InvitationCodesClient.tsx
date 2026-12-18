'use client';

import React, { useState, useMemo, useEffect, useId, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAdminInvitationCodes } from '@/hooks/admin/useAdminInvitationCodes';
import { useAdminSubEvents } from '@/hooks/admin/useAdminSubEvents';
import {
  useBulkSubEventRevokeConfirm,
  formatEventListLabel,
} from '@/hooks/admin/useBulkSubEventRevokeConfirm';
import { BulkRevokeConfirmDialog } from '@/components/admin/BulkRevokeConfirmDialog';
import { ADMIN_RSVP_SUMMARY_QUERY_KEY } from '@/lib/adminCacheSync';
import { FormGroup, Label, Input, Select } from '@/components/ui/forms';
import { Button, BUTTON_DEFAULT_STYLE, getButtonClassName } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Dialog, useDirtyConfirmClose } from '@/components/ui/Dialog';
import { StickyBar } from '@/components/ui/useStickyOffset';
import { ToggleButtonGroup } from '@/components/ui/ToggleButtonGroup';
import { SegmentedTabs, SegmentedTabPanel } from '@/components/ui/SegmentedTabs';
import { useToast } from '@/components/ui/ToastProvider';
import { useFocusSuccessor } from '@/hooks/useFocusSuccessor';
import type { InvitationQRPreviewGuest } from '@/components/admin/InvitationQRPreviewModal';
import type { PrintableInvitationCode } from '@/components/admin/InvitationQRPrintLabelsModal';
import type { EditableSubEvent } from '@/components/admin/SubEventEditorModal';
import { AdminViewState } from '@/components/admin/AdminViewState';
import { stripAddressCollectionTag } from '@/utils/addressCollectionTag';
import {
  OPEN_PLUS_ONE_PLACEHOLDER,
  deriveHouseholdMembersFromInvitation,
  extractDietaryTags,
  extractHouseholdNotes,
  hasAddressCollectionTag,
  isPlaceholderPlusOneName,
  matchDietaryCategory,
  getAttendanceStatus,
  formatGuestPlusOneNames,
  formatGuestMealSelections,
  formatGuestCustomAnswers,
  isAddressComplete,
  type HouseholdMemberDTO,
  type HouseholdMemberRole,
  type InvitationCodeDTO,
  type MergeDuplicatesOptions,
  type MergeInvitationCodesPreviewResult,
  type MergeMemberResolutionInput,
  type MergePreviewMemberItem,
} from '@/features/registry';
import type { RsvpSummaryResponse, SubEventDTO } from '@/features/sub-events';
import {
  computeMergedInvitationPreview,
  resolveAddressCollectionMatches,
} from '@/utils/invitationValidation';
import { INVITATION_DEFAULT_PAGE_SIZE } from '@/utils/invitationPagination';
import { withBasePath } from '@/lib/basePath';
import { downloadExportBlob } from '@/utils/exportDownload';

const EMPTY_SUB_EVENT_IDS: string[] = [];

const CsvImportWizardModal = dynamic(
  () =>
    import('@/components/admin/CsvImportWizardModal').then(
      (mod) => mod.CsvImportWizardModal
    ),
  { ssr: false, loading: () => null }
);

const BroadcastModal = dynamic(
  () =>
    import('@/components/admin/BroadcastModal').then(
      (mod) => mod.BroadcastModal
    ),
  { ssr: false, loading: () => null }
);

const InvitationQRPreviewModal = dynamic(
  () =>
    import('@/components/admin/InvitationQRPreviewModal').then(
      (mod) => mod.InvitationQRPreviewModal
    ),
  { ssr: false, loading: () => null }
);

const InvitationQRPrintLabelsModal = dynamic(
  () =>
    import('@/components/admin/InvitationQRPrintLabelsModal').then(
      (mod) => mod.InvitationQRPrintLabelsModal
    ),
  { ssr: false, loading: () => null }
);

const GuestEditorForm = dynamic(
  () =>
    import('@/components/admin/GuestEditorModal').then(
      (mod) => mod.GuestEditorForm
    ),
  { ssr: false, loading: () => null }
);

const GuestEditorModal = dynamic(
  () =>
    import('@/components/admin/GuestEditorModal').then(
      (mod) => mod.GuestEditorModal
    ),
  { ssr: false, loading: () => null }
);

const SubEventEditorModal = dynamic(
  () =>
    import('@/components/admin/SubEventEditorModal').then(
      (mod) => mod.SubEventEditorModal
    ),
  { ssr: false, loading: () => null }
);

const SubEventDeleteConfirmModal = dynamic(
  () =>
    import('@/components/admin/SubEventEditorModal').then(
      (mod) => mod.SubEventDeleteConfirmModal
    ),
  { ssr: false, loading: () => null }
);

let hasPrefetchedCsvImportWizardModal = false;
function preloadCsvImportWizardModal() {
  if (hasPrefetchedCsvImportWizardModal) return;
  hasPrefetchedCsvImportWizardModal = true;
  void import('@/components/admin/CsvImportWizardModal').catch(() => {
    hasPrefetchedCsvImportWizardModal = false;
  });
}

let hasPrefetchedBroadcastModal = false;
function preloadBroadcastModal() {
  if (hasPrefetchedBroadcastModal) return;
  hasPrefetchedBroadcastModal = true;
  void import('@/components/admin/BroadcastModal').catch(() => {
    hasPrefetchedBroadcastModal = false;
  });
}

let hasPrefetchedInvitationQRPreviewModal = false;
function preloadInvitationQRPreviewModal() {
  if (hasPrefetchedInvitationQRPreviewModal) return;
  hasPrefetchedInvitationQRPreviewModal = true;
  void import('@/components/admin/InvitationQRPreviewModal').catch(() => {
    hasPrefetchedInvitationQRPreviewModal = false;
  });
}

let hasPrefetchedInvitationQRPrintLabelsModal = false;
function preloadInvitationQRPrintLabelsModal() {
  if (hasPrefetchedInvitationQRPrintLabelsModal) return;
  hasPrefetchedInvitationQRPrintLabelsModal = true;
  void import('@/components/admin/InvitationQRPrintLabelsModal').catch(() => {
    hasPrefetchedInvitationQRPrintLabelsModal = false;
  });
}

let hasPrefetchedGuestEditorModal = false;
function preloadGuestEditorModal() {
  if (hasPrefetchedGuestEditorModal) return;
  hasPrefetchedGuestEditorModal = true;
  void import('@/components/admin/GuestEditorModal').catch(() => {
    hasPrefetchedGuestEditorModal = false;
  });
}

let hasPrefetchedSubEventEditorModal = false;
function preloadSubEventEditorModal() {
  if (hasPrefetchedSubEventEditorModal) return;
  hasPrefetchedSubEventEditorModal = true;
  void import('@/components/admin/SubEventEditorModal').catch(() => {
    hasPrefetchedSubEventEditorModal = false;
  });
}

interface GuestEventRsvpPill {
  key: string;
  title: string;
  status: 'attending' | 'declined' | 'pending';
  plusOneCount: number;
}

function getGuestAttendingPlusOneCount(item: InvitationCodeDTO): number {
  if (getAttendanceStatus(item) !== 'attending') return 0;

  if (Array.isArray(item.subEventRsvps)) {
    const attendingRows = item.subEventRsvps.filter((r) => r.status === 'attending');
    if (attendingRows.length > 0) {
      return Math.max(0, ...attendingRows.map((r) => r.plusOneCount ?? 0));
    }
  }

  const extra =
    item.extraFields && typeof item.extraFields === 'object' && !Array.isArray(item.extraFields)
      ? (item.extraFields as Record<string, unknown>)
      : null;

  if (extra) {
    if (typeof extra.plusOneCount === 'number' && Number.isFinite(extra.plusOneCount)) {
      return Math.max(0, Math.trunc(extra.plusOneCount));
    }
    if (typeof extra.attendingPlusOneCount === 'number' && Number.isFinite(extra.attendingPlusOneCount)) {
      return Math.max(0, Math.trunc(extra.attendingPlusOneCount));
    }
    if (Array.isArray(extra.plusOneNames)) {
      const namedCount = extra.plusOneNames.filter(
        (v): v is string => typeof v === 'string' && Boolean(v.trim())
      ).length;
      if (namedCount > 0) return namedCount;
    }
  }

  if (item.plusOneFirstName?.trim() || item.plusOneLastName?.trim()) {
    return 1;
  }

  return 0;
}

function getGuestEventRsvpPills(
  item: InvitationCodeDTO,
  subEvents: EditableSubEvent[]
): GuestEventRsvpPill[] {
  const titleById = new Map<string, string>();
  subEvents.forEach((evt) => {
    titleById.set(evt.id, evt.title);
  });

  const extra =
    item.extraFields && typeof item.extraFields === 'object' && !Array.isArray(item.extraFields)
      ? (item.extraFields as Record<string, unknown>)
      : null;

  if (extra && Array.isArray(extra.eventRsvps)) {
    extra.eventRsvps.forEach((entry) => {
      if (!entry || typeof entry !== 'object') return;
      const obj = entry as Record<string, unknown>;
      if (typeof obj.subEventId === 'string' && typeof obj.subEventTitle === 'string' && obj.subEventTitle.trim()) {
        if (!titleById.has(obj.subEventId)) {
          titleById.set(obj.subEventId, obj.subEventTitle.trim());
        }
      }
    });
  }

  if (Array.isArray(item.subEventRsvps) && item.subEventRsvps.length > 0) {
    return item.subEventRsvps.map((rsvp) => ({
      key: rsvp.id || rsvp.subEventId,
      title: titleById.get(rsvp.subEventId) || 'Sub-Event',
      status: rsvp.status,
      plusOneCount: rsvp.status === 'attending' ? Math.max(0, rsvp.plusOneCount ?? 0) : 0,
    }));
  }

  if (extra && Array.isArray(extra.eventRsvps)) {
    const pills: GuestEventRsvpPill[] = [];
    extra.eventRsvps.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') return;
      const obj = entry as Record<string, unknown>;
      const rawStatus = typeof obj.status === 'string' ? obj.status : '';
      if (rawStatus !== 'attending' && rawStatus !== 'declined' && rawStatus !== 'pending') return;
      const subEventId = typeof obj.subEventId === 'string' ? obj.subEventId : `evt-${idx}`;
      const title =
        (typeof obj.subEventTitle === 'string' && obj.subEventTitle.trim()) ||
        titleById.get(subEventId) ||
        'Sub-Event';
      const plusOneCount =
        rawStatus === 'attending' && typeof obj.plusOneCount === 'number'
          ? Math.max(0, Math.trunc(obj.plusOneCount))
          : 0;
      pills.push({
        key: subEventId,
        title,
        status: rawStatus,
        plusOneCount,
      });
    });
    return pills;
  }

  return [];
}

interface InvitationCodeRowInfoProps {
  item: InvitationCodeDTO;
  subEvents: EditableSubEvent[];
  allowedSubEventIds: string[];
  onPreviewQr: (_item: InvitationCodeDTO) => void;
  onToggleSubEventAccess: (_invitationCodeId: string, _subEventId: string, _isAllowed: boolean) => void;
}

const InvitationCodeRowInfo = React.memo<InvitationCodeRowInfoProps>(
  function InvitationCodeRowInfo({
    item,
    subEvents,
    allowedSubEventIds,
    onPreviewQr,
    onToggleSubEventAccess,
  }) {
    const hasAddress = isAddressComplete(item);
    const attendanceStatus = getAttendanceStatus(item);
    const plusOneNamesDisplay = formatGuestPlusOneNames(item);
    const attendingPlusOneCount = getGuestAttendingPlusOneCount(item);
    const mealSelectionsDisplay = formatGuestMealSelections(item);
    const customAnswersDisplay = formatGuestCustomAnswers(item);
    const householdNotesDisplay = extractHouseholdNotes(item.extraFields);
    const eventRsvpPills = getGuestEventRsvpPills(item, subEvents);
    const privateSubEvents = useMemo(
      () => subEvents.filter((evt) => Boolean(evt.isPrivate)),
      [subEvents]
    );

    return (
      <div>
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-bold text-lg text-gray-900 dark:text-white">{item.guestName}</span>
          {item.isSample && (
            <span
              className="px-2 py-0.5 rounded text-xs bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200 font-semibold border border-amber-300 dark:border-amber-700"
              data-testid="sample-guest-badge"
            >
              Sample
            </span>
          )}
          {item.householdName && (
            <span
              className="px-2 py-0.5 rounded text-xs bg-purple-50 text-purple-800 dark:bg-purple-950/50 dark:text-purple-200 font-semibold border border-purple-200 dark:border-purple-800"
              data-testid="household-badge"
            >
              🏠 {item.householdName}
            </span>
          )}
          {item.partyGroup && (
            <span
              className="px-2 py-0.5 rounded text-xs bg-indigo-50 text-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-200 font-semibold border border-indigo-200 dark:border-indigo-800"
              data-testid="party-group-badge"
            >
              👥 {item.partyGroup}
            </span>
          )}
          {attendingPlusOneCount > 0 && (
            <span
              className="px-2 py-0.5 rounded text-xs bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200 font-semibold border border-emerald-200 dark:border-emerald-800"
              data-testid="attending-plus-one-badge"
            >
              +{attendingPlusOneCount} Plus-{attendingPlusOneCount === 1 ? 'One' : 'Ones'} Attending
            </span>
          )}
        </div>
        {plusOneNamesDisplay && (
          <div className="text-sm text-gray-600 dark:text-gray-300" data-testid="plus-one-names">
            Plus-One: {plusOneNamesDisplay}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <div className="text-sm font-semibold text-amber-800 dark:text-amber-200 uppercase tracking-wider">
            Code: <code className="bg-gray-100 dark:bg-gray-700 px-1.5 py-0.5 rounded text-sm font-mono text-red-800 dark:text-red-200">{item.code}</code>
          </div>
          <Button
            size="sm"
            variant="secondary"
            className="text-xs py-0.5 px-2 h-auto"
            onPointerEnter={preloadInvitationQRPreviewModal}
            onMouseEnter={preloadInvitationQRPreviewModal}
            onFocus={preloadInvitationQRPreviewModal}
            onClick={() => onPreviewQr(item)}
            aria-label={`View QR code for ${item.guestName}`}
          >
            View QR
          </Button>
        </div>

        {/* Party Tags Display */}
        {item.partyTags && item.partyTags.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-1">
            {item.partyTags.map((tag) => (
              <span
                key={tag}
                className="px-2 py-0.5 rounded-full text-[11px] bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-200 border border-blue-200 dark:border-blue-800 font-medium"
                data-testid="party-tag-pill"
              >
                #{tag}
              </span>
            ))}
          </div>
        )}

        {/* Mailing Address Display */}
        <div className="text-xs text-gray-600 dark:text-gray-300 pt-1">
          <span className="font-bold">Mailing Address: </span>
          {hasAddress ? (
            <span className="inline-block bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 px-2 py-0.5 rounded text-xs">
              {[item.addressLine1, item.addressLine2, item.city, item.state, item.zipCode, item.country].filter(Boolean).join(', ')}
            </span>
          ) : item.addressLine1 ? (
            <span className="inline-block bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 px-2 py-0.5 rounded text-xs">
              Incomplete: {[item.addressLine1, item.addressLine2, item.city, item.state, item.zipCode, item.country].filter(Boolean).join(', ')}
            </span>
          ) : (
            <span className="text-gray-700 dark:text-gray-300 italic">No address provided</span>
          )}
        </div>

        <div className="text-xs text-gray-700 dark:text-gray-300 flex flex-wrap gap-x-4 pt-1">
          <span>Status: <span className={item.used ? 'text-red-800 dark:text-red-200 font-semibold' : 'text-emerald-800 dark:text-emerald-200 font-semibold'}>{item.used ? 'Redeemed/Used' : 'Active/Unused'}</span></span>
          <span>
            RSVP:{' '}
            <span
              className={
                attendanceStatus === 'attending'
                  ? 'text-emerald-800 dark:text-emerald-200 font-semibold'
                  : attendanceStatus === 'declined'
                    ? 'text-red-800 dark:text-red-200 font-semibold'
                    : 'text-amber-800 dark:text-amber-200 font-semibold'
              }
            >
              {attendanceStatus.charAt(0).toUpperCase() + attendanceStatus.slice(1)}
            </span>
          </span>
        </div>
        {householdNotesDisplay && (
          <div
            className="mt-2 mr-1.5 inline-flex items-center gap-1.5 bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-200 border border-purple-200 dark:border-purple-800/60 text-xs px-2.5 py-1 rounded-full font-medium"
            data-testid="household-notes-badge"
          >
            <span className="font-semibold">Household Note:</span> {householdNotesDisplay}
          </div>
        )}
        {item.dietaryNotes && item.dietaryNotes.trim() && (
          <div className="mt-2 inline-flex items-center gap-1.5 bg-amber-50 dark:bg-amber-900/30 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-700/50 text-xs px-2.5 py-1 rounded-full font-medium" data-testid="dietary-badge">
            <span className="font-semibold">Dietary:</span> {item.dietaryNotes.trim()}
          </div>
        )}

        {eventRsvpPills.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mt-2" data-testid="guest-event-rsvp-pills">
            {eventRsvpPills.map((pill) => {
              const pillClasses =
                pill.status === 'attending'
                  ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800'
                  : pill.status === 'declined'
                    ? 'bg-red-50 dark:bg-red-950/50 text-red-800 dark:text-red-200 border-red-200 dark:border-red-800'
                    : 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200 border-amber-200 dark:border-amber-800';
              const statusLabel = pill.status.charAt(0).toUpperCase() + pill.status.slice(1);
              return (
                <span
                  key={pill.key}
                  className={`px-2 py-0.5 rounded-full text-[11px] font-medium border ${pillClasses}`}
                  data-testid="event-rsvp-pill"
                >
                  {pill.title}: {statusLabel}
                  {pill.plusOneCount > 0 ? ` (+${pill.plusOneCount})` : ''}
                </span>
              );
            })}
          </div>
        )}

        {mealSelectionsDisplay && (
          <div
            className="mt-2 text-xs text-indigo-900 dark:text-indigo-200 bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 px-2.5 py-1 rounded-lg"
            data-testid="guest-meal-selections"
          >
            <span className="font-semibold">Meals:</span> {mealSelectionsDisplay}
          </div>
        )}

        {customAnswersDisplay && (
          <div
            className="mt-1.5 text-xs text-sky-900 dark:text-sky-200 bg-sky-50/70 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800/60 px-2.5 py-1 rounded-lg"
            data-testid="guest-custom-answers"
          >
            <span className="font-semibold">Responses:</span> {customAnswersDisplay}
          </div>
        )}

        {/* Private Sub-Event Access Matrix Toggles */}
        <div
          role="group"
          aria-labelledby={`sub-event-access-label-${item.id}`}
          className="mt-3 pt-2 border-t border-gray-100 dark:border-gray-700/60"
          data-testid={`sub-event-access-${item.id}`}
        >
          <span
            id={`sub-event-access-label-${item.id}`}
            className="text-xs font-bold text-gray-700 dark:text-gray-300 block mb-1"
          >
            Private Sub-Event Permissions:
          </span>
          <div className="flex flex-wrap gap-2">
            {subEvents.length === 0 ? (
              <span className="text-xs text-gray-700 dark:text-gray-300 italic">No sub-events created yet</span>
            ) : privateSubEvents.length === 0 ? (
              <span className="text-xs text-gray-700 dark:text-gray-300 italic">
                No private sub-events configured. Public sub-events are accessible to all invited guests.
              </span>
            ) : (
              privateSubEvents.map((evt) => {
                const isAllowed = allowedSubEventIds.includes(evt.id);
                return (
                  <label
                    key={evt.id}
                    className={`inline-flex items-center gap-1.5 text-xs px-2 py-1 rounded border transition-colors cursor-pointer ${
                      isAllowed
                        ? 'bg-red-50 dark:bg-red-950/40 text-primary dark:text-red-300 border-red-200 dark:border-red-800'
                        : 'bg-gray-50 dark:bg-gray-700/50 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-600'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={isAllowed}
                      aria-label={`Toggle access for ${evt.title} on ${item.guestName}`}
                      onChange={(e) => onToggleSubEventAccess(item.id, evt.id, e.target.checked)}
                      className="rounded border-gray-300 text-primary focus:ring-primary h-3.5 w-3.5 cursor-pointer"
                    />
                    <span>{evt.title} (Private)</span>
                  </label>
                );
              })
            )}
          </div>
        </div>
      </div>
    );
  }
);

interface InvitationCodeRowActionsProps {
  item: InvitationCodeDTO;
  matchedHousehold?: InvitationCodeDTO | null;
  onMergeMatched?: (_submission: InvitationCodeDTO, _targetHousehold: InvitationCodeDTO) => void;
  onPromote?: (_item: InvitationCodeDTO) => void;
  onSendInvite: (_item: InvitationCodeDTO) => void;
  onEdit: (_item: InvitationCodeDTO) => void;
  onDelete: (_id: string, _e: React.MouseEvent<HTMLButtonElement>) => void;
}

const InvitationCodeRowActions = React.memo<InvitationCodeRowActionsProps>(
  function InvitationCodeRowActions({
    item,
    matchedHousehold,
    onMergeMatched,
    onPromote,
    onSendInvite,
    onEdit,
    onDelete,
  }) {
    const isAddressCollectionOnly = hasAddressCollectionTag(item.partyTags);
    return (
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        {isAddressCollectionOnly && matchedHousehold && onMergeMatched ? (
          <>
            <Button
              variant="primary"
              size="sm"
              data-testid={`merge-address-guest-${item.id}`}
              srContext={`for ${item.guestName}`}
              onClick={() => onMergeMatched(item, matchedHousehold)}
            >
              Merge into {matchedHousehold.householdName || matchedHousehold.guestName}
            </Button>
            {onPromote && (
              <Button
                variant="secondary"
                size="sm"
                data-testid={`promote-guest-${item.id}`}
                srContext={`for ${item.guestName}`}
                onClick={() => onPromote(item)}
              >
                Promote to Invited
              </Button>
            )}
          </>
        ) : isAddressCollectionOnly && onPromote ? (
          <Button
            variant="primary"
            size="sm"
            data-testid={`promote-guest-${item.id}`}
            srContext={`for ${item.guestName}`}
            onClick={() => onPromote(item)}
          >
            Promote to Invited
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            aria-label={`Send invite to ${item.guestName}`}
            onPointerEnter={preloadBroadcastModal}
            onMouseEnter={preloadBroadcastModal}
            onFocus={preloadBroadcastModal}
            onClick={() => onSendInvite(item)}
          >
            Send Invite
          </Button>
        )}
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Edit guest ${item.guestName}`}
          onPointerEnter={preloadGuestEditorModal}
          onMouseEnter={preloadGuestEditorModal}
          onFocus={preloadGuestEditorModal}
          onClick={() => onEdit(item)}
        >
          Edit
        </Button>
        <Button
          variant="danger"
          size="sm"
          aria-label={`Delete code for ${item.guestName}`}
          onClick={(e) => onDelete(item.id, e)}
        >
          Delete
        </Button>
      </div>
    );
  }
);

interface InvitationCodeRowProps extends InvitationCodeRowInfoProps, InvitationCodeRowActionsProps {
  isSelected: boolean;
  onToggleSelect: (_id: string) => void;
}

const InvitationCodeRow = React.memo<InvitationCodeRowProps>(function InvitationCodeRow({
  item,
  isSelected,
  subEvents,
  allowedSubEventIds,
  matchedHousehold,
  onToggleSelect,
  onPreviewQr,
  onToggleSubEventAccess,
  onMergeMatched,
  onPromote,
  onSendInvite,
  onEdit,
  onDelete,
}) {
  return (
    <div className="bg-white dark:bg-gray-800 p-4 rounded-xl shadow border border-primary flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
      <div className="flex items-center gap-4 space-y-1">
        <input
          type="checkbox"
          aria-label={`Select invitation code for ${item.guestName}`}
          checked={isSelected}
          onChange={() => onToggleSelect(item.id)}
          className="rounded border-gray-300 text-primary focus:ring-primary h-5 w-5 cursor-pointer"
        />
        <InvitationCodeRowInfo
          item={item}
          subEvents={subEvents}
          allowedSubEventIds={allowedSubEventIds}
          onPreviewQr={onPreviewQr}
          onToggleSubEventAccess={onToggleSubEventAccess}
        />
      </div>
      <InvitationCodeRowActions
        item={item}
        matchedHousehold={matchedHousehold}
        onMergeMatched={onMergeMatched}
        onPromote={onPromote}
        onSendInvite={onSendInvite}
        onEdit={onEdit}
        onDelete={onDelete}
      />
    </div>
  );
});

export default function InvitationCodesDashboardPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { confirm, addToast } = useToast();
  const { containerRef, captureFocusTarget } = useFocusSuccessor<HTMLDivElement>();

  const {
    data: codes = [],
    isLoading,
    error,
    create,
    update,
    remove,
    removeBatch,
    updateBatch,
    batchUpdateTags,
    batchUpdateAttendance,
    mergeDuplicates,
    previewMergeDuplicates,
    fetchAll,
  } = useAdminInvitationCodes();

  const { data: rsvpSummary } = useQuery<RsvpSummaryResponse | null>({
    queryKey: ADMIN_RSVP_SUMMARY_QUERY_KEY,
    queryFn: async () => {
      if (typeof fetch !== 'function') return null;
      try {
        const res = await fetch(withBasePath('/api/admin/sub-events/rsvp-summary'));
        if (!res || !res.ok) return null;
        const json = await res.json();
        return (json?.data ?? json ?? null) as RsvpSummaryResponse | null;
      } catch {
        return null;
      }
    },
    staleTime: 15_000,
  });

  const {
    create: createSubEvent,
    update: updateSubEvent,
    remove: removeSubEvent,
  } = useAdminSubEvents({ enabled: false });

  const [isCreating, setIsCreating] = useState(false);
  const [createFormKey, setCreateFormKey] = useState(0);
  const [isCreateFormDirty, setIsCreateFormDirty] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isBatchDeleteModalOpen, setIsBatchDeleteModalOpen] = useState(false);
  const [bulkHouseholdModalOpen, setBulkHouseholdModalOpen] = useState(false);
  const [bulkHouseholdInput, setBulkHouseholdInput] = useState('');
  const [bulkTagModalOpen, setBulkTagModalOpen] = useState(false);
  const [bulkTagInput, setBulkTagInput] = useState('');
  const [bulkTagAction, setBulkTagAction] = useState<'add' | 'remove'>('add');
  const [isMergeModalOpen, setIsMergeModalOpen] = useState(false);
  const [primaryMergeId, setPrimaryMergeId] = useState<string>('');
  const [isMerging, setIsMerging] = useState(false);
  const [mergeDryRunPreview, setMergeDryRunPreview] =
    useState<MergeInvitationCodesPreviewResult | null>(null);
  const [customMemberResolutions, setCustomMemberResolutions] = useState<
    Record<string, MergeMemberResolutionInput>
  >({});
  const [targetTableIdOverride, setTargetTableIdOverride] = useState<
    string | null | undefined
  >(undefined);
  const [addressSourceIdOverride, setAddressSourceIdOverride] = useState<
    string | null | undefined
  >(undefined);
  const [contactSourceIdOverride, setContactSourceIdOverride] = useState<
    string | null | undefined
  >(undefined);
  const [isAddressMatchReviewOpen, setIsAddressMatchReviewOpen] = useState(false);
  const [isMergingAddressMatches, setIsMergingAddressMatches] = useState(false);
  const [searchQuery, setSearchQuery] = useState(() => {
    if (typeof window !== 'undefined') {
      const param = new URLSearchParams(window.location.search).get('search');
      if (param && param.trim()) {
        return param.trim();
      }
    }
    return '';
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const param = new URLSearchParams(window.location.search).get('search');
    const trimmed = param?.trim();
    if (!trimmed) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        setSearchQuery(trimmed);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const [statusFilter, setStatusFilter] = useState<'all' | 'redeemed' | 'unused'>('all');
  const [addressFilter, setAddressFilter] = useState<'all' | 'complete' | 'missing'>('all');
  const [dietaryFilter, setDietaryFilter] = useState<string>('all');
  const [attendanceFilter, setAttendanceFilter] = useState<'all' | 'attending' | 'declined' | 'pending'>('all');
  const [partyGroupFilter, setPartyGroupFilter] = useState<string>('all');
  const [selectedTagFilter, setSelectedTagFilter] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const selectedIdsSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const [subEvents, setSubEvents] = useState<EditableSubEvent[]>([]);
  const [accessMatrix, setAccessMatrix] = useState<Record<string, string[]>>({});
  const [editingGuest, setEditingGuest] = useState<InvitationCodeDTO | null>(null);
  const [isSubEventModalOpen, setIsSubEventModalOpen] = useState(false);
  const [editingSubEvent, setEditingSubEvent] = useState<EditableSubEvent | null>(null);
  const [deletingSubEvent, setDeletingSubEvent] = useState<EditableSubEvent | null>(null);
  const [bulkSubEventModalOpen, setBulkSubEventModalOpen] = useState(false);
  const [isBroadcastModalOpen, setIsBroadcastModalOpen] = useState(false);
  const [broadcastModalFilters, setBroadcastModalFilters] = useState<any>(undefined);
  const [broadcastInitialTemplateId, setBroadcastInitialTemplateId] = useState<
    'save-the-date' | 'formal-invitation' | undefined
  >(undefined);
  const [qrPreviewGuest, setQrPreviewGuest] = useState<InvitationQRPreviewGuest | null>(null);
  const [isPrintLabelsModalOpen, setIsPrintLabelsModalOpen] = useState(false);
  const [printLabelsList, setPrintLabelsList] = useState<PrintableInvitationCode[]>([]);
  const [bulkSubEventAction, setBulkSubEventAction] = useState<'grant' | 'revoke' | 'set'>('grant');
  const [bulkSelectedSubEventIds, setBulkSelectedSubEventIds] = useState<string[]>([]);
  const [isSubmittingBulkSubEvent, setIsSubmittingBulkSubEvent] = useState(false);
  const isSubmittingBulkSubEventRef = useRef(false);
  const bulkSubEventTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [pendingBatchRsvpAction, setPendingBatchRsvpAction] = useState<'declined' | 'clear' | null>(null);
  const [activeBatchToolbarAction, setActiveBatchToolbarAction] = useState<
    'attending' | 'declined' | 'clear' | 'redeemed' | 'unused' | null
  >(null);
  const isBatchToolbarBusyRef = useRef(false);
  const isBatchToolbarBusy = activeBatchToolbarAction !== null;
  const markDeclinedTriggerRef = useRef<HTMLButtonElement | null>(null);
  const clearRsvpsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const batchRsvpCancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const batchRsvpDescId = useId();
  const {
    pendingRevoke,
    isPreviewingRevoke,
    isConfirmingRevoke,
    requestDryRunRevokeConfirmation,
    confirmRevoke,
    cancelRevoke,
  } = useBulkSubEventRevokeConfirm();
  const isBulkSubEventBusy = isSubmittingBulkSubEvent || isPreviewingRevoke;

  useEffect(() => {
    if (!pendingBatchRsvpAction) return;
    const cancelButton = batchRsvpCancelButtonRef.current;
    if (cancelButton && document.activeElement !== cancelButton) {
      cancelButton.focus();
    }
  }, [pendingBatchRsvpAction]);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(INVITATION_DEFAULT_PAGE_SIZE);
  const [expandedTextQuestionKeys, setExpandedTextQuestionKeys] = useState<Record<string, boolean>>({});

  const resetAndCloseBulkSubEventModal = useCallback(() => {
    setBulkSubEventModalOpen(false);
    setBulkSubEventAction('grant');
    setBulkSelectedSubEventIds([]);
  }, []);

  const executeBatchSubEventAccess = async (
    action: 'grant' | 'revoke' | 'set',
    invitationCodeIds: string[],
    subEventIds: string[]
  ): Promise<boolean> => {
    try {
      const res = await fetch(withBasePath('/api/admin/sub-events/access/batch'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invitationCodeIds,
          subEventIds,
          action,
        }),
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'Failed to batch update sub-event access');
      }

      addToast(`Sub-event access batch updated for ${invitationCodeIds.length} codes.`, 'success');
      void queryClient.invalidateQueries({ queryKey: ADMIN_RSVP_SUMMARY_QUERY_KEY });
      fetchSubEventsAndMatrix();
      return true;
    } catch (e: unknown) {
      addToast(
        e instanceof Error && e.message ? e.message : 'Failed to batch update sub-event access.',
        'error'
      );
      return false;
    }
  };

  const handleBatchSubEventAccess = async () => {
    if (selectedIds.length === 0) return;
    if (isSubmittingBulkSubEventRef.current || isPreviewingRevoke) return;
    if (bulkSelectedSubEventIds.length === 0) {
      addToast('Please select at least one sub-event.', 'error');
      return;
    }

    const targetCodeIds = [...selectedIds];
    const targetSubEventIds = [...bulkSelectedSubEventIds];

    if (bulkSubEventAction === 'revoke') {
      const eventTitles = targetSubEventIds
        .map((id) => subEvents.find((se) => se.id === id)?.title)
        .filter((title): title is string => Boolean(title));
      const eventSummaryLabel = formatEventListLabel(eventTitles);
      const eventCount = targetSubEventIds.length;
      const guestCount = targetCodeIds.length;

      await requestDryRunRevokeConfirmation({
        title: 'Confirm Bulk Revocation',
        summary: `Revoke ${eventSummaryLabel} access (${eventCount} ${eventCount === 1 ? 'event' : 'events'}) for ${guestCount} selected ${guestCount === 1 ? 'guest' : 'guests'}?`,
        guestCount,
        eventCount,
        invitationCodeIds: targetCodeIds,
        subEventIds: targetSubEventIds,
        unavailableScope: 'selected',
        onBeforeOpen: resetAndCloseBulkSubEventModal,
        execute: async () => {
          await executeBatchSubEventAccess('revoke', targetCodeIds, targetSubEventIds);
        },
      });
      return;
    }

    if (bulkSubEventAction === 'set') {
      const revokedPrivateSubEvents = subEvents.filter(
        (se) => Boolean(se.isPrivate) && !targetSubEventIds.includes(se.id)
      );
      if (revokedPrivateSubEvents.length > 0) {
        const keptEventTitles = targetSubEventIds
          .map((id) => subEvents.find((se) => se.id === id)?.title)
          .filter((title): title is string => Boolean(title));
        const revokedEventTitles = revokedPrivateSubEvents.map((se) => se.title);
        const keptSummaryLabel = formatEventListLabel(keptEventTitles);
        const revokedSummaryLabel = formatEventListLabel(revokedEventTitles);
        const revokedCount = revokedPrivateSubEvents.length;
        const guestCount = targetCodeIds.length;

        await requestDryRunRevokeConfirmation({
          action: 'set',
          title: 'Confirm Replace Sub-Event Access',
          summary: `Replace private sub-event access for ${guestCount} selected ${guestCount === 1 ? 'guest' : 'guests'}? Access will be set to ${keptSummaryLabel} and revoked from ${revokedSummaryLabel} (${revokedCount} ${revokedCount === 1 ? 'event' : 'events'}).`,
          guestCount,
          eventCount: revokedCount,
          invitationCodeIds: targetCodeIds,
          subEventIds: targetSubEventIds,
          confirmLabel: 'Confirm Replace',
          confirmingLabel: 'Replacing...',
          unavailableScope: 'selected',
          onBeforeOpen: resetAndCloseBulkSubEventModal,
          execute: async () => {
            await executeBatchSubEventAccess('set', targetCodeIds, targetSubEventIds);
          },
        });
        return;
      }
    }

    isSubmittingBulkSubEventRef.current = true;
    setIsSubmittingBulkSubEvent(true);
    try {
      const succeeded = await executeBatchSubEventAccess(
        bulkSubEventAction,
        targetCodeIds,
        targetSubEventIds
      );
      if (succeeded) {
        resetAndCloseBulkSubEventModal();
      }
    } finally {
      isSubmittingBulkSubEventRef.current = false;
      setIsSubmittingBulkSubEvent(false);
    }
  };

  const fetchSubEventsAndMatrix = async () => {
    try {
      const res = await fetch(withBasePath('/api/admin/sub-events/access'));
      if (res.ok) {
        const json = await res.json();
        const data = json.data || json;
        const map: Record<string, Set<string>> = {};

        if (Array.isArray(data.subEvents)) {
          setSubEvents(data.subEvents);
          data.subEvents.forEach(
            (evt: { id: string; allowedInvitationCodeIds?: string[] }) => {
              if (Array.isArray(evt.allowedInvitationCodeIds)) {
                evt.allowedInvitationCodeIds.forEach((invId: string) => {
                  if (!map[invId]) map[invId] = new Set<string>();
                  map[invId].add(evt.id);
                });
              }
            }
          );
        }

        if (Array.isArray(data.invitationCodes)) {
          data.invitationCodes.forEach(
            (c: { id: string; allowedSubEventIds?: string[] }) => {
              if (Array.isArray(c.allowedSubEventIds)) {
                if (!map[c.id]) map[c.id] = new Set<string>();
                c.allowedSubEventIds.forEach((seId: string) => map[c.id].add(seId));
              }
            }
          );
        }

        const resolvedMatrix: Record<string, string[]> = {};
        Object.entries(map).forEach(([invId, set]) => {
          resolvedMatrix[invId] = Array.from(set);
        });
        setAccessMatrix(resolvedMatrix);
      }
    } catch {
      // Ignore
    }
  };

  useEffect(() => {
    fetchSubEventsAndMatrix();
  }, []);

  const accessMatrixRef = useRef(accessMatrix);
  useEffect(() => {
    accessMatrixRef.current = accessMatrix;
  }, [accessMatrix]);

  const handleToggleSubEventAccess = useCallback(async (invitationCodeId: string, subEventId: string, isAllowed: boolean) => {
    const previousAllowed = accessMatrixRef.current[invitationCodeId] || [];
    const updated = isAllowed
      ? Array.from(new Set([...previousAllowed, subEventId]))
      : previousAllowed.filter((id) => id !== subEventId);

    setAccessMatrix((prev) => ({ ...prev, [invitationCodeId]: updated }));

    try {
      const res = await fetch(withBasePath('/api/admin/sub-events/access/batch'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invitationCodeIds: [invitationCodeId],
          subEventIds: [subEventId],
          action: isAllowed ? 'grant' : 'revoke',
        }),
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'Failed to update event permissions');
      }
      addToast('Sub-event permissions updated.', 'success');
      void queryClient.invalidateQueries({ queryKey: ADMIN_RSVP_SUMMARY_QUERY_KEY });
    } catch (e: unknown) {
      setAccessMatrix((prev) => ({ ...prev, [invitationCodeId]: previousAllowed }));
      addToast(
        e instanceof Error && e.message ? e.message : 'Failed to update sub-event permissions.',
        'error'
      );
      fetchSubEventsAndMatrix();
    }
  }, [addToast, queryClient]);

  const handleSaveGuest = async (id: string, payload: Partial<InvitationCodeDTO>) => {
    try {
      const updated = await update(id, payload);
      addToast('Guest details updated successfully.', 'success');
      return updated;
    } catch (e: unknown) {
      addToast(
        e instanceof Error && e.message ? e.message : 'Failed to update guest details.',
        'error'
      );
      throw e;
    }
  };

  const handleSaveSubEvent = async (payload: Partial<SubEventDTO>, editingId?: string) => {
    try {
      if (editingId) {
        const updated = await updateSubEvent(editingId, payload);
        setSubEvents((prev) =>
          prev.map((evt) => (evt.id === editingId ? { ...evt, ...payload, ...(updated || {}) } : evt))
        );
        setEditingSubEvent(null);
        addToast('Sub-event updated successfully.', 'success');
      } else {
        const created = await createSubEvent(payload);
        if (created && created.id) {
          setSubEvents((prev) => [...prev, created as EditableSubEvent]);
        }
        addToast('Sub-event created successfully.', 'success');
      }
      fetchSubEventsAndMatrix();
      void queryClient.invalidateQueries({ queryKey: ADMIN_RSVP_SUMMARY_QUERY_KEY });
      void fetchAll?.();
    } catch (e: unknown) {
      addToast(
        e instanceof Error && e.message
          ? e.message
          : editingId
            ? 'Failed to update sub-event.'
            : 'Failed to create sub-event.',
        'error'
      );
      throw e;
    }
  };

  const handleConfirmDeleteSubEvent = async (target: EditableSubEvent) => {
    try {
      await removeSubEvent(target.id);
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
      fetchSubEventsAndMatrix();
      void queryClient.invalidateQueries({ queryKey: ADMIN_RSVP_SUMMARY_QUERY_KEY });
      void fetchAll?.();
    } catch (e: unknown) {
      addToast(
        e instanceof Error && e.message ? e.message : 'Failed to delete sub-event.',
        'error'
      );
      throw e;
    }
  };

  const selectAllRef = useRef<HTMLInputElement>(null);

  const allUniqueTags = useMemo(() => {
    const set = new Set<string>();
    codes.forEach((c) => {
      (c.partyTags || []).forEach((t) => {
        if (t.trim()) set.add(t.trim());
      });
    });
    return Array.from(set).sort();
  }, [codes]);

  const allUniquePartyGroups = useMemo(() => {
    const set = new Set<string>();
    codes.forEach((c) => {
      if (c.partyGroup?.trim()) set.add(c.partyGroup.trim());
    });
    return Array.from(set).sort();
  }, [codes]);

  const privateSubEvents = useMemo(
    () => subEvents.filter((evt) => Boolean(evt.isPrivate)),
    [subEvents]
  );

  const invitedCodes = useMemo(
    () => codes.filter((c) => !c.isSample && !hasAddressCollectionTag(c.partyTags)),
    [codes]
  );

  const addressCollectionMatches = useMemo(
    () => resolveAddressCollectionMatches(codes).matched,
    [codes]
  );

  const matchedHouseholdBySubmissionId = useMemo(
    () => new Map(addressCollectionMatches.map((m) => [m.submission.id, m.matchedHousehold])),
    [addressCollectionMatches]
  );

  const counts = useMemo(() => {
    const complete = codes.filter((c) => isAddressComplete(c)).length;
    return {
      all: codes.length,
      redeemed: codes.filter((c) => c.used).length,
      unused: codes.filter((c) => !c.used).length,
      addressComplete: complete,
      addressMissing: codes.length - complete,
    };
  }, [codes]);

  const attendanceCounts = useMemo(() => {
    let attending = 0;
    let declined = 0;
    let pending = 0;
    let attendingPlusOnes = 0;

    for (const c of invitedCodes) {
      const status = getAttendanceStatus(c);
      if (status === 'attending') {
        attending++;
        attendingPlusOnes += getGuestAttendingPlusOneCount(c);
      } else if (status === 'declined') {
        declined++;
      } else {
        pending++;
      }
    }

    const useServerGlobal =
      Boolean(rsvpSummary?.global) &&
      rsvpSummary!.global.totalInvitations === invitedCodes.length;

    return {
      all: invitedCodes.length,
      attending,
      declined,
      pending,
      attendingHeadcount: useServerGlobal
        ? rsvpSummary!.global.attendingHeadcount
        : attending + attendingPlusOnes,
      attendingPlusOnes: useServerGlobal
        ? rsvpSummary!.global.attendingPlusOnes
        : attendingPlusOnes,
    };
  }, [invitedCodes, rsvpSummary]);

  const cateringSummary = useMemo(() => {
    let totalWithRestrictions = 0;
    let glutenFree = 0;
    let vegetarian = 0;
    let vegan = 0;
    let dairyFree = 0;
    let nutFree = 0;
    let kids = 0;
    let other = 0;
    const clientMealMap = new Map<string, { optionId: string; label: string; count: number }>();

    for (const item of invitedCodes) {
      const attendanceStatus = getAttendanceStatus(item);
      if (attendanceStatus === 'declined') continue;

      const hasNotes = Boolean(item.dietaryNotes && item.dietaryNotes.trim());
      const notes = hasNotes ? item.dietaryNotes!.trim() : '';
      const allTags = extractDietaryTags(item.extraFields);
      const restrictionTags = allTags.filter((t) => t !== 'kids');

      let itemStructuredKidsPlates = 0;
      const extra =
        item.extraFields && typeof item.extraFields === 'object' && !Array.isArray(item.extraFields)
          ? (item.extraFields as Record<string, unknown>)
          : null;
      if (attendanceStatus === 'attending' && extra && Array.isArray(extra.mealSelections)) {
        for (const entry of extra.mealSelections) {
          if (!entry || typeof entry !== 'object') continue;
          const entryObj = entry as Record<string, unknown>;
          const selections = Array.isArray(entryObj.selections)
            ? entryObj.selections
            : typeof entryObj.label === 'string'
              ? [entryObj]
              : [];
          for (const sel of selections) {
            if (!sel || typeof sel !== 'object') continue;
            const s = sel as Record<string, unknown>;
            const label = typeof s.label === 'string' ? s.label.trim() : '';
            const optionId = typeof s.optionId === 'string' && s.optionId.trim() ? s.optionId.trim() : label;
            const selTags = Array.isArray(s.dietaryTags)
              ? s.dietaryTags
                .filter((t): t is string => typeof t === 'string')
                .map((t) => t.trim().toLowerCase())
              : [];
            if (selTags.includes('kids')) {
              itemStructuredKidsPlates += 1;
            }
            if (!label) continue;
            const existing = clientMealMap.get(label);
            if (existing) {
              existing.count += 1;
            } else {
              clientMealMap.set(label, { optionId, label, count: 1 });
            }
          }
        }
      }

      const hasKidsPartyTag = Boolean(
        item.partyTags?.some((t) => /^(kid|kids|child|children|kids[- ]meal)$/i.test(t.trim()))
      );
      if (itemStructuredKidsPlates > 0) {
        kids += itemStructuredKidsPlates;
      } else if (matchDietaryCategory(notes, 'kids', allTags) || hasKidsPartyTag) {
        kids += 1;
      }

      if (!hasNotes && restrictionTags.length === 0) continue;
      totalWithRestrictions++;

      const gf = matchDietaryCategory(notes, 'gluten-free', restrictionTags);
      const veg = matchDietaryCategory(notes, 'vegetarian', restrictionTags);
      const vgn = matchDietaryCategory(notes, 'vegan', restrictionTags);
      const df = matchDietaryCategory(notes, 'dairy-free', restrictionTags);
      const nut = matchDietaryCategory(notes, 'nut-free', restrictionTags);
      const oth = matchDietaryCategory(notes, 'other', restrictionTags);

      if (gf) glutenFree++;
      if (veg) vegetarian++;
      if (vgn) vegan++;
      if (df) dairyFree++;
      if (nut) nutFree++;
      if (oth) other++;
    }

    const useServerSummary =
      Boolean(rsvpSummary?.global) &&
      rsvpSummary!.global.totalInvitations === invitedCodes.length;

    const mealTotals =
      useServerSummary && Array.isArray(rsvpSummary!.global.mealTotals)
        ? rsvpSummary!.global.mealTotals
        : Array.from(clientMealMap.values());

    return {
      totalWithRestrictions: useServerSummary
        ? rsvpSummary!.global.dietary.totalWithRestrictions
        : totalWithRestrictions,
      glutenFree: useServerSummary ? rsvpSummary!.global.dietary.glutenFree : glutenFree,
      vegetarian: useServerSummary ? rsvpSummary!.global.dietary.vegetarian : vegetarian,
      vegan: useServerSummary ? rsvpSummary!.global.dietary.vegan : vegan,
      dairyFree: useServerSummary ? rsvpSummary!.global.dietary.dairyFree : dairyFree,
      nutFree: useServerSummary ? rsvpSummary!.global.dietary.nutFree : nutFree,
      kids: useServerSummary ? rsvpSummary!.global.dietary.kids : kids,
      other: useServerSummary ? rsvpSummary!.global.dietary.other : other,
      mealTotals,
    };
  }, [invitedCodes, rsvpSummary]);

  const filteredCodes = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return codes.filter((item) => {
      if (statusFilter === 'redeemed' && !item.used) return false;
      if (statusFilter === 'unused' && item.used) return false;

      const hasAddress = isAddressComplete(item);
      if (addressFilter === 'complete' && !hasAddress) return false;
      if (addressFilter === 'missing' && hasAddress) return false;

      if (attendanceFilter !== 'all') {
        const attendanceStatus = getAttendanceStatus(item);
        if (attendanceFilter !== attendanceStatus) return false;
      }

      if (dietaryFilter !== 'all') {
        if (!matchDietaryCategory(item.dietaryNotes, dietaryFilter, item.extraFields)) {
          return false;
        }
      }

      if (partyGroupFilter !== 'all') {
        if ((item.partyGroup || '') !== partyGroupFilter) return false;
      }

      if (selectedTagFilter) {
        if (!item.partyTags || !item.partyTags.includes(selectedTagFilter)) return false;
      }

      if (!query) return true;

      const matchesName = item.guestName ? item.guestName.toLowerCase().includes(query) : false;
      const matchesCode = item.code ? item.code.toLowerCase().includes(query) : false;
      const matchesEmail = item.email ? item.email.toLowerCase().includes(query) : false;
      const matchesPlusOneFirstName = item.plusOneFirstName ? item.plusOneFirstName.toLowerCase().includes(query) : false;
      const matchesPlusOneLastName = item.plusOneLastName ? item.plusOneLastName.toLowerCase().includes(query) : false;
      const matchesPlusOneNames = formatGuestPlusOneNames(item).toLowerCase().includes(query);
      const matchesMeals = formatGuestMealSelections(item).toLowerCase().includes(query);
      const matchesCustomAnswers = formatGuestCustomAnswers(item).toLowerCase().includes(query);
      const matchesAddress = [item.addressLine1, item.addressLine2, item.city, item.state, item.zipCode, item.country]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(query);
      const matchesDietary = item.dietaryNotes ? item.dietaryNotes.toLowerCase().includes(query) : false;
      const matchesHouseholdNotes = extractHouseholdNotes(item.extraFields).toLowerCase().includes(query);
      const matchesHousehold = item.householdName ? item.householdName.toLowerCase().includes(query) : false;
      const matchesPartyGroup = item.partyGroup ? item.partyGroup.toLowerCase().includes(query) : false;
      const matchesTags = item.partyTags ? item.partyTags.some((t) => t.toLowerCase().includes(query)) : false;

      return (
        matchesName ||
        matchesCode ||
        matchesEmail ||
        matchesPlusOneFirstName ||
        matchesPlusOneLastName ||
        matchesPlusOneNames ||
        matchesMeals ||
        matchesCustomAnswers ||
        matchesAddress ||
        matchesDietary ||
        matchesHouseholdNotes ||
        matchesHousehold ||
        matchesPartyGroup ||
        matchesTags
      );
    });
  }, [codes, searchQuery, statusFilter, addressFilter, attendanceFilter, dietaryFilter, partyGroupFilter, selectedTagFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredCodes.length / pageSize));
  const safeCurrentPage = Math.min(currentPage, totalPages);

  const paginatedCodes = useMemo(() => {
    const startIdx = (safeCurrentPage - 1) * pageSize;
    return filteredCodes.slice(startIdx, startIdx + pageSize);
  }, [filteredCodes, safeCurrentPage, pageSize]);

  const allFilteredSelected = useMemo(() => {
    if (filteredCodes.length === 0) return false;
    return filteredCodes.every((item) => selectedIdsSet.has(item.id));
  }, [filteredCodes, selectedIdsSet]);

  const isIndeterminate = useMemo(() => {
    const selectedFilteredCount = filteredCodes.filter((item) => selectedIdsSet.has(item.id)).length;
    return selectedFilteredCount > 0 && !allFilteredSelected;
  }, [filteredCodes, selectedIdsSet, allFilteredSelected]);

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = isIndeterminate;
    }
  }, [isIndeterminate]);

  const handleToggleSelectAll = () => {
    if (allFilteredSelected) {
      const filteredIdSet = new Set(filteredCodes.map((c) => c.id));
      setSelectedIds((prev) => prev.filter((id) => !filteredIdSet.has(id)));
    } else {
      const filteredIds = filteredCodes.map((c) => c.id);
      setSelectedIds((prev) => Array.from(new Set([...prev, ...filteredIds])));
    }
  };

  const handleToggleSelectRow = useCallback((id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }, []);

  const handleSendInviteToGuest = useCallback((item: InvitationCodeDTO) => {
    setBroadcastModalFilters({ selectedIds: [item.id] });
    setBroadcastInitialTemplateId('formal-invitation');
    setIsBroadcastModalOpen(true);
  }, []);

  const handleBatchMarkRedeemed = async () => {
    if (selectedIds.length === 0 || isBatchToolbarBusyRef.current) return;
    const targetIds = [...selectedIds];
    isBatchToolbarBusyRef.current = true;
    setActiveBatchToolbarAction('redeemed');
    try {
      await updateBatch(targetIds, { used: true });
      addToast(`Marked ${targetIds.length} invitation code(s) as redeemed.`, 'success');
      setSelectedIds([]);
    } catch (e: any) {
      addToast(e.message || 'Failed to update invitation codes.', 'error');
    } finally {
      isBatchToolbarBusyRef.current = false;
      setActiveBatchToolbarAction(null);
    }
  };

  const handleBatchMarkUnused = async () => {
    if (selectedIds.length === 0 || isBatchToolbarBusyRef.current) return;
    const targetIds = [...selectedIds];
    isBatchToolbarBusyRef.current = true;
    setActiveBatchToolbarAction('unused');
    try {
      await updateBatch(targetIds, { used: false });
      addToast(`Marked ${targetIds.length} invitation code(s) as unused.`, 'success');
      setSelectedIds([]);
    } catch (e: any) {
      addToast(e.message || 'Failed to update invitation codes.', 'error');
    } finally {
      isBatchToolbarBusyRef.current = false;
      setActiveBatchToolbarAction(null);
    }
  };

  const handleBatchAttendance = async (status: 'attending' | 'declined' | 'clear') => {
    if (selectedIds.length === 0 || isBatchToolbarBusyRef.current) return;
    const targetIds = [...selectedIds];
    const count = targetIds.length;
    isBatchToolbarBusyRef.current = true;
    setActiveBatchToolbarAction(status);
    try {
      if (typeof batchUpdateAttendance === 'function') {
        await batchUpdateAttendance(targetIds, status);
      } else {
        const res = await fetch(withBasePath('/api/admin/invitation-codes/rsvps'), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            invitationCodeIds: targetIds,
            status,
          }),
        });
        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson.error || 'Failed to update RSVP attendance.');
        }
        await fetchAll?.();
      }
      void queryClient.invalidateQueries({ queryKey: ADMIN_RSVP_SUMMARY_QUERY_KEY });
      const msg =
        status === 'clear'
          ? `Cleared RSVPs for ${count} guest(s).`
          : `Marked ${count} guest(s) as ${status}.`;
      addToast(msg, 'success');
      setSelectedIds([]);
    } catch (e: unknown) {
      addToast(
        e instanceof Error && e.message ? e.message : 'Failed to update RSVP attendance.',
        'error'
      );
    } finally {
      isBatchToolbarBusyRef.current = false;
      setActiveBatchToolbarAction(null);
    }
  };

  const handleConfirmBatchRsvpAction = async () => {
    if (!pendingBatchRsvpAction || isBatchToolbarBusyRef.current) return;
    const action = pendingBatchRsvpAction;
    try {
      await handleBatchAttendance(action);
    } finally {
      setPendingBatchRsvpAction(null);
    }
  };

  const handleExportSelectedCsv = async () => {
    if (selectedIds.length === 0) {
      addToast('No invitation codes selected for export.', 'info');
      return;
    }

    const count = selectedIds.length;
    const params = new URLSearchParams();
    params.set('ids', selectedIds.join(','));

    try {
      await downloadExportBlob(
        `/api/admin/invitation-codes/export?${params.toString()}`,
        'guest-invitations.csv'
      );
      addToast(`Exported ${count} selected invitation code(s) to CSV.`, 'success');
    } catch (err: unknown) {
      addToast(
        err instanceof Error && err.message
          ? err.message
          : 'Failed to export selected invitation codes.',
        'error'
      );
    }
  };

  const handlePrintSelectedLabels = () => {
    if (selectedIds.length === 0) {
      addToast('No invitation codes selected for printing.', 'info');
      return;
    }
    const targetCodes = codes.filter((c) => selectedIdsSet.has(c.id) && !c.isSample);
    if (targetCodes.length === 0) {
      addToast('Sample invitation codes are excluded from printable QR label sheets.', 'info');
      return;
    }
    setPrintLabelsList(targetCodes);
    setIsPrintLabelsModalOpen(true);
  };

  const handlePrintGlobalLabels = () => {
    const candidateCodes = selectedIds.length > 0
      ? codes.filter((c) => selectedIdsSet.has(c.id))
      : filteredCodes.length > 0
        ? filteredCodes
        : codes;
    if (candidateCodes.length === 0) {
      addToast('No invitation codes available to print.', 'info');
      return;
    }
    const targetCodes = candidateCodes.filter((c) => !c.isSample);
    if (targetCodes.length === 0) {
      addToast('Sample invitation codes are excluded from printable QR label sheets.', 'info');
      return;
    }
    setPrintLabelsList(targetCodes);
    setIsPrintLabelsModalOpen(true);
  };

  const handleMergeMatchedAddressGuest = useCallback(
    async (submission: InvitationCodeDTO, targetHousehold: InvitationCodeDTO) => {
      try {
        await mergeDuplicates(targetHousehold.id, [submission.id]);
        void queryClient.invalidateQueries({ queryKey: ADMIN_RSVP_SUMMARY_QUERY_KEY });
        void queryClient.invalidateQueries({ queryKey: ['admin-onboarding-milestones'] });
        fetchSubEventsAndMatrix();
        addToast(
          `Merged ${submission.guestName}'s address into ${targetHousehold.householdName || targetHousehold.guestName}.`,
          'success'
        );
      } catch (e: unknown) {
        addToast(
          e instanceof Error && e.message
            ? e.message
            : 'Failed to merge address submission into invited household.',
          'error'
        );
      }
    },
    [mergeDuplicates, queryClient, addToast]
  );

  const handleMergeAllMatchedAddressGuests = useCallback(async () => {
    if (addressCollectionMatches.length === 0) return;
    setIsMergingAddressMatches(true);
    try {
      const grouped = new Map<string, string[]>();
      for (const match of addressCollectionMatches) {
        const list = grouped.get(match.matchedHousehold.id);
        if (list) list.push(match.submission.id);
        else grouped.set(match.matchedHousehold.id, [match.submission.id]);
      }
      for (const [primaryId, secondaryIds] of grouped.entries()) {
        await mergeDuplicates(primaryId, secondaryIds);
      }
      void queryClient.invalidateQueries({ queryKey: ADMIN_RSVP_SUMMARY_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: ['admin-onboarding-milestones'] });
      fetchSubEventsAndMatrix();
      setIsAddressMatchReviewOpen(false);
      addToast(
        `Merged ${addressCollectionMatches.length} matched address submission(s) into invited households.`,
        'success'
      );
    } catch (e: unknown) {
      addToast(
        e instanceof Error && e.message
          ? e.message
          : 'Failed to merge matched address submissions.',
        'error'
      );
    } finally {
      setIsMergingAddressMatches(false);
    }
  }, [addressCollectionMatches, mergeDuplicates, queryClient, addToast]);

  const handlePromoteGuest = useCallback(
    async (item: InvitationCodeDTO) => {
      try {
        if (typeof batchUpdateTags === 'function') {
          await batchUpdateTags([item.id], ['address-collection'], 'remove');
        } else {
          const remainingTags = stripAddressCollectionTag(item.partyTags);
          await update(item.id, { partyTags: remainingTags });
        }
        void queryClient.invalidateQueries({ queryKey: ADMIN_RSVP_SUMMARY_QUERY_KEY });
        void queryClient.invalidateQueries({ queryKey: ['admin-onboarding-milestones'] });
        addToast(`Promoted ${item.guestName} to invited household.`, 'success');
      } catch (e: unknown) {
        addToast(
          e instanceof Error && e.message
            ? e.message
            : 'Failed to promote address contact to invited household.',
          'error'
        );
      }
    },
    [batchUpdateTags, update, queryClient, addToast]
  );

  const handleConfirmBatchDelete = async () => {
    const count = selectedIds.length;
    try {
      await removeBatch(selectedIds);
      addToast(`Successfully deleted ${count} invitation code(s).`, 'success');
      setSelectedIds([]);
      setIsBatchDeleteModalOpen(false);
    } catch (e: any) {
      addToast(e.message || 'Failed to delete selected invitation codes.', 'error');
    }
  };

  const handleBulkSetHousehold = async () => {
    if (selectedIds.length === 0) return;
    try {
      await updateBatch(selectedIds, { householdName: bulkHouseholdInput.trim() || null } as any);
      addToast(`Updated household name for ${selectedIds.length} code(s).`, 'success');
      setBulkHouseholdModalOpen(false);
      setBulkHouseholdInput('');
      setSelectedIds([]);
    } catch (e: any) {
      addToast(e.message || 'Failed to update household name.', 'error');
    }
  };

  const handleBulkUpdateTags = async () => {
    if (selectedIds.length === 0 || !bulkTagInput.trim()) return;
    const tagToProcess = bulkTagInput.trim();
    try {
      await batchUpdateTags(selectedIds, [tagToProcess], bulkTagAction);
      addToast(`Updated tags for ${selectedIds.length} code(s).`, 'success');
      setBulkTagModalOpen(false);
      setBulkTagInput('');
      setSelectedIds([]);
    } catch (e: any) {
      addToast(e.message || 'Failed to update tags.', 'error');
    }
  };

  const selectedGuests = useMemo(
    () => codes.filter((c) => selectedIdsSet.has(c.id)),
    [codes, selectedIdsSet]
  );

  const resolvedPrimaryMergeId = useMemo(() => {
    if (selectedGuests.some((g) => g.id === primaryMergeId)) {
      return primaryMergeId;
    }
    return selectedGuests[0]?.id ?? '';
  }, [selectedGuests, primaryMergeId]);

  const secondaryMergeIds = useMemo(
    () => selectedGuests.map((g) => g.id).filter((id) => id !== resolvedPrimaryMergeId),
    [selectedGuests, resolvedPrimaryMergeId]
  );

  const closeMergeModal = useCallback(() => {
    setIsMergeModalOpen(false);
    setMergeDryRunPreview(null);
    setCustomMemberResolutions({});
    setTargetTableIdOverride(undefined);
    setAddressSourceIdOverride(undefined);
    setContactSourceIdOverride(undefined);
  }, []);

  const isMergeModalDirty =
    isMergeModalOpen &&
    (Boolean(primaryMergeId && selectedGuests[0]?.id && primaryMergeId !== selectedGuests[0].id) ||
      Object.keys(customMemberResolutions).length > 0 ||
      targetTableIdOverride !== undefined ||
      addressSourceIdOverride !== undefined ||
      contactSourceIdOverride !== undefined);

  const handleRequestCloseMergeModal = useDirtyConfirmClose(
    isMergeModalDirty && !isMerging,
    () => {
      if (!isMerging) {
        closeMergeModal();
      }
    }
  );

  const customResolutionList = useMemo(
    () => Object.values(customMemberResolutions),
    [customMemberResolutions]
  );

  useEffect(() => {
    let cancelled = false;
    if (
      !isMergeModalOpen ||
      !resolvedPrimaryMergeId ||
      secondaryMergeIds.length === 0 ||
      typeof previewMergeDuplicates !== 'function'
    ) {
      return;
    }

    const previewOpts: MergeDuplicatesOptions = {
      ...(customResolutionList.length > 0 ? { memberResolutions: customResolutionList } : {}),
      ...(targetTableIdOverride !== undefined ? { targetTableId: targetTableIdOverride } : {}),
    };

    void Promise.resolve(
      previewMergeDuplicates(resolvedPrimaryMergeId, secondaryMergeIds, previewOpts)
    )
      .then((res) => {
        if (!cancelled && res && typeof res === 'object') {
          setMergeDryRunPreview(res);
        }
      })
      .catch(() => {
        // Fallback to local computed preview when unmocked or offline
      });

    return () => {
      cancelled = true;
    };
  }, [
    customResolutionList,
    isMergeModalOpen,
    previewMergeDuplicates,
    resolvedPrimaryMergeId,
    secondaryMergeIds,
    targetTableIdOverride,
  ]);

  const mergeWorkspace = useMemo(() => {
    if (selectedGuests.length < 2 || !resolvedPrimaryMergeId) return null;
    const localPrimary = selectedGuests.find((g) => g.id === resolvedPrimaryMergeId);
    if (!localPrimary) return null;
    const localSecondaries = selectedGuests.filter((g) => g.id !== resolvedPrimaryMergeId);

    const previewMatchesSelection =
      Boolean(mergeDryRunPreview) &&
      mergeDryRunPreview!.primaryId === resolvedPrimaryMergeId &&
      mergeDryRunPreview!.secondaryIds.length === localSecondaries.length;

    const previewMemberById = new Map<string, MergePreviewMemberItem>(
      previewMatchesSelection
        ? (mergeDryRunPreview?.members ?? []).map((m) => [m.id, m])
        : []
    );

    const primaryMembers: HouseholdMemberDTO[] = previewMatchesSelection
      ? (mergeDryRunPreview?.members ?? [])
        .filter((m) => m.isFromPrimary)
        .map((m, idx) => ({
          id: m.id,
          invitationCodeId: m.invitationCodeId,
          fullName: m.fullName,
          firstName: m.firstName ?? '',
          lastName: m.lastName ?? '',
          role: m.role,
          email: m.email,
          phone: m.phone,
          dietaryNotes: m.dietaryNotes,
          tags: [],
          displayOrder: idx,
          seatNumber: m.sourceSeatNumber,
        }))
      : deriveHouseholdMembersFromInvitation(localPrimary);

    const secondaryEntries = localSecondaries.map((sec) => {
      const serverSecMembers = previewMatchesSelection
        ? (mergeDryRunPreview?.members ?? []).filter((m) => m.invitationCodeId === sec.id)
        : [];
      const members: HouseholdMemberDTO[] =
        serverSecMembers.length > 0
          ? serverSecMembers.map((m, idx) => ({
            id: m.id,
            invitationCodeId: m.invitationCodeId,
            fullName: m.fullName,
            firstName: m.firstName ?? '',
            lastName: m.lastName ?? '',
            role: m.role,
            email: m.email,
            phone: m.phone,
            dietaryNotes: m.dietaryNotes,
            tags: [],
            displayOrder: idx,
            seatNumber: m.sourceSeatNumber,
          }))
          : deriveHouseholdMembersFromInvitation(sec);
      return {
        invitation: sec,
        members,
      };
    });

    const serverConflicts = previewMatchesSelection
      ? (mergeDryRunPreview?.rsvpConflicts ?? [])
      : [];

    const resolvedResolutions: MergeMemberResolutionInput[] = [];
    const resolutionByMemberId = new Map<string, MergeMemberResolutionInput>();
    const keptCandidates: Array<{
      id: string;
      fullName: string;
      role: HouseholdMemberRole;
      email?: string | null;
      isFromPrimary: boolean;
      invitationCode: string;
    }> = [];

    primaryMembers.forEach((pm, idx) => {
      const isPrimaryHost = idx === 0 && pm.role === 'PRIMARY';
      const custom = isPrimaryHost ? undefined : customMemberResolutions[pm.id];
      const serverMember = previewMemberById.get(pm.id);
      const effectiveAction: 'keep' | 'drop' = isPrimaryHost
        ? 'keep'
        : custom?.action === 'drop'
          ? 'drop'
          : !custom && serverMember?.suggestedAction === 'drop'
            ? 'drop'
            : 'keep';
      const effectiveRole: HouseholdMemberRole = isPrimaryHost
        ? 'PRIMARY'
        : custom?.role && custom.role !== 'PRIMARY'
          ? custom.role
          : serverMember?.suggestedRole && serverMember.suggestedRole !== 'PRIMARY'
            ? serverMember.suggestedRole
            : pm.role === 'PRIMARY'
              ? 'PARTNER'
              : pm.role;

      if (!isPrimaryHost && (custom || effectiveAction === 'drop')) {
        const res: MergeMemberResolutionInput =
          effectiveAction === 'drop'
            ? { sourceMemberId: pm.id, action: 'drop' }
            : { sourceMemberId: pm.id, action: 'keep', role: effectiveRole };
        resolvedResolutions.push(res);
        resolutionByMemberId.set(pm.id, res);
      }

      if (effectiveAction === 'keep') {
        keptCandidates.push({
          id: pm.id,
          fullName: pm.fullName,
          role: effectiveRole,
          email: pm.email,
          isFromPrimary: true,
          invitationCode: localPrimary.code,
        });
      }
    });

    const pairTargetsByMemberId = new Map<
      string,
      Array<{
        id: string;
        fullName: string;
        role: HouseholdMemberRole;
        isFromPrimary: boolean;
        invitationCode: string;
      }>
    >();

    for (const { invitation: secInv, members: secMembers } of secondaryEntries) {
      for (const sm of secMembers) {
        const availableTargets = [...keptCandidates];
        pairTargetsByMemberId.set(sm.id, availableTargets);
        const availableTargetIds = new Set(availableTargets.map((t) => t.id));
        const defaultRole: HouseholdMemberRole =
          sm.role === 'PRIMARY' ? 'PARTNER' : sm.role;

        let resolved: MergeMemberResolutionInput;
        const custom = customMemberResolutions[sm.id];
        if (custom) {
          resolved = { ...custom };
        } else {
          const serverMember = previewMemberById.get(sm.id);
          if (serverMember) {
            if (serverMember.suggestedAction === 'drop') {
              resolved = { sourceMemberId: sm.id, action: 'drop' };
            } else if (serverMember.suggestedAction === 'pair') {
              resolved = {
                sourceMemberId: sm.id,
                action: 'pair',
                targetMemberId: serverMember.suggestedTargetMemberId,
              };
            } else {
              resolved = {
                sourceMemberId: sm.id,
                action: 'keep',
                role: serverMember.suggestedRole,
              };
            }
          } else {
            const normName = !isPlaceholderPlusOneName(sm.fullName)
              ? sm.fullName.trim().toLowerCase()
              : '';
            const normEmail = (sm.email ?? '').trim().toLowerCase();
            const matchingTarget = availableTargets.find((cand) => {
              const candName = !isPlaceholderPlusOneName(cand.fullName)
                ? cand.fullName.trim().toLowerCase()
                : '';
              const candEmail = (cand.email ?? '').trim().toLowerCase();
              return (
                (Boolean(normName) && normName === candName) ||
                (Boolean(normEmail) && normEmail === candEmail)
              );
            });
            if (matchingTarget) {
              resolved = {
                sourceMemberId: sm.id,
                action: 'pair',
                targetMemberId: matchingTarget.id,
              };
            } else {
              resolved = {
                sourceMemberId: sm.id,
                action: 'keep',
                role: defaultRole,
              };
            }
          }
        }

        // WCAG 4.1.2 / G108: guarantee every pair target matches a kept rendered option
        if (
          resolved.action === 'pair' &&
          (!resolved.targetMemberId || !availableTargetIds.has(resolved.targetMemberId))
        ) {
          resolved = {
            sourceMemberId: sm.id,
            action: 'keep',
            role: defaultRole,
          };
        }

        // Initialize per-event conflict winners to defaultWinnerMemberId (WCAG G98)
        if (resolved.action === 'pair' && resolved.targetMemberId) {
          const matchingConflicts = serverConflicts.filter(
            (c) =>
              c.secondaryMemberId === sm.id &&
              c.primaryMemberId === resolved.targetMemberId
          );
          if (matchingConflicts.length > 0) {
            const mergedWinners: Record<string, string> = {
              ...(resolved.rsvpWinners ?? {}),
            };
            delete mergedWinners['*'];
            for (const conflict of matchingConflicts) {
              if (!mergedWinners[conflict.subEventId]) {
                mergedWinners[conflict.subEventId] = conflict.defaultWinnerMemberId;
              }
            }
            resolved = {
              ...resolved,
              rsvpWinners: mergedWinners,
            };
          }
        }

        resolvedResolutions.push(resolved);
        resolutionByMemberId.set(sm.id, resolved);

        if (resolved.action === 'keep') {
          keptCandidates.push({
            id: sm.id,
            fullName: sm.fullName,
            role: resolved.role ?? defaultRole,
            email: sm.email,
            isFromPrimary: false,
            invitationCode: secInv.code,
          });
        }
      }
    }

    const pairedSourcesByTargetId = new Map<string, HouseholdMemberDTO[]>();
    for (const { members: secMembers } of secondaryEntries) {
      for (const sm of secMembers) {
        const res = resolutionByMemberId.get(sm.id);
        if (res?.action === 'pair' && res.targetMemberId) {
          const list = pairedSourcesByTargetId.get(res.targetMemberId) ?? [];
          list.push(sm);
          pairedSourcesByTargetId.set(res.targetMemberId, list);
        }
      }
    }

    const resolvePromotedMember = (
      member: HouseholdMemberDTO,
      baseRole: HouseholdMemberRole
    ): { fullName: string; role: HouseholdMemberRole; promotedFromName: string | null } => {
      const pairedSources = pairedSourcesByTargetId.get(member.id) ?? [];
      if (isPlaceholderPlusOneName(member.fullName)) {
        const namedSource = pairedSources.find((ps) => !isPlaceholderPlusOneName(ps.fullName));
        if (namedSource) {
          const promotedRole: HouseholdMemberRole =
            baseRole === 'PRIMARY'
              ? 'PRIMARY'
              : namedSource.role === 'PRIMARY'
                ? 'PARTNER'
                : namedSource.role !== 'PLUS_ONE'
                  ? namedSource.role
                  : baseRole;
          return {
            fullName: namedSource.fullName.trim(),
            role: promotedRole,
            promotedFromName: namedSource.fullName.trim(),
          };
        }
        return {
          fullName: OPEN_PLUS_ONE_PLACEHOLDER,
          role: baseRole,
          promotedFromName: null,
        };
      }
      return {
        fullName: member.fullName,
        role: baseRole,
        promotedFromName: null,
      };
    };

    const tableMap = new Map<string, { tableId: string; tableName: string; sourceGuestName: string }>();
    const serverTableNames = new Map<string, string>(
      (mergeDryRunPreview?.availableTables ?? []).map((t) => [
        t.id,
        `${t.name} (Cap ${t.capacity})`,
      ])
    );
    for (const rec of [localPrimary, ...localSecondaries]) {
      if (rec.tableId && !tableMap.has(rec.tableId)) {
        tableMap.set(rec.tableId, {
          tableId: rec.tableId,
          tableName: serverTableNames.get(rec.tableId) ?? `Table (${rec.tableId})`,
          sourceGuestName: rec.guestName,
        });
      }
    }
    if (previewMatchesSelection) {
      for (const t of mergeDryRunPreview?.availableTables ?? []) {
        if (!tableMap.has(t.id)) {
          tableMap.set(t.id, {
            tableId: t.id,
            tableName: `${t.name} (Cap ${t.capacity})`,
            sourceGuestName: 'Available Venue Table',
          });
        }
      }
    }
    const distinctGuestTables = new Set(
      [localPrimary, ...localSecondaries]
        .map((r) => r.tableId)
        .filter((tid): tid is string => Boolean(tid))
    );
    const candidateTables = Array.from(tableMap.values());
    const defaultTableId =
      (previewMatchesSelection ? mergeDryRunPreview?.resolvedTableId : undefined) ??
      localPrimary.tableId ??
      localSecondaries.find((s) => Boolean(s.tableId))?.tableId ??
      null;
    const selectedTableId =
      targetTableIdOverride !== undefined ? targetTableIdOverride : defaultTableId;
    const hasTableConflict = distinctGuestTables.size > 1;

    const allOrderedRecords = [localPrimary, ...localSecondaries];
    const formatPostalBlock = (rec: InvitationCodeDTO): string =>
      [
        rec.addressLine1,
        rec.addressLine2,
        rec.city,
        [rec.state, rec.zipCode].filter(Boolean).join(' '),
        rec.country,
      ]
        .map((part) => (typeof part === 'string' ? part.trim() : ''))
        .filter(Boolean)
        .join(', ');

    const defaultAddressSourceId =
      allOrderedRecords.find((rec) => Boolean(formatPostalBlock(rec)))?.id ??
      localPrimary.id;
    const selectedAddressSourceId =
      addressSourceIdOverride !== undefined
        ? addressSourceIdOverride
        : defaultAddressSourceId;

    const defaultContactSourceId =
      allOrderedRecords.find((rec) => Boolean(rec.email?.trim()))?.id ??
      localPrimary.id;
    const selectedContactSourceId =
      contactSourceIdOverride !== undefined
        ? contactSourceIdOverride
        : defaultContactSourceId;

    const resultingMembers: Array<{
      id: string;
      fullName: string;
      role: HouseholdMemberRole;
      note?: string;
    }> = [];

    primaryMembers.forEach((pm, idx) => {
      const pmRes = resolutionByMemberId.get(pm.id);
      if (idx > 0 && pmRes?.action === 'drop') {
        return;
      }
      const pairedSources = pairedSourcesByTargetId.get(pm.id) ?? [];
      const baseRole: HouseholdMemberRole =
        idx === 0 && pm.role === 'PRIMARY'
          ? 'PRIMARY'
          : (pmRes?.role ?? (pm.role === 'PRIMARY' ? 'PARTNER' : pm.role));
      const promoted = resolvePromotedMember(pm, baseRole);
      const pmPreview = previewMemberById.get(pm.id);
      const seatNote =
        pmPreview?.resolvedSeatNumber != null
          ? `Chair #${pmPreview.resolvedSeatNumber}${pmPreview.seatRemapped ? ' (remapped)' : ''}`
          : undefined;
      resultingMembers.push({
        id: pm.id,
        fullName: promoted.fullName,
        role: promoted.role,
        note: [
          promoted.promotedFromName
            ? `Promoted from paired guest (${promoted.promotedFromName})`
            : pairedSources.length > 0
              ? `Paired (${pairedSources.length} duplicate merged)`
              : null,
          seatNote,
        ]
          .filter(Boolean)
          .join(' • ') || undefined,
      });
    });

    for (const { members: secMembers } of secondaryEntries) {
      for (const sm of secMembers) {
        const res = resolutionByMemberId.get(sm.id);
        if (!res || res.action === 'keep') {
          const keptRole: HouseholdMemberRole =
            res?.role ?? (sm.role === 'PRIMARY' ? 'PARTNER' : sm.role);
          const promoted = resolvePromotedMember(sm, keptRole);
          const smPreview = previewMemberById.get(sm.id);
          const seatNote = smPreview?.crossTableCleared
            ? 'Cross-table seat cleared'
            : smPreview?.resolvedSeatNumber != null
              ? `Chair #${smPreview.resolvedSeatNumber}${smPreview.seatRemapped ? ' (remapped)' : ''}`
              : 'Added from secondary record';
          resultingMembers.push({
            id: sm.id,
            fullName: promoted.fullName,
            role: promoted.role,
            note: seatNote,
          });
        }
      }
    }

    return {
      primary: localPrimary,
      primaryMembers,
      secondaryEntries,
      allOrderedRecords,
      previewMatchesSelection,
      previewMemberById,
      pairTargetsByMemberId,
      pairedSourcesByTargetId,
      rsvpConflicts: serverConflicts,
      resolvedResolutions,
      resolutionByMemberId,
      candidateTables,
      selectedTableId,
      hasTableConflict,
      selectedAddressSourceId,
      selectedContactSourceId,
      formatPostalBlock,
      resultingMembers,
    };
  }, [
    addressSourceIdOverride,
    contactSourceIdOverride,
    customMemberResolutions,
    mergeDryRunPreview,
    resolvedPrimaryMergeId,
    selectedGuests,
    targetTableIdOverride,
  ]);

  const mergePreview = useMemo(() => {
    if (selectedGuests.length < 2 || !resolvedPrimaryMergeId) return null;
    const primary = selectedGuests.find((g) => g.id === resolvedPrimaryMergeId);
    if (!primary) return null;
    const secondaries = selectedGuests.filter((g) => g.id !== resolvedPrimaryMergeId);
    return computeMergedInvitationPreview(primary, secondaries, {
      ...(addressSourceIdOverride !== undefined
        ? { addressSourceId: addressSourceIdOverride }
        : {}),
      ...(contactSourceIdOverride !== undefined
        ? { contactSourceId: contactSourceIdOverride }
        : {}),
    });
  }, [
    selectedGuests,
    resolvedPrimaryMergeId,
    addressSourceIdOverride,
    contactSourceIdOverride,
  ]);

  const handleConfirmMerge = async () => {
    if (!resolvedPrimaryMergeId || selectedGuests.length < 2) return;
    const secondaryIds = selectedGuests
      .map((g) => g.id)
      .filter((id) => id !== resolvedPrimaryMergeId);
    if (secondaryIds.length === 0) return;

    const mergeOptions: MergeDuplicatesOptions = {
      memberResolutions: mergeWorkspace?.resolvedResolutions ?? customResolutionList,
      ...(targetTableIdOverride !== undefined
        ? { targetTableId: targetTableIdOverride }
        : {}),
      ...(addressSourceIdOverride !== undefined
        ? { addressSourceId: addressSourceIdOverride }
        : {}),
      ...(contactSourceIdOverride !== undefined
        ? { contactSourceId: contactSourceIdOverride }
        : {}),
    };

    setIsMerging(true);
    try {
      const result = await mergeDuplicates(resolvedPrimaryMergeId, secondaryIds, mergeOptions);
      const mergedName = result?.record?.guestName || mergePreview?.guestName || 'primary guest';
      addToast(
        `Merged ${secondaryIds.length + 1} guest records into ${mergedName}.`,
        'success'
      );
      closeMergeModal();
      setPrimaryMergeId('');
      setSelectedIds([]);
      fetchSubEventsAndMatrix();
    } catch (e: unknown) {
      addToast(
        e instanceof Error && e.message
          ? e.message
          : 'Failed to merge duplicate guest records.',
        'error'
      );
    } finally {
      setIsMerging(false);
    }
  };

  const openFreshCreateForm = useCallback(() => {
    setCreateFormKey((prev) => prev + 1);
    setIsCreateFormDirty(false);
    setIsCreating(true);
  }, []);

  const handleOpenCreateForm = useDirtyConfirmClose(
    isCreating && isCreateFormDirty,
    openFreshCreateForm
  );

  const handleCreateGuest = async (payload: Partial<InvitationCodeDTO>) => {
    try {
      await create(payload);
      addToast('Invitation code created successfully.', 'success');
    } catch (e: unknown) {
      addToast(
        e instanceof Error && e.message ? e.message : 'Failed to create invitation code.',
        'error'
      );
      throw e;
    }
  };

  const handleDelete = useCallback(async (id: string, e: React.MouseEvent<HTMLButtonElement>) => {
    const card = e.currentTarget.closest('.bg-white, .dark\\:bg-gray-800');
    const isConfirmed = await confirm('Are you sure you want to delete this invitation code?');
    if (!isConfirmed) return;
    if (card) {
      captureFocusTarget(card as HTMLElement);
    }
    try {
      await remove(id);
      addToast('Invitation code deleted successfully.', 'success');
    } catch {
      addToast('Failed to delete invitation code.', 'error');
    }
  }, [confirm, captureFocusTarget, remove, addToast]);

  const existingCodes = useMemo(
    () =>
      codes
        .map((item) => item.code)
        .filter((c): c is string => typeof c === 'string' && Boolean(c.trim())),
    [codes]
  );

  const nonAddressCollectionFilteredCount = useMemo(
    () => filteredCodes.filter((c) => !hasAddressCollectionTag(c.partyTags)).length,
    [filteredCodes]
  );

  const handleExportCsv = async () => {
    const params = new URLSearchParams();
    if (searchQuery.trim()) params.set('search', searchQuery.trim());
    if (statusFilter && statusFilter !== 'all') params.set('status', statusFilter);
    if (partyGroupFilter && partyGroupFilter !== 'all') params.set('partyGroup', partyGroupFilter);
    if (selectedTagFilter) params.set('partyTags', selectedTagFilter);
    if (dietaryFilter && dietaryFilter !== 'all') params.set('dietary', dietaryFilter);
    if (attendanceFilter && attendanceFilter !== 'all') params.set('attendance', attendanceFilter);
    if (addressFilter && addressFilter !== 'all') params.set('address', addressFilter);

    const queryString = params.toString();
    const exportUrl = `/api/admin/invitation-codes/export${queryString ? `?${queryString}` : ''}`;

    try {
      await downloadExportBlob(exportUrl, 'guest-invitations.csv');
      addToast('Invitation codes exported successfully.', 'success');
    } catch (err: unknown) {
      addToast(
        err instanceof Error && err.message
          ? err.message
          : 'Failed to export invitation codes.',
        'error'
      );
    }
  };

  const handleCopyShareableLink = () => {
    const url = `${window.location.origin}${withBasePath('/guest/collect')}`;
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(url);
    }
    addToast('Shareable address collection link copied to clipboard!', 'success');
  };

  return (
    <AdminViewState
      isLoading={isLoading}
      error={error}
      onRetry={fetchAll}
      loadingMessage="Loading..."
    >
      <div className="py-10 px-4 sm:px-6 max-w-5xl mx-auto relative pb-28">
        <div className="flex flex-wrap justify-between items-center gap-4 mb-8">
          <h1 className="text-3xl font-extrabold text-primary">Pre-Authorized Guest Invitation Codes</h1>
          <div className="flex gap-4 flex-wrap">
            <Button variant="ghost" onClick={() => router.push('/admin/dashboard')}>Back to Dashboard</Button>
            <Button variant="secondary" onClick={handleCopyShareableLink}>Copy Address Link</Button>
            <Button
              variant="secondary"
              onPointerEnter={preloadSubEventEditorModal}
              onMouseEnter={preloadSubEventEditorModal}
              onFocus={preloadSubEventEditorModal}
              onClick={() => {
                setEditingSubEvent(null);
                setIsSubEventModalOpen(true);
              }}
            >Manage Sub-Events</Button>
            <Button
              variant="secondary"
              onPointerEnter={preloadCsvImportWizardModal}
              onMouseEnter={preloadCsvImportWizardModal}
              onFocus={preloadCsvImportWizardModal}
              onClick={() => setIsImporting(true)}
            >Import CSV</Button>
            <Button variant="secondary" onClick={handleExportCsv}>Export CSV</Button>
            <Button
              variant="secondary"
              onPointerEnter={preloadInvitationQRPrintLabelsModal}
              onMouseEnter={preloadInvitationQRPrintLabelsModal}
              onFocus={preloadInvitationQRPrintLabelsModal}
              onClick={handlePrintGlobalLabels}
            >Print QR Labels</Button>
            <Button
              variant="secondary"
              onPointerEnter={preloadBroadcastModal}
              onMouseEnter={preloadBroadcastModal}
              onFocus={preloadBroadcastModal}
              onClick={() => {
                const nextFilters: Record<string, any> = {};
                if (searchQuery.trim()) nextFilters.searchQuery = searchQuery.trim();
                if (statusFilter !== 'all') nextFilters.status = statusFilter;
                if (addressFilter !== 'all') nextFilters.addressStatus = addressFilter;
                if (attendanceFilter !== 'all') nextFilters.attendanceStatus = attendanceFilter;
                if (dietaryFilter !== 'all') nextFilters.dietaryCategory = dietaryFilter;
                if (partyGroupFilter !== 'all') nextFilters.partyGroup = partyGroupFilter;
                if (selectedTagFilter) nextFilters.partyTags = [selectedTagFilter];

                setBroadcastModalFilters(
                  Object.keys(nextFilters).length > 0 ? nextFilters : undefined
                );
                setBroadcastInitialTemplateId(undefined);
                setIsBroadcastModalOpen(true);
              }}
            >Send Broadcast</Button>
            <Link
              href="/admin/dashboard/history?tab=broadcasts"
              prefetch={false}
              style={BUTTON_DEFAULT_STYLE}
              className={getButtonClassName({ variant: 'secondary', size: 'md' })}
            >
              Broadcast Delivery Logs
            </Link>
            <Button
              onPointerEnter={preloadGuestEditorModal}
              onMouseEnter={preloadGuestEditorModal}
              onFocus={preloadGuestEditorModal}
              onClick={handleOpenCreateForm}
            >Generate New Code</Button>
          </div>
        </div>

        {isImporting && (
          <CsvImportWizardModal
            isOpen={isImporting}
            onClose={() => setIsImporting(false)}
            onImportComplete={() => fetchAll()}
            existingCodes={existingCodes}
          />
        )}

        {isCreating && (
          <div className="bg-white dark:bg-gray-800 p-6 rounded-xl shadow border border-primary mb-8 max-w-2xl">
            <h2 className="text-xl font-bold mb-4 text-primary">Generate Invitation Code</h2>
            <GuestEditorForm
              key={createFormKey}
              mode="create"
              actionsAlign="start"
              onCreate={handleCreateGuest}
              onClose={() => {
                setIsCreating(false);
                setIsCreateFormDirty(false);
              }}
              onDirtyChange={setIsCreateFormDirty}
            />
          </div>
        )}

        {/* Catering & Dietary Summary Widget */}
        {addressCollectionMatches.length > 0 && (
          <div
            data-testid="matched-address-submissions-banner"
            className="bg-[#fef9ec] dark:bg-amber-950/40 border border-[#f2d078] dark:border-amber-700/60 rounded-xl px-4 py-3 mb-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-sm text-amber-950 dark:text-amber-100 shadow-xs"
          >
            <div>
              <strong className="font-semibold">
                {addressCollectionMatches.length} guest address{' '}
                {addressCollectionMatches.length === 1 ? 'submission' : 'submissions'}
              </strong>{' '}
              matched invited households (
              {addressCollectionMatches
                .slice(0, 3)
                .map((m) => m.matchedHousehold.householdName || m.matchedHousehold.guestName)
                .join(', ')}
              {addressCollectionMatches.length > 3
                ? `, +${addressCollectionMatches.length - 3} more`
                : ''}
              )
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setIsAddressMatchReviewOpen(true)}
                className="inline-flex items-center text-xs font-semibold text-amber-950 dark:text-amber-100 hover:bg-amber-100 dark:hover:bg-amber-900/60 bg-white dark:bg-gray-800 border border-amber-400 dark:border-amber-600 px-3.5 py-1.5 rounded-lg shadow-2xs transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                Review &amp; Merge into Households
              </button>
            </div>
          </div>
        )}
        <div className="bg-white dark:bg-gray-800 p-5 rounded-xl shadow border border-gray-200 dark:border-gray-700 mb-8" data-testid="catering-summary-widget">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4 border-b border-gray-100 dark:border-gray-700/60 pb-3">
            <div>
              <h2 className="text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2">
                <span>🍽️</span> Catering & Dietary Summary
              </h2>
              <p className="text-xs text-gray-700 dark:text-gray-300">
                Overview of attending & pending guest headcounts, meal selections, and dietary restrictions (declined excluded)
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
              <div
                className="text-xs font-semibold text-emerald-800 dark:text-emerald-200 bg-emerald-50 dark:bg-emerald-950/50 px-3 py-1 rounded-full border border-emerald-200 dark:border-emerald-800/60"
                data-testid="rsvp-headcount-summary"
              >
                Attending: {attendanceCounts.attendingHeadcount}{' '}
                {attendanceCounts.attendingHeadcount === 1 ? 'Guest' : 'Guests'} ({attendanceCounts.attending}{' '}
                {attendanceCounts.attending === 1 ? 'Household' : 'Households'}
                {attendanceCounts.attendingPlusOnes > 0 ? `, +${attendanceCounts.attendingPlusOnes} Plus-Ones` : ''})
              </div>
              <div className="text-sm font-semibold text-primary dark:text-red-400 bg-red-50 dark:bg-red-950/40 px-3 py-1 rounded-full border border-red-200 dark:border-red-800/40">
                {cateringSummary.totalWithRestrictions} {cateringSummary.totalWithRestrictions === 1 ? 'Guest' : 'Guests'} with Dietary Notes
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-3 text-center">
            <div className="bg-gray-50 dark:bg-gray-700/40 p-3 rounded-lg border border-gray-100 dark:border-gray-700">
              <div className="text-xs font-medium text-gray-700 dark:text-gray-200">Gluten-Free</div>
              <div className="text-xl font-extrabold text-primary dark:text-white mt-0.5">{cateringSummary.glutenFree}</div>
            </div>
            <div className="bg-gray-50 dark:bg-gray-700/40 p-3 rounded-lg border border-gray-100 dark:border-gray-700">
              <div className="text-xs font-medium text-gray-700 dark:text-gray-200">Vegetarian</div>
              <div className="text-xl font-extrabold text-primary dark:text-white mt-0.5">{cateringSummary.vegetarian}</div>
            </div>
            <div className="bg-gray-50 dark:bg-gray-700/40 p-3 rounded-lg border border-gray-100 dark:border-gray-700">
              <div className="text-xs font-medium text-gray-700 dark:text-gray-200">Vegan</div>
              <div className="text-xl font-extrabold text-primary dark:text-white mt-0.5">{cateringSummary.vegan}</div>
            </div>
            <div className="bg-gray-50 dark:bg-gray-700/40 p-3 rounded-lg border border-gray-100 dark:border-gray-700">
              <div className="text-xs font-medium text-gray-700 dark:text-gray-200">Dairy-Free</div>
              <div className="text-xl font-extrabold text-primary dark:text-white mt-0.5">{cateringSummary.dairyFree}</div>
            </div>
            <div className="bg-gray-50 dark:bg-gray-700/40 p-3 rounded-lg border border-gray-100 dark:border-gray-700">
              <div className="text-xs font-medium text-gray-700 dark:text-gray-200">Nut / Allergy</div>
              <div className="text-xl font-extrabold text-primary dark:text-white mt-0.5">{cateringSummary.nutFree}</div>
            </div>
            <div
              className="bg-gray-50 dark:bg-gray-700/40 p-3 rounded-lg border border-gray-100 dark:border-gray-700"
              data-testid="catering-kids-tile"
            >
              <div className="text-xs font-medium text-gray-700 dark:text-gray-200">Kids</div>
              <div className="text-xl font-extrabold text-primary dark:text-white mt-0.5">{cateringSummary.kids}</div>
            </div>
            <div className="bg-gray-50 dark:bg-gray-700/40 p-3 rounded-lg border border-gray-100 dark:border-gray-700">
              <div className="text-xs font-medium text-gray-700 dark:text-gray-200">Other</div>
              <div className="text-xl font-extrabold text-primary dark:text-white mt-0.5">{cateringSummary.other}</div>
            </div>
          </div>

          {cateringSummary.mealTotals.length > 0 && (
            <div
              className="mt-4 pt-3 border-t border-gray-100 dark:border-gray-700/60"
              data-testid="catering-meal-totals"
            >
              <div className="text-xs font-bold uppercase tracking-wider text-gray-600 dark:text-gray-300 mb-2">
                Entrée & Meal Counts
              </div>
              <div className="flex flex-wrap gap-2">
                {cateringSummary.mealTotals.map((meal) => (
                  <span
                    key={`${meal.optionId}-${meal.label}`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-indigo-50 dark:bg-indigo-950/50 text-indigo-800 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-800"
                    data-testid="catering-meal-pill"
                  >
                    <span>{meal.label}:</span>
                    <span>{meal.count}</span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {rsvpSummary?.global?.questionBreakdowns &&
            rsvpSummary.global.questionBreakdowns.length > 0 && (
            <div
              className="mt-4 pt-3 border-t border-gray-100 dark:border-gray-700/60"
              data-testid="catering-question-totals"
            >
              <div className="text-xs font-bold uppercase tracking-wider text-gray-600 dark:text-gray-300 mb-2">
                Custom RSVP Question Breakdown
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                {rsvpSummary.global.questionBreakdowns.map((q) => {
                  const questionKey = `${q.subEventId}-${q.questionId}`;
                  const isExpanded = Boolean(expandedTextQuestionKeys[questionKey]);
                  const panelId = `rsvp-text-responses-${q.subEventId}-${q.questionId}`;
                  const textResponses = q.textResponses ?? [];

                  return (
                    <div
                      key={questionKey}
                      className="bg-gray-50 dark:bg-gray-700/40 p-2.5 rounded-lg border border-gray-100 dark:border-gray-700"
                    >
                      <div className="font-semibold text-gray-800 dark:text-gray-100">
                        {q.subEventTitle}: {q.prompt}
                      </div>
                      <div className="text-gray-600 dark:text-gray-300 mt-1 flex flex-wrap items-center gap-1.5">
                        {q.type === 'choice'
                          ? q.optionCounts.map(({ option, count }) => (
                            <span
                              key={option}
                              className="px-2 py-0.5 rounded bg-sky-50 dark:bg-sky-950/50 text-sky-800 dark:text-sky-200 border border-sky-200 dark:border-sky-800"
                            >
                              {option}: {count}
                            </span>
                          ))
                          : (
                            <>
                              <span>
                                {q.totalResponses} text{' '}
                                {q.totalResponses === 1 ? 'response' : 'responses'}
                              </span>
                              {textResponses.length > 0 && (
                                <button
                                  type="button"
                                  aria-expanded={isExpanded}
                                  aria-controls={panelId}
                                  onClick={() =>
                                    setExpandedTextQuestionKeys((prev) => ({
                                      ...prev,
                                      [questionKey]: !prev[questionKey],
                                    }))
                                  }
                                  className="ml-auto text-xs font-medium text-primary hover:underline focus:outline-none focus:ring-2 focus:ring-primary/40 rounded px-1.5 py-0.5"
                                >
                                  {isExpanded ? 'Hide replies' : 'View replies'}
                                </button>
                              )}
                            </>
                          )}
                      </div>
                      {q.type !== 'choice' && isExpanded && textResponses.length > 0 && (
                        <dl
                          id={panelId}
                          data-testid={`text-responses-panel-${q.questionId}`}
                          className="mt-2 pt-2 border-t border-gray-200 dark:border-gray-600/60 space-y-1.5"
                        >
                          {textResponses.map((resp, idx) => (
                            <div
                              key={`${resp.invitationCodeId}-${idx}`}
                              className="rounded bg-white dark:bg-gray-800/70 px-2 py-1.5 border border-gray-100 dark:border-gray-700/70"
                            >
                              <dt className="font-semibold text-gray-800 dark:text-gray-100">
                                {resp.guestName}
                              </dt>
                              <dd className="text-gray-700 dark:text-gray-300 mt-0.5 break-words">
                                {resp.answer}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-4 mb-6">
          <div className="flex flex-col sm:flex-row gap-4 items-stretch sm:items-center justify-between">
            <FormGroup className="relative flex-1 max-w-md space-y-0">
              <Input
                type="text"
                placeholder="Search by name, code, companion, meal, response, household, tag..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSelectedIds([]);
                  setCurrentPage(1);
                }}
                aria-label="Search invitation codes"
                className="w-full"
              />
            </FormGroup>

            <div className="flex flex-wrap gap-3 items-center">
              <FormGroup className="w-full sm:w-auto space-y-0">
                <Select
                  id="party-group-filter"
                  aria-label="Filter by party side or group"
                  value={partyGroupFilter}
                  onChange={(e) => {
                    setPartyGroupFilter(e.target.value);
                    setSelectedIds([]);
                    setCurrentPage(1);
                  }}
                  className="w-full sm:w-auto"
                >
                  <option value="all">All Party Groups</option>
                  <option value="Bride">Bride</option>
                  <option value="Groom">Groom</option>
                  <option value="Joint">Joint</option>
                  {allUniquePartyGroups
                    .filter((g) => !['Bride', 'Groom', 'Joint'].includes(g))
                    .map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                </Select>
              </FormGroup>

              <FormGroup className="w-full sm:w-auto space-y-0">
                <Select
                  id="dietary-filter"
                  aria-label="Filter by dietary category"
                  value={dietaryFilter}
                  onChange={(e) => {
                    setDietaryFilter(e.target.value);
                    setSelectedIds([]);
                    setCurrentPage(1);
                  }}
                  className="w-full sm:w-auto"
                >
                  <option value="all">All Dietary Categories</option>
                  <option value="has_restriction">Has Dietary Restriction</option>
                  <option value="gluten-free">Gluten-Free</option>
                  <option value="vegetarian">Vegetarian</option>
                  <option value="vegan">Vegan</option>
                  <option value="dairy-free">Dairy-Free</option>
                  <option value="nut-free">Nut-Free / Allergy</option>
                  <option value="kids">Kids Meal</option>
                  <option value="other">Other Dietary Restrictions</option>
                </Select>
              </FormGroup>
            </div>
          </div>

          {/* Interactive Tag Filter Pills Bar */}
          {allUniqueTags.length > 0 && (
            <div className="flex items-center gap-2 flex-wrap bg-white dark:bg-gray-800 p-3 rounded-xl border border-gray-200 dark:border-gray-700">
              <span
                id="party-tags-filter-label"
                className="text-xs font-semibold text-gray-700 dark:text-gray-200 uppercase tracking-wider"
              >
                Party Tags:
              </span>
              <ToggleButtonGroup
                mode="group"
                aria-labelledby="party-tags-filter-label"
                value={selectedTagFilter ?? '__all__'}
                onChange={(val) => {
                  setSelectedTagFilter(val === '__all__' || selectedTagFilter === val ? null : val);
                  setSelectedIds([]);
                  setCurrentPage(1);
                }}
                className="bg-transparent dark:bg-transparent p-0 border-0 rounded-none gap-2"
                options={[
                  {
                    value: '__all__',
                    label: 'All Tags',
                    className: 'px-2.5 py-1 text-xs rounded-full',
                    activeClassName:
                      'bg-primary text-white font-bold border border-primary ring-2 ring-offset-1 ring-primary/40',
                    inactiveClassName:
                      'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 border border-transparent hover:bg-gray-200',
                  },
                  ...allUniqueTags.map((tag) => ({
                    value: tag,
                    label: `#${tag}`,
                    className: 'px-2.5 py-1 text-xs rounded-full font-medium',
                    activeClassName:
                      'bg-blue-600 text-white font-bold border border-blue-800 ring-2 ring-blue-300',
                    inactiveClassName:
                      'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-200 border border-blue-200 dark:border-blue-800 hover:bg-blue-100',
                  })),
                ]}
              />
            </div>
          )}

          <div className="flex flex-col lg:flex-row gap-4 justify-between items-start lg:items-center bg-gray-50 dark:bg-gray-800/50 p-3 rounded-xl border border-gray-200 dark:border-gray-700">
            {/* Redemption Status Tab Group */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2">
              <span className="text-xs font-semibold text-gray-700 dark:text-gray-200 uppercase tracking-wider">Redemption:</span>
              <SegmentedTabs
                idPrefix="redemption-status"
                panelId="invitation-codes-results-panel"
                aria-label="Filter invitation codes by status"
                size="sm"
                value={statusFilter}
                onChange={(val) => {
                  setStatusFilter(val);
                  setSelectedIds([]);
                  setCurrentPage(1);
                }}
                tabs={[
                  { value: 'all', label: `All (${counts.all})` },
                  { value: 'redeemed', label: `Redeemed (${counts.redeemed})` },
                  { value: 'unused', label: `Unused (${counts.unused})` },
                ]}
              />
            </div>

            {/* Address Completion Filter */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2">
              <span
                id="address-filter-label"
                className="text-xs font-semibold text-gray-700 dark:text-gray-200 uppercase tracking-wider"
              >
                Address:
              </span>
              <ToggleButtonGroup
                mode="group"
                aria-labelledby="address-filter-label"
                value={addressFilter}
                onChange={(val) => {
                  setAddressFilter(val);
                  setSelectedIds([]);
                  setCurrentPage(1);
                }}
                options={[
                  { value: 'all', label: 'All Addresses' },
                  { value: 'complete', label: `Address Complete (${counts.addressComplete})` },
                  { value: 'missing', label: `Address Missing (${counts.addressMissing})` },
                ]}
              />
            </div>

            {/* RSVP Attendance Status Tab Group */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2">
              <span
                id="attendance-filter-label"
                className="text-xs font-semibold text-gray-700 dark:text-gray-200 uppercase tracking-wider"
              >
                Attendance:
              </span>
              <ToggleButtonGroup
                mode="group"
                aria-labelledby="attendance-filter-label"
                value={attendanceFilter}
                onChange={(val) => {
                  setAttendanceFilter(val);
                  setSelectedIds([]);
                  setCurrentPage(1);
                }}
                options={[
                  {
                    value: 'all',
                    label: `All (${attendanceCounts.all})`,
                    'aria-label': `All attendance (${attendanceCounts.all})`,
                  },
                  { value: 'attending', label: `Attending (${attendanceCounts.attending})` },
                  { value: 'declined', label: `Declined (${attendanceCounts.declined})` },
                  { value: 'pending', label: `Pending (${attendanceCounts.pending})` },
                ]}
              />
            </div>
          </div>
        </div>

        <SegmentedTabPanel
          id="invitation-codes-results-panel"
          tabId={`redemption-status-tab-${statusFilter}`}
        >
          {filteredCodes.length > 0 && (
            <div className="flex items-center gap-3 mb-4 bg-gray-50 dark:bg-gray-800/60 p-3 rounded-lg border border-gray-200 dark:border-gray-700">
              <input
                ref={selectAllRef}
                type="checkbox"
                id="select-all-filtered"
                checked={allFilteredSelected}
                onChange={handleToggleSelectAll}
                aria-label="Select all filtered invitation codes"
                className="rounded border-gray-300 text-primary focus:ring-primary h-4 w-4 cursor-pointer"
              />
              <label htmlFor="select-all-filtered" className="text-sm font-semibold text-gray-700 dark:text-gray-200 cursor-pointer">
                Select All Filtered ({filteredCodes.length})
              </label>
            </div>
          )}

          <div className="grid gap-4 pb-6" ref={containerRef}>
            {paginatedCodes.map((item) => (
              <InvitationCodeRow
                key={item.id}
                item={item}
                isSelected={selectedIdsSet.has(item.id)}
                subEvents={subEvents}
                allowedSubEventIds={accessMatrix[item.id] ?? EMPTY_SUB_EVENT_IDS}
                onToggleSelect={handleToggleSelectRow}
                onPreviewQr={setQrPreviewGuest}
                onToggleSubEventAccess={handleToggleSubEventAccess}
                matchedHousehold={matchedHouseholdBySubmissionId.get(item.id) ?? null}
                onMergeMatched={handleMergeMatchedAddressGuest}
                onPromote={handlePromoteGuest}
                onSendInvite={handleSendInviteToGuest}
                onEdit={setEditingGuest}
                onDelete={handleDelete}
              />
            ))}
            {codes.length === 0 && <p className="text-gray-700 dark:text-gray-200">No invitation codes found.</p>}
            {codes.length > 0 && filteredCodes.length === 0 && (
              <p className="text-gray-700 dark:text-gray-200">No invitation codes match your search or filter criteria.</p>
            )}
          </div>

          {filteredCodes.length > 0 && (
            <nav
              aria-label="Guest invitation pagination"
              data-testid="invitation-pagination-controls"
              className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-white dark:bg-gray-800 p-4 rounded-xl border border-gray-200 dark:border-gray-700 mb-6"
            >
              <div className="flex flex-wrap items-center gap-3 text-sm text-gray-700 dark:text-gray-200">
                <span data-testid="invitation-pagination-range">
                  Showing {(safeCurrentPage - 1) * pageSize + 1}–
                  {Math.min(safeCurrentPage * pageSize, filteredCodes.length)} of {filteredCodes.length}
                </span>
                <div className="inline-flex items-center gap-2">
                  <label htmlFor="invitation-page-size" className="text-xs font-semibold text-gray-600 dark:text-gray-300">
                    Rows per page:
                  </label>
                  <FormGroup className="space-y-0">
                    <Select
                      id="invitation-page-size"
                      aria-label="Rows per page"
                      value={String(pageSize)}
                      onChange={(e) => {
                        setPageSize(Number(e.target.value));
                        setCurrentPage(1);
                      }}
                      className="w-24 py-1 text-xs"
                    >
                      <option value="25">25</option>
                      <option value="50">50</option>
                      <option value="100">100</option>
                      <option value="250">250</option>
                    </Select>
                  </FormGroup>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  aria-label="First page"
                  disabled={safeCurrentPage <= 1}
                  onClick={() => setCurrentPage(1)}
                >
                  First
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  aria-label="Previous page"
                  disabled={safeCurrentPage <= 1}
                  onClick={() => setCurrentPage((prev) => Math.max(1, prev - 1))}
                >
                  Previous
                </Button>
                <span
                  className="text-xs font-semibold px-2 text-gray-700 dark:text-gray-200"
                  data-testid="invitation-pagination-page-indicator"
                >
                  Page {safeCurrentPage} of {totalPages}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  aria-label="Next page"
                  disabled={safeCurrentPage >= totalPages}
                  onClick={() => setCurrentPage((prev) => Math.min(totalPages, prev + 1))}
                >
                  Next
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  aria-label="Last page"
                  disabled={safeCurrentPage >= totalPages}
                  onClick={() => setCurrentPage(totalPages)}
                >
                  Last
                </Button>
              </div>
            </nav>
          )}
        </SegmentedTabPanel>

        {selectedIds.length > 0 && (
          <StickyBar
            edge="bottom"
            scope="document"
            role="region"
            aria-label="Batch actions toolbar"
            className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 w-11/12 max-w-3xl bg-gray-900 text-white dark:bg-gray-800 dark:text-white p-4 rounded-2xl shadow-2xl border border-gray-700 flex flex-wrap items-center justify-between gap-3 text-sm animate-fade-in"
          >
            <div className="flex items-center gap-2">
              <span className="font-bold px-2.5 py-1 bg-primary text-white rounded-lg text-xs tracking-wide uppercase">
                {selectedIds.length} Selected
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                onPointerEnter={preloadBroadcastModal}
                onMouseEnter={preloadBroadcastModal}
                onFocus={preloadBroadcastModal}
                onClick={() => {
                  setBroadcastModalFilters({ selectedIds });
                  setBroadcastInitialTemplateId(undefined);
                  setIsBroadcastModalOpen(true);
                }}
              >
                Send Broadcast ({selectedIds.length})
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setBulkHouseholdModalOpen(true)}>
                Set Household
              </Button>
              {selectedIds.length >= 2 && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setPrimaryMergeId(selectedIds[0] || '');
                    setMergeDryRunPreview(null);
                    setCustomMemberResolutions({});
                    setTargetTableIdOverride(undefined);
                    setIsMergeModalOpen(true);
                  }}
                >
                  Merge Duplicates
                </Button>
              )}
              <Button size="sm" variant="secondary" onClick={() => setBulkTagModalOpen(true)}>
                Manage Tags
              </Button>
              <Button
                ref={bulkSubEventTriggerRef}
                size="sm"
                variant="secondary"
                onClick={() => setBulkSubEventModalOpen(true)}
              >
                Sub-Event Access
              </Button>
              <Button
                size="sm"
                variant="secondary"
                busy={activeBatchToolbarAction === 'attending'}
                disabled={isBatchToolbarBusy}
                onClick={() => void handleBatchAttendance('attending')}
              >
                Mark Attending
              </Button>
              <Button
                ref={markDeclinedTriggerRef}
                size="sm"
                variant="secondary"
                busy={activeBatchToolbarAction === 'declined'}
                disabled={isBatchToolbarBusy}
                onClick={() => setPendingBatchRsvpAction('declined')}
              >
                Mark Declined
              </Button>
              <Button
                ref={clearRsvpsTriggerRef}
                size="sm"
                variant="danger"
                busy={activeBatchToolbarAction === 'clear'}
                disabled={isBatchToolbarBusy}
                onClick={() => setPendingBatchRsvpAction('clear')}
              >
                Clear RSVPs
              </Button>
              <Button
                size="sm"
                variant="secondary"
                busy={activeBatchToolbarAction === 'redeemed'}
                disabled={isBatchToolbarBusy}
                onClick={() => void handleBatchMarkRedeemed()}
              >
                Mark as Redeemed
              </Button>
              <Button
                size="sm"
                variant="secondary"
                busy={activeBatchToolbarAction === 'unused'}
                disabled={isBatchToolbarBusy}
                onClick={() => void handleBatchMarkUnused()}
              >
                Mark as Unused
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onPointerEnter={preloadInvitationQRPrintLabelsModal}
                onMouseEnter={preloadInvitationQRPrintLabelsModal}
                onFocus={preloadInvitationQRPrintLabelsModal}
                onClick={handlePrintSelectedLabels}
              >
                Print QR Labels
              </Button>
              <Button size="sm" variant="secondary" onClick={handleExportSelectedCsv}>
                Export Selected CSV
              </Button>
              <Button size="sm" variant="danger" onClick={() => setIsBatchDeleteModalOpen(true)}>
                Delete Selected
              </Button>
              <Button size="sm" variant="ghost" className="text-gray-300 hover:text-white" onClick={() => setSelectedIds([])}>
                Deselect All
              </Button>
            </div>
          </StickyBar>
        )}

        <Dialog
          isOpen={bulkHouseholdModalOpen}
          onClose={() => setBulkHouseholdModalOpen(false)}
          title={`Set Household Name (${selectedIds.length} Selected)`}
          className="max-w-md w-full"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleBulkSetHousehold();
            }}
            className="space-y-4"
          >
            <FormGroup>
              <Label>Household Name</Label>
              <Input
                type="text"
                placeholder="e.g. Smith Household"
                value={bulkHouseholdInput}
                onChange={(e) => setBulkHouseholdInput(e.target.value)}
              />
            </FormGroup>
            <div className="flex justify-end gap-3 pt-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setBulkHouseholdModalOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary">
                Apply Household Name
              </Button>
            </div>
          </form>
        </Dialog>

        <Dialog
          isOpen={bulkTagModalOpen}
          onClose={() => setBulkTagModalOpen(false)}
          title={`Manage Party Tags (${selectedIds.length} Selected)`}
          className="max-w-md w-full"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleBulkUpdateTags();
            }}
            className="space-y-4"
          >
            <div className="flex gap-4" role="radiogroup" aria-label="Party tag action">
              <label className="inline-flex items-center gap-2 cursor-pointer text-sm">
                <input
                  type="radio"
                  name="tagAction"
                  checked={bulkTagAction === 'add'}
                  onChange={() => setBulkTagAction('add')}
                />
                <span>Add Tag</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-sm">
                <input
                  type="radio"
                  name="tagAction"
                  checked={bulkTagAction === 'remove'}
                  onChange={() => setBulkTagAction('remove')}
                />
                <span>Remove Tag</span>
              </label>
            </div>
            <FormGroup>
              <Label>Tag Name</Label>
              <Input
                type="text"
                placeholder="e.g. VIP"
                value={bulkTagInput}
                onChange={(e) => setBulkTagInput(e.target.value)}
              />
            </FormGroup>
            <div className="flex justify-end gap-3 pt-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setBulkTagModalOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary">
                Apply Tag Changes
              </Button>
            </div>
          </form>
        </Dialog>

        <Dialog
          isOpen={bulkSubEventModalOpen}
          onClose={() => {
            if (!isBulkSubEventBusy) {
              resetAndCloseBulkSubEventModal();
            }
          }}
          title={`Batch Sub-Event Access (${selectedIds.length} Guests Selected)`}
          className="max-w-md w-full"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleBatchSubEventAccess();
            }}
            className="space-y-4"
          >
            <div>
              <label htmlFor="batch-sub-event-action" className="block text-sm font-semibold mb-1">
                Action:
              </label>
              <select
                id="batch-sub-event-action"
                aria-label="Batch sub-event action"
                value={bulkSubEventAction}
                disabled={isBulkSubEventBusy}
                onChange={(e) => setBulkSubEventAction(e.target.value as 'grant' | 'revoke' | 'set')}
                className="w-full px-3 py-2 border rounded-lg text-sm bg-gray-50 dark:bg-gray-900 border-gray-300 dark:border-gray-600"
              >
                <option value="grant">Grant Access</option>
                <option value="revoke">Revoke Access</option>
                <option value="set">Set Access (Replace)</option>
              </select>
            </div>

            <div>
              <span id="batch-sub-events-list-label" className="block text-sm font-semibold mb-2">
                Select Private Sub-Events:
              </span>
              <div
                role="group"
                aria-labelledby="batch-sub-events-list-label"
                className="max-h-48 overflow-y-auto space-y-2 border border-gray-200 dark:border-gray-700 p-3 rounded-lg"
              >
                {subEvents.length === 0 ? (
                  <p className="text-xs text-gray-600 dark:text-gray-300 italic">No sub-events found.</p>
                ) : privateSubEvents.length === 0 ? (
                  <p className="text-xs text-gray-600 dark:text-gray-300 italic">
                    No private sub-events configured. Public sub-events are accessible to all invited guests.
                  </p>
                ) : (
                  privateSubEvents.map((se) => {
                    const isChecked = bulkSelectedSubEventIds.includes(se.id);
                    return (
                      <label key={se.id} className="flex items-center gap-2 text-sm cursor-pointer">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          disabled={isBulkSubEventBusy}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setBulkSelectedSubEventIds([...bulkSelectedSubEventIds, se.id]);
                            } else {
                              setBulkSelectedSubEventIds(
                                bulkSelectedSubEventIds.filter((id) => id !== se.id)
                              );
                            }
                          }}
                          className="rounded border-gray-300 text-primary focus:ring-primary h-4 w-4"
                        />
                        <span>{se.title} (Private)</span>
                      </label>
                    );
                  })
                )}
              </div>
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <Button
                type="button"
                variant="secondary"
                disabled={isBulkSubEventBusy}
                onClick={resetAndCloseBulkSubEventModal}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                busy={isBulkSubEventBusy}
                disabled={privateSubEvents.length === 0 || isBulkSubEventBusy}
              >
                Apply Batch Access
              </Button>
            </div>
          </form>
        </Dialog>

        <BulkRevokeConfirmDialog
          pendingRevoke={pendingRevoke}
          isConfirming={isConfirmingRevoke}
          onCancel={cancelRevoke}
          onConfirm={confirmRevoke}
          returnFocusRef={bulkSubEventTriggerRef}
        />

        <Dialog
          isOpen={Boolean(pendingBatchRsvpAction)}
          onClose={() => {
            if (!isBatchToolbarBusy) {
              setPendingBatchRsvpAction(null);
            }
          }}
          role="alertdialog"
          title={
            pendingBatchRsvpAction === 'clear'
              ? 'Confirm Clear RSVPs'
              : 'Confirm Mark Declined'
          }
          aria-describedby={pendingBatchRsvpAction ? batchRsvpDescId : undefined}
          triggerRef={
            pendingBatchRsvpAction === 'clear' ? clearRsvpsTriggerRef : markDeclinedTriggerRef
          }
          showCloseButton={!isBatchToolbarBusy}
          className="max-w-[480px] w-full"
        >
          <div className="space-y-4">
            <div id={batchRsvpDescId} className="space-y-3">
              <p className="text-sm leading-relaxed text-gray-700 dark:text-zinc-300">
                {pendingBatchRsvpAction === 'clear'
                  ? `Clear all RSVP responses for ${selectedIds.length} selected ${selectedIds.length === 1 ? 'guest' : 'guests'}? This action cannot be undone.`
                  : `Mark ${selectedIds.length} selected ${selectedIds.length === 1 ? 'guest' : 'guests'} as declined?`}
              </p>

              <div className="rounded-lg border border-amber-300 dark:border-amber-700/70 bg-amber-50 dark:bg-amber-950/40 p-3.5 text-amber-950 dark:text-amber-100 flex items-start gap-3">
                <Icon
                  name="AlertTriangle"
                  size={18}
                  className="shrink-0 mt-0.5 text-amber-700 dark:text-amber-300"
                  aria-hidden="true"
                />
                <p className="text-xs sm:text-sm leading-relaxed">
                  {pendingBatchRsvpAction === 'clear'
                    ? 'This permanently deletes meal selections, dietary notes, plus-one details, and custom answers for the selected guests.'
                    : 'Marking guests as declined wipes their plus-one count, plus-one names, meal selections, and custom answers.'}
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-gray-600 dark:text-zinc-300 uppercase tracking-wider">
                Selected Guests
              </p>
              <div className="rounded-lg border border-gray-200 dark:border-zinc-700 bg-gray-50 dark:bg-zinc-800/50 max-h-44 overflow-y-auto">
                <ul className="divide-y divide-gray-200 dark:divide-zinc-700 text-sm text-gray-900 dark:text-zinc-100">
                  {selectedGuests.map((guest) => (
                    <li
                      key={guest.id}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                    >
                      <span className="font-medium truncate">{guest.guestName}</span>
                      <code className="text-xs font-mono text-gray-600 dark:text-zinc-300 shrink-0">
                        {guest.code}
                      </code>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2 border-t border-gray-200 dark:border-zinc-800">
              <Button
                ref={batchRsvpCancelButtonRef}
                type="button"
                variant="outline"
                disabled={isBatchToolbarBusy}
                onClick={() => setPendingBatchRsvpAction(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                busy={isBatchToolbarBusy}
                disabled={isBatchToolbarBusy}
                onClick={() => {
                  void handleConfirmBatchRsvpAction();
                }}
              >
                {pendingBatchRsvpAction === 'clear'
                  ? isBatchToolbarBusy
                    ? 'Clearing...'
                    : `Clear ${selectedIds.length} ${selectedIds.length === 1 ? 'RSVP' : 'RSVPs'}`
                  : isBatchToolbarBusy
                    ? 'Updating...'
                    : `Mark ${selectedIds.length} Declined`}
              </Button>
            </div>
          </div>
        </Dialog>

        <Dialog
          isOpen={isBatchDeleteModalOpen}
          onClose={() => setIsBatchDeleteModalOpen(false)}
          role="alertdialog"
          title="Confirm Batch Deletion"
          aria-describedby="batch-delete-modal-desc"
          className="max-w-lg w-full"
        >
          <div className="space-y-4">
            <p id="batch-delete-modal-desc" className="text-sm text-gray-600 dark:text-gray-300">
              Are you sure you want to delete <span className="font-bold text-red-700 dark:text-red-400">{selectedIds.length}</span> selected invitation code(s)? This action cannot be undone.
            </p>
            <div className="bg-gray-50 dark:bg-gray-700/50 p-3 rounded-lg border border-gray-200 dark:border-gray-600 max-h-48 overflow-y-auto">
              <p className="text-xs font-semibold text-gray-600 dark:text-gray-300 uppercase tracking-wider mb-2">
                Selected Guests:
              </p>
              <ul className="space-y-1 text-sm text-gray-800 dark:text-gray-200">
                {selectedGuests.map((c) => (
                  <li key={c.id} className="flex justify-between items-center py-1 border-b border-gray-100 dark:border-gray-700 last:border-0">
                    <span className="font-medium">{c.guestName}</span>
                    <code className="text-xs font-mono text-gray-600 dark:text-gray-300">{c.code}</code>
                  </li>
                ))}
              </ul>
            </div>
            <div className="flex justify-end gap-3 pt-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setIsBatchDeleteModalOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                onClick={handleConfirmBatchDelete}
              >
                Delete {selectedIds.length} Code(s)
              </Button>
            </div>
          </div>
        </Dialog>

        <Dialog
          isOpen={isMergeModalOpen}
          isDirty={isMergeModalDirty && !isMerging}
          onClose={() => {
            if (!isMerging) {
              closeMergeModal();
            }
          }}
          title={`Merge Duplicate Guests (${selectedGuests.length} Selected)`}
          className="max-w-4xl w-full"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleConfirmMerge();
            }}
            className="space-y-4 max-h-[80vh] overflow-y-auto pr-1"
          >
            <p className="text-sm text-gray-600 dark:text-gray-300">
              Choose the primary guest invitation to keep, then review how each secondary party member should pair with an existing guest or join the household as a partner, child, or plus-one. RSVPs, meal selections, permissions, and table seats transfer safely before secondary records are deleted.
            </p>

            <div>
              <span
                id="merge-primary-guest-label"
                className="block text-xs font-bold uppercase tracking-wider text-gray-600 dark:text-gray-300 mb-2"
              >
                1. Select Primary Record
              </span>
              <div
                role="radiogroup"
                aria-labelledby="merge-primary-guest-label"
                className="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-48 overflow-y-auto"
              >
                {selectedGuests.map((guest) => {
                  const isPrimary = resolvedPrimaryMergeId === guest.id;
                  return (
                    <label
                      key={guest.id}
                      className={`flex items-center justify-between gap-3 p-3 rounded-lg border cursor-pointer transition-colors ${
                        isPrimary
                          ? 'border-primary bg-red-50/50 dark:bg-red-950/30'
                          : 'border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700/50'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <input
                          type="radio"
                          name="primaryMergeGuest"
                          value={guest.id}
                          checked={isPrimary}
                          onChange={() => {
                            setPrimaryMergeId(guest.id);
                            setCustomMemberResolutions({});
                            setTargetTableIdOverride(undefined);
                            setAddressSourceIdOverride(undefined);
                            setContactSourceIdOverride(undefined);
                          }}
                          className="h-4 w-4 text-primary focus:ring-primary border-gray-300"
                        />
                        <div>
                          <div className="font-bold text-sm text-gray-900 dark:text-white flex items-center gap-2 flex-wrap">
                            <span>{guest.guestName}</span>
                            <code className="text-xs font-mono bg-gray-100 dark:bg-gray-700 px-1.5 py-0.5 rounded text-red-700 dark:text-red-300">
                              {guest.code}
                            </code>
                          </div>
                          <div className="text-xs text-gray-600 dark:text-gray-300">
                            {[guest.email, guest.householdName].filter(Boolean).join(' • ') || 'No email or household'}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`text-xs font-semibold px-2 py-0.5 rounded whitespace-nowrap ${
                          isPrimary
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200'
                            : 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300'
                        }`}
                      >
                        {isPrimary ? 'Primary (Keep Code)' : 'Secondary (Merge & Delete)'}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            {mergeWorkspace && (
              <div
                data-testid="merge-member-resolution-matrix"
                className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800/80 p-4 space-y-3"
              >
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-gray-700 dark:text-gray-200">
                    2. Interactive Member Resolution Matrix
                  </div>
                  <p className="text-xs text-gray-600 dark:text-gray-300 mt-0.5">
                    Deduplicate matching people or promote separate invitations into a unified household roster.
                  </p>
                </div>

                <div className="space-y-2">
                  {mergeWorkspace.primaryMembers.map((pm, idx) => {
                    const isPrimaryHost = idx === 0 && pm.role === 'PRIMARY';
                    const isOpenSlot = isPlaceholderPlusOneName(pm.fullName);
                    const pmDisplay = isOpenSlot ? OPEN_PLUS_ONE_PLACEHOLDER : pm.fullName;
                    const pmRes = mergeWorkspace.resolutionByMemberId.get(pm.id);
                    const pairedSources = mergeWorkspace.pairedSourcesByTargetId.get(pm.id) ?? [];
                    const promotedNamedSource = isOpenSlot
                      ? pairedSources.find((ps) => !isPlaceholderPlusOneName(ps.fullName))
                      : undefined;
                    const pmRole: HouseholdMemberRole =
                      pmRes?.role && pmRes.role !== 'PRIMARY'
                        ? pmRes.role
                        : pm.role === 'PRIMARY'
                          ? 'PARTNER'
                          : pm.role;
                    const pmSelectValue =
                      pmRes?.action === 'drop' ? 'drop' : `keep:${pmRole}`;
                    const pmSelectId = `merge-primary-member-resolution-${pm.id}`;

                    return (
                      <div
                        key={`primary-anchor-${pm.id}`}
                        data-testid={`merge-primary-member-row-${pm.id}`}
                        className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                          pmRes?.action === 'drop'
                            ? 'border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/40 opacity-75'
                            : 'border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/50 dark:bg-emerald-950/20'
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-gray-900 dark:text-white">
                            {pmDisplay}
                          </span>
                          <span className="rounded bg-emerald-100 dark:bg-emerald-900/60 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-900 dark:text-emerald-200">
                            {`Primary Roster • ${pm.role}`}
                          </span>
                          {pm.dietaryNotes && (
                            <span className="rounded bg-rose-50 dark:bg-rose-950/50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800">
                              {pm.dietaryNotes}
                            </span>
                          )}
                        </div>
                        {isPrimaryHost ? (
                          <span className="text-[11px] font-semibold text-emerald-800 dark:text-emerald-200">
                            Retained Primary Host
                          </span>
                        ) : (
                          <div className="w-full sm:w-72">
                            <FormGroup className="mb-0">
                              <Label htmlFor={pmSelectId} className="sr-only">
                                {`Action for ${pmDisplay} on primary roster`}
                              </Label>
                              <Select
                                id={pmSelectId}
                                aria-label={`Action for ${pmDisplay} on primary roster`}
                                value={pmSelectValue}
                                onChange={(e) => {
                                  const rawVal = e.target.value;
                                  if (rawVal === 'drop') {
                                    setCustomMemberResolutions((prev) => ({
                                      ...prev,
                                      [pm.id]: {
                                        sourceMemberId: pm.id,
                                        action: 'drop',
                                      },
                                    }));
                                  } else {
                                    const nextRole = rawVal.slice(
                                      'keep:'.length
                                    ) as HouseholdMemberRole;
                                    setCustomMemberResolutions((prev) => ({
                                      ...prev,
                                      [pm.id]: {
                                        sourceMemberId: pm.id,
                                        action: 'keep',
                                        role: nextRole,
                                      },
                                    }));
                                  }
                                }}
                                className="h-auto py-1 text-xs"
                              >
                                <option value="keep:PLUS_ONE">
                                  {promotedNamedSource
                                    ? `Promote Paired Guest Name (${promotedNamedSource.fullName})`
                                    : isOpenSlot
                                      ? 'Keep Open Plus-One Slot'
                                      : 'Keep as Plus-One'}
                                </option>
                                <option value="keep:PARTNER">
                                  {promotedNamedSource
                                    ? `Keep as Partner / Spouse (${promotedNamedSource.fullName})`
                                    : 'Keep as Partner / Spouse'}
                                </option>
                                <option value="keep:CHILD">Keep as Child</option>
                                <option value="drop">Drop Seat (Remove Slot)</option>
                              </Select>
                            </FormGroup>
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {mergeWorkspace.secondaryEntries.flatMap(({ invitation: secInv, members: secMembers }) =>
                    secMembers.map((sm) => {
                      const resolution = mergeWorkspace.resolutionByMemberId.get(sm.id);
                      const availablePairTargets =
                        mergeWorkspace.pairTargetsByMemberId.get(sm.id) ?? [];
                      const targetId =
                        resolution?.action === 'pair' && resolution.targetMemberId
                          ? resolution.targetMemberId
                          : '';
                      const defaultKeepRole: HouseholdMemberRole =
                        sm.role === 'PRIMARY' ? 'PARTNER' : sm.role;
                      const selectValue =
                        resolution?.action === 'drop'
                          ? 'drop'
                          : resolution?.action === 'pair' &&
                              targetId &&
                              availablePairTargets.some((t) => t.id === targetId)
                            ? `pair:${targetId}`
                            : `keep:${resolution?.role ?? defaultKeepRole}`;
                      const smLabel = isPlaceholderPlusOneName(sm.fullName)
                        ? OPEN_PLUS_ONE_PLACEHOLDER
                        : sm.fullName;
                      const smPreview = mergeWorkspace.previewMemberById.get(sm.id);
                      const smRsvpSummaries = (smPreview?.rsvps ?? []).map(
                        (r) =>
                          `${r.subEventTitle}: ${r.status}${r.mealLabel ? ` (${r.mealLabel})` : ''}`
                      );
                      const primaryMealInfo = formatGuestMealSelections(mergeWorkspace.primary);
                      const secondaryMealInfo =
                        smRsvpSummaries.length > 0
                          ? smRsvpSummaries.join('; ')
                          : formatGuestMealSelections(secInv);
                      const primaryAttStatus = getAttendanceStatus(mergeWorkspace.primary);
                      const secondaryAttStatus = getAttendanceStatus(secInv);
                      const memberServerConflicts = mergeWorkspace.rsvpConflicts.filter(
                        (c) => c.secondaryMemberId === sm.id && c.primaryMemberId === targetId
                      );
                      const hasLegacyOfflineConflict =
                        !mergeWorkspace.previewMatchesSelection &&
                        resolution?.action === 'pair' &&
                        ((primaryAttStatus !== 'pending' && secondaryAttStatus !== 'pending') ||
                          (Boolean(primaryMealInfo) && Boolean(secondaryMealInfo)));
                      const resolutionSelectId = `merge-member-resolution-${sm.id}`;
                      const legacyRsvpWinnerSelectId = `merge-member-rsvp-winner-${sm.id}`;

                      return (
                        <div
                          key={sm.id}
                          data-testid={`merge-member-row-${sm.id}`}
                          className="rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/60 p-3 space-y-2.5"
                        >
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-center">
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-bold text-gray-900 dark:text-white">
                                  {smLabel}
                                </span>
                                <code className="text-[11px] font-mono bg-gray-200/80 dark:bg-gray-700 px-1.5 py-0.5 rounded text-red-700 dark:text-red-300">
                                  {secInv.code}
                                </code>
                                <span className="rounded bg-gray-200/80 dark:bg-gray-700 px-1.5 py-0.5 text-[10px] font-bold uppercase text-gray-800 dark:text-gray-200">
                                  {sm.role}
                                </span>
                              </div>
                              <div className="text-[11px] text-gray-600 dark:text-gray-300 flex flex-wrap gap-2">
                                {smRsvpSummaries.length > 0 ? (
                                  smRsvpSummaries.map((summaryText) => (
                                    <span key={summaryText}>{summaryText}</span>
                                  ))
                                ) : (
                                  <>
                                    <span>{`RSVP: ${secondaryAttStatus}`}</span>
                                    {secondaryMealInfo && (
                                      <span>{`• Meals: ${secondaryMealInfo}`}</span>
                                    )}
                                  </>
                                )}
                                {sm.dietaryNotes && <span>{`• Dietary: ${sm.dietaryNotes}`}</span>}
                              </div>
                            </div>

                            <FormGroup className="mb-0">
                              <Label htmlFor={resolutionSelectId} className="sr-only">
                                {`Resolution for ${smLabel} (${secInv.code})`}
                              </Label>
                              <Select
                                id={resolutionSelectId}
                                aria-label={`Resolution for ${smLabel} (${secInv.code})`}
                                value={selectValue}
                                onChange={(e) => {
                                  const rawVal = e.target.value;
                                  if (rawVal === 'drop') {
                                    setCustomMemberResolutions((prev) => ({
                                      ...prev,
                                      [sm.id]: {
                                        sourceMemberId: sm.id,
                                        action: 'drop',
                                      },
                                    }));
                                  } else if (rawVal.startsWith('pair:')) {
                                    const nextTargetId = rawVal.slice('pair:'.length);
                                    setCustomMemberResolutions((prev) => ({
                                      ...prev,
                                      [sm.id]: {
                                        sourceMemberId: sm.id,
                                        action: 'pair',
                                        targetMemberId: nextTargetId,
                                        ...(resolution?.targetMemberId === nextTargetId &&
                                        resolution?.rsvpWinners
                                          ? { rsvpWinners: resolution.rsvpWinners }
                                          : {}),
                                      },
                                    }));
                                  } else {
                                    const nextRole = rawVal.slice(
                                      'keep:'.length
                                    ) as HouseholdMemberRole;
                                    setCustomMemberResolutions((prev) => ({
                                      ...prev,
                                      [sm.id]: {
                                        sourceMemberId: sm.id,
                                        action: 'keep',
                                        role: nextRole,
                                      },
                                    }));
                                  }
                                }}
                                className="h-auto py-1.5 text-xs"
                              >
                                {availablePairTargets.map((target) => {
                                  const targetIsPlaceholder = isPlaceholderPlusOneName(
                                    target.fullName
                                  );
                                  const targetName = targetIsPlaceholder
                                    ? OPEN_PLUS_ONE_PLACEHOLDER
                                    : target.fullName;
                                  const optionLabel = targetIsPlaceholder
                                    ? `Pair with ${targetName} (Promote Name)`
                                    : target.isFromPrimary
                                      ? `Pair with ${targetName} (Deduplicate Same Person)`
                                      : `Pair with ${targetName} (${target.invitationCode})`;
                                  return (
                                    <option key={target.id} value={`pair:${target.id}`}>
                                      {optionLabel}
                                    </option>
                                  );
                                })}
                                <option value="keep:PARTNER">Keep as Partner / Spouse</option>
                                <option value="keep:CHILD">Keep as Child</option>
                                <option value="keep:PLUS_ONE">Keep as Plus-One</option>
                                <option value="drop">Drop Seat (Do Not Include)</option>
                              </Select>
                            </FormGroup>
                          </div>

                          {resolution?.action === 'pair' && memberServerConflicts.length > 0 && (
                            <div
                              data-testid={`merge-rsvp-conflicts-${sm.id}`}
                              className="pt-2.5 border-t border-gray-200 dark:border-gray-700 space-y-2"
                            >
                              <p className="text-[11px] font-semibold text-amber-900 dark:text-amber-200">
                                Resolve conflicting responses per event:
                              </p>
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                {memberServerConflicts.map((conflict) => {
                                  const eventSelectId = `merge-rsvp-winner-${sm.id}-${conflict.subEventId}`;
                                  const selectedWinnerId =
                                    resolution.rsvpWinners?.[conflict.subEventId] ??
                                    conflict.defaultWinnerMemberId;
                                  const targetIsPrimary = mergeWorkspace.primaryMembers.some(
                                    (pm) => pm.id === conflict.primaryMemberId
                                  );
                                  const primaryOptionPrefix = targetIsPrimary
                                    ? 'Keep Primary'
                                    : `Keep ${conflict.primaryMemberName}`;

                                  return (
                                    <FormGroup key={conflict.subEventId} className="mb-0">
                                      <Label
                                        htmlFor={eventSelectId}
                                        className="text-[11px] font-semibold text-gray-700 dark:text-gray-200 mb-1"
                                      >
                                        {conflict.subEventTitle}
                                      </Label>
                                      <Select
                                        id={eventSelectId}
                                        aria-label={`${conflict.subEventTitle} winning RSVP for ${smLabel}`}
                                        value={selectedWinnerId}
                                        onChange={(e) => {
                                          const nextWinnerId = e.target.value;
                                          const existingWinners: Record<string, string> = {
                                            ...(resolution.rsvpWinners ?? {}),
                                          };
                                          delete existingWinners['*'];
                                          for (const c of memberServerConflicts) {
                                            if (!existingWinners[c.subEventId]) {
                                              existingWinners[c.subEventId] =
                                                c.defaultWinnerMemberId;
                                            }
                                          }
                                          existingWinners[conflict.subEventId] = nextWinnerId;
                                          setCustomMemberResolutions((prev) => ({
                                            ...prev,
                                            [sm.id]: {
                                              sourceMemberId: sm.id,
                                              action: 'pair',
                                              targetMemberId: targetId,
                                              rsvpWinners: existingWinners,
                                            },
                                          }));
                                        }}
                                        className="h-auto py-1.5 text-xs"
                                      >
                                        <option value={conflict.primaryMemberId}>
                                          {`${primaryOptionPrefix} (${conflict.primaryStatus}${conflict.primaryMealLabel ? ` · ${conflict.primaryMealLabel}` : ''})`}
                                        </option>
                                        <option value={conflict.secondaryMemberId}>
                                          {`Keep Secondary (${conflict.secondaryStatus}${conflict.secondaryMealLabel ? ` · ${conflict.secondaryMealLabel}` : ''})`}
                                        </option>
                                      </Select>
                                    </FormGroup>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {hasLegacyOfflineConflict && (
                            <div className="pt-2 border-t border-gray-200 dark:border-gray-700 grid grid-cols-1 md:grid-cols-2 gap-2 items-center">
                              <span className="text-[11px] font-semibold text-amber-900 dark:text-amber-200">
                                Both invitations recorded RSVPs or meal choices — select winning response:
                              </span>
                              <FormGroup className="mb-0">
                                <Label htmlFor={legacyRsvpWinnerSelectId} className="sr-only">
                                  {`Winning RSVP and meal for ${smLabel}`}
                                </Label>
                                <Select
                                  id={legacyRsvpWinnerSelectId}
                                  aria-label={`Winning RSVP and meal for ${smLabel}`}
                                  value={
                                    resolution?.rsvpWinners?.['*'] === sm.id
                                      ? 'secondary'
                                      : 'primary'
                                  }
                                  onChange={(e) => {
                                    const pref = e.target.value as 'primary' | 'secondary';
                                    const winnerMemberId =
                                      pref === 'secondary' ? sm.id : targetId;
                                    const nextWinners: Record<string, string> = {};
                                    for (const r of [
                                      ...(mergeWorkspace.primary.subEventRsvps ?? []),
                                      ...(secInv.subEventRsvps ?? []),
                                    ]) {
                                      if (r.subEventId) {
                                        nextWinners[r.subEventId] = winnerMemberId;
                                      }
                                    }
                                    if (Object.keys(nextWinners).length === 0) {
                                      nextWinners['*'] = winnerMemberId;
                                    }
                                    setCustomMemberResolutions((prev) => ({
                                      ...prev,
                                      [sm.id]: {
                                        sourceMemberId: sm.id,
                                        action: 'pair',
                                        targetMemberId: targetId,
                                        rsvpWinners: nextWinners,
                                      },
                                    }));
                                  }}
                                  className="h-auto py-1.5 text-xs"
                                >
                                  <option value="primary">
                                    {`Keep Primary (${primaryAttStatus}${primaryMealInfo ? ` • ${primaryMealInfo}` : ''})`}
                                  </option>
                                  <option value="secondary">
                                    {`Keep Secondary (${secondaryAttStatus}${secondaryMealInfo ? ` • ${secondaryMealInfo}` : ''})`}
                                  </option>
                                </Select>
                              </FormGroup>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {mergeWorkspace && (
              <div
                data-testid="merge-source-selectors"
                className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800/80 p-4 space-y-2.5"
              >
                <div className="text-xs font-bold uppercase tracking-wider text-gray-700 dark:text-gray-200">
                  3. Mailing Address &amp; Contact Source
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <FormGroup className="mb-0">
                    <Label htmlFor="merge-address-source-select" className="text-xs">
                      Mailing Address Block
                    </Label>
                    <Select
                      id="merge-address-source-select"
                      value={mergeWorkspace.selectedAddressSourceId ?? ''}
                      onChange={(e) => {
                        setAddressSourceIdOverride(e.target.value || null);
                      }}
                      className="h-auto py-1.5 text-xs"
                    >
                      {mergeWorkspace.allOrderedRecords.map((rec) => {
                        const formatted = mergeWorkspace.formatPostalBlock(rec);
                        return (
                          <option key={rec.id} value={rec.id}>
                            {`${rec.guestName} (${formatted || 'No mailing address'})`}
                          </option>
                        );
                      })}
                    </Select>
                  </FormGroup>

                  <FormGroup className="mb-0">
                    <Label htmlFor="merge-contact-source-select" className="text-xs">
                      Primary Contact Email
                    </Label>
                    <Select
                      id="merge-contact-source-select"
                      value={mergeWorkspace.selectedContactSourceId ?? ''}
                      onChange={(e) => {
                        setContactSourceIdOverride(e.target.value || null);
                      }}
                      className="h-auto py-1.5 text-xs"
                    >
                      {mergeWorkspace.allOrderedRecords.map((rec) => (
                        <option key={rec.id} value={rec.id}>
                          {`${rec.guestName} (${rec.email?.trim() || 'No email'})`}
                        </option>
                      ))}
                    </Select>
                  </FormGroup>
                </div>
              </div>
            )}

            {mergeWorkspace && mergeWorkspace.candidateTables.length > 0 && (
              <div
                data-testid="merge-seating-preview"
                className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800/80 p-4 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-gray-700 dark:text-gray-200">
                    4. Seating Table &amp; Chair Resolution
                  </span>
                  {mergeWorkspace.hasTableConflict && (
                    <span className="rounded bg-amber-100 dark:bg-amber-900/60 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700">
                      Cross-Table Conflict Detected
                    </span>
                  )}
                </div>

                <FormGroup className="mb-0">
                  <Label htmlFor="merge-target-table-select" className="text-xs">
                    Target Seating Table
                  </Label>
                  <Select
                    id="merge-target-table-select"
                    value={mergeWorkspace.selectedTableId ?? '__CLEAR__'}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTargetTableIdOverride(val === '__CLEAR__' ? null : val);
                    }}
                    className="h-auto py-1.5 text-xs"
                  >
                    {mergeWorkspace.candidateTables.map((ct) => (
                      <option key={ct.tableId} value={ct.tableId}>
                        {`${ct.tableName} (from ${ct.sourceGuestName})`}
                      </option>
                    ))}
                    <option value="__CLEAR__">Unassign from all tables (Clear Seats)</option>
                  </Select>
                </FormGroup>

                <p className="text-[11px] text-gray-600 dark:text-gray-300">
                  {mergeWorkspace.selectedTableId
                    ? 'Chairs from non-selected tables will be cleared, and any colliding seat numbers on the target table will remap to open chairs automatically.'
                    : 'All party members will be unassigned from seating tables so you can re-seat the unified household.'}
                </p>
              </div>
            )}

            {mergePreview && (
              <div
                data-testid="merge-preview-card"
                className="bg-gray-50 dark:bg-gray-800/80 p-4 rounded-xl border border-gray-200 dark:border-gray-700 space-y-2 text-xs"
              >
                <div className="font-bold uppercase tracking-wider text-gray-600 dark:text-gray-300">
                  {mergeWorkspace && mergeWorkspace.candidateTables.length > 0
                    ? '5. Combined Profile & Roster Preview'
                    : '4. Combined Profile & Roster Preview'}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-gray-800 dark:text-gray-200">
                  <div>
                    <span className="font-semibold">Guest Name:</span> {mergePreview.guestName}
                  </div>
                  <div>
                    <span className="font-semibold">Retained Code:</span>{' '}
                    <code className="font-mono font-bold text-red-700 dark:text-red-300">
                      {mergePreview.code}
                    </code>
                  </div>
                  <div>
                    <span className="font-semibold">Email:</span> {mergePreview.email || 'None'}
                  </div>
                  <div>
                    <span className="font-semibold">Phone:</span>{' '}
                    {typeof mergePreview.extraFields?.phone === 'string' &&
                    mergePreview.extraFields.phone.trim()
                      ? mergePreview.extraFields.phone
                      : 'None'}
                  </div>
                  <div>
                    <span className="font-semibold">Household:</span> {mergePreview.householdName || 'None'}
                  </div>
                  <div>
                    <span className="font-semibold">Companion / Plus-Ones:</span>{' '}
                    {(mergeWorkspace
                      ? mergeWorkspace.resultingMembers.find(
                        (m, idx) => idx > 0 && !isPlaceholderPlusOneName(m.fullName)
                      )?.fullName
                      : null) ||
                      [mergePreview.plusOneFirstName, mergePreview.plusOneLastName]
                        .filter(Boolean)
                        .join(' ') ||
                      'Unnamed'}{' '}
                    ({mergeWorkspace
                      ? Math.max(0, mergeWorkspace.resultingMembers.length - 1)
                      : mergePreview.plusOneAllocations}{' '}
                    allocation
                    {(mergeWorkspace
                      ? Math.max(0, mergeWorkspace.resultingMembers.length - 1)
                      : mergePreview.plusOneAllocations) === 1
                      ? ''
                      : 's'})
                  </div>
                  <div>
                    <span className="font-semibold">Party Group:</span> {mergePreview.partyGroup || 'None'}
                  </div>
                  <div className="sm:col-span-2">
                    <span className="font-semibold">Address:</span>{' '}
                    {[
                      mergePreview.addressLine1,
                      mergePreview.addressLine2,
                      mergePreview.city,
                      mergePreview.state,
                      mergePreview.zipCode,
                      mergePreview.country,
                    ]
                      .filter(Boolean)
                      .join(', ') || 'No address provided'}
                  </div>
                  <div className="sm:col-span-2">
                    <span className="font-semibold">Household Notes:</span>{' '}
                    {typeof mergePreview.extraFields?.householdNotes === 'string' &&
                    mergePreview.extraFields.householdNotes.trim()
                      ? mergePreview.extraFields.householdNotes
                      : 'None'}
                  </div>
                  <div className="sm:col-span-2">
                    <span className="font-semibold">Dietary Notes:</span>{' '}
                    {mergePreview.dietaryNotes || 'None'}
                  </div>
                  <div className="sm:col-span-2">
                    <span className="font-semibold">Party Tags:</span>{' '}
                    {mergePreview.partyTags.length > 0
                      ? mergePreview.partyTags.map((t) => `#${t}`).join(', ')
                      : 'None'}
                  </div>
                  <div className="sm:col-span-2">
                    <span className="font-semibold">Seating:</span>{' '}
                    {mergeWorkspace
                      ? mergeWorkspace.selectedTableId
                        ? `Assigned (${mergeWorkspace.selectedTableId})`
                        : 'Unassigned'
                      : mergePreview.tableId
                        ? `Assigned${mergePreview.seatNumber ? ` (Seat ${mergePreview.seatNumber})` : ''}`
                        : 'Unassigned'}
                  </div>
                  {mergeWorkspace && (
                    <div className="sm:col-span-2">
                      <span className="font-semibold">Resulting Party Roster:</span>{' '}
                      {mergeWorkspace.resultingMembers
                        .map((m) => `${m.fullName} (${m.role})`)
                        .join(', ')}
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="flex justify-end gap-3 pt-2">
              <Button
                type="button"
                variant="secondary"
                disabled={isMerging}
                onClick={handleRequestCloseMergeModal}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={isMerging || selectedGuests.length < 2}
              >
                {isMerging ? 'Merging Guests...' : `Merge ${selectedGuests.length} Guests`}
              </Button>
            </div>
          </form>
        </Dialog>

        <Dialog
          isOpen={isAddressMatchReviewOpen}
          onClose={() => {
            if (!isMergingAddressMatches) {
              setIsAddressMatchReviewOpen(false);
            }
          }}
          title="Review & Merge Matched Address Submissions"
          className="max-w-2xl w-full"
        >
          <div className="space-y-4">
            <p className="text-sm text-gray-600 dark:text-gray-300">
              These quarantined <code>address-collection</code> submissions matched existing invited households. Merging copies the submitted mailing address onto the invited household and deletes the duplicate submission.
            </p>
            {addressCollectionMatches.length === 0 ? (
              <p className="text-sm text-gray-600 dark:text-gray-300">
                All matched address submissions have been merged.
              </p>
            ) : (
              <ul className="space-y-3 max-h-80 overflow-y-auto pr-1">
                {addressCollectionMatches.map((match) => {
                  const submittedAddr = [
                    match.submission.addressLine1,
                    match.submission.addressLine2,
                    match.submission.city,
                    match.submission.state,
                    match.submission.zipCode,
                    match.submission.country,
                  ]
                    .filter(Boolean)
                    .join(', ');
                  const targetLabel =
                    match.matchedHousehold.householdName || match.matchedHousehold.guestName;

                  return (
                    <li
                      key={match.submission.id}
                      className="p-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="text-xs space-y-1">
                        <div className="font-bold text-sm text-gray-900 dark:text-white">
                          {match.submission.guestName} → {targetLabel} ({match.matchedHousehold.code})
                        </div>
                        <div className="text-gray-700 dark:text-gray-300">
                          📍 {submittedAddr || 'No street address entered'}
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="primary"
                        disabled={isMergingAddressMatches}
                        onClick={() =>
                          void handleMergeMatchedAddressGuest(
                            match.submission,
                            match.matchedHousehold
                          )
                        }
                      >
                        Merge into Household
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="flex justify-end gap-3 pt-2">
              <Button
                type="button"
                variant="secondary"
                disabled={isMergingAddressMatches}
                onClick={() => setIsAddressMatchReviewOpen(false)}
              >
                Close
              </Button>
              {addressCollectionMatches.length > 0 && (
                <Button
                  type="button"
                  variant="primary"
                  disabled={isMergingAddressMatches}
                  onClick={() => void handleMergeAllMatchedAddressGuests()}
                >
                  {isMergingAddressMatches
                    ? 'Merging...'
                    : `Merge All (${addressCollectionMatches.length})`}
                </Button>
              )}
            </div>
          </div>
        </Dialog>

        {Boolean(editingGuest) && (
          <GuestEditorModal
            isOpen={Boolean(editingGuest)}
            onClose={() => setEditingGuest(null)}
            guest={editingGuest}
            onSave={handleSaveGuest}
            onRsvpUpdated={() => {
              void fetchAll?.();
              void queryClient.invalidateQueries({ queryKey: ADMIN_RSVP_SUMMARY_QUERY_KEY });
            }}
          />
        )}

        {isSubEventModalOpen && (
          <SubEventEditorModal
            isOpen={isSubEventModalOpen}
            onClose={() => {
              setIsSubEventModalOpen(false);
              setEditingSubEvent(null);
            }}
            editingEvent={editingSubEvent}
            onSave={handleSaveSubEvent}
            existingSubEvents={subEvents}
            onSelectEdit={(evt) => setEditingSubEvent(evt)}
            onRequestDelete={(evt) => setDeletingSubEvent(evt)}
          />
        )}

        {Boolean(deletingSubEvent) && (
          <SubEventDeleteConfirmModal
            subEvent={deletingSubEvent}
            onClose={() => setDeletingSubEvent(null)}
            onConfirm={handleConfirmDeleteSubEvent}
          />
        )}

        {isBroadcastModalOpen && (
          <BroadcastModal
            isOpen={isBroadcastModalOpen}
            onClose={() => {
              setIsBroadcastModalOpen(false);
              setBroadcastInitialTemplateId(undefined);
            }}
            initialTemplateId={broadcastInitialTemplateId}
            targetFilters={broadcastModalFilters}
            selectedCount={broadcastModalFilters?.selectedIds?.length}
            guests={codes}
            initialRecipientCount={
              broadcastModalFilters?.selectedIds
                ? broadcastModalFilters.selectedIds.length
                : nonAddressCollectionFilteredCount
            }
            subEvents={subEvents}
            onViewDeliveryLogs={() => router.push('/admin/dashboard/history?tab=broadcasts')}
          />
        )}

        {Boolean(qrPreviewGuest) && (
          <InvitationQRPreviewModal
            isOpen={Boolean(qrPreviewGuest)}
            onClose={() => setQrPreviewGuest(null)}
            guest={qrPreviewGuest}
          />
        )}

        {isPrintLabelsModalOpen && (
          <InvitationQRPrintLabelsModal
            isOpen={isPrintLabelsModalOpen}
            onClose={() => setIsPrintLabelsModalOpen(false)}
            codes={printLabelsList}
          />
        )}
      </div>
    </AdminViewState>
  );
}
