// Centralized status and multi-quantity capacity logic for registry items
import {
  computeItemCapacity,
  getItemTotalTargetCents,
} from '@/lib/registry/capacityMath';
import type { RegistryItem } from '../types';

/**
 * @typedef {'available' | 'claimed' | 'fullyFunded'} RegistryItemStatus
 * @description Represents the possible statuses of a registry item.
 */
type RegistryItemStatus = 'available' | 'claimed' | 'fullyFunded';

/**
 * Returns total target capacity in dollars (`price * quantity`).
 */
export function getItemTotalTargetAmount(
  item: Pick<RegistryItem, 'price' | 'quantity'> & { itemType?: RegistryItem['itemType'] }
): number {
  return getItemTotalTargetCents(item) / 100;
}

type UnitCountContributorLike = {
  status?: string | null;
  amount?: number | string | null;
  refundedAmount?: number | string | null;
  unitCount?: number | null;
};

type RegistryStatusItemLike = Pick<RegistryItem, 'price' | 'quantity' | 'amountContributed'> & {
  itemType?: RegistryItem['itemType'];
  isGroupGift?: RegistryItem['isGroupGift'];
  purchased?: RegistryItem['purchased'];
  contributors?: UnitCountContributorLike[] | null;
};

/**
 * Returns remaining unfunded/unclaimed balance in dollars.
 */
export function getItemRemainingAmount(item: RegistryStatusItemLike): number {
  return computeItemCapacity(item).remainingCents / 100;
}

/**
 * Computes requested, claimed, and remaining unit counts for multi-quantity items.
 */
export function getItemUnitCounts(
  item: Pick<RegistryItem, 'price' | 'quantity' | 'amountContributed' | 'purchased'> & {
    itemType?: RegistryItem['itemType'];
    isGroupGift?: RegistryItem['isGroupGift'];
    contributors?: UnitCountContributorLike[] | null;
  }
): {
  requestedUnits: number;
  claimedUnits: number;
  remainingUnits: number;
} {
  const { requestedUnits, claimedUnits, remainingUnits } = computeItemCapacity(item);
  return {
    requestedUnits,
    claimedUnits,
    remainingUnits,
  };
}

/**
 * @function getRegistryItemStatus
 * @description Determines the status of a registry item based on its properties.
 * @param {RegistryItem} item - The registry item to evaluate.
 * @returns {RegistryItemStatus} The calculated status of the item.
 */
export function getRegistryItemStatus(item: RegistryItem): RegistryItemStatus {
  if (item.purchased) {
    if (item.isGroupGift) {
      return 'fullyFunded';
    }
    return 'claimed';
  }
  return 'available';
}
