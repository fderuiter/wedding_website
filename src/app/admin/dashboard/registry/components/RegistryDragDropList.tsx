'use client';

import React, { memo, useCallback } from 'react';
import {
  DragDropContext,
  Droppable,
  Draggable,
  type DraggableProvidedDragHandleProps,
  type DropResult,
} from '@hello-pangea/dnd';
import {
  ContributorLifecycleBadge,
  getItemRemainingAmount,
  getItemTotalTargetAmount,
  getItemUnitCounts,
  getPaymentDescriptor,
  type RegistryItem,
} from '@/features/registry';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/Table';
import { formatCurrency, formatDate } from '@/utils/intl';
import {
  isActiveContributorStatus,
  isGroupGiftModeLocked,
  normalizeContributorStatus,
} from '@/lib/registry/capacityMath';

export type RegistryLayoutVariant = 'desktop' | 'mobile';
export type AdminContributorEntry = RegistryItem['contributors'][number];

export interface PreparedRegistryItem {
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

export interface RegistryDropResult {
  source: { index: number };
  destination?: { index: number } | null;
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
        const normalizedStatus = normalizeContributorStatus(c.status);
        const isInactive = !isActiveContributorStatus(normalizedStatus);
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

  const isGroupModeLocked = isGroupGiftModeLocked(item);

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

interface RegistryDragDropListProps {
  layoutVariant: RegistryLayoutVariant;
  preparedItems: PreparedRegistryItem[];
  isFilteringActive: boolean;
  desktopContainerRef: React.RefObject<HTMLTableSectionElement | null>;
  mobileContainerRef: React.RefObject<HTMLDivElement | null>;
  pendingUnclaimItemId: string | null;
  pendingContributorId: string | null;
  onDragEnd: (_result: RegistryDropResult) => Promise<void> | void;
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

const RegistryDragDropList = memo(function RegistryDragDropList({
  layoutVariant,
  preparedItems,
  isFilteringActive,
  desktopContainerRef,
  mobileContainerRef,
  pendingUnclaimItemId,
  pendingContributorId,
  onDragEnd,
  onMoveItem,
  onTogglePriority,
  onResetClaims,
  onEditItem,
  onDeleteItem,
  onContributorAction,
  onEditContributor,
  onDeleteContributor,
}: RegistryDragDropListProps) {
  const handleDragEnd = useCallback(
    (result: DropResult) => {
      void onDragEnd(result);
    },
    [onDragEnd]
  );

  if (layoutVariant === 'desktop') {
    return (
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
                          onMoveItem={onMoveItem}
                          onTogglePriority={onTogglePriority}
                          onResetClaims={onResetClaims}
                          onEditItem={onEditItem}
                          onDeleteItem={onDeleteItem}
                          onContributorAction={onContributorAction}
                          onEditContributor={onEditContributor}
                          onDeleteContributor={onDeleteContributor}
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
    );
  }

  return (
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
                  onMoveItem={onMoveItem}
                  onTogglePriority={onTogglePriority}
                  onResetClaims={onResetClaims}
                  onEditItem={onEditItem}
                  onDeleteItem={onDeleteItem}
                  onContributorAction={onContributorAction}
                  onEditContributor={onEditContributor}
                  onDeleteContributor={onDeleteContributor}
                />
              )
            )}
            {droppableProvided.placeholder}
          </div>
        )}
      </Droppable>
    </DragDropContext>
  );
});

export default RegistryDragDropList;
