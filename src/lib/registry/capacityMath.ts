// Pure, zero-Node registry capacity, unit-counting, and contributor-status math shared
// across guest utilities, admin controls, static-export demo mode, and server ledger checks.

export type NormalizedContributorStatus = 'RESERVED' | 'CONFIRMED' | 'CANCELLED' | 'REFUNDED';

interface CapacityQuantityItemLike {
  quantity?: number | null;
  itemType?: string | null;
}

interface CapacityTargetItemLike extends CapacityQuantityItemLike {
  price?: number | null;
}

interface CapacityContributorLike {
  status?: unknown;
  amount?: number | string | null;
  refundedAmount?: number | string | null;
  unitCount?: number | null;
  name?: string | null;
  date?: Date | string | number | null;
}

interface CapacityContributorSourceLike {
  contributors?: ReadonlyArray<CapacityContributorLike | null | undefined> | null;
  amountContributed?: number | string | null;
}

interface CapacityItemLike extends CapacityTargetItemLike, CapacityContributorSourceLike {
  isGroupGift?: boolean | null;
  purchased?: boolean | null;
}

interface ContributorCapacitySummary {
  activeNetCents: number;
  legacyNetCents: number;
  persistedUnits: number;
  hasPersistedUnitRows: boolean;
  hasLegacyRows: boolean;
  hasMaskedLegacyRows: boolean;
  hasContributorRows: boolean;
  activeNames: string[];
}

interface ItemCapacity {
  isFund: boolean;
  isGroupGift: boolean;
  unitPriceCents: number;
  requestedUnits: number;
  totalTargetCents: number;
  contributedCents: number;
  summary: ContributorCapacitySummary;
  activeClaimedUnits: number;
  claimedUnits: number;
  remainingUnits: number;
  openRemainingCents: number;
  remainingCents: number;
  wholeUnitRemainingCents: number;
}

interface GroupGiftLockOptions {
  targetPrice?: number | null;
  requireCurrentGroupGift?: boolean;
}

function isFundItemType(itemType?: string | null): boolean {
  return itemType === 'CASH_FUND' || itemType === 'EXPERIENCE_FUND';
}

function parseTimestamp(dateValue: Date | string | number | null | undefined): number {
  if (dateValue === null || dateValue === undefined) {
    return 0;
  }
  const timestamp =
    dateValue instanceof Date ? dateValue.getTime() : new Date(dateValue).getTime();
  return Number.isFinite(timestamp) ? timestamp : 0;
}

/**
 * Normalizes a raw contributor status string by trimming whitespace and uppercasing.
 * Recognizes RESERVED, CONFIRMED, CANCELLED, and REFUNDED; defaults unknown values to CONFIRMED.
 */
export function normalizeContributorStatus(rawStatus: unknown): NormalizedContributorStatus {
  const normalized = typeof rawStatus === 'string' ? rawStatus.trim().toUpperCase() : 'CONFIRMED';
  if (
    normalized === 'RESERVED' ||
    normalized === 'CONFIRMED' ||
    normalized === 'CANCELLED' ||
    normalized === 'REFUNDED'
  ) {
    return normalized;
  }
  return 'CONFIRMED';
}

/**
 * Returns true when a contributor status represents an active claim/contribution
 * (RESERVED or CONFIRMED after normalization).
 */
export function isActiveContributorStatus(rawStatus: unknown): boolean {
  const status = normalizeContributorStatus(rawStatus);
  return status === 'RESERVED' || status === 'CONFIRMED';
}

/**
 * Returns normalized requested unit count (cash/experience funds always have quantity 1).
 */
export function getNormalizedItemQuantity(item: CapacityQuantityItemLike): number {
  if (isFundItemType(item.itemType)) {
    return 1;
  }
  const raw =
    typeof item.quantity === 'number' && Number.isFinite(item.quantity)
      ? Math.floor(item.quantity)
      : 1;
  return Math.max(1, raw);
}

/**
 * Returns total target capacity in cents (`unitPriceCents * requestedUnits`).
 */
export function getItemTotalTargetCents(item: CapacityTargetItemLike): number {
  const price = typeof item.price === 'number' && Number.isFinite(item.price) ? item.price : 0;
  return Math.round(price * 100) * getNormalizedItemQuantity(item);
}

/**
 * Performs a single pass over contributor rows to summarize active net cents,
 * legacy dollar-only net cents, persisted unit counts, masked row presence,
 * and date-sorted active contributor names.
 */
