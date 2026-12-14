'use client';

import { useState, useEffect, useCallback, useContext, Suspense } from 'react';
import Link from 'next/link';
import * as NextNavigation from 'next/navigation';
import {
  QueryClient,
  QueryClientProvider,
  QueryClientContext,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { AdminViewState } from '@/components/admin/AdminViewState';
import { useToast } from '@/components/ui/ToastProvider';
import { Button } from '@/components/ui/Button';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { SegmentedTabs, SegmentedTabPanel } from '@/components/ui/SegmentedTabs';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/Table';
import { formatDate } from '@/utils/intl';
import { formatEntitySectionLabel } from '@/utils/adminLabels';
import { isBatchSummaryEntityId } from '@/utils/versionSnapshots';
import { apiClient } from '@/features/admin';
import type {
  BroadcastChannel,
  BroadcastHistoryItem,
  BroadcastRetryResult,
  BroadcastRetrySummary,
} from '@/features/broadcast';
import { useAdminBroadcast } from '@/hooks/admin/useAdminBroadcast';
import { Dialog } from '@/components/ui/Dialog';

interface PaginationMeta {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

interface HistoryTimelineContentProps {
  versions: any[];
  loading: boolean;
  page: number;
  limit: number;
  paginationMeta: PaginationMeta | null;
  setPage: React.Dispatch<React.SetStateAction<number>>;
  fetchVersions: (_currentPage?: number, _currentLimit?: number, _options?: { background?: boolean }) => Promise<void>;
}

const useSafeSearchParams: () => { get: (_key: string) => string | null } | null =
  typeof NextNavigation.useSearchParams === 'function'
    ? NextNavigation.useSearchParams
    : () => null;

function countViewedRecipients(recipients: unknown): number {
  if (!Array.isArray(recipients)) return 0;
  return recipients.filter(
    (r) => r && typeof r === 'object' && (r as { status?: string }).status === 'VIEWED'
  ).length;
}

const RECIPIENTS_PAGE_SIZE = 50;

function resolveViewedCount(
  item: { viewedCount?: number; recipients?: unknown; recipientsPagination?: unknown } | null | undefined,
  overrideRecipients?: unknown
): number {
  if (
    item?.recipientsPagination &&
    typeof item.viewedCount === 'number' &&
    Number.isFinite(item.viewedCount)
  ) {
    return Math.max(0, Math.trunc(item.viewedCount));
  }
  const recipients = overrideRecipients ?? item?.recipients;
  if (Array.isArray(recipients) && recipients.length > 0) {
    return countViewedRecipients(recipients);
  }
  if (typeof item?.viewedCount === 'number' && Number.isFinite(item.viewedCount)) {
    return Math.max(0, Math.trunc(item.viewedCount));
  }
  return 0;
}

function getUndeliveredCounts(
  item: BroadcastHistoryItem,
  overrideRecipients?: BroadcastHistoryItem['recipients']
): { failedCount: number; pendingCount: number; undeliveredCount: number } {
  if (item.status === 'CANCELLED' || item.status === 'SCHEDULED') {
    return { failedCount: 0, pendingCount: 0, undeliveredCount: 0 };
  }
  if (item.recipientsPagination) {
    const failedCount = Math.max(0, item.failedCount ?? 0);
    const pendingCount =
      typeof item.pendingCount === 'number' && Number.isFinite(item.pendingCount)
        ? Math.max(0, Math.trunc(item.pendingCount))
        : 0;
    return { failedCount, pendingCount, undeliveredCount: failedCount + pendingCount };
  }
  const recipients = overrideRecipients ?? item.recipients;
  if (Array.isArray(recipients)) {
    const failedCount = recipients.filter((r) => r.status === 'FAILED').length;
    const pendingCount = recipients.filter((r) => r.status === 'PENDING').length;
    return { failedCount, pendingCount, undeliveredCount: failedCount + pendingCount };
  }
  const failedCount = Math.max(0, item.failedCount ?? 0);
  const remainingPending = Math.max(
    0,
    (item.totalRecipients ?? 0) - (item.sentCount ?? 0) - failedCount
  );
  const pendingCount =
    item.status === 'SENDING' || item.status === 'PENDING'
      ? remainingPending
      : 0;
  return { failedCount, pendingCount, undeliveredCount: failedCount + pendingCount };
}

function formatMissingContactClause(count: number, channel: BroadcastChannel): string {
  if (count <= 0) return '';
  if (channel === 'SMS') {
    return ` (${count} missing ${count === 1 ? 'phone number' : 'phone numbers'})`;
  }
  return ` (${count} missing ${count === 1 ? 'email address' : 'email addresses'})`;
}

function formatRetryOutcomeBanner(
  summary: BroadcastRetrySummary,
  channel: BroadcastChannel
): {
  tone: 'success' | 'warning' | 'error';
  message: string;
} {
  if (summary.attemptedCount === 0) {
    return {
      tone: 'warning',
      message: 'No undelivered recipients remained to retry.',
    };
  }
  if (summary.failedCount === 0 && summary.sentCount > 0) {
    return {
      tone: 'success',
      message: `Retry completed: ${summary.sentCount} delivered, 0 failed.`,
    };
  }
  const missingClause = formatMissingContactClause(summary.missingContactCount, channel);
  if (summary.sentCount > 0 && summary.failedCount > 0) {
    return {
      tone: 'warning',
      message: `Retry completed: ${summary.sentCount} delivered, ${summary.failedCount} failed${missingClause}. Update guest contacts before retrying again.`,
    };
  }
  return {
    tone: 'error',
    message: `Retry failed: 0 delivered, ${summary.failedCount} failed${missingClause}. Update guest contacts before retrying again.`,
  };
}

function resolveInitialHistoryTab(
  searchParams: { get: (_key: string) => string | null } | null
): 'timeline' | 'broadcasts' {
  const paramFromHook = searchParams?.get('tab');
  if (paramFromHook === 'broadcasts' || paramFromHook === 'timeline') {
    return paramFromHook;
  }
  if (typeof window !== 'undefined') {
    const paramFromWindow = new URLSearchParams(window.location.search).get('tab');
    if (paramFromWindow === 'broadcasts' || paramFromWindow === 'timeline') {
      return paramFromWindow;
    }
  }
  return 'timeline';
}

function HistoryTimelineContent({
  versions,
  loading,
  page,
  limit,
  paginationMeta,
  setPage,
  fetchVersions,
}: HistoryTimelineContentProps) {
  const searchParams = useSafeSearchParams();
  const requestedTab = resolveInitialHistoryTab(searchParams);
  const [tabSelection, setTabSelection] = useState<{
    sourceTab: 'timeline' | 'broadcasts';
    value: 'timeline' | 'broadcasts';
  }>(() => ({
    sourceTab: requestedTab,
    value: requestedTab,
  }));
  const activeTab =
    tabSelection.sourceTab === requestedTab ? tabSelection.value : requestedTab;
  const setActiveTab = (nextTab: 'timeline' | 'broadcasts') => {
    setTabSelection({ sourceTab: requestedTab, value: nextTab });
  };
  const [selectedBroadcast, setSelectedBroadcast] = useState<BroadcastHistoryItem | null>(null);
  const [retryOutcomeByBroadcast, setRetryOutcomeByBroadcast] = useState<
    Record<string, BroadcastRetrySummary>
  >({});
  const [pendingRestoreVersion, setPendingRestoreVersion] = useState<any | null>(null);
  const [restoringVersion, setRestoringVersion] = useState(false);

  const queryClient = useQueryClient();
  const { addToast, confirm } = useToast();
  const {
    history: broadcastHistory,
    loadingHistory,
    retryBroadcast,
    retrying,
    cancelScheduledBroadcast,
    cancelling,
  } = useAdminBroadcast({ fetchHistory: activeTab === 'broadcasts' });

  const selectedBroadcastId = selectedBroadcast?.id ?? null;
  const hasPreloadedRecipients = Array.isArray(selectedBroadcast?.recipients);
  const [recipientPageState, setRecipientPageState] = useState<{
    broadcastId: string | null;
    page: number;
  }>({ broadcastId: null, page: 1 });
  const recipientPage =
    recipientPageState.broadcastId === selectedBroadcastId ? recipientPageState.page : 1;
  const setRecipientPage = useCallback(
    (updater: number | ((_prev: number) => number)) => {
      setRecipientPageState((prev) => {
        const current = prev.broadcastId === selectedBroadcastId ? prev.page : 1;
        const next = typeof updater === 'function' ? updater(current) : updater;
        return { broadcastId: selectedBroadcastId, page: Math.max(1, next) };
      });
    },
    [selectedBroadcastId]
  );

  const {
    data: fetchedBroadcastDetail,
    isFetching: loadingBroadcastDetail,
    error: broadcastDetailError,
  } = useQuery<BroadcastHistoryItem | null, Error>({
    queryKey: ['admin-broadcast-detail', selectedBroadcastId, recipientPage],
    queryFn: async () => {
      if (!selectedBroadcastId) return null;
      const detail = await apiClient.get<BroadcastHistoryItem>(
        `/api/admin/broadcast/${encodeURIComponent(selectedBroadcastId)}?page=${recipientPage}&limit=${RECIPIENTS_PAGE_SIZE}`
      );
      if (
        detail &&
        !Array.isArray(detail) &&
        typeof detail === 'object' &&
        'id' in detail &&
        detail.id === selectedBroadcastId
      ) {
        const totalRecipientPages = detail.recipientsPagination?.totalPages;
        if (typeof totalRecipientPages === 'number') {
          const maxValidPage = Math.max(1, totalRecipientPages);
          if (recipientPage > maxValidPage) {
            setRecipientPageState((prev) =>
              prev.broadcastId === selectedBroadcastId && prev.page > maxValidPage
                ? { broadcastId: selectedBroadcastId, page: maxValidPage }
                : prev
            );
          }
        }
        return detail;
      }
      return null;
    },
    enabled: Boolean(selectedBroadcastId),
    placeholderData: (previousData) =>
      previousData?.id === selectedBroadcastId ? previousData : undefined,
  });

  const resolvedBroadcast = fetchedBroadcastDetail ?? selectedBroadcast;
  const resolvedRecipients = fetchedBroadcastDetail?.recipients ?? selectedBroadcast?.recipients;
  const recipientsPagination = resolvedBroadcast?.recipientsPagination;
  const showDetailLoading = loadingBroadcastDetail && !hasPreloadedRecipients && !fetchedBroadcastDetail;
  const showDetailError =
    Boolean(broadcastDetailError) && !hasPreloadedRecipients && !fetchedBroadcastDetail;

  const handleConfirmRestore = async () => {
    if (!pendingRestoreVersion || restoringVersion) return;
    setRestoringVersion(true);
    try {
      await apiClient.post(`/api/admin/versions/${pendingRestoreVersion.id}/restore`);
      addToast('Restored successfully.', 'success');
      setPendingRestoreVersion(null);
      fetchVersions(page, limit, { background: true });
    } catch (e: any) {
      addToast(e.message || 'Failed to restore.', 'error');
    } finally {
      setRestoringVersion(false);
    }
  };

  const handleRetryBroadcast = async (broadcastId: string) => {
    try {
      const updated = (await retryBroadcast({ broadcastId })) as BroadcastRetryResult | undefined;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-broadcast-history'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-broadcast-detail'] }),
      ]);
      const summary = updated?.retrySummary;
      if (summary) {
        setRetryOutcomeByBroadcast((prev) => ({ ...prev, [broadcastId]: summary }));
        if (summary.attemptedCount === 0) {
          addToast('No failed or pending recipients to retry.', 'info');
        } else if (summary.failedCount === 0 && summary.sentCount > 0) {
          addToast(`Retry completed: ${summary.sentCount} sent.`, 'success');
        } else if (summary.sentCount > 0 && summary.failedCount > 0) {
          addToast(`Retry finished: ${summary.sentCount} sent, ${summary.failedCount} failed.`, 'info');
        } else {
          addToast(`Retry failed: 0 sent, ${summary.failedCount} failed.`, 'error');
        }
      } else if (
        updated?.status === 'FAILED' ||
        (typeof updated?.failedCount === 'number' &&
          updated.failedCount > 0 &&
          (updated.sentCount ?? 0) === 0)
      ) {
        addToast(`Retry failed: 0 sent, ${updated.failedCount ?? 1} failed.`, 'error');
      } else if (updated?.status === 'PARTIALLY_SENT') {
        addToast(
          `Retry finished: ${updated.sentCount ?? 0} sent, ${updated.failedCount ?? 0} failed.`,
          'info'
        );
      } else {
        addToast('Retry completed for failed recipients.', 'success');
      }
      if (updated && typeof updated === 'object' && 'id' in updated) {
        setSelectedBroadcast((prev) =>
          prev && prev.id === broadcastId
            ? { ...prev, ...updated, recipients: updated.recipients ?? prev.recipients }
            : prev
        );
      }
    } catch (e: any) {
      addToast(e.message || 'Retry failed.', 'error');
    }
  };

  const handleResendRecipient = async (
    broadcastId: string,
    recipient: { id: string; guestName: string }
  ) => {
    try {
      const updated = (await retryBroadcast({
        broadcastId,
        recipientIds: [recipient.id],
      })) as BroadcastRetryResult | undefined;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-broadcast-history'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-broadcast-detail'] }),
      ]);
      const summary = updated?.retrySummary;
      if (summary) {
        setRetryOutcomeByBroadcast((prev) => ({ ...prev, [broadcastId]: summary }));
        if (summary.failedCount === 0 && summary.sentCount > 0) {
          addToast(`Resent broadcast to ${recipient.guestName}.`, 'success');
        } else if (summary.missingContactCount > 0) {
          addToast(
            `Could not resend to ${recipient.guestName}: missing contact info.`,
            'error'
          );
        } else {
          addToast(`Failed to resend broadcast to ${recipient.guestName}.`, 'error');
        }
      } else if (updated?.status === 'FAILED' && (updated.sentCount ?? 0) === 0) {
        addToast(`Failed to resend broadcast to ${recipient.guestName}.`, 'error');
      } else {
        addToast(`Resent broadcast to ${recipient.guestName}.`, 'success');
      }
      if (updated && typeof updated === 'object' && 'id' in updated) {
        setSelectedBroadcast((prev) =>
          prev && prev.id === broadcastId
            ? { ...prev, ...updated, recipients: updated.recipients ?? prev.recipients }
            : prev
        );
      }
    } catch (e: any) {
      addToast(e.message || 'Resend failed.', 'error');
    }
  };

  const handleCancelSchedule = async (broadcastId: string) => {
    if (!(await confirm('Are you sure you want to cancel this scheduled broadcast?'))) return;
    try {
      await cancelScheduledBroadcast(broadcastId);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-broadcast-history'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-broadcast-detail'] }),
      ]);
      addToast('Scheduled broadcast cancelled.', 'success');
    } catch (e: any) {
      addToast(e.message || 'Failed to cancel scheduled broadcast.', 'error');
    }
  };

  const totalPages = paginationMeta?.totalPages ?? 1;
  const totalItems = paginationMeta?.total ?? versions.length;

  return (
    <div className="py-10 max-w-6xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <h1 className="text-4xl font-extrabold text-primary tracking-tight">System & Activity History</h1>

        <SegmentedTabs
          idPrefix="history"
          panelId="history-view-panel"
          aria-label="History views"
          value={activeTab}
          onChange={setActiveTab}
          tabs={[
            { value: 'timeline', label: 'Content Snapshots' },
            { value: 'broadcasts', label: 'Broadcast Delivery Logs' },
          ]}
        />
      </div>

      <SegmentedTabPanel
        id="history-view-panel"
        tabId={`history-tab-${activeTab}`}
      >
        {activeTab === 'timeline' ? (
          <>
            <div className="overflow-x-auto rounded-xl shadow-lg bg-white dark:bg-gray-800 border border-primary dark:border-gray-700">
              <Table aria-label="Change history timeline">
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Section</TableHead>
                    <TableHead>Author</TableHead>
                    <TableHead>Action</TableHead>
                    <TableHead>Restore</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {versions.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={5} className="text-center text-gray-500 dark:text-gray-400 py-4">No history found.</TableCell>
                    </TableRow>
                  )}
                  {versions.map((v) => {
                    const isDelete = v.data?.deleted === true;
                    const formattedTimestamp = formatDate(v.createdAt, {
                      year: 'numeric',
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    });
                    const sectionLabel = formatEntitySectionLabel(v.entityType);
                    const summaryLabel =
                      typeof v.summaryLabel === 'string' && v.summaryLabel.trim().length > 0
                        ? v.summaryLabel.trim()
                        : null;
                    const isRestorable =
                      v.restorable !== false && !isBatchSummaryEntityId(v.entityId);
                    const restoreSrContext = summaryLabel
                      ? `${sectionLabel}: ${summaryLabel} from ${formattedTimestamp}`
                      : `${sectionLabel} from ${formattedTimestamp} (${v.id})`;
                    return (
                      <TableRow key={v.id}>
                        <TableCell>{formattedTimestamp}</TableCell>
                        <TableCell className="font-semibold">
                          <div>{sectionLabel}</div>
                          {summaryLabel && (
                            <div className="text-xs font-normal text-gray-600 dark:text-gray-300 mt-0.5">
                              {summaryLabel}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>{v.author || 'System'}</TableCell>
                        <TableCell>
                          <span className={`px-2 py-1 rounded-full text-xs font-bold ${isDelete ? 'bg-red-100 text-red-800' : 'bg-blue-100 text-blue-800'}`}>
                            {isDelete ? 'Deleted' : 'Created/Updated'}
                          </span>
                        </TableCell>
                        <TableCell>
                          {isRestorable ? (
                            <Button
                              size="sm"
                              variant="primary"
                              srContext={restoreSrContext}
                              onClick={() => setPendingRestoreVersion(v)}
                            >
                              Restore
                            </Button>
                          ) : (
                            <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200">
                              Summary only
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>

            {/* Pagination Controls */}
            {paginationMeta && totalPages > 1 && (
              <div className="mt-6 flex flex-col sm:flex-row items-center justify-between gap-4 bg-white dark:bg-gray-800 p-4 rounded-xl shadow border border-gray-200 dark:border-gray-700">
                <p className="text-sm text-gray-600 dark:text-gray-400">
                  Showing <span className="font-semibold">{((page - 1) * limit) + 1}</span> to{' '}
                  <span className="font-semibold">{Math.min(page * limit, totalItems)}</span> of{' '}
                  <span className="font-semibold">{totalItems}</span> entries
                </p>

                <div className="flex items-center space-x-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={page <= 1 || loading}
                    onClick={() => setPage(p => Math.max(1, p - 1))}
                  >
                    Previous
                  </Button>
                  <span className="text-sm font-medium px-2">
                    Page {page} of {totalPages}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={page >= totalPages || loading}
                    onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </>
        ) : (
        /* Broadcast History Tab */
          <div className="overflow-x-auto rounded-xl shadow-lg bg-white dark:bg-gray-800 border border-primary dark:border-gray-700">
            <Table aria-label="Broadcast message history">
              <TableHeader>
                <TableRow>
                  <TableHead>Date Sent</TableHead>
                  <TableHead>Channel</TableHead>
                  <TableHead>Subject / Snippet</TableHead>
                  <TableHead>Recipients</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loadingHistory && (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center text-muted-text py-4">
                      <LiveStatusRegion as="span" visuallyHidden={false}>
                        Loading broadcast logs...
                      </LiveStatusRegion>
                    </TableCell>
                  </TableRow>
                )}
                {!loadingHistory && broadcastHistory.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center text-gray-500 dark:text-gray-400 py-6">No broadcast messages sent yet.</TableCell>
                  </TableRow>
                )}
                {broadcastHistory.map((item) => {
                  const rowUndelivered = getUndeliveredCounts(item);
                  return (
                    <TableRow key={item.id}>
                      <TableCell>
                        {formatDate(item.createdAt, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                        {item.status === 'SCHEDULED' && item.scheduledFor && (
                          <div className="text-[11px] text-blue-600 dark:text-blue-400 font-medium mt-0.5">
                            Scheduled: {formatDate(item.scheduledFor, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <span className={`px-2 py-0.5 rounded text-xs font-bold uppercase ${item.channel === 'EMAIL' ? 'bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300' : 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300'}`}>
                          {item.channel}
                        </span>
                      </TableCell>
                      <TableCell>
                        <div className="font-semibold text-sm max-w-xs truncate">{item.subject || 'SMS Alert'}</div>
                        <div className="text-xs text-muted-text max-w-xs truncate">{item.body}</div>
                      </TableCell>
                      <TableCell className="text-sm">
                        <span className="font-semibold">{item.sentCount}</span> / {item.totalRecipients} sent
                        {resolveViewedCount(item) > 0 && (
                          <span className="text-blue-600 dark:text-blue-400 font-semibold ml-1">
                            ({resolveViewedCount(item)} viewed)
                          </span>
                        )}
                        {rowUndelivered.pendingCount > 0 && (
                          <span className="text-amber-800 dark:text-amber-300 font-semibold ml-1">
                            ({rowUndelivered.pendingCount} pending)
                          </span>
                        )}
                        {item.failedCount > 0 && <span className="text-red-700 dark:text-red-300 font-bold ml-1">({item.failedCount} failed)</span>}
                      </TableCell>
                      <TableCell>
                        <span className={`px-2.5 py-1 rounded-full text-xs font-bold ${
                          item.status === 'SENT'
                            ? 'bg-green-100 text-green-800'
                            : item.status === 'SCHEDULED'
                              ? 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300'
                              : item.status === 'PARTIALLY_SENT' || item.status === 'SENDING' || item.status === 'PENDING'
                                ? 'bg-amber-100 text-amber-800'
                                : item.status === 'CANCELLED'
                                  ? 'bg-gray-100 text-gray-800 dark:bg-gray-700 dark:text-gray-300'
                                  : 'bg-red-100 text-red-800'
                        }`}>
                          {item.status}
                        </span>
                      </TableCell>
                      <TableCell>
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              setRecipientPageState({ broadcastId: item.id, page: 1 });
                              setSelectedBroadcast(item);
                            }}
                          >
                            Details
                          </Button>
                          {item.status === 'SCHEDULED' && (
                            <Button
                              size="sm"
                              variant="danger"
                              disabled={cancelling}
                              onClick={() => handleCancelSchedule(item.id)}
                            >
                              Cancel Schedule
                            </Button>
                          )}
                          {rowUndelivered.undeliveredCount > 0 && (
                            <Button
                              size="sm"
                              variant="danger"
                              disabled={retrying}
                              onClick={() => handleRetryBroadcast(item.id)}
                            >
                              {rowUndelivered.pendingCount > 0 ? 'Retry Undelivered' : 'Retry Failed'}
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </SegmentedTabPanel>

      {/* Snapshot Restore Confirmation Dialog */}
      {pendingRestoreVersion && (
        <Dialog
          isOpen={Boolean(pendingRestoreVersion)}
          onClose={() => {
            if (!restoringVersion) {
              setPendingRestoreVersion(null);
            }
          }}
          title="Confirm Version Restore"
          role="alertdialog"
          className="max-w-lg"
        >
          <div className="space-y-4">
            <p className="text-sm text-gray-700 dark:text-gray-200">
              Restoring this snapshot will replace the current live record with the saved state below.
            </p>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm bg-gray-50 dark:bg-zinc-800 p-3 rounded-lg border border-gray-200 dark:border-zinc-700">
              <div>
                <dt className="text-xs font-semibold uppercase text-gray-500 dark:text-gray-400">Section</dt>
                <dd className="font-semibold text-gray-900 dark:text-gray-100">
                  {formatEntitySectionLabel(pendingRestoreVersion.entityType)}
                </dd>
              </div>
              {pendingRestoreVersion.summaryLabel && (
                <div>
                  <dt className="text-xs font-semibold uppercase text-gray-500 dark:text-gray-400">Target Item</dt>
                  <dd className="font-medium text-gray-900 dark:text-gray-100">
                    {pendingRestoreVersion.summaryLabel}
                  </dd>
                </div>
              )}
              <div>
                <dt className="text-xs font-semibold uppercase text-gray-500 dark:text-gray-400">Snapshot Date</dt>
                <dd className="text-gray-900 dark:text-gray-100">
                  {formatDate(pendingRestoreVersion.createdAt, {
                    year: 'numeric',
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase text-gray-500 dark:text-gray-400">Author</dt>
                <dd className="text-gray-900 dark:text-gray-100">
                  {pendingRestoreVersion.author || 'System'}
                </dd>
              </div>
            </dl>
            <div className="flex justify-end gap-2 pt-2 border-t border-gray-200 dark:border-zinc-700">
              <Button
                variant="secondary"
                disabled={restoringVersion}
                onClick={() => setPendingRestoreVersion(null)}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                busy={restoringVersion}
                onClick={() => void handleConfirmRestore()}
              >
                {restoringVersion ? 'Restoring...' : 'Confirm Restore'}
              </Button>
            </div>
          </div>
        </Dialog>
      )}

      {/* Broadcast Details Modal */}
      {selectedBroadcast && resolvedBroadcast && (() => {
        const modalUndelivered = getUndeliveredCounts(resolvedBroadcast, resolvedRecipients);
        const activeRetrySummary = retryOutcomeByBroadcast[resolvedBroadcast.id];
        const retryBanner = activeRetrySummary
          ? formatRetryOutcomeBanner(activeRetrySummary, resolvedBroadcast.channel)
          : null;
        const closeDetailsModal = () => {
          const closingId = resolvedBroadcast.id;
          setSelectedBroadcast(null);
          setRecipientPageState({ broadcastId: null, page: 1 });
          setRetryOutcomeByBroadcast((prev) => {
            if (!(closingId in prev)) return prev;
            const next = { ...prev };
            delete next[closingId];
            return next;
          });
        };

        return (
          <Dialog
            isOpen={Boolean(selectedBroadcast)}
            onClose={closeDetailsModal}
            title={`Broadcast Log Details (${resolvedBroadcast.channel})`}
            className="max-w-3xl"
          >
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4 text-sm bg-gray-50 dark:bg-zinc-800 p-3 rounded">
                <div><strong>Created At:</strong> {formatDate(resolvedBroadcast.createdAt)}</div>
                <div><strong>Status:</strong> {resolvedBroadcast.status}</div>
                {resolvedBroadcast.scheduledFor && (
                  <div><strong>Scheduled For:</strong> {formatDate(resolvedBroadcast.scheduledFor)}</div>
                )}
                <div><strong>Sent Count:</strong> {resolvedBroadcast.sentCount} / {resolvedBroadcast.totalRecipients}</div>
                <div><strong>Viewed Count:</strong> {resolveViewedCount(resolvedBroadcast, resolvedRecipients)}</div>
                <div><strong>Failed Count:</strong> {resolvedBroadcast.failedCount}</div>
              </div>

              {resolvedBroadcast.subject && (
                <div>
                  <span className="text-xs font-semibold text-muted-text uppercase block">Subject:</span>
                  <p className="font-semibold text-sm">{resolvedBroadcast.subject}</p>
                </div>
              )}

              <div>
                <span className="text-xs font-semibold text-muted-text uppercase block mb-1">Body:</span>
                <div className="p-3 bg-gray-100 dark:bg-zinc-800 text-xs font-mono rounded whitespace-pre-wrap">
                  {resolvedBroadcast.body}
                </div>
              </div>

              {retryBanner && (
                <div
                  role={retryBanner.tone === 'error' ? 'alert' : 'status'}
                  aria-live={retryBanner.tone === 'error' ? 'assertive' : 'polite'}
                  data-testid="retry-outcome-banner"
                  className={`rounded-lg border px-3.5 py-2.5 text-xs font-medium flex items-start gap-2 ${
                    retryBanner.tone === 'success'
                      ? 'bg-green-50 border-green-200 text-green-900 dark:bg-green-950/40 dark:border-green-800 dark:text-green-200'
                      : retryBanner.tone === 'warning'
                        ? 'bg-amber-50 border-amber-200 text-amber-900 dark:bg-amber-950/40 dark:border-amber-800 dark:text-amber-200'
                        : 'bg-red-50 border-red-200 text-red-900 dark:bg-red-950/40 dark:border-red-800 dark:text-red-200'
                  }`}
                >
                  <svg
                    aria-hidden="true"
                    className="w-4 h-4 mt-0.5 shrink-0"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <circle cx="12" cy="12" r="10" strokeWidth={2} />
                    <line strokeLinecap="round" strokeWidth={2} x1="12" x2="12" y1="8" y2="12" />
                    <line strokeLinecap="round" strokeWidth={2} x1="12" x2="12.01" y1="16" y2="16" />
                  </svg>
                  <span>{retryBanner.message}</span>
                </div>
              )}

              <div>
                <h3 className="text-sm font-semibold mb-2">Recipient Delivery Statuses:</h3>
                <div className="max-h-60 overflow-y-auto border rounded divide-y dark:divide-zinc-700">
                  {showDetailLoading && (
                    <div
                      role="status"
                      aria-live="polite"
                      className="p-4 text-xs text-center text-gray-600 dark:text-gray-300"
                    >
                      Loading recipient delivery statuses...
                    </div>
                  )}
                  {showDetailError && (
                    <div
                      role="alert"
                      className="p-4 text-xs text-center text-red-700 dark:text-red-300"
                    >
                      {broadcastDetailError?.message || 'Failed to load recipient delivery statuses.'}
                    </div>
                  )}
                  {!showDetailLoading && !showDetailError && (!resolvedRecipients || resolvedRecipients.length === 0) && (
                    <div className="p-4 text-xs text-center text-gray-600 dark:text-gray-300">
                      No recipient delivery logs recorded.
                    </div>
                  )}
                  {!showDetailLoading && resolvedRecipients?.map((r) => (
                    <div key={r.id} className="p-2 text-xs flex justify-between items-center gap-2">
                      <div className="min-w-0">
                        <span className="font-semibold">{r.guestName}</span> ({r.destination})
                        {r.error && <span className="block text-red-700 dark:text-red-300 text-[11px] mt-0.5">{r.error}</span>}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                          r.status === 'VIEWED'
                            ? 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200'
                            : r.status === 'SENT'
                              ? 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200'
                              : r.status === 'PENDING'
                                ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200'
                                : 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200'
                        }`}>
                          {r.status}
                        </span>
                        {r.status === 'FAILED' && r.guestName && (
                          <Link
                            href={`/admin/dashboard/invitation-codes?search=${encodeURIComponent(r.guestName)}`}
                            className="text-xs font-semibold text-blue-700 hover:underline dark:text-blue-300"
                            aria-label={`Edit Guest ${r.guestName}`}
                          >
                            Edit Guest
                          </Link>
                        )}
                        {resolvedBroadcast.status !== 'SCHEDULED' &&
                        resolvedBroadcast.status !== 'CANCELLED' && (
                          <Button
                            size="sm"
                            variant="secondary"
                            className="text-[11px] py-0.5 px-2 h-auto"
                            disabled={retrying}
                            aria-label={`Resend to ${r.guestName}`}
                            onClick={() => void handleResendRecipient(resolvedBroadcast.id, r)}
                          >
                            Resend
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                {recipientsPagination && recipientsPagination.totalPages > 1 && (
                  <div
                    className="mt-2 flex items-center justify-between gap-2 text-xs text-gray-600 dark:text-gray-300"
                    data-testid="recipient-pagination-controls"
                  >
                    <span>
                      Page {recipientsPagination.page} of {recipientsPagination.totalPages} ({recipientsPagination.total} recipients)
                    </span>
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={recipientPage <= 1 || loadingBroadcastDetail}
                        onClick={() => setRecipientPage((prev) => Math.max(1, prev - 1))}
                      >
                        Previous
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={recipientPage >= recipientsPagination.totalPages || loadingBroadcastDetail}
                        onClick={() =>
                          setRecipientPage((prev) => Math.min(recipientsPagination.totalPages, prev + 1))
                        }
                      >
                        Next
                      </Button>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t">
                {resolvedBroadcast.status === 'SCHEDULED' && (
                  <Button variant="danger" disabled={cancelling} onClick={() => handleCancelSchedule(resolvedBroadcast.id)}>
                    {cancelling ? 'Cancelling...' : 'Cancel Schedule'}
                  </Button>
                )}
                <Button variant="secondary" onClick={closeDetailsModal}>
                  Close
                </Button>
                {modalUndelivered.undeliveredCount > 0 && (
                  <Button variant="danger" disabled={retrying} onClick={() => handleRetryBroadcast(resolvedBroadcast.id)}>
                    {retrying ? 'Retrying...' : `Retry Undelivered (${modalUndelivered.undeliveredCount})`}
                  </Button>
                )}
              </div>
            </div>
          </Dialog>
        );
      })()}
    </div>
  );
}

interface VersionsSnapshot {
  versions: HistoryTimelineContentProps['versions'];
  paginationMeta: PaginationMeta | null;
}

async function requestVersionsSnapshot(
  currentPage: number,
  currentLimit: number
): Promise<VersionsSnapshot> {
  const data = await apiClient.get<unknown>(
    `/api/admin/versions?page=${currentPage}&limit=${currentLimit}`
  );
  if (Array.isArray(data)) {
    return {
      versions: data,
      paginationMeta: null,
    };
  }
  if (
    typeof data === 'object' &&
    data !== null &&
    'items' in data &&
    Array.isArray((data as { items: unknown }).items)
  ) {
    const envelope = data as {
      items: HistoryTimelineContentProps['versions'];
      pagination?: PaginationMeta | null;
    };
    return {
      versions: envelope.items,
      paginationMeta: envelope.pagination || null,
    };
  }
  return {
    versions: [],
    paginationMeta: null,
  };
}

function formatVersionsError(err: unknown): string {
  const message =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : 'Failed to load version history.';
  return message || 'Failed to load version history.';
}

function HistoryTimelinePageContainer() {
  const [versions, setVersions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [limit] = useState(50);
  const [paginationMeta, setPaginationMeta] = useState<PaginationMeta | null>(null);

  const fetchVersions = useCallback(async (
    currentPage = page,
    currentLimit = limit,
    options?: { background?: boolean }
  ) => {
    if (!options?.background) {
      setLoading(true);
      setError(null);
    }
    try {
      const snapshot = await requestVersionsSnapshot(currentPage, currentLimit);
      setVersions(snapshot.versions);
      setPaginationMeta(snapshot.paginationMeta);
      setError(null);
    } catch (err: unknown) {
      setError(formatVersionsError(err));
    } finally {
      if (!options?.background) {
        setLoading(false);
      }
    }
  }, [page, limit]);

  const handleSetPage: React.Dispatch<React.SetStateAction<number>> = useCallback((nextPage) => {
    setLoading(true);
    setError(null);
    setPage(nextPage);
  }, []);

  useEffect(() => {
    let cancelled = false;

    void requestVersionsSnapshot(page, limit)
      .then((snapshot) => {
        if (cancelled) return;
        setVersions(snapshot.versions);
        setPaginationMeta(snapshot.paginationMeta);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(formatVersionsError(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [page, limit]);

  return (
    <AdminViewState
      isLoading={loading}
      error={error}
      onRetry={() => fetchVersions(page, limit)}
      loadingMessage="Loading history..."
    >
      <Suspense fallback={null}>
        <HistoryTimelineContent
          versions={versions}
          loading={loading}
          page={page}
          limit={limit}
          paginationMeta={paginationMeta}
          setPage={handleSetPage}
          fetchVersions={fetchVersions}
        />
      </Suspense>
    </AdminViewState>
  );
}

export default function HistoryTimelinePage() {
  const existingQueryClient = useContext(QueryClientContext);
  const [fallbackQueryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: false, gcTime: Infinity },
          mutations: { retry: false, gcTime: Infinity },
        },
      })
  );

  useEffect(() => {
    if (existingQueryClient) return;
    return () => {
      fallbackQueryClient.clear();
    };
  }, [existingQueryClient, fallbackQueryClient]);

  if (existingQueryClient) {
    return <HistoryTimelinePageContainer />;
  }

  return (
    <QueryClientProvider client={fallbackQueryClient}>
      <HistoryTimelinePageContainer />
    </QueryClientProvider>
  );
}
