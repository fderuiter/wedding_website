'use client';

import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useToast } from '@/components/ui/ToastProvider';
import { useAdminRegistry } from '@/hooks/admin/useAdminRegistry';
import {
  AdminLinkedStoreRegistries,
  useRegistryCapabilities,
  type ContributorStatus,
  type RegistryItem,
} from '@/features/registry';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Input, Label, Textarea, FormGroup } from '@/components/ui/forms';
import { Icon } from '@/components/ui/Icon';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { Table, TableHeader, TableBody, TableRow, TableHead } from '@/components/ui/Table';
import { useFocusSuccessor } from '@/hooks/useFocusSuccessor';
import { formatCurrency } from '@/utils/intl';
import { isStaticDemoRuntimeActive } from '@/lib/staticDemo/runtime';
import {
  isActiveContributorStatus,
  normalizeContributorStatus,
} from '@/lib/registry/capacityMath';
import { buildRegistryEditItemHref } from '@/lib/sampleData/registryEditHref';
import type {
  AdminContributorEntry,
  PreparedRegistryItem,
  RegistryDropResult,
  RegistryLayoutVariant,
} from './components/RegistryDragDropList';

function RegistryDragDropSkeleton() {
  return (
    <div data-testid="registry-dnd-loading-skeleton" aria-hidden="true">
      <div className="hidden md:block">
        <div className="overflow-x-auto rounded-xl shadow-lg bg-white dark:bg-gray-800 border border-primary dark:border-gray-700 p-4 space-y-3 animate-pulse">
          <div className="grid grid-cols-7 gap-4 pb-2 border-b border-gray-200 dark:border-gray-700">
            {[1, 2, 3, 4, 5, 6, 7].map((col) => (
              <div key={col} className="h-4 bg-gray-200 dark:bg-gray-700 rounded" />
            ))}
          </div>
          {[1, 2, 3, 4].map((row) => (
            <div key={row} className="grid grid-cols-7 gap-4 py-2 items-center">
              <div className="h-8 bg-gray-200 dark:bg-gray-700 rounded w-20" />
              <div className="h-5 bg-gray-200 dark:bg-gray-700 rounded w-3/4" />
              <div className="h-8 bg-gray-200 dark:bg-gray-700 rounded w-24" />
              <div className="h-5 bg-gray-200 dark:bg-gray-700 rounded w-16" />
              <div className="h-6 bg-gray-200 dark:bg-gray-700 rounded w-full" />
              <div className="h-5 bg-gray-200 dark:bg-gray-700 rounded w-20" />
              <div className="h-8 bg-gray-200 dark:bg-gray-700 rounded w-24" />
            </div>
          ))}
        </div>
      </div>
      <div className="md:hidden space-y-6 animate-pulse">
        {[1, 2, 3].map((card) => (
          <div
            key={card}
            className="rounded-xl shadow-lg bg-white dark:bg-gray-800 p-4 flex flex-col gap-3 border border-primary dark:border-gray-700"
          >
            <div className="flex justify-between items-center gap-2">
              <div className="h-6 bg-gray-200 dark:bg-gray-700 rounded w-1/2" />
              <div className="h-5 bg-gray-200 dark:bg-gray-700 rounded w-16" />
            </div>
            <div className="h-2 bg-gray-200 dark:bg-gray-700 rounded-full w-full" />
            <div className="flex gap-2 pt-1">
              <div className="h-9 bg-gray-200 dark:bg-gray-700 rounded flex-1" />
              <div className="h-9 bg-gray-200 dark:bg-gray-700 rounded flex-1" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

const RegistryDragDropList = dynamic(
  () => import('./components/RegistryDragDropList'),
  {
    ssr: false,
    loading: () => <RegistryDragDropSkeleton />,
  }
);

type RegistryStatusFilter = 'all' | 'pending-holds' | 'claimed' | 'available' | 'most-wanted';

const REGISTRY_STATUS_FILTER_OPTIONS: ReadonlyArray<{
  id: RegistryStatusFilter;
  label: string;
}> = [
  { id: 'all', label: 'All' },
  { id: 'pending-holds', label: 'Pending Holds' },
  { id: 'claimed', label: 'Claimed / Funded' },
  { id: 'available', label: 'Available' },
  { id: 'most-wanted', label: 'Most Wanted' },
];

function parseInitialRegistryStatusFilter(): RegistryStatusFilter {
  if (typeof window === 'undefined') return 'all';
  try {
    const param = new URLSearchParams(window.location.search).get('filter');
    if (
      param === 'pending-holds' ||
      param === 'claimed' ||
      param === 'available' ||
      param === 'most-wanted'
    ) {
      return param;
    }
  } catch {
    // Ignore URL parsing errors
  }
  return 'all';
}

function itemHasPendingHold(item: RegistryItem): boolean {
  return (item.contributors || []).some(
    (c) => normalizeContributorStatus(c.status) === 'RESERVED'
  );
}

function itemMatchesStatusFilter(item: RegistryItem, filter: RegistryStatusFilter): boolean {
  switch (filter) {
    case 'pending-holds':
      return itemHasPendingHold(item);
    case 'claimed':
      return Boolean(item.purchased);
    case 'available':
      return !item.purchased;
    case 'most-wanted':
      return Boolean(item.isMostWanted);
    case 'all':
    default:
      return true;
  }
}

function itemMatchesSearchQuery(item: RegistryItem, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  if ((item.name || '').toLowerCase().includes(normalizedQuery)) return true;
  if ((item.category || '').toLowerCase().includes(normalizedQuery)) return true;
  return (item.contributors || []).some((c) =>
    (c.name || '').toLowerCase().includes(normalizedQuery)
  );
}

const DESKTOP_REGISTRY_MEDIA_QUERY = '(min-width: 768px)';
const subscribeNoop = () => () => {};
const getHydratedClientSnapshot = () => true;
const getHydratedServerSnapshot = () => false;

function getViewportLayoutVariant(): RegistryLayoutVariant {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'desktop';
  }
  const mediaQuery = window.matchMedia(DESKTOP_REGISTRY_MEDIA_QUERY);
  if (!mediaQuery || typeof mediaQuery.matches !== 'boolean') {
    return 'desktop';
  }
  return mediaQuery.matches ? 'desktop' : 'mobile';
}

function useRegistryLayoutVariant(): RegistryLayoutVariant {
  const isHydrated = useSyncExternalStore(
    subscribeNoop,
    getHydratedClientSnapshot,
    getHydratedServerSnapshot
  );
  const [viewportVariant, setViewportVariant] = useState<RegistryLayoutVariant | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }

    const mediaQuery = window.matchMedia(DESKTOP_REGISTRY_MEDIA_QUERY);
    if (!mediaQuery) {
      return;
    }

    const handleChange = (event: MediaQueryListEvent) => {
      const matches =
        typeof event?.matches === 'boolean' ? event.matches : Boolean(mediaQuery.matches);
      setViewportVariant(matches ? 'desktop' : 'mobile');
    };

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange);
      return () => {
        mediaQuery.removeEventListener?.('change', handleChange);
      };
    }

    if (typeof mediaQuery.addListener === 'function') {
      mediaQuery.addListener(handleChange);
      return () => {
        mediaQuery.removeListener?.(handleChange);
      };
    }
  }, []);

  if (!isHydrated) {
    return 'desktop';
  }

  return viewportVariant ?? getViewportLayoutVariant();
}

