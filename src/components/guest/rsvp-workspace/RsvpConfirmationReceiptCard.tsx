'use client';

import { memo, useMemo, useState, type RefObject } from 'react';
import { Icon } from '@/components/ui/Icon';
import { useOptionalToast } from '@/components/ui/ToastProvider';
import type { RsvpSubmissionReceipt } from '@/hooks/useScheduleRsvpManager';
import { isValidScheduleEventWindow } from '@/utils/calendar';
import { downloadExportBlob } from '@/utils/exportDownload';
import { formatWorkspaceEventDateTime } from './helpers';
import type { WorkspaceEventItem } from './types';

interface RsvpConfirmationReceiptCardProps {
  surfaceId: string;
  receipt: RsvpSubmissionReceipt;
  events: WorkspaceEventItem[];
  effectiveTimezone: string;
  showAddToCalendar?: boolean;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  onEditResponses: () => void;
  cardRef: RefObject<HTMLElement | null>;
  headingRef: RefObject<HTMLHeadingElement | null>;
}

function getEmailReceiptSubtitle(receipt: RsvpSubmissionReceipt): string | null {
  const email = receipt.emailReceipt;
  if (!email) return null;
  switch (email.status) {
    case 'sent':
      return email.maskedEmail
        ? `Confirmation email sent to ${email.maskedEmail}`
        : 'Confirmation email sent';
    case 'queued':
      return email.maskedEmail
        ? `Confirmation email is being sent to ${email.maskedEmail}`
        : 'Confirmation email is being sent';
    case 'skipped_no_email':
      return 'No email address on file — use Print Receipt to keep a copy';
    case 'skipped_unconfigured':
      return 'Email confirmation is not enabled — use Print Receipt to keep a copy';
    case 'failed':
      return "We couldn't send your confirmation email, but your RSVPs are saved — use Print Receipt to keep a copy";
    default:
      return null;
  }
}

