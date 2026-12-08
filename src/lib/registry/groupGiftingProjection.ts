export interface GroupGiftingProjectableItem {
  itemType?: string | null;
  isGroupGift?: boolean | null;
  price?: number | null;
  amountContributed?: number | null;
  paymentHandle?: string | null;
  paymentHandleType?: string | null;
}

/**
 * Returns true when the registry item is a cash or experience fund.
 */
export function isRegistryFundItem(item: Pick<GroupGiftingProjectableItem, 'itemType'>): boolean {
  return item.itemType === 'CASH_FUND' || item.itemType === 'EXPERIENCE_FUND';
}

/**
 * Returns true when an item's contributed balance aligns cleanly to whole item units
 * (either zero contributions or an exact multiple of the unit price in cents).
 */
export function hasWholeUnitInventory(
  item: Pick<GroupGiftingProjectableItem, 'price' | 'amountContributed'>
): boolean {
  const unitPriceCents = Math.round((Number(item.price) || 0) * 100);
  const contributedCents = Math.round((Number(item.amountContributed) || 0) * 100);
  if (contributedCents <= 0) {
    return true;
  }
  return unitPriceCents > 0 && contributedCents % unitPriceCents === 0;
}

/**
 * Returns true when a submitted contribution amount equals one or more whole item units.
 */
export function isWholeUnitContributionAmount(price: number, amount: number): boolean {
  const unitPriceCents = Math.round((Number(price) || 0) * 100);
  const amountCents = Math.round((Number(amount) || 0) * 100);
  return unitPriceCents > 0 && amountCents >= unitPriceCents && amountCents % unitPriceCents === 0;
}

/**
 * Projects a registry item for guest responses when `groupGifting` is disabled:
 * - Excludes CASH_FUND and EXPERIENCE_FUND items (returns null).
 * - Excludes PHYSICAL group gifts that already carry fractional prior balances (returns null).
 * - Projects eligible PHYSICAL items to standard whole-unit claimable gifts (`isGroupGift: false`)
 *   and strips direct transfer payment handles so guest responses expose zero transfer handles.
 */
export function projectGuestRegistryItem<T extends GroupGiftingProjectableItem>(
  item: T,
  groupGiftingEnabled: boolean
): T | null {
  if (groupGiftingEnabled) {
    return item;
  }

  if (isRegistryFundItem(item)) {
    return null;
  }

  if (item.isGroupGift && !hasWholeUnitInventory(item)) {
    return null;
  }

  return {
    ...item,
    isGroupGift: false,
    paymentHandle: null,
    paymentHandleType: null,
  };
}

/**
 * Filters and projects a list of registry items for guest responses when `groupGifting` is disabled.
 */
export function projectGuestRegistryItems<T extends GroupGiftingProjectableItem>(
  items: T[],
  groupGiftingEnabled: boolean
): T[] {
  if (groupGiftingEnabled) {
    return items;
  }
  const projected: T[] = [];
  for (const item of items) {
    const next = projectGuestRegistryItem(item, false);
    if (next !== null) {
      projected.push(next);
    }
  }
  return projected;
}
