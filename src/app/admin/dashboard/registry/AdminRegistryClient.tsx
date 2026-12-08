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
import {
  DragDropContext,
  Droppable,
  Draggable,
  type DraggableProvidedDragHandleProps,
  type DropResult,
} from '@hello-pangea/dnd';
import { useToast } from '@/components/ui/ToastProvider';
import { useAdminRegistry } from '@/hooks/admin/useAdminRegistry';
import {
  AdminLinkedStoreRegistries,
  ContributorLifecycleBadge,
  getItemRemainingAmount,
  getItemTotalTargetAmount,
  getItemUnitCounts,
  getPaymentDescriptor,
  useRegistryCapabilities,
  type ContributorStatus,
  type RegistryItem,
} from '@/features/registry';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Input, Label, Textarea, FormGroup } from '@/components/ui/forms';
import { Icon } from '@/components/ui/Icon';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/Table';
import { useFocusSuccessor } from '@/hooks/useFocusSuccessor';
import { formatCurrency, formatDate } from '@/utils/intl';
import { isDemoRuntimeFlagActive } from '@/lib/demo/runtimeFlag';
import { buildRegistryEditItemHref } from '@/lib/sampleData/registryEditHref';

type RegistryLayoutVariant = 'desktop' | 'mobile';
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

interface PreparedRegistryItem {
  item: RegistryItem;
  index: number;
  isPriority: boolean;
  groupIndex: number;
  canMoveUp: boolean;
  canMoveDown: boolean;
  itemLabel: string;
  isUnconfiguredFund: boolean;
  canResetClaims: boolean;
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

const EMPTY_REF_SENTINEL: object = {};
const mergedRefCache = new WeakMap<object, WeakMap<object, React.RefCallback<unknown>>>();

function assignRef<T>(ref: React.Ref<T> | undefined, node: T | null): void {
  if (!ref) return;
  if (typeof ref === 'function') {
    ref(node);
  } else {
    ref.current = node;
  }
}

function getMergedRefCallback<T>(
  firstRef: React.Ref<T> | undefined,
  secondRef: React.Ref<T> | undefined
): React.RefCallback<T> {
  const firstKey: object =
    typeof firstRef === 'function' || (typeof firstRef === 'object' && firstRef !== null)
      ? firstRef
      : EMPTY_REF_SENTINEL;
  const secondKey: object =
    typeof secondRef === 'function' || (typeof secondRef === 'object' && secondRef !== null)
      ? secondRef
      : EMPTY_REF_SENTINEL;

  let innerMap = mergedRefCache.get(firstKey);
  if (!innerMap) {
    innerMap = new WeakMap<object, React.RefCallback<unknown>>();
    mergedRefCache.set(firstKey, innerMap);
  }

  const cached = innerMap.get(secondKey) as React.RefCallback<T> | undefined;
  if (cached) {
    return cached;
  }

  const callback: React.RefCallback<T> = (node: T | null) => {
    assignRef(firstRef, node);
    assignRef(secondRef, node);
  };

  innerMap.set(secondKey, callback as React.RefCallback<unknown>);
  return callback;
}

type AdminContributorEntry = RegistryItem['contributors'][number];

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
  return (item.contributors || []).some((c) => {
    const st = (c.status || 'CONFIRMED').toUpperCase();
    return st === 'RESERVED' || st === 'CONFIRMED';
  });
}

function getRowScopedPendingContributorId(
  item: RegistryItem,
  pendingContributorId: string | null
): string | null {
  if (!pendingContributorId || !item.contributors || item.contributors.length === 0) {
    return null;
  }
  return item.contributors.some((c) => c.id === pendingContributorId)
    ? pendingContributorId
    : null;
}

function normalizeContributorStatus(status?: string | null): ContributorStatus {
  const normalized = (status || 'CONFIRMED').toUpperCase();
  return normalized === 'RESERVED' ||
    normalized === 'CONFIRMED' ||
    normalized === 'CANCELLED' ||
    normalized === 'REFUNDED'
    ? (normalized as ContributorStatus)
    : 'CONFIRMED';
}

