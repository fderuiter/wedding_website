import {
  computeItemCapacity,
  getItemTotalTargetCents,
  getNormalizedItemQuantity,
  isActiveContributorStatus,
  isGroupGiftModeLocked,
  normalizeContributorStatus,
  summarizeContributorCapacity,
  type NormalizedContributorStatus,
} from '../capacityMath';

describe('capacityMath', () => {
  describe('normalizeContributorStatus and isActiveContributorStatus', () => {
    it.each<[unknown, NormalizedContributorStatus, boolean]>([
      ['RESERVED', 'RESERVED', true],
      [' RESERVED ', 'RESERVED', true],
      ['\treserved\n', 'RESERVED', true],
      ['CONFIRMED', 'CONFIRMED', true],
      [' confirmed ', 'CONFIRMED', true],
      ['CANCELLED', 'CANCELLED', false],
      [' CANCELLED ', 'CANCELLED', false],
      ['  cancelled  ', 'CANCELLED', false],
      ['REFUNDED', 'REFUNDED', false],
      [' refunded ', 'REFUNDED', false],
      ['UNKNOWN_STATUS', 'CONFIRMED', true],
      ['PENDING', 'CONFIRMED', true],
      ['', 'CONFIRMED', true],
      ['   ', 'CONFIRMED', true],
      [null, 'CONFIRMED', true],
      [undefined, 'CONFIRMED', true],
      [42, 'CONFIRMED', true],
    ])(
      'normalizes %p to %s (active=%s)',
      (rawStatus, expectedStatus, expectedActive) => {
        expect(normalizeContributorStatus(rawStatus)).toBe(expectedStatus);
        expect(isActiveContributorStatus(rawStatus)).toBe(expectedActive);
      }
    );
  });

  describe('getNormalizedItemQuantity and getItemTotalTargetCents', () => {
    it('always returns quantity 1 for CASH_FUND and EXPERIENCE_FUND', () => {
      expect(getNormalizedItemQuantity({ itemType: 'CASH_FUND', quantity: 5 })).toBe(1);
      expect(getNormalizedItemQuantity({ itemType: 'EXPERIENCE_FUND', quantity: 3 })).toBe(1);
      expect(getItemTotalTargetCents({ itemType: 'CASH_FUND', price: 250, quantity: 5 })).toBe(
        25000
      );
      expect(
        getItemTotalTargetCents({ itemType: 'EXPERIENCE_FUND', price: 199.99, quantity: 4 })
      ).toBe(19999);
    });

    it('floors positive physical quantities and clamps invalid values to 1', () => {
      expect(getNormalizedItemQuantity({ itemType: 'PHYSICAL', quantity: 4.9 })).toBe(4);
      expect(getNormalizedItemQuantity({ itemType: 'PHYSICAL', quantity: 0 })).toBe(1);
      expect(getNormalizedItemQuantity({ itemType: 'PHYSICAL', quantity: -2 })).toBe(1);
      expect(getNormalizedItemQuantity({ itemType: 'PHYSICAL', quantity: Number.NaN })).toBe(1);
      expect(getNormalizedItemQuantity({ itemType: 'PHYSICAL', quantity: null })).toBe(1);
      expect(getItemTotalTargetCents({ itemType: 'PHYSICAL', price: 45.5, quantity: 3 })).toBe(
        13650
      );
    });
  });

  describe('summarizeContributorCapacity', () => {
    it('falls back to amountContributed when contributors array is missing', () => {
      expect(summarizeContributorCapacity({ amountContributed: 75.5 })).toEqual({
        activeNetCents: 7550,
        legacyNetCents: 7550,
        persistedUnits: 0,
        hasPersistedUnitRows: false,
        hasLegacyRows: false,
        hasMaskedLegacyRows: false,
        hasContributorRows: false,
        activeNames: [],
      });
    });

    it('returns zeroed summary when contributors is an empty array', () => {
      expect(summarizeContributorCapacity({ contributors: [], amountContributed: 75 })).toEqual({
        activeNetCents: 0,
        legacyNetCents: 0,
        persistedUnits: 0,
        hasPersistedUnitRows: false,
        hasLegacyRows: false,
        hasMaskedLegacyRows: false,
        hasContributorRows: false,
        activeNames: [],
      });
    });

    it('aggregates persisted, legacy, masked, refunded, and padded-status rows in a single pass without mutating input', () => {
      const contributors = [
        {
          name: '  Later Guest ',
          status: ' RESERVED ',
          amount: 100,
          refundedAmount: 25,
          unitCount: null,
          date: '2026-06-15T12:00:00Z',
        },
        {
          name: 'Earlier Guest',
          status: 'UNKNOWN_LEGACY',
          amount: 100,
          refundedAmount: 0,
          unitCount: 2,
          date: '2026-06-10T12:00:00Z',
        },
        {
          name: 'Cancelled Guest',
          status: ' CANCELLED ',
          amount: 500,
          refundedAmount: 0,
          unitCount: 3,
          date: '2026-06-01T12:00:00Z',
        },
        {
          name: 'Refunded Guest',
          status: ' refunded ',
          amount: 200,
          refundedAmount: 0,
          unitCount: null,
          date: '2026-06-02T12:00:00Z',
        },
        {
          name: 'Anonymous',
          status: null,
          amount: 'Anonymous',
          unitCount: null,
          date: 'Anonymous',
        },
      ];
      const snapshot = contributors.map((c) => c.name);

      const summary = summarizeContributorCapacity({ contributors, amountContributed: 175 });

      expect(contributors.map((c) => c.name)).toEqual(snapshot);
      expect(summary).toEqual({
        activeNetCents: 17500,
        legacyNetCents: 7500,
        persistedUnits: 2,
        hasPersistedUnitRows: true,
        hasLegacyRows: true,
        hasMaskedLegacyRows: true,
        hasContributorRows: true,
        activeNames: ['Earlier Guest', 'Later Guest'],
      });
    });
  });

  describe('computeItemCapacity and isGroupGiftModeLocked', () => {
    it('computes whole-unit remaining cents and preserves unit counts across price edits', () => {
      const capacity = computeItemCapacity({
        price: 55,
        quantity: 4,
        itemType: 'PHYSICAL',
        isGroupGift: false,
        purchased: false,
        amountContributed: 100,
        contributors: [
          {
            status: 'CONFIRMED',
            amount: 100,
            refundedAmount: 0,
            unitCount: 2,
          },
        ],
      });

      expect(capacity.requestedUnits).toBe(4);
      expect(capacity.activeClaimedUnits).toBe(2);
      expect(capacity.claimedUnits).toBe(2);
      expect(capacity.remainingUnits).toBe(2);
      expect(capacity.remainingCents).toBe(11000);
      expect(capacity.wholeUnitRemainingCents).toBe(11000);
    });

    it('subtracts legacy dollar contributions from open unit cents on mixed group gifts', () => {
      const item = {
        price: 50,
        quantity: 4,
        itemType: 'PHYSICAL',
        isGroupGift: true,
        purchased: false,
        amountContributed: 125,
        contributors: [
          { status: ' RESERVED ', amount: 100, refundedAmount: 0, unitCount: 2 },
          { status: 'CUSTOM_LEGACY', amount: 25, refundedAmount: 0, unitCount: null },
          { status: ' CANCELLED ', amount: 50, refundedAmount: 0, unitCount: 1 },
          { status: ' refunded ', amount: 30, refundedAmount: 0, unitCount: null },
        ],
      };

      const capacity = computeItemCapacity(item);
      expect(capacity.claimedUnits).toBe(2);
      expect(capacity.remainingUnits).toBe(2);
      expect(capacity.remainingCents).toBe(7500);
      expect(isGroupGiftModeLocked(item)).toBe(true);
      expect(isGroupGiftModeLocked(item, { targetPrice: 25 })).toBe(false);
    });

    it('falls back to amountContributed for masked legacy rows', () => {
      const capacity = computeItemCapacity({
        price: 50,
        quantity: 4,
        itemType: 'PHYSICAL',
        isGroupGift: true,
        purchased: false,
        amountContributed: 100,
        contributors: [
          { status: undefined, amount: 'Anonymous', unitCount: null },
        ],
      });

      expect(capacity.summary.hasMaskedLegacyRows).toBe(true);
      expect(capacity.claimedUnits).toBe(2);
      expect(capacity.remainingUnits).toBe(2);
      expect(capacity.remainingCents).toBe(10000);
    });

    it('does not lock group mode when only persisted unit rows or evenly divisible legacy rows exist', () => {
      const persistedOnly = {
        price: 55,
        quantity: 3,
        itemType: 'PHYSICAL',
        isGroupGift: true,
        amountContributed: 100,
        contributors: [
          { status: 'CONFIRMED', amount: 100, refundedAmount: 0, unitCount: 2 },
        ],
      };
      expect(isGroupGiftModeLocked(persistedOnly)).toBe(false);

      const divisibleLegacy = {
        price: 50,
        quantity: 3,
        itemType: 'PHYSICAL',
        isGroupGift: true,
        amountContributed: 100,
        contributors: [
          { status: ' RESERVED ', amount: 100, refundedAmount: 0, unitCount: null },
          { status: ' CANCELLED ', amount: 25, refundedAmount: 0, unitCount: null },
        ],
      };
      expect(isGroupGiftModeLocked(divisibleLegacy)).toBe(false);
    });
  });
});
