import {
  getItemRemainingAmount,
  getItemTotalTargetAmount,
  getItemUnitCounts,
  getRegistryItemStatus,
} from '../registryStatusUtils';
import { RegistryItem } from '@/features/registry';
import { createMockMedia } from '@/testing/factories/mediaFactory';
import { createMockRegistryItem } from '@/testing/factories/registryFactory';

describe('getRegistryItemStatus', () => {
  const baseItem: RegistryItem = createMockRegistryItem({
    id: '1',
    name: 'Generic Item',
    description: 'desc',
    category: 'General',
    price: 100,
    image: createMockMedia({ url: '/image.jpg', altText: 'Generic Item' }),
    vendorUrl: null,
    quantity: 1,
    isGroupGift: false,
    purchased: false,
    amountContributed: 0,
    contributors: [],
  });

  it('returns "available" when item not purchased', () => {
    const status = getRegistryItemStatus(baseItem);
    expect(status).toBe('available');
  });

  it('returns "claimed" for purchased single items', () => {
    const status = getRegistryItemStatus({ ...baseItem, purchased: true });
    expect(status).toBe('claimed');
  });

  it('returns "fullyFunded" for purchased group gifts', () => {
    const status = getRegistryItemStatus({ ...baseItem, purchased: true, isGroupGift: true });
    expect(status).toBe('fullyFunded');
  });
});

describe('registryStatusUtils capacity delegation', () => {
  it('computes total target amount with quantity 1 for funds and floored quantity for physical items', () => {
    expect(getItemTotalTargetAmount({ price: 150, quantity: 4, itemType: 'CASH_FUND' })).toBe(150);
    expect(getItemTotalTargetAmount({ price: 75, quantity: 3, itemType: 'PHYSICAL' })).toBe(225);
  });

  it('handles whitespace-padded, unknown, null, and undefined statuses consistently', () => {
    const item = {
      price: 50,
      quantity: 5,
      itemType: 'PHYSICAL' as const,
      isGroupGift: true,
      purchased: false,
      amountContributed: 150,
      contributors: [
        { status: ' CANCELLED ', amount: 100, refundedAmount: 0, unitCount: 2 },
        { status: ' refunded ', amount: 50, refundedAmount: 0, unitCount: null },
        { status: ' RESERVED ', amount: 50, refundedAmount: 0, unitCount: 1 },
        { status: 'LEGACY_UNKNOWN', amount: 50, refundedAmount: 0, unitCount: null },
        { status: null, amount: 25, refundedAmount: 0, unitCount: null },
        { status: undefined, amount: 25, refundedAmount: 0, unitCount: null },
      ],
    };

    expect(getItemUnitCounts(item)).toEqual({
      requestedUnits: 5,
      claimedUnits: 3,
      remainingUnits: 2,
    });
    expect(getItemRemainingAmount(item)).toBe(100);
  });

  it('falls back to amountContributed for masked legacy rows and respects persisted unit counts', () => {
    const maskedLegacyItem = {
      price: 50,
      quantity: 4,
      itemType: 'PHYSICAL' as const,
      isGroupGift: true,
      purchased: false,
      amountContributed: 100,
      contributors: [{ status: 'CONFIRMED', amount: 'Anonymous', unitCount: null }],
    };

    expect(getItemUnitCounts(maskedLegacyItem)).toEqual({
      requestedUnits: 4,
      claimedUnits: 2,
      remainingUnits: 2,
    });
    expect(getItemRemainingAmount(maskedLegacyItem)).toBe(100);
  });
});