export const RsvpConfirmationReceiptCard = memo(function RsvpConfirmationReceiptCard({
  surfaceId,
  receipt,
  events,
  effectiveTimezone,
  showAddToCalendar = true,
  isCollapsed,
  onToggleCollapse,
  onEditResponses,
  cardRef,
  headingRef,
}: RsvpConfirmationReceiptCardProps) {
  const [isExportingIcs, setIsExportingIcs] = useState(false);
  const toast = useOptionalToast();
  const headingId = `rsvp-confirmation-receipt-heading-${surfaceId}`;
  const detailsId = `rsvp-confirmation-receipt-details-${surfaceId}`;

  const eventById = useMemo(
    () => new Map(events.map((ev) => [ev.id, ev])),
    [events]
  );

  const eventIndexById = useMemo(
    () => new Map(events.map((ev, index) => [ev.id, index])),
    [events]
  );

  const orderedReceiptEvents = useMemo(() => {
    if (receipt.events.length <= 1) return receipt.events;
    return receipt.events
      .map((evSummary, receiptIndex) => ({
        evSummary,
        receiptIndex,
        scheduleIndex: eventIndexById.get(evSummary.subEventId),
      }))
      .sort((a, b) => {
        if (a.scheduleIndex !== undefined && b.scheduleIndex !== undefined) {
          return a.scheduleIndex - b.scheduleIndex;
        }
        if (a.scheduleIndex !== undefined) return -1;
        if (b.scheduleIndex !== undefined) return 1;
        return a.receiptIndex - b.receiptIndex;
      })
      .map((entry) => entry.evSummary);
  }, [eventIndexById, receipt.events]);

  const hasExportableAttendingEvent = useMemo(() => {
    if (!showAddToCalendar) return false;
    return receipt.events.some((evSummary) => {
      const isAttending =
        evSummary.attendingCount > 0 || evSummary.status === 'attending';
      if (!isAttending) return false;
      const rawEvent = eventById.get(evSummary.subEventId);
      if (!rawEvent) return false;
      return isValidScheduleEventWindow(rawEvent.startTime, rawEvent.endTime);
    });
  }, [eventById, receipt.events, showAddToCalendar]);

  const handleExportAttendingIcs = async () => {
    setIsExportingIcs(true);
    try {
      await downloadExportBlob('/api/schedule/ics?scope=attending', 'my-attending-events.ics');
      toast?.addToast('Your attending events (.ics) downloaded.', 'success');
    } catch (err: unknown) {
      toast?.addToast(
        err instanceof Error && err.message
          ? err.message
          : 'Failed to download attending events calendar.',
        'error'
      );
    } finally {
      setIsExportingIcs(false);
    }
  };

  const isSingleSave = receipt.submissionScope === 'single';
  const updatedEventTitle = isSingleSave
    ? (receipt.updatedEventTitle?.trim() ||
      (receipt.updatedEventId
        ? (eventById.get(receipt.updatedEventId)?.title?.trim() ||
          receipt.events.find((ev) => ev.subEventId === receipt.updatedEventId)?.title?.trim())
        : undefined))
    : undefined;

  const savedCountLabel =
    receipt.skippedEventCount > 0
      ? isSingleSave
        ? `Saved RSVPs for ${receipt.savedEventCount} event${receipt.savedEventCount === 1 ? '' : 's'} (${receipt.skippedEventCount} undecided)`
        : `Saved RSVPs for ${receipt.savedEventCount} event${receipt.savedEventCount === 1 ? '' : 's'} (${receipt.skippedEventCount} undecided skipped)`
      : `Saved RSVPs for all ${receipt.savedEventCount} event${receipt.savedEventCount === 1 ? '' : 's'}`;

  const emailSubtitle = getEmailReceiptSubtitle(receipt);
  const subtitleParts = [
    ...(isSingleSave && updatedEventTitle ? [`Updated ${updatedEventTitle}`] : []),
    savedCountLabel,
    ...(emailSubtitle ? [emailSubtitle] : []),
  ];
  const fullSubtitle = subtitleParts.join(' · ');

  return (
    <section
      ref={cardRef}
      aria-labelledby={headingId}
      data-testid="rsvp-workspace-success-banner"
      className="rounded-2xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/35 p-5 sm:p-6 shadow-sm"
    >
      <div
        className={`flex flex-col sm:flex-row sm:items-start justify-between gap-4 ${
          !isCollapsed && receipt.events.length > 0
            ? 'pb-4 border-b border-emerald-200 dark:border-emerald-800/80'
            : ''
        }`}
      >
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-full bg-emerald-700 dark:bg-emerald-700 text-white flex items-center justify-center shrink-0 mt-0.5">
            <Icon name="Check" className="h-5 w-5" />
          </div>
          <div className="space-y-0.5">
            <h2
              ref={headingRef}
              id={headingId}
              tabIndex={-1}
              data-testid="rsvp-receipt-heading"
              className="text-base sm:text-lg font-bold text-gray-900 dark:text-zinc-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 rounded"
            >
              RSVP Confirmation Receipt
            </h2>
            <p
              data-testid="rsvp-receipt-email-status"
              className="text-xs sm:text-sm text-emerald-900 dark:text-emerald-200"
            >
              {fullSubtitle}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3 shrink-0 print:hidden">
          {hasExportableAttendingEvent && (
            <button
              type="button"
              data-testid="rsvp-receipt-export-ics-button"
              disabled={isExportingIcs}
              onClick={() => void handleExportAttendingIcs()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-400 dark:border-emerald-700 bg-white dark:bg-zinc-900 text-emerald-900 dark:text-emerald-100 text-xs font-semibold hover:bg-emerald-100/70 dark:hover:bg-emerald-900/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 disabled:opacity-60"
            >
              <Icon name="Calendar" className="h-4 w-4 shrink-0" />
              <span>{isExportingIcs ? 'Exporting...' : 'Add Attending Events (.ics)'}</span>
            </button>
          )}

          <button
            type="button"
            data-testid="rsvp-receipt-print-button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-400 dark:border-emerald-700 bg-white dark:bg-zinc-900 text-emerald-900 dark:text-emerald-100 text-xs font-semibold hover:bg-emerald-100/70 dark:hover:bg-emerald-900/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
          >
            <Icon name="Printer" className="h-4 w-4 shrink-0" />
            <span>Print Receipt</span>
          </button>

          <button
            type="button"
            data-testid="rsvp-receipt-edit-button"
            onClick={onEditResponses}
            className="px-2 py-1.5 text-xs font-semibold text-[var(--color-primary-text)] dark:text-red-300 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 rounded"
          >
            Edit Responses
          </button>

          {receipt.events.length > 0 && (
            <button
              type="button"
              data-testid="rsvp-receipt-toggle-button"
              aria-expanded={!isCollapsed}
              aria-controls={detailsId}
              onClick={onToggleCollapse}
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-semibold text-emerald-900 dark:text-emerald-200 hover:bg-emerald-100/70 dark:hover:bg-emerald-900/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
            >
              <span>{isCollapsed ? 'Show Details' : 'Hide Details'}</span>
              <Icon
                name="ChevronDown"
                className={`h-4 w-4 transition-transform ${isCollapsed ? '' : 'rotate-180'}`}
              />
            </button>
          )}
        </div>
      </div>

      {!isCollapsed && orderedReceiptEvents.length > 0 && (
        <div id={detailsId} data-testid="rsvp-receipt-details" className="mt-4 overflow-x-auto">
          <table aria-label="RSVP confirmation summary" className="w-full text-left border-collapse">
            <thead className="sr-only">
              <tr>
                <th scope="col">Event</th>
                <th scope="col">Date &amp; Time</th>
                <th scope="col">Attendance &amp; Entrée Summary</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-emerald-200/80 dark:divide-emerald-800/60">
              {orderedReceiptEvents.map((evSummary) => {
                const rawEvent = eventById.get(evSummary.subEventId);
                const isUpdatedRow =
                  isSingleSave &&
                  Boolean(receipt.updatedEventId) &&
                  evSummary.subEventId === receipt.updatedEventId;
                const dateTimeLabel = rawEvent
                  ? formatWorkspaceEventDateTime(
                    rawEvent.startTime,
                    rawEvent.endTime,
                    effectiveTimezone
                  )
                  : '';
                const attendingMembers = evSummary.members.filter((m) => m.status === 'attending');
                const declinedMembers = evSummary.members.filter((m) => m.status === 'declined');
                const countSummary =
                  evSummary.members.length > 1
                    ? `${evSummary.attendingCount} of ${evSummary.totalMembers} Attending`
                    : evSummary.status === 'attending'
                      ? 'Attending'
                      : 'Declined';
                const mealSummary =
                  evSummary.mealLabels.length > 0 ? ` — ${evSummary.mealLabels.join(', ')}` : '';

                return (
                  <tr
                    key={evSummary.subEventId}
                    data-testid={`rsvp-receipt-row-${evSummary.subEventId}`}
                    data-just-updated={isUpdatedRow ? 'true' : undefined}
                    className={
                      isUpdatedRow ? 'bg-emerald-100/70 dark:bg-emerald-900/40' : undefined
                    }
                  >
                    <td
                      className={`py-2.5 pr-4 align-top ${isUpdatedRow ? 'pl-2.5 rounded-l-lg' : ''}`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-gray-900 dark:text-zinc-100">
                          {evSummary.title}
                        </span>
                        {isUpdatedRow && (
                          <span
                            data-testid={`rsvp-receipt-updated-badge-${evSummary.subEventId}`}
                            className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-white dark:bg-zinc-900 text-emerald-900 dark:text-emerald-100 border border-emerald-400 dark:border-emerald-700"
                          >
                            Just updated
                          </span>
                        )}
                      </div>
                      {evSummary.members.length > 1 && (
                        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-gray-700 dark:text-zinc-300">
                          {attendingMembers.length > 0 && (
                            <span>
                              <span className="font-semibold text-emerald-900 dark:text-emerald-200">
                                Attending:
                              </span>{' '}
                              {attendingMembers
                                .map((m) => (m.mealLabel ? `${m.name} (${m.mealLabel})` : m.name))
                                .join(', ')}
                            </span>
                          )}
                          {declinedMembers.length > 0 && (
                            <span>
                              <span className="font-semibold text-gray-700 dark:text-zinc-300">
                                Declined:
                              </span>{' '}
                              {declinedMembers.map((m) => m.name).join(', ')}
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-xs sm:text-sm text-gray-700 dark:text-zinc-300 align-top whitespace-nowrap">
                      {dateTimeLabel || '—'}
                    </td>
                    <td
                      className={`py-2.5 pl-3 text-right text-xs sm:text-sm font-semibold text-emerald-900 dark:text-emerald-200 align-top ${
                        isUpdatedRow ? 'pr-2.5 rounded-r-lg' : ''
                      }`}
                    >
                      {`${countSummary}${mealSummary}`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
});