function isFundMissingPaymentHandle(item: RegistryItem): boolean {
  return (
    !item.isSample &&
    !item.purchased &&
    (item.itemType === 'CASH_FUND' ||
      item.itemType === 'EXPERIENCE_FUND' ||
      Boolean(item.isGroupGift)) &&
    !(item.paymentHandle && item.paymentHandle.trim())
  );
}

function hasActiveClaimsOrFunding(item: RegistryItem): boolean {
  if (item.purchased || (Number(item.amountContributed) || 0) > 0) {
    return true;
  }
  return (item.contributors || []).some((c) => isActiveContributorStatus(c.status));
}

interface EditContributionFormProps {
  contributor: AdminContributorEntry;
  isSavingRef: React.RefObject<boolean>;
  onClose: () => void;
  onUpdateContributor: (
    _contributorId: string,
    _data: {
      name?: string;
      email?: string | null;
      amount?: number;
      status?: ContributorStatus;
      message?: string | null;
      confirmVerifiedPayment?: boolean;
    }
  ) => Promise<unknown>;
  onPendingContributorChange: (_contributorId: string | null) => void;
  onAnnounce: (_message: string) => void;
}

function EditContributionForm({
  contributor,
  isSavingRef,
  onClose,
  onUpdateContributor,
  onPendingContributorChange,
  onAnnounce,
}: EditContributionFormProps) {
  const { addToast, confirm } = useToast();
  const [editContributorName, setEditContributorName] = useState<string>(
    () => contributor.name || ''
  );
  const [editContributorEmail, setEditContributorEmail] = useState<string>(
    () => contributor.email || ''
  );
  const [editContributorAmount, setEditContributorAmount] = useState<string>(
    () => String(contributor.amount ?? '')
  );
  const [editContributorStatus, setEditContributorStatus] = useState<ContributorStatus>(() =>
    normalizeContributorStatus(contributor.status)
  );
  const [editContributorMessage, setEditContributorMessage] = useState<string>(
    () => contributor.message || ''
  );
  const [isSavingContributorEdit, setIsSavingContributorEdit] = useState<boolean>(false);

  useEffect(() => {
    return () => {
      isSavingRef.current = false;
    };
  }, [isSavingRef]);

  const handleSaveContributorEdit = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!contributor.id) return;

    const trimmedName = editContributorName.trim();
    const parsedAmount = Number(editContributorAmount);
    if (!trimmedName) {
      addToast('Contributor name is required.', 'error');
      return;
    }
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      addToast('Contribution amount must be a positive number.', 'error');
      return;
    }

    const verifiedRef = contributor.stripeChargeId || contributor.stripePaymentIntentId;
    const hasVerifiedPayment = Boolean(verifiedRef);

    if (hasVerifiedPayment) {
      const confirmed = await confirm(
        `Warning: ${contributor.name} has a verified Stripe payment (${verifiedRef}). Editing this claim will NOT automatically refund or adjust the Stripe payment. Proceed with saving changes?`
      );
      if (!confirmed) return;
    }

    isSavingRef.current = true;
    setIsSavingContributorEdit(true);
    onPendingContributorChange(contributor.id);
    try {
      await onUpdateContributor(contributor.id, {
        name: trimmedName,
        email: editContributorEmail.trim() || null,
        amount: parsedAmount,
        status: editContributorStatus,
        message: editContributorMessage.trim() || null,
        confirmVerifiedPayment: hasVerifiedPayment,
      });
      const feedback = `Updated contribution from ${trimmedName}.`;
      onAnnounce(feedback);
      addToast(feedback, 'success');
      onClose();
    } catch (err: unknown) {
      addToast(
        err instanceof Error && err.message
          ? err.message
          : 'Failed to update contributor record.',
        'error'
      );
    } finally {
      isSavingRef.current = false;
      setIsSavingContributorEdit(false);
      onPendingContributorChange(null);
    }
  };

  const verifiedRef = contributor.stripeChargeId || contributor.stripePaymentIntentId;

  return (
    <div className="space-y-4">
      {verifiedRef && (
        <div
          role="alert"
          className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-100 text-xs"
        >
          Verified Stripe payment ({verifiedRef}) is linked to this record. Saving changes updates the registry ledger only and will require confirmation.
        </div>
      )}
      <form onSubmit={handleSaveContributorEdit} className="space-y-3">
        <FormGroup>
          <Label htmlFor="edit-contributor-name">Contributor Name</Label>
          <Input
            id="edit-contributor-name"
            type="text"
            value={editContributorName}
            onChange={(e) => setEditContributorName(e.target.value)}
            required
          />
        </FormGroup>
        <FormGroup>
          <Label htmlFor="edit-contributor-amount">Contribution Amount ($)</Label>
          <Input
            id="edit-contributor-amount"
            type="number"
            step="0.01"
            min="0.01"
            value={editContributorAmount}
            onChange={(e) => setEditContributorAmount(e.target.value)}
            required
          />
        </FormGroup>
        <FormGroup>
          <Label htmlFor="edit-contributor-email">Contributor Email (Optional)</Label>
          <Input
            id="edit-contributor-email"
            type="email"
            value={editContributorEmail}
            onChange={(e) => setEditContributorEmail(e.target.value)}
          />
        </FormGroup>
        <FormGroup>
          <Label htmlFor="edit-contributor-status">Claim Status</Label>
          <select
            id="edit-contributor-status"
            value={editContributorStatus}
            onChange={(e) => setEditContributorStatus(e.target.value as ContributorStatus)}
            className="w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-3 py-2 text-sm text-gray-900 dark:text-white"
          >
            <option value="RESERVED">RESERVED</option>
            <option value="CONFIRMED">CONFIRMED</option>
            <option value="CANCELLED">CANCELLED</option>
            <option value="REFUNDED">REFUNDED</option>
          </select>
        </FormGroup>
        <FormGroup>
          <Label htmlFor="edit-contributor-message">Personal Message (Optional)</Label>
          <Textarea
            id="edit-contributor-message"
            rows={2}
            value={editContributorMessage}
            onChange={(e) => setEditContributorMessage(e.target.value)}
          />
        </FormGroup>
        <div className="flex justify-end gap-2 pt-2">
          <Button
            type="button"
            variant="ghost"
            disabled={isSavingContributorEdit}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={isSavingContributorEdit}
          >
            {isSavingContributorEdit ? 'Saving...' : 'Save Changes'}
          </Button>
        </div>
      </form>
    </div>
  );
}