export function summarizeContributorCapacity(
  item: CapacityContributorSourceLike
): ContributorCapacitySummary {
  if (!Array.isArray(item.contributors)) {
    const fallbackCents = Math.max(0, Math.round((Number(item.amountContributed) || 0) * 100));
    return {
      activeNetCents: fallbackCents,
      legacyNetCents: fallbackCents,
      persistedUnits: 0,
      hasPersistedUnitRows: false,
      hasLegacyRows: false,
      hasMaskedLegacyRows: false,
      hasContributorRows: false,
      activeNames: [],
    };
  }

  let activeNetCents = 0;
  let legacyNetCents = 0;
  let persistedUnits = 0;
  let hasPersistedUnitRows = false;
  let hasLegacyRows = false;
  let hasMaskedLegacyRows = false;
  const activeNameEntries: Array<{ name: string; timestamp: number; index: number }> = [];

  for (let index = 0; index < item.contributors.length; index += 1) {
    const contributor = item.contributors[index];
    if (!contributor) {
      continue;
    }

    if (!isActiveContributorStatus(contributor.status)) {
      continue;
    }

    const hasNumericAmount =
      typeof contributor.amount === 'number' && Number.isFinite(contributor.amount);
    const grossCents = hasNumericAmount ? Math.max(0, Math.round(contributor.amount as number * 100)) : 0;
    const refundedCents = Math.max(
      0,
      Math.round((Number(contributor.refundedAmount) || 0) * 100)
    );
    const netCents = hasNumericAmount ? Math.max(0, grossCents - refundedCents) : 0;

    activeNetCents += netCents;

    const unitCount = contributor.unitCount;
    if (typeof unitCount === 'number' && Number.isInteger(unitCount) && unitCount > 0) {
      hasPersistedUnitRows = true;
      persistedUnits += unitCount;
    } else {
      hasLegacyRows = true;
      if (hasNumericAmount) {
        legacyNetCents += netCents;
      } else {
        hasMaskedLegacyRows = true;
      }
    }

    if (netCents > 0 && typeof contributor.name === 'string' && contributor.name.trim()) {
      activeNameEntries.push({
        name: contributor.name.trim(),
        timestamp: parseTimestamp(contributor.date),
        index,
      });
    }
  }

  activeNameEntries.sort((a, b) => a.timestamp - b.timestamp || a.index - b.index);

  return {
    activeNetCents,
    legacyNetCents,
    persistedUnits,
    hasPersistedUnitRows,
    hasLegacyRows,
    hasMaskedLegacyRows,
    hasContributorRows: item.contributors.length > 0,
    activeNames: activeNameEntries.map((entry) => entry.name),
  };
}

/**
 * Computes normalized item unit capacity and remaining balances in cents across
 * guest views, admin views, contribution validation, and ledger recomputation.
 */
export function computeItemCapacity(item: CapacityItemLike): ItemCapacity {
  const isFund = isFundItemType(item.itemType);
  const isGroupGift = Boolean(isFund || item.isGroupGift);
  const price = typeof item.price === 'number' && Number.isFinite(item.price) ? item.price : 0;
  const unitPriceCents = Math.round(price * 100);
  const requestedUnits = getNormalizedItemQuantity(item);
  const totalTargetCents = unitPriceCents * requestedUnits;
  const contributedCents = Math.max(0, Math.round((Number(item.amountContributed) || 0) * 100));
  const summary = summarizeContributorCapacity(item);

  const hasAuthoritativeUnmaskedRows =
    summary.hasContributorRows && !summary.hasMaskedLegacyRows;
  const activeClaimedUnits =
    summary.hasPersistedUnitRows || hasAuthoritativeUnmaskedRows
      ? summary.persistedUnits +
        (unitPriceCents > 0 ? Math.floor(summary.legacyNetCents / unitPriceCents) : 0)
      : unitPriceCents > 0
        ? Math.floor(contributedCents / unitPriceCents)
        : 0;

  const claimedUnits = item.purchased
    ? requestedUnits
    : Math.min(requestedUnits, activeClaimedUnits);
  const remainingUnits = item.purchased ? 0 : Math.max(0, requestedUnits - claimedUnits);

  const effectiveContributedCents = hasAuthoritativeUnmaskedRows
    ? summary.activeNetCents
    : contributedCents;

  const openRemainingCents =
    !isFund && unitPriceCents > 0 && summary.hasPersistedUnitRows && !summary.hasMaskedLegacyRows
      ? isGroupGift
        ? Math.max(
          0,
          Math.max(0, requestedUnits - summary.persistedUnits) * unitPriceCents -
            summary.legacyNetCents
        )
        : Math.max(0, requestedUnits - activeClaimedUnits) * unitPriceCents
      : Math.max(0, totalTargetCents - effectiveContributedCents);

  const remainingCents = item.purchased ? 0 : openRemainingCents;
  const wholeUnitRemainingCents = item.purchased ? 0 : remainingUnits * unitPriceCents;

  return {
    isFund,
    isGroupGift,
    unitPriceCents,
    requestedUnits,
    totalTargetCents,
    contributedCents,
    summary,
    activeClaimedUnits,
    claimedUnits,
    remainingUnits,
    openRemainingCents,
    remainingCents,
    wholeUnitRemainingCents,
  };
}

/**
 * Evaluates the fractional divisibility guardrail shared by the admin UI and server
 * mutation checks. Returns true when active dollar-only (legacy/custom) contributions
 * do not divide evenly into whole units at the target unit price.
 */
export function isGroupGiftModeLocked(
  item: CapacityItemLike,
  options?: GroupGiftLockOptions
): boolean {
  const requireCurrentGroupGift = options?.requireCurrentGroupGift ?? true;
  if (requireCurrentGroupGift) {
    if (isFundItemType(item.itemType) || !item.isGroupGift) {
      return false;
    }
  }

  const rawPrice = options?.targetPrice !== undefined ? options.targetPrice : item.price;
  const price = typeof rawPrice === 'number' && Number.isFinite(rawPrice) ? rawPrice : 0;
  const unitPriceCents = Math.round(price * 100);
  const summary = summarizeContributorCapacity(item);
  const fallbackContributedCents = Math.max(
    0,
    Math.round((Number(item.amountContributed) || 0) * 100)
  );

  // Only check dollar-only (legacy/custom) contributions for whole-unit divisibility;
  // persisted unitCount claims remain whole units across price edits.
  const dollarOnlyContributedCents = summary.hasContributorRows
    ? summary.legacyNetCents
    : fallbackContributedCents;

  return (
    dollarOnlyContributedCents > 0 &&
    (unitPriceCents <= 0 || dollarOnlyContributedCents % unitPriceCents !== 0)
  );
}
