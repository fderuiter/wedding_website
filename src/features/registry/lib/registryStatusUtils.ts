// Centralized status and multi-quantity capacity logic for registry items
import { RegistryItem } from '../types';

/**
 * @typedef {'available' | 'claimed' | 'fullyFunded'} RegistryItemStatus
 * @description Represents the possible statuses of a registry item.
 */
type RegistryItemStatus = 'available' | 'claimed' | 'fullyFunded';

/**
 * Returns normalized requested unit count (cash/experience funds always have quantity 1).
 */
function getItemQuantity(
  item: Pick<RegistryItem, 'quantity'> & { itemType?: RegistryItem['itemType'] }
): number {
  if (item.itemType === 'CASH_FUND' || item.itemType === 'EXPERIENCE_FUND') {
    return 1;
  }
  const raw = typeof item.quantity === 'number' && Number.isFinite(item.quantity) ? Math.floor(item.quantity) : 1;
  return Math.max(1, raw);
}

/**
 * Returns total target capacity in cents (`unitPriceCents * quantity`).
 */
function getItemTotalTargetCents(
  item: Pick<RegistryItem, 'price' | 'quantity'> & { itemType?: RegistryItem['itemType'] }
): number {
  return Math.round(item.price * 100) * getItemQuantity(item);
}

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

function summarizeItemContributorUnits(item: RegistryStatusItemLike): {
  hasPersistedUnitRows: boolean;
  persistedUnits: number;
  hasLegacyRows: boolean;
  hasMaskedLegacyRows: boolean;
  legacyNetCents: number;
} {
  if (!Array.isArray(item.contributors) || item.contributors.length === 0) {
    return {
      hasPersistedUnitRows: false,
      persistedUnits: 0,
      hasLegacyRows: false,
      hasMaskedLegacyRows: false,
      legacyNetCents: 0,
    };
  }

  let hasPersistedUnitRows = false;
  let persistedUnits = 0;
  let hasLegacyRows = false;
  let hasMaskedLegacyRows = false;
  let legacyNetCents = 0;

  for (const contributor of item.contributors) {
    if (!contributor) continue;
    const status =
      typeof contributor.status === 'string' ? contributor.status.trim().toUpperCase() : 'CONFIRMED';
    if (status === 'CANCELLED' || status === 'REFUNDED') {
      continue;
    }

    if (
      typeof contributor.unitCount === 'number' &&
      Number.isInteger(contributor.unitCount) &&
      contributor.unitCount > 0
    ) {
      hasPersistedUnitRows = true;
      persistedUnits += contributor.unitCount;
      continue;
    }

    hasLegacyRows = true;
    if (typeof contributor.amount === 'number' && Number.isFinite(contributor.amount)) {
      const grossCents = Math.max(0, Math.round(contributor.amount * 100));
      const refundedCents = Math.max(
        0,
        Math.round((Number(contributor.refundedAmount) || 0) * 100)
      );
      legacyNetCents += Math.max(0, grossCents - refundedCents);
    } else {
      hasMaskedLegacyRows = true;
    }
  }

  return {
    hasPersistedUnitRows,
    persistedUnits,
    hasLegacyRows,
    hasMaskedLegacyRows,
    legacyNetCents,
  };
}

/**
 * Returns remaining unfunded/unclaimed balance in cents.
 */
function getItemRemainingCents(item: RegistryStatusItemLike): number {
  if (item.purchased) {
    return 0;
  }

  const isFund = item.itemType === 'CASH_FUND' || item.itemType === 'EXPERIENCE_FUND';
  const requestedUnits = getItemQuantity(item);
  const unitPriceCents = Math.round(item.price * 100);

  if (!isFund && unitPriceCents > 0) {
    const summary = summarizeItemContributorUnits(item);
    if (summary.hasPersistedUnitRows && !summary.hasMaskedLegacyRows) {
      const openUnits = Math.max(0, requestedUnits - summary.persistedUnits);
      const openUnitsCents = openUnits * unitPriceCents;
      return item.isGroupGift
        ? Math.max(0, openUnitsCents - summary.legacyNetCents)
        : openUnitsCents;
    }
  }

  const contributedCents = Math.round((item.amountContributed || 0) * 100);
  return Math.max(0, getItemTotalTargetCents(item) - contributedCents);
}

/**
 * Returns remaining unfunded/unclaimed balance in dollars.
 */
export function getItemRemainingAmount(item: RegistryStatusItemLike): number {
  return getItemRemainingCents(item) / 100;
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
  const requestedUnits = getItemQuantity(item);
  if (item.purchased) {
    return {
      requestedUnits,
      claimedUnits: requestedUnits,
      remainingUnits: 0,
    };
  }
  const unitPriceCents = Math.round(item.price * 100);
  const summary = summarizeItemContributorUnits(item);

  if (summary.hasPersistedUnitRows || (summary.hasLegacyRows && !summary.hasMaskedLegacyRows)) {
    const legacyUnits =
      unitPriceCents > 0 ? Math.floor(summary.legacyNetCents / unitPriceCents) : 0;
    const claimedUnits = Math.min(requestedUnits, summary.persistedUnits + legacyUnits);
    const remainingUnits = Math.max(0, requestedUnits - claimedUnits);
    return {
      requestedUnits,
      claimedUnits,
      remainingUnits,
    };
  }

  if (unitPriceCents <= 0) {
    return {
      requestedUnits,
      claimedUnits: 0,
      remainingUnits: requestedUnits,
    };
  }
  const contributedCents = Math.round((item.amountContributed || 0) * 100);
  const claimedUnits = Math.min(requestedUnits, Math.floor(contributedCents / unitPriceCents));
  const remainingUnits = Math.max(0, requestedUnits - claimedUnits);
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