const ContributionsList = memo(function ContributionsList({
  contributors,
  onContributorAction,
  onEditContributor,
  onDeleteContributor,
  pendingContributorId,
}: {
  contributors?: AdminContributorEntry[];
  onContributorAction?: (
    _contributorId: string,
    _contributorName: string,
    _action: 'confirm' | 'remind' | 'void'
  ) => Promise<void>;
  onEditContributor?: (_contributor: AdminContributorEntry) => void;
  onDeleteContributor?: (_contributor: AdminContributorEntry) => Promise<void>;
  pendingContributorId?: string | null;
}) {
  if (!contributors || contributors.length === 0) {
    return <span className="text-gray-500 dark:text-gray-400">None</span>;
  }
  return (
    <ul className="text-xs space-y-2">
      {contributors.map((c, idx) => {
        const transactionRef = c.stripeChargeId || c.stripePaymentIntentId;
        const normalizedStatus = (c.status || 'CONFIRMED').toUpperCase();
        const isInactive = normalizedStatus === 'CANCELLED' || normalizedStatus === 'REFUNDED';
        const isRowBusy = Boolean(c.id && pendingContributorId === c.id);

        return (
          <li key={c.id || idx} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={isInactive ? 'line-through text-gray-500 dark:text-gray-400' : ''}>
                {c.name} - {formatCurrency(c.amount)} on {formatDate(c.date)}
              </span>
              <ContributorLifecycleBadge
                status={normalizedStatus}
                amount={c.amount}
                refundedAmount={c.refundedAmount}
                contributorId={c.id}
              />
            </div>
            {transactionRef && (
              <span
                data-testid={`verified-transaction-${idx}`}
                className="inline-flex items-center gap-1 text-[11px] font-mono text-emerald-700 dark:text-emerald-400 font-medium"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" aria-hidden="true" />
                Verified Ref: {transactionRef}
              </span>
            )}
            {c.id && (
              <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                {onContributorAction && !isInactive && (
                  <>
                    {normalizedStatus === 'RESERVED' && (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="primary"
                          disabled={isRowBusy}
                          aria-label={`Confirm contribution from ${c.name}`}
                          onClick={() => void onContributorAction(c.id!, c.name, 'confirm')}
                          className="px-2 py-0.5 text-[11px] h-auto"
                        >
                          Confirm
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={isRowBusy}
                          aria-label={`Send polite reminder to ${c.name}`}
                          onClick={() => void onContributorAction(c.id!, c.name, 'remind')}
                          className="px-2 py-0.5 text-[11px] h-auto"
                        >
                          Polite Reminder
                        </Button>
                      </>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="danger"
                      disabled={isRowBusy}
                      aria-label={`Void contribution from ${c.name}`}
                      onClick={() => void onContributorAction(c.id!, c.name, 'void')}
                      className="px-2 py-0.5 text-[11px] h-auto"
                    >
                      Void
                    </Button>
                  </>
                )}
                {onEditContributor && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={isRowBusy}
                    aria-label={`Edit contribution from ${c.name}`}
                    onClick={() => onEditContributor(c)}
                    className="px-2 py-0.5 text-[11px] h-auto"
                  >
                    Edit
                  </Button>
                )}
                {onDeleteContributor && (
                  <Button
                    type="button"
                    size="sm"
                    variant="danger"
                    disabled={isRowBusy}
                    aria-label={`Delete contribution from ${c.name}`}
                    onClick={() => void onDeleteContributor(c)}
                    className="px-2 py-0.5 text-[11px] h-auto"
                  >
                    Delete
                  </Button>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
});

const RegistryItemDragHandle = memo(function RegistryItemDragHandle({
  dragHandleProps,
  itemLabel,
  disabled = false,
}: {
  dragHandleProps: DraggableProvidedDragHandleProps | null | undefined;
  itemLabel: string;
  disabled?: boolean;
}) {
  if (disabled) {
    return (
      <button
        type="button"
        disabled
        aria-label={`Reordering disabled for ${itemLabel}`}
        className="text-gray-500 dark:text-gray-400 opacity-40 cursor-not-allowed rounded p-1"
      >
        <Icon name="DragHandle" className="h-5 w-5" />
      </button>
    );
  }

  return (
    <div
      {...dragHandleProps}
      aria-label={`Reorder ${itemLabel}`}
      tabIndex={dragHandleProps?.tabIndex}
      className="text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 cursor-grab active:cursor-grabbing focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 rounded p-1 transition-colors"
    >
      <Icon name="DragHandle" className="h-5 w-5" />
    </div>
  );
});

const RegistryItemMoveButtons = memo(function RegistryItemMoveButtons({
  itemLabel,
  canMoveUp,
  canMoveDown,
  onMove,
}: {
  itemLabel: string;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMove: (_direction: 'up' | 'down') => void;
}) {
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={`Move ${itemLabel} up`}
        disabled={!canMoveUp}
        onClick={(e) => {
          e.stopPropagation();
          onMove('up');
        }}
      >
        <Icon name="ArrowUp" className="h-4 w-4" />
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={`Move ${itemLabel} down`}
        disabled={!canMoveDown}
        onClick={(e) => {
          e.stopPropagation();
          onMove('down');
        }}
      >
        <Icon name="ArrowDown" className="h-4 w-4" />
      </Button>
    </>
  );
});

const RegistryItemPriorityToggle = memo(function RegistryItemPriorityToggle({
  itemName,
  isPriority,
  onToggle,
}: {
  itemName: string;
  isPriority: boolean;
  onToggle: () => void;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      pressed={isPriority}
      aria-label={itemName ? `Most Wanted: ${itemName}` : 'Most Wanted: unnamed item'}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className={
        isPriority
          ? 'bg-amber-100 text-amber-900 border-amber-400 hover:bg-amber-200 dark:bg-amber-900/50 dark:text-amber-200 dark:border-amber-600'
          : ''
      }
    >
      <Icon
        name="Star"
        className={isPriority ? 'h-4 w-4 fill-current mr-1' : 'h-4 w-4 mr-1'}
      />
      Most Wanted
    </Button>
  );
});

const RegistryItemBadges = memo(function RegistryItemBadges({
  itemId,
  isSample,
  isUnconfiguredFund,
  variant,
}: {
  itemId: string;
  isSample?: boolean;
  isUnconfiguredFund: boolean;
  variant: RegistryLayoutVariant;
}) {
  const badgeLayoutClass =
    variant === 'desktop'
      ? 'ml-2 inline-flex items-center text-xs font-medium px-2 py-0.5 rounded'
      : 'px-2 py-1 rounded-full font-medium';

  return (
    <>
      {isSample && (
        <span
          className={`${badgeLayoutClass} bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200 border border-amber-300 dark:border-amber-700`}
        >
          Sample
        </span>
      )}
      {isUnconfiguredFund && (
        <span
          data-testid={variant === 'desktop' ? `unconfigured-fund-badge-${itemId}` : undefined}
          className={`${badgeLayoutClass} bg-red-100 text-red-800 dark:bg-red-950/70 dark:text-red-200 border border-red-300 dark:border-red-700`}
        >
          Checkout Disabled
        </span>
      )}
    </>
  );
});

const RegistryItemPaymentHandlePill = memo(function RegistryItemPaymentHandlePill({
  item,
}: {
  item: RegistryItem;
}) {
  const rawHandle = item.paymentHandle?.trim();
  if (!rawHandle) return null;

  const descriptor = getPaymentDescriptor(item.paymentHandleType, rawHandle);
  const isManualCopy =
    descriptor.kind === 'manual_handle' || descriptor.kind === 'manual_zelle';
  const serviceLabel = item.paymentHandleType?.trim() || 'Direct Transfer';

  return (
    <div className="mt-1">
      <span
        data-testid={`item-payment-handle-pill-${item.id}`}
        className="inline-flex items-center gap-1 rounded bg-gray-100 dark:bg-gray-900 px-2 py-0.5 font-mono text-[11px] font-normal text-gray-800 dark:text-gray-200 border border-gray-300 dark:border-gray-600"
      >
        <span>
          {serviceLabel} · {rawHandle}
          {isManualCopy ? ' (Manual Copy)' : ''}
        </span>
      </span>
    </div>
  );
});

const RegistryItemPriceAndTarget = memo(function RegistryItemPriceAndTarget({
  item,
  variant,
}: {
  item: RegistryItem;
  variant: RegistryLayoutVariant;
}) {
  const isFund = item.itemType === 'CASH_FUND' || item.itemType === 'EXPERIENCE_FUND';
  const { requestedUnits } = getItemUnitCounts(item);
  const totalTargetAmount = getItemTotalTargetAmount(item);

  if (isFund) {
    return (
      <div className={variant === 'mobile' ? 'text-right' : undefined}>
        <span className="font-semibold">{formatCurrency(item.price)} Goal</span>
      </div>
    );
  }

  if (requestedUnits > 1) {
    return (
      <div className={variant === 'mobile' ? 'text-right' : 'flex flex-col'}>
        <span className="font-semibold">{formatCurrency(item.price)} each</span>
        <span className="text-xs text-gray-600 dark:text-gray-300 block">
          {requestedUnits} units ({formatCurrency(totalTargetAmount)})
        </span>
      </div>
    );
  }

  return <span className="font-semibold">{formatCurrency(item.price)}</span>;
});

const RegistryItemFundingStatus = memo(function RegistryItemFundingStatus({
  item,
  variant,
}: {
  item: RegistryItem;
  variant: RegistryLayoutVariant;
}) {
  const isFund = item.itemType === 'CASH_FUND' || item.itemType === 'EXPERIENCE_FUND';
  const { requestedUnits, claimedUnits } = getItemUnitCounts(item);
  const totalTargetAmount = getItemTotalTargetAmount(item);
  const remainingAmount = getItemRemainingAmount(item);
  const contributed = Math.max(0, Number(item.amountContributed) || 0);
  const effectiveTargetAmount =
    !isFund && contributed + remainingAmount > totalTargetAmount
      ? Math.round((contributed + remainingAmount) * 100) / 100
      : totalTargetAmount;
  const progressPercent =
    !isFund && !item.isGroupGift
      ? requestedUnits > 0
        ? Math.min(100, Math.round((claimedUnits / requestedUnits) * 100))
        : item.purchased
          ? 100
          : 0
      : effectiveTargetAmount > 0
        ? Math.min(100, Math.round((contributed / effectiveTargetAmount) * 100))
        : item.purchased
          ? 100
          : 0;

  const unitPriceCents = Math.round((Number(item.price) || 0) * 100);
  const legacyDollarContributedCents = Array.isArray(item.contributors) && item.contributors.length > 0
    ? item.contributors.reduce((sum, contributor) => {
      const status = String(contributor?.status || 'CONFIRMED').toUpperCase();
      if (status !== 'RESERVED' && status !== 'CONFIRMED') return sum;
      if (
        typeof contributor?.unitCount === 'number' &&
        Number.isInteger(contributor.unitCount) &&
        contributor.unitCount > 0
      ) {
        return sum;
      }
      const grossCents = Math.max(0, Math.round((Number(contributor?.amount) || 0) * 100));
      const refundedCents = Math.max(
        0,
        Math.round((Number(contributor?.refundedAmount) || 0) * 100)
      );
      return sum + Math.max(0, grossCents - refundedCents);
    }, 0)
    : Math.round(contributed * 100);
  const isGroupModeLocked =
    !isFund &&
    Boolean(item.isGroupGift) &&
    legacyDollarContributedCents > 0 &&
    (unitPriceCents <= 0 || legacyDollarContributedCents % unitPriceCents !== 0);

  const summaryText = isFund
    ? `${item.purchased ? 'Funded' : 'Open'} · ${formatCurrency(contributed)} of ${formatCurrency(totalTargetAmount)}`
    : item.isGroupGift
      ? `${item.purchased ? 'Funded' : 'Group Gift'} · ${formatCurrency(contributed)} of ${formatCurrency(effectiveTargetAmount)}${
        requestedUnits > 1 ? ` (${claimedUnits} of ${requestedUnits} claimed)` : ''
      }`
      : `${claimedUnits} of ${requestedUnits} claimed`;

  const subText =
    remainingAmount <= 0 || item.purchased
      ? isFund || item.isGroupGift
        ? 'Fully funded'
        : 'All units claimed'
      : isFund || item.isGroupGift
        ? `${formatCurrency(remainingAmount)} remaining`
        : Math.abs(contributed + remainingAmount - totalTargetAmount) > 0.005
          ? `${formatCurrency(contributed)} claimed · ${formatCurrency(remainingAmount)} remaining`
          : `${formatCurrency(contributed)} of ${formatCurrency(totalTargetAmount)} · ${formatCurrency(remainingAmount)} remaining`;

  return (
    <div
      className={variant === 'desktop' ? 'min-w-[180px] space-y-1.5' : 'space-y-1.5 py-1'}
      data-testid={`funding-status-${variant}-${item.id}`}
    >
      <div className="text-xs font-semibold text-gray-800 dark:text-gray-100">{summaryText}</div>
      <div
        role="progressbar"
        aria-label={`${item.name || 'Registry item'} funding progress`}
        aria-valuenow={progressPercent}
        aria-valuemin={0}
        aria-valuemax={100}
        className="w-full bg-gray-200 dark:bg-gray-700 h-2 rounded-full overflow-hidden"
      >
        <div
          className="bg-primary h-full rounded-full transition-all"
          style={{ width: `${progressPercent}%` }}
        />
      </div>
      <div className="text-[11px] text-gray-600 dark:text-gray-300">{subText}</div>
      {isGroupModeLocked && (
        <div
          data-testid={`group-lock-note-${variant}-${item.id}`}
          className="text-[11px] font-medium text-amber-800 dark:text-amber-200 flex items-center gap-1 pt-0.5"
        >
          <Icon name="Lock" className="h-3 w-3 shrink-0" />
          <span>Group mode locked while partially funded</span>
        </div>
      )}
    </div>
  );
});

const RegistryItemActions = memo(function RegistryItemActions({
  itemName,
  variant,
  canResetClaims,
  isUnclaimPending,
  onResetClaims,
  onEdit,
  onDelete,
}: {
  itemName: string;
  variant: RegistryLayoutVariant;
  canResetClaims?: boolean;
  isUnclaimPending?: boolean;
  onResetClaims?: () => void;
  onEdit: () => void;
  onDelete: (_event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const buttonClassName = variant === 'mobile' ? 'flex-1' : undefined;

  return (
    <>
      {canResetClaims && onResetClaims && (
        <Button
          className={buttonClassName}
          variant="outline"
          size="sm"
          disabled={isUnclaimPending}
          aria-label={
            itemName ? 'Reset claims for registry item: ' + itemName : 'Reset claims for unnamed item'
          }
          onClick={onResetClaims}
        >
          Reset Claims
        </Button>
      )}
      <Button
        className={buttonClassName}
        variant="secondary"
        size="sm"
        aria-label={itemName ? 'Edit registry item: ' + itemName : 'Edit unnamed item'}
        onClick={onEdit}
      >
        Edit
      </Button>
      <Button
        className={buttonClassName}
        variant="danger"
        size="sm"
        aria-label={itemName ? 'Delete registry item: ' + itemName : 'Delete unnamed item'}
        onClick={onDelete}
      >
        Delete
      </Button>
    </>
  );
});

interface RegistryItemRowProps {
  item: RegistryItem;
  index: number;
  isPriority: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  isReorderDisabled: boolean;
  itemLabel: string;
  isUnconfiguredFund: boolean;
  canResetClaims: boolean;
  isUnclaimPending: boolean;
  pendingContributorId: string | null;
  onMoveItem: (_index: number, _direction: 'up' | 'down') => Promise<void>;
  onTogglePriority: (_item: RegistryItem) => Promise<void>;
  onResetClaims: (_item: RegistryItem) => Promise<void>;
  onEditItem: (_itemId: string) => void;
  onDeleteItem: (
    _event: React.MouseEvent<HTMLButtonElement>,
    _itemId: string,
    _variant: RegistryLayoutVariant
  ) => Promise<void>;
  onContributorAction: (
    _contributorId: string,
    _contributorName: string,
    _action: 'confirm' | 'remind' | 'void'
  ) => Promise<void>;
  onEditContributor: (_contributor: AdminContributorEntry) => void;
  onDeleteContributor: (_contributor: AdminContributorEntry) => Promise<void>;
}

const DesktopRegistryItemRow = memo(function DesktopRegistryItemRow({
  item,
  index,
  isPriority,
  canMoveUp,
  canMoveDown,
  isReorderDisabled,
  itemLabel,
  isUnconfiguredFund,
  canResetClaims,
  isUnclaimPending,
  pendingContributorId,
  onMoveItem,
  onTogglePriority,
  onResetClaims,
  onEditItem,
  onDeleteItem,
  onContributorAction,
  onEditContributor,
  onDeleteContributor,
}: RegistryItemRowProps) {
  const handleMove = useCallback(
    (direction: 'up' | 'down') => {
      void onMoveItem(index, direction);
    },
    [onMoveItem, index]
  );

  const handleToggle = useCallback(() => {
    void onTogglePriority(item);
  }, [onTogglePriority, item]);

  const handleReset = useCallback(() => {
    void onResetClaims(item);
  }, [onResetClaims, item]);

  const handleEdit = useCallback(() => {
    onEditItem(item.id);
  }, [onEditItem, item.id]);

  const handleDelete = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      void onDeleteItem(event, item.id, 'desktop');
    },
    [onDeleteItem, item.id]
  );

  return (
    <Draggable draggableId={item.id} index={index} isDragDisabled={isReorderDisabled}>
      {(draggableProvided) => (
        <TableRow
          ref={draggableProvided.innerRef}
          {...draggableProvided.draggableProps}
        >
          <TableCell>
            <div className="flex items-center gap-1">
              <RegistryItemDragHandle
                dragHandleProps={draggableProvided.dragHandleProps}
                itemLabel={itemLabel}
                disabled={isReorderDisabled}
              />
              <RegistryItemMoveButtons
                itemLabel={itemLabel}
                canMoveUp={canMoveUp}
                canMoveDown={canMoveDown}
                onMove={handleMove}
              />
            </div>
          </TableCell>
          <TableCell className="font-semibold">
            <div>
              <span>{item.name}</span>
              <RegistryItemBadges
                itemId={item.id}
                isSample={item.isSample}
                isUnconfiguredFund={isUnconfiguredFund}
                variant="desktop"
              />
            </div>
            <RegistryItemPaymentHandlePill item={item} />
          </TableCell>
          <TableCell>
            <RegistryItemPriorityToggle
              itemName={item.name}
              isPriority={isPriority}
              onToggle={handleToggle}
            />
          </TableCell>
          <TableCell>
            <RegistryItemPriceAndTarget item={item} variant="desktop" />
          </TableCell>
          <TableCell>
            <RegistryItemFundingStatus item={item} variant="desktop" />
          </TableCell>
          <TableCell>
            <ContributionsList
              contributors={item.contributors}
              onContributorAction={onContributorAction}
              onEditContributor={onEditContributor}
              onDeleteContributor={onDeleteContributor}
              pendingContributorId={pendingContributorId}
            />
          </TableCell>
          <TableCell className="space-x-2">
            <RegistryItemActions
              itemName={item.name}
              variant="desktop"
              canResetClaims={canResetClaims}
              isUnclaimPending={isUnclaimPending}
              onResetClaims={handleReset}
              onEdit={handleEdit}
              onDelete={handleDelete}
            />
          </TableCell>
        </TableRow>
      )}
    </Draggable>
  );
});

const MobileRegistryItemRow = memo(function MobileRegistryItemRow({
  item,
  index,
  isPriority,
  canMoveUp,
  canMoveDown,
  isReorderDisabled,
  itemLabel,
  isUnconfiguredFund,
  canResetClaims,
  isUnclaimPending,
  pendingContributorId,
  onMoveItem,
  onTogglePriority,
  onResetClaims,
  onEditItem,
  onDeleteItem,
  onContributorAction,
  onEditContributor,
  onDeleteContributor,
}: RegistryItemRowProps) {
  const handleMove = useCallback(
    (direction: 'up' | 'down') => {
      void onMoveItem(index, direction);
    },
    [onMoveItem, index]
  );

  const handleToggle = useCallback(() => {
    void onTogglePriority(item);
  }, [onTogglePriority, item]);

  const handleReset = useCallback(() => {
    void onResetClaims(item);
  }, [onResetClaims, item]);

  const handleEdit = useCallback(() => {
    onEditItem(item.id);
  }, [onEditItem, item.id]);

  const handleDelete = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      void onDeleteItem(event, item.id, 'mobile');
    },
    [onDeleteItem, item.id]
  );

  return (
    <Draggable draggableId={item.id} index={index} isDragDisabled={isReorderDisabled}>
      {(draggableProvided) => (
        <div
          ref={draggableProvided.innerRef}
          {...draggableProvided.draggableProps}
          className="rounded-xl shadow-lg bg-white dark:bg-gray-800 p-4 flex flex-col gap-2 border border-primary dark:border-gray-700"
        >
          <div className="flex justify-between items-start mb-1 gap-2">
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <RegistryItemDragHandle
                  dragHandleProps={draggableProvided.dragHandleProps}
                  itemLabel={itemLabel}
                  disabled={isReorderDisabled}
                />
                <span className="font-bold text-lg text-primary">{item.name}</span>
              </div>
              <RegistryItemPaymentHandlePill item={item} />
            </div>
            <RegistryItemPriceAndTarget item={item} variant="mobile" />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
            <div className="flex flex-wrap gap-2 text-xs">
              <RegistryItemBadges
                itemId={item.id}
                isSample={item.isSample}
                isUnconfiguredFund={isUnconfiguredFund}
                variant="mobile"
              />
              <span
                className={`px-2 py-1 rounded-full ${item.purchased ? 'bg-green-100 text-green-800 dark:bg-green-900/50 dark:text-green-200' : 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/50 dark:text-yellow-200'}`}
              >
                {item.purchased ? 'Claimed' : 'Available'}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <RegistryItemPriorityToggle
                itemName={item.name}
                isPriority={isPriority}
                onToggle={handleToggle}
              />
              <RegistryItemMoveButtons
                itemLabel={itemLabel}
                canMoveUp={canMoveUp}
                canMoveDown={canMoveDown}
                onMove={handleMove}
              />
            </div>
          </div>
          <RegistryItemFundingStatus item={item} variant="mobile" />
          <div className="mb-2">
            <span className="font-semibold">Contributions:</span>
            <div className="ml-2 mt-1">
              <ContributionsList
                contributors={item.contributors}
                onContributorAction={onContributorAction}
                onEditContributor={onEditContributor}
                onDeleteContributor={onDeleteContributor}
                pendingContributorId={pendingContributorId}
              />
            </div>
          </div>
          <div className="flex gap-2 mt-2">
            <RegistryItemActions
              itemName={item.name}
              variant="mobile"
              canResetClaims={canResetClaims}
              isUnclaimPending={isUnclaimPending}
              onResetClaims={handleReset}
              onEdit={handleEdit}
              onDelete={handleDelete}
            />
          </div>
        </div>
      )}
    </Draggable>
  );
});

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
      const activeContributors = (item.contributors || []).filter((c) => {
        const st = (c.status || 'CONFIRMED').toUpperCase();
        return st === 'RESERVED' || st === 'CONFIRMED';
      });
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
    const summaryItems = isDemoRuntimeFlagActive()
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
    async (result: DropResult) => {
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
      buildRegistryEditItemHref(itemId, isDemoRuntimeFlagActive())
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
        ) : layoutVariant === 'desktop' ? (
          <div className="hidden md:block">
            <div className="overflow-x-auto rounded-xl shadow-lg bg-white dark:bg-gray-800 border border-primary dark:border-gray-700">
              <DragDropContext onDragEnd={handleDragEnd}>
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
                  <Droppable
                    droppableId="desktop-registry-items"
                    isDropDisabled={isFilteringActive}
                  >
                    {(droppableProvided) => (
                      <TableBody
                        ref={getMergedRefCallback(desktopContainerRef, droppableProvided.innerRef)}
                        {...droppableProvided.droppableProps}
                      >
                        {preparedItems.map(
                          ({
                            item,
                            index,
                            isPriority,
                            canMoveUp,
                            canMoveDown,
                            itemLabel,
                            isUnconfiguredFund,
                            canResetClaims,
                          }) => (
                            <DesktopRegistryItemRow
                              key={item.id}
                              item={item}
                              index={index}
                              isPriority={isPriority}
                              canMoveUp={canMoveUp}
                              canMoveDown={canMoveDown}
                              isReorderDisabled={isFilteringActive}
                              itemLabel={itemLabel}
                              isUnconfiguredFund={isUnconfiguredFund}
                              canResetClaims={canResetClaims}
                              isUnclaimPending={pendingUnclaimItemId === item.id}
                              pendingContributorId={getRowScopedPendingContributorId(
                                item,
                                pendingContributorId
                              )}
                              onMoveItem={handleMoveItem}
                              onTogglePriority={handleTogglePriority}
                              onResetClaims={handleResetClaims}
                              onEditItem={handleEditItem}
                              onDeleteItem={handleDeleteItem}
                              onContributorAction={handleContributorAction}
                              onEditContributor={openEditContributor}
                              onDeleteContributor={handleDeleteContributor}
                            />
                          )
                        )}
                        {droppableProvided.placeholder}
                      </TableBody>
                    )}
                  </Droppable>
                </Table>
              </DragDropContext>
            </div>
          </div>
        ) : (
          <DragDropContext onDragEnd={handleDragEnd}>
            <Droppable
              droppableId="mobile-registry-items"
              isDropDisabled={isFilteringActive}
            >
              {(droppableProvided) => (
                <div
                  className="md:hidden space-y-6"
                  ref={getMergedRefCallback(mobileContainerRef, droppableProvided.innerRef)}
                  {...droppableProvided.droppableProps}
                >
                  {preparedItems.map(
                    ({
                      item,
                      index,
                      isPriority,
                      canMoveUp,
                      canMoveDown,
                      itemLabel,
                      isUnconfiguredFund,
                      canResetClaims,
                    }) => (
                      <MobileRegistryItemRow
                        key={item.id}
                        item={item}
                        index={index}
                        isPriority={isPriority}
                        canMoveUp={canMoveUp}
                        canMoveDown={canMoveDown}
                        isReorderDisabled={isFilteringActive}
                        itemLabel={itemLabel}
                        isUnconfiguredFund={isUnconfiguredFund}
                        canResetClaims={canResetClaims}
                        isUnclaimPending={pendingUnclaimItemId === item.id}
                        pendingContributorId={getRowScopedPendingContributorId(
                          item,
                          pendingContributorId
                        )}
                        onMoveItem={handleMoveItem}
                        onTogglePriority={handleTogglePriority}
                        onResetClaims={handleResetClaims}
                        onEditItem={handleEditItem}
                        onDeleteItem={handleDeleteItem}
                        onContributorAction={handleContributorAction}
                        onEditContributor={openEditContributor}
                        onDeleteContributor={handleDeleteContributor}
                      />
                    )
                  )}
                  {droppableProvided.placeholder}
                </div>
              )}
            </Droppable>
          </DragDropContext>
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