const EditContributionDialog = memo(function EditContributionDialog({
  contributor,
  onClose,
  onUpdateContributor,
  onPendingContributorChange,
  onAnnounce,
}: {
  contributor: AdminContributorEntry | null;
  onClose: () => void;
  onUpdateContributor: EditContributionFormProps['onUpdateContributor'];
  onPendingContributorChange: (_contributorId: string | null) => void;
  onAnnounce: (_message: string) => void;
}) {
  const isSavingRef = useRef<boolean>(false);

  const handleDialogClose = useCallback(() => {
    if (!isSavingRef.current) {
      onClose();
    }
  }, [onClose]);

  return (
    <Dialog
      isOpen={Boolean(contributor)}
      onClose={handleDialogClose}
      title="Edit Contribution"
      className="max-w-md w-full"
    >
      {contributor && (
        <EditContributionForm
          key={contributor.id || `${contributor.name}-${contributor.date}`}
          contributor={contributor}
          isSavingRef={isSavingRef}
          onClose={onClose}
          onUpdateContributor={onUpdateContributor}
          onPendingContributorChange={onPendingContributorChange}
          onAnnounce={onAnnounce}
        />
      )}
    </Dialog>
  );
});

/**
 * @page AdminRegistryPage
 * @description Dedicated admin view for managing wedding gift registry items, priority ordering,
 * checkout capability warnings, and contribution records under `/admin/dashboard/registry`.
 */
export default function AdminRegistryPage() {
  const router = useRouter();
  const routerRef = useRef(router);
  useEffect(() => {
    routerRef.current = router;
  }, [router]);

  const layoutVariant = useRegistryLayoutVariant();

  const {
    data: items,
    externalStores = [],
    isLoading,
    error,
    remove,
    createStoreRegistry,
    updateStoreRegistry,
    deleteStoreRegistry,
    reorderStoreRegistries,
    reorderItems,
    toggleMostWanted,
    performContributorAction,
    unclaimItem,
    updateContributor,
    deleteContributor,
  } = useAdminRegistry();
  const { addToast, confirm } = useToast();
  const [announcement, setAnnouncement] = useState<string>('');
  const [pendingContributorId, setPendingContributorId] = useState<string | null>(null);
  const [pendingUnclaimItemId, setPendingUnclaimItemId] = useState<string | null>(null);
  const [editingContributor, setEditingContributor] = useState<AdminContributorEntry | null>(null);

  const openEditContributor = useCallback((contributor: AdminContributorEntry) => {
    setEditingContributor(contributor);
  }, []);

  const closeEditContributor = useCallback(() => {
    setEditingContributor(null);
  }, []);

  const handleDeleteContributor = useCallback(
    async (contributor: AdminContributorEntry) => {
      if (!contributor.id) return;
      const verifiedRef = contributor.stripeChargeId || contributor.stripePaymentIntentId;
      const hasVerifiedPayment = Boolean(verifiedRef);

      const promptMessage = hasVerifiedPayment
        ? `Warning: ${contributor.name} has a verified Stripe payment (${verifiedRef}). Deleting this contribution will permanently remove the claim record without issuing a Stripe refund. Are you sure you want to delete it?`
        : `Delete the contribution from ${contributor.name}? This will permanently remove the claim record and recalculate the item balance.`;

      const confirmed = await confirm(promptMessage);
      if (!confirmed) return;

      setPendingContributorId(contributor.id);
      try {
        await deleteContributor(contributor.id, hasVerifiedPayment);
        const feedback = `Deleted contribution from ${contributor.name}.`;
        setAnnouncement(feedback);
        addToast(feedback, 'success');
      } catch (err: unknown) {
        addToast(
          err instanceof Error && err.message
            ? err.message
            : 'Failed to delete contributor record.',
          'error'
        );
      } finally {
        setPendingContributorId(null);
      }
    },
    [confirm, deleteContributor, addToast]
  );

  const handleResetClaims = useCallback(
    async (item: RegistryItem) => {
      const itemLabel = item.name || item.id;
      const activeContributors = (item.contributors || []).filter((c) =>
        isActiveContributorStatus(c.status)
      );
      const hasVerifiedPayment = activeContributors.some((c) =>
        Boolean(c.stripePaymentIntentId || c.stripeChargeId)
      );
      const activeNames = activeContributors
        .map((c) => c.name?.trim())
        .filter((name): name is string => Boolean(name));
      const contributorDetails =
        activeContributors.length > 0
          ? `${activeContributors.length} active ${activeContributors.length === 1 ? 'claim' : 'claims'}${
            activeNames.length > 0 ? ` (${activeNames.join(', ')})` : ''
          } totaling ${formatCurrency(item.amountContributed)}`
          : `the claimed balance (${formatCurrency(item.amountContributed)})`;

      const promptMessage = hasVerifiedPayment
        ? `Warning: "${itemLabel}" has ${contributorDetails} including a verified Stripe payment on file. Resetting claims will cancel active contributor records and reopen the gift WITHOUT automatically refunding the Stripe payment. Are you sure you want to reset claims on this gift?`
        : `Reset claims on "${itemLabel}"? This will cancel ${contributorDetails}, reset the funded balance to $0.00, and reopen the gift for guests.`;

      const confirmed = await confirm(promptMessage);
      if (!confirmed) return;

      setPendingUnclaimItemId(item.id);
      try {
        await unclaimItem(item.id, hasVerifiedPayment);
        const feedback = `Reset claims on ${itemLabel}.`;
        setAnnouncement(feedback);
        addToast(feedback, 'success');
      } catch (err: unknown) {
        addToast(
          err instanceof Error && err.message
            ? err.message
            : 'Failed to reset claims on registry item.',
          'error'
        );
      } finally {
        setPendingUnclaimItemId(null);
      }
    },
    [confirm, unclaimItem, addToast]
  );

  const handleContributorAction = useCallback(
    async (
      contributorId: string,
      contributorName: string,
      action: 'confirm' | 'remind' | 'void'
    ) => {
      if (action === 'void') {
        const confirmed = await confirm(
          `Void the contribution from ${contributorName}? This keeps the contributor record for history while reopening the gift balance.`
        );
        if (!confirmed) return;
      }

      setPendingContributorId(contributorId);
      try {
        await performContributorAction(contributorId, action);
        const feedback =
          action === 'confirm'
            ? `Confirmed contribution from ${contributorName}.`
            : action === 'remind'
              ? `Sent polite reminder email to ${contributorName}.`
              : `Voided contribution from ${contributorName}.`;
        setAnnouncement(feedback);
        addToast(feedback, 'success');
      } catch (err: unknown) {
        addToast(
          err instanceof Error && err.message
            ? err.message
            : 'Failed to update contributor record.',
          'error'
        );
      } finally {
        setPendingContributorId(null);
      }
    },
    [confirm, performContributorAction, addToast]
  );

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<RegistryStatusFilter>(
    parseInitialRegistryStatusFilter
  );

  const safeItems = useMemo<RegistryItem[]>(
    () => (Array.isArray(items) ? items : []),
    [items]
  );
  const mostWantedItems = useMemo(
    () => safeItems.filter((item) => Boolean(item.isMostWanted)),
    [safeItems]
  );
  const standardItems = useMemo(
    () => safeItems.filter((item) => !item.isMostWanted),
    [safeItems]
  );
  const orderedItems = useMemo(
    () => [...mostWantedItems, ...standardItems],
    [mostWantedItems, standardItems]
  );

  const registrySummary = useMemo(() => {
    const summaryItems = isStaticDemoRuntimeActive()
      ? safeItems
      : safeItems.filter((item) => !item.isSample);
    let totalFunded = 0;
    let pendingHoldsCount = 0;
    let claimedCount = 0;
    let mostWantedCount = 0;

    for (const item of summaryItems) {
      totalFunded += Math.max(0, Number(item.amountContributed) || 0);
      if (item.purchased) claimedCount += 1;
      if (item.isMostWanted) mostWantedCount += 1;
      for (const contributor of item.contributors || []) {
        if (normalizeContributorStatus(contributor.status) === 'RESERVED') {
          pendingHoldsCount += 1;
        }
      }
    }

    return {
      totalFunded: Math.round(totalFunded * 100) / 100,
      pendingHoldsCount,
      claimedCount,
      totalCount: summaryItems.length,
      mostWantedCount,
    };
  }, [safeItems]);

  const updateStatusFilter = useCallback((nextFilter: RegistryStatusFilter) => {
    setStatusFilter(nextFilter);
    if (typeof window === 'undefined') return;
    try {
      const url = new URL(window.location.href);
      if (nextFilter === 'all') {
        url.searchParams.delete('filter');
      } else {
        url.searchParams.set('filter', nextFilter);
      }
      const nextUrl = `${url.pathname}${url.search}${url.hash}`;
      window.history.replaceState(window.history.state, '', nextUrl);
    } catch {
      // Ignore history/URL errors in restricted environments
    }
  }, []);

  const normalizedSearchQuery = searchQuery.trim().toLowerCase();
  const isFilteringActive = normalizedSearchQuery.length > 0 || statusFilter !== 'all';
  const isFilteringActiveRef = useRef(isFilteringActive);
  useEffect(() => {
    isFilteringActiveRef.current = isFilteringActive;
  }, [isFilteringActive]);

  const handleResetFilters = useCallback(() => {
    setSearchQuery('');
    updateStatusFilter('all');
    setAnnouncement('Cleared registry search and status filters.');
  }, [updateStatusFilter]);

  const hasFundWithoutHandle = useMemo(
    () => safeItems.some(isFundMissingPaymentHandle),
    [safeItems]
  );
  const hiddenFundsWhenGroupGiftingDisabled = useMemo(
    () =>
      safeItems.filter(
        (item) => item.itemType === 'CASH_FUND' || item.itemType === 'EXPERIENCE_FUND'
      ),
    [safeItems]
  );
  const projectedPhysicalGroupGiftsWhenDisabled = useMemo(
    () =>
      safeItems.filter(
        (item) =>
          item.itemType !== 'CASH_FUND' &&
          item.itemType !== 'EXPERIENCE_FUND' &&
          Boolean(item.isGroupGift)
      ),
    [safeItems]
  );
  const hasGroupOrFundItems =
    hiddenFundsWhenGroupGiftingDisabled.length > 0 ||
    projectedPhysicalGroupGiftsWhenDisabled.length > 0;
  const {
    groupGiftingEnabled,
    cardCheckoutEnabled,
    defaultPaymentHandle,
    isCapabilitiesLoading,
  } = useRegistryCapabilities({
    enabled: !isLoading && !error && (hasFundWithoutHandle || hasGroupOrFundItems),
  });
  const showGroupGiftingDisabledWarning =
    !isCapabilitiesLoading && !groupGiftingEnabled && hasGroupOrFundItems;
  const hasDefaultHandle = Boolean(defaultPaymentHandle && defaultPaymentHandle.trim());
  const showUnconfiguredFundWarning =
    !isCapabilitiesLoading &&
    groupGiftingEnabled &&
    !cardCheckoutEnabled &&
    !hasDefaultHandle;

  const unconfiguredFunds = useMemo(
    () =>
      showUnconfiguredFundWarning
        ? safeItems.filter(isFundMissingPaymentHandle)
        : [],
    [safeItems, showUnconfiguredFundWarning]
  );

  const preparedItems = useMemo<PreparedRegistryItem[]>(
    () =>
      orderedItems
        .map((item, index) => {
          const isPriority = Boolean(item.isMostWanted);
          const groupLength = isPriority ? mostWantedItems.length : standardItems.length;
          const groupIndex = isPriority ? index : index - mostWantedItems.length;

          return {
            item,
            index,
            isPriority,
            groupIndex,
            canMoveUp: !isFilteringActive && groupIndex > 0,
            canMoveDown: !isFilteringActive && groupIndex < groupLength - 1,
            itemLabel: item.name || item.id,
            isUnconfiguredFund:
              showUnconfiguredFundWarning && isFundMissingPaymentHandle(item),
            canResetClaims: hasActiveClaimsOrFunding(item),
          };
        })
        .filter(
          (entry) =>
            itemMatchesStatusFilter(entry.item, statusFilter) &&
            itemMatchesSearchQuery(entry.item, normalizedSearchQuery)
        ),
    [
      orderedItems,
      mostWantedItems.length,
      standardItems.length,
      showUnconfiguredFundWarning,
      isFilteringActive,
      statusFilter,
      normalizedSearchQuery,
    ]
  );

  const catalogOrderRef = useRef({
    orderedItems,
    mostWantedCount: mostWantedItems.length,
    standardCount: standardItems.length,
  });
  useEffect(() => {
    catalogOrderRef.current = {
      orderedItems,
      mostWantedCount: mostWantedItems.length,
      standardCount: standardItems.length,
    };
  }, [orderedItems, mostWantedItems.length, standardItems.length]);

  const { containerRef: desktopContainerRef, captureFocusTarget: captureDesktopFocus } =
    useFocusSuccessor<HTMLTableSectionElement>();
  const { containerRef: mobileContainerRef, captureFocusTarget: captureMobileFocus } =
    useFocusSuccessor<HTMLDivElement>();

  const handleMoveItem = useCallback(
    async (index: number, direction: 'up' | 'down') => {
      if (isFilteringActiveRef.current) return;
      const {
        orderedItems: currentOrderedItems,
        mostWantedCount,
        standardCount,
      } = catalogOrderRef.current;
      const currentItem = currentOrderedItems[index];
      if (!currentItem) return;

      const isPriority = Boolean(currentItem.isMostWanted);
      const groupStart = isPriority ? 0 : mostWantedCount;
      const groupLength = isPriority ? mostWantedCount : standardCount;
      const groupIndex = index - groupStart;
      const targetGroupIndex = direction === 'up' ? groupIndex - 1 : groupIndex + 1;

      if (targetGroupIndex < 0 || targetGroupIndex >= groupLength) return;

      const targetIndex = groupStart + targetGroupIndex;
      const nextItems = Array.from(currentOrderedItems);
      const [movedItem] = nextItems.splice(index, 1);
      nextItems.splice(targetIndex, 0, movedItem);

      const itemLabel = movedItem.name || movedItem.id;
      setAnnouncement(
        `Moved ${itemLabel} ${direction} to position ${targetGroupIndex + 1} of ${groupLength}`
      );

      try {
        await reorderItems(nextItems.map((entry) => entry.id));
      } catch {
        // Rollback and error feedback are handled by useAdminRegistry hook
      }
    },
    [reorderItems]
  );

  const handleDragEnd = useCallback(
    async (result: RegistryDropResult) => {
      if (isFilteringActiveRef.current) return;
      if (!result.destination) return;

      const sourceIndex = result.source.index;
      const destinationIndex = result.destination.index;

      if (sourceIndex === destinationIndex) return;

      const {
        orderedItems: currentOrderedItems,
        mostWantedCount,
        standardCount,
      } = catalogOrderRef.current;
      const draggedItem = currentOrderedItems[sourceIndex];
      const destinationSlotItem = currentOrderedItems[destinationIndex];
      if (!draggedItem || !destinationSlotItem) return;

      const isPriority = Boolean(draggedItem.isMostWanted);
      if (Boolean(destinationSlotItem.isMostWanted) !== isPriority) {
        return;
      }

      const groupStart = isPriority ? 0 : mostWantedCount;
      const groupLength = isPriority ? mostWantedCount : standardCount;
      const targetGroupIndex = destinationIndex - groupStart;

      const nextItems = Array.from(currentOrderedItems);
      const [movedItem] = nextItems.splice(sourceIndex, 1);
      nextItems.splice(destinationIndex, 0, movedItem);

      const itemLabel = movedItem.name || movedItem.id;
      setAnnouncement(
        `Moved ${itemLabel} to position ${targetGroupIndex + 1} of ${groupLength}`
      );

      try {
        await reorderItems(nextItems.map((entry) => entry.id));
      } catch {
        // Rollback and error feedback are handled by useAdminRegistry hook
      }
    },
    [reorderItems]
  );

  const handleTogglePriority = useCallback(
    async (item: RegistryItem) => {
      const nextMostWanted = !item.isMostWanted;
      const itemLabel = item.name || item.id;
      setAnnouncement(
        nextMostWanted
          ? `Marked ${itemLabel} as Most Wanted`
          : `Removed Most Wanted from ${itemLabel}`
      );

      try {
        await toggleMostWanted(item.id, nextMostWanted);
      } catch {
        // Rollback and error feedback are handled by useAdminRegistry hook
      }
    },
    [toggleMostWanted]
  );

  const handleEditItem = useCallback((itemId: string) => {
    routerRef.current.push(
      buildRegistryEditItemHref(itemId, isStaticDemoRuntimeActive())
    );
  }, []);

  const handleAddNewItem = useCallback(() => {
    routerRef.current.push('/registry/add-item');
  }, []);

  const handleDeleteItem = useCallback(
    async (
      event: React.MouseEvent<HTMLButtonElement>,
      itemId: string,
      variant: RegistryLayoutVariant
    ) => {
      const container = event.currentTarget.closest<HTMLElement>(
        variant === 'desktop' ? 'tr' : '.rounded-xl'
      );
      if (!(await confirm('Are you sure you want to delete this item?'))) return;

      if (container) {
        if (variant === 'desktop') {
          captureDesktopFocus(container);
        } else {
          captureMobileFocus(container);
        }
      }

      try {
        await remove(itemId);
        addToast('Item deleted successfully.', 'success');
      } catch {
        // Error is handled by useAdminRegistry hook
      }
    },
    [confirm, captureDesktopFocus, captureMobileFocus, remove, addToast]
  );

  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[50vh]">
        <h1 className="text-3xl font-bold mb-4 text-primary">Gift Registry</h1>
        <p className="text-lg text-gray-500 dark:text-gray-400">Loading items...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[50vh]">
        <h1 className="text-3xl font-bold mb-4 text-primary">Gift Registry</h1>
        <p className="text-red-500 text-lg">Error: {error.message}</p>
      </div>
    );
  }

  return (
    <div className="py-10">
      <div className="max-w-5xl mx-auto">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-6">
          <div className="min-w-0">
            <h1 className="text-4xl font-extrabold text-primary tracking-tight drop-shadow-lg">
              Gift Registry
            </h1>
            <p className="text-sm text-gray-600 dark:text-gray-300 mt-1">
              Manage gifts, cash funds, linked store registries, priority ordering, and verified guest contributions.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <Link
              href="/admin/dashboard/thank-you-notes"
              data-testid="registry-header-thank-you-link"
              className="inline-flex items-center justify-center rounded-lg bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 px-3.5 py-2 text-sm font-medium text-gray-800 dark:text-gray-100 shadow-sm hover:border-primary hover:text-primary dark:hover:border-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
            >
              Thank-You Notes
            </Link>
            <Link
              href="/admin/dashboard/settings"
              data-testid="registry-header-settings-link"
              className="inline-flex items-center justify-center rounded-lg bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 px-3.5 py-2 text-sm font-medium text-gray-800 dark:text-gray-100 shadow-sm hover:border-primary hover:text-primary dark:hover:border-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
            >
              Registry Settings
            </Link>
            <Button onClick={handleAddNewItem}>
              Add New Item
            </Button>
          </div>
        </div>

        {/* Live Registry Summary Strip (computed in-memory from loaded items) */}
        <section
          aria-label="Registry Metrics Summary"
          data-testid="registry-summary-strip"
          className="mb-6 rounded-xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 shadow-sm overflow-hidden"
        >
          <div className="grid grid-cols-2 md:grid-cols-4 divide-y md:divide-y-0 md:divide-x divide-gray-200 dark:divide-gray-700">
            <div
              data-testid="registry-summary-total-funded"
              className="px-5 py-3.5 flex flex-col justify-center"
            >
              <span className="text-xs font-medium text-gray-600 dark:text-gray-300">
                Total Funded
              </span>{' '}
              <span className="text-xl font-bold text-gray-900 dark:text-gray-100 tracking-tight mt-0.5">
                {formatCurrency(registrySummary.totalFunded)}
              </span>
            </div>

            <button
              type="button"
              data-testid="registry-summary-pending-holds"
              aria-pressed={statusFilter === 'pending-holds'}
              onClick={() =>
                updateStatusFilter(statusFilter === 'pending-holds' ? 'all' : 'pending-holds')
              }
              className={`px-5 py-3.5 flex flex-col justify-center text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary ${
                statusFilter === 'pending-holds'
                  ? 'bg-amber-50 dark:bg-amber-950/40 ring-2 ring-inset ring-amber-500/80 dark:ring-amber-400/70'
                  : registrySummary.pendingHoldsCount > 0
                    ? 'bg-amber-50/50 dark:bg-amber-950/25 hover:bg-amber-50 dark:hover:bg-amber-950/40'
                    : 'hover:bg-gray-50 dark:hover:bg-gray-700/50'
              }`}
            >
              <span
                className={`text-xs font-semibold ${
                  registrySummary.pendingHoldsCount > 0 || statusFilter === 'pending-holds'
                    ? 'text-amber-900 dark:text-amber-200'
                    : 'text-gray-600 dark:text-gray-300'
                }`}
              >
                Pending Holds
              </span>{' '}
              <span
                className={`text-xl font-bold tracking-tight mt-0.5 ${
                  registrySummary.pendingHoldsCount > 0 || statusFilter === 'pending-holds'
                    ? 'text-amber-800 dark:text-amber-300'
                    : 'text-gray-900 dark:text-gray-100'
                }`}
              >
                {registrySummary.pendingHoldsCount}
              </span>
            </button>

            <div
              data-testid="registry-summary-claimed"
              className="px-5 py-3.5 flex flex-col justify-center"
            >
              <span className="text-xs font-medium text-gray-600 dark:text-gray-300">
                Claimed Gifts
              </span>{' '}
              <span className="text-xl font-bold text-gray-900 dark:text-gray-100 tracking-tight mt-0.5">
                {registrySummary.claimedCount} of {registrySummary.totalCount}
              </span>
            </div>

            <div
              data-testid="registry-summary-most-wanted"
              className="px-5 py-3.5 flex flex-col justify-center"
            >
              <span className="text-xs font-medium text-gray-600 dark:text-gray-300">
                Most Wanted
              </span>{' '}
              <span className="text-xl font-bold text-gray-900 dark:text-gray-100 tracking-tight mt-0.5">
                {registrySummary.mostWantedCount}
              </span>
            </div>
          </div>
        </section>

        <LiveStatusRegion data-testid="registry-live-announcement">
          {announcement}
        </LiveStatusRegion>

        {showGroupGiftingDisabledWarning && (
          <div
            role="alert"
            data-testid="admin-dashboard-group-gifting-disabled-warning"
            className="mb-6 p-4 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700 text-amber-950 dark:text-amber-100 text-sm space-y-1.5"
          >
            <p className="font-bold flex items-center gap-2">
              <Icon name="AlertTriangle" className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>Group Gifting is Currently Disabled for Guests</span>
            </p>
            <p className="text-xs leading-relaxed">
              Your saved registry items have not been modified. While Group Gifting is turned off:{' '}
              {hiddenFundsWhenGroupGiftingDisabled.length > 0 && (
                <>
                  {hiddenFundsWhenGroupGiftingDisabled.length}{' '}
                  {hiddenFundsWhenGroupGiftingDisabled.length === 1 ? 'cash/experience fund is' : 'cash/experience funds are'}{' '}
                  hidden from guests (
                  <span className="font-semibold">
                    {hiddenFundsWhenGroupGiftingDisabled.map((f) => f.name).join(', ')}
                  </span>
                  )
                  {projectedPhysicalGroupGiftsWhenDisabled.length > 0 ? '; and ' : '.'}
                </>
              )}
              {projectedPhysicalGroupGiftsWhenDisabled.length > 0 && (
                <>
                  {projectedPhysicalGroupGiftsWhenDisabled.length}{' '}
                  {projectedPhysicalGroupGiftsWhenDisabled.length === 1
                    ? 'physical group gift is'
                    : 'physical group gifts are'}{' '}
                  shown as standard single-buyer gifts when inventory is in whole units (
                  <span className="font-semibold">
                    {projectedPhysicalGroupGiftsWhenDisabled.map((g) => g.name).join(', ')}
                  </span>
                  ).
                </>
              )}{' '}
              Re-enable Group Gifting anytime in{' '}
              <Link
                href="/admin/dashboard/settings"
                className="font-semibold underline hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
              >
                Site Settings
              </Link>
              .
            </p>
          </div>
        )}

        {unconfiguredFunds.length > 0 && (
          <div
            role="alert"
            data-testid="admin-dashboard-unconfigured-funds-warning"
            className="mb-6 p-4 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-100 text-sm"
          >
            <p className="font-bold mb-1">
              Action Required: {unconfiguredFunds.length}{' '}
              {unconfiguredFunds.length === 1 ? 'fund has' : 'funds have'} checkout disabled
            </p>
            <p className="text-xs leading-relaxed">
              Online card processing is not configured (Stripe publishable and secret keys are missing), and the following{' '}
              {unconfiguredFunds.length === 1 ? 'fund does' : 'funds do'} not have a direct transfer handle:{' '}
              <span className="font-semibold">{unconfiguredFunds.map((f) => f.name).join(', ')}</span>. Edit{' '}
              {unconfiguredFunds.length === 1 ? 'this item' : 'these items'} to add a payment handle or configure Stripe credentials.
            </p>
          </div>
        )}

        {/* Linked Partner Store Registries */}
        <AdminLinkedStoreRegistries
          stores={externalStores}
          onCreateStore={createStoreRegistry}
          onUpdateStore={updateStoreRegistry}
          onDeleteStore={deleteStoreRegistry}
          onReorderStores={reorderStoreRegistries}
          onAnnounce={setAnnouncement}
        />

        {/* Search and Status Filter Toolbar */}
        <section
          aria-label="Filter Registry Items"
          data-testid="registry-filter-toolbar"
          className="mb-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3"
        >
          <div className="relative w-full lg:w-72">
            <Icon
              name="Search"
              className="w-4 h-4 text-gray-500 dark:text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            />
            <Input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search items or contributors..."
              aria-label="Search registry items, categories, or contributors"
              data-testid="registry-search-input"
              className="w-full pl-9 pr-3 py-1.5 text-sm"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div
              role="group"
              aria-label="Filter registry items by status"
              className="inline-flex flex-wrap items-center bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg p-0.5 shadow-sm text-xs font-medium"
            >
              {REGISTRY_STATUS_FILTER_OPTIONS.map((option) => {
                const isActive = statusFilter === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    data-testid={`registry-filter-${option.id}`}
                    aria-pressed={isActive}
                    onClick={() => updateStatusFilter(option.id)}
                    className={`px-3 py-1.5 rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1 ${
                      isActive
                        ? 'bg-primary text-white font-semibold shadow-sm'
                        : 'text-gray-700 dark:text-gray-200 hover:text-gray-900 dark:hover:text-white'
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>

            {isFilteringActive && (
              <span
                data-testid="registry-reorder-disabled-hint"
                className="text-xs text-gray-600 dark:text-gray-300 italic"
              >
                Clear filters to reorder items
              </span>
            )}
          </div>
        </section>

        {/* Active Viewport Drag-and-Drop Layout: Table for Desktop, Cards for Mobile */}
        {safeItems.length > 0 && preparedItems.length === 0 ? (
          <div
            data-testid="registry-filtered-empty-state"
            className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-6 py-10 text-center shadow-sm space-y-3"
          >
            <Icon
              name="SearchX"
              className="w-8 h-8 mx-auto text-gray-500 dark:text-gray-400"
            />
            <p className="text-base font-semibold text-gray-900 dark:text-gray-100">
              No registry items match your current filters.
            </p>
            <p className="text-sm text-gray-600 dark:text-gray-300">
              Try a different search term or reset your status filter to view all registry items.
            </p>
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="registry-reset-filters-button"
                onClick={handleResetFilters}
              >
                Reset Filters
              </Button>
            </div>
          </div>
        ) : safeItems.length === 0 ? (
          layoutVariant === 'desktop' ? (
            <div className="hidden md:block">
              <div className="overflow-x-auto rounded-xl shadow-lg bg-white dark:bg-gray-800 border border-primary dark:border-gray-700">
                <Table aria-label="Wedding registry items">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Order</TableHead>
                      <TableHead>Item</TableHead>
                      <TableHead>Priority</TableHead>
                      <TableHead>Price &amp; Target</TableHead>
                      <TableHead>Claimed/Funded</TableHead>
                      <TableHead>Contributions</TableHead>
                      <TableHead>Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody ref={desktopContainerRef} />
                </Table>
              </div>
            </div>
          ) : (
            <div className="md:hidden space-y-6" ref={mobileContainerRef} />
          )
        ) : (
          <RegistryDragDropList
            layoutVariant={layoutVariant}
            preparedItems={preparedItems}
            isFilteringActive={isFilteringActive}
            desktopContainerRef={desktopContainerRef}
            mobileContainerRef={mobileContainerRef}
            pendingUnclaimItemId={pendingUnclaimItemId}
            pendingContributorId={pendingContributorId}
            onDragEnd={handleDragEnd}
            onMoveItem={handleMoveItem}
            onTogglePriority={handleTogglePriority}
            onResetClaims={handleResetClaims}
            onEditItem={handleEditItem}
            onDeleteItem={handleDeleteItem}
            onContributorAction={handleContributorAction}
            onEditContributor={openEditContributor}
            onDeleteContributor={handleDeleteContributor}
          />
        )}

        <EditContributionDialog
          contributor={editingContributor}
          onClose={closeEditContributor}
          onUpdateContributor={updateContributor}
          onPendingContributorChange={setPendingContributorId}
          onAnnounce={setAnnouncement}
        />
      </div>
    </div>
  );
}
