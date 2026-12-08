import {
  hasWholeUnitInventory,
  isRegistryFundItem,
  isWholeUnitContributionAmount,
  projectGuestRegistryItem,
  projectGuestRegistryItems,
} from '../groupGiftingProjection';

describe('groupGiftingProjection', () => {
  it('identifies CASH_FUND and EXPERIENCE_FUND items', () => {
    expect(isRegistryFundItem({ itemType: 'CASH_FUND' })).toBe(true);
    expect(isRegistryFundItem({ itemType: 'EXPERIENCE_FUND' })).toBe(true);
    expect(isRegistryFundItem({ itemType: 'PHYSICAL' })).toBe(false);
    expect(isRegistryFundItem({ itemType: null })).toBe(false);
  });

  it('evaluates whole-unit inventory alignment in cents', () => {
    expect(hasWholeUnitInventory({ price: 300, amountContributed: 0 })).toBe(true);
    expect(hasWholeUnitInventory({ price: 300, amountContributed: 300 })).toBe(true);
    expect(hasWholeUnitInventory({ price: 149.99, amountContributed: 299.98 })).toBe(true);
    expect(hasWholeUnitInventory({ price: 300, amountContributed: 75 })).toBe(false);
    expect(hasWholeUnitInventory({ price: 0, amountContributed: 50 })).toBe(false);
  });

  it('validates whole-unit contribution amounts', () => {
    expect(isWholeUnitContributionAmount(300, 300)).toBe(true);
    expect(isWholeUnitContributionAmount(150, 300)).toBe(true);
    expect(isWholeUnitContributionAmount(300, 150)).toBe(false);
    expect(isWholeUnitContributionAmount(300, 450)).toBe(false);
    expect(isWholeUnitContributionAmount(300, 0)).toBe(false);
  });

  it('passes items through unchanged when groupGiftingEnabled is true', () => {
    const fund = {
      id: 'fund-1',
      itemType: 'CASH_FUND',
      isGroupGift: true,
      price: 500,
      amountContributed: 100,
      paymentHandle: '@couple',
      paymentHandleType: 'Venmo',
    };
    expect(projectGuestRegistryItem(fund, true)).toBe(fund);
    expect(projectGuestRegistryItems([fund], true)).toEqual([fund]);
  });

  it('filters funds and fractional group gifts and projects whole-unit physical items when disabled', () => {
    const cashFund = {
      id: 'fund-1',
      itemType: 'CASH_FUND',
      isGroupGift: true,
      price: 1000,
      amountContributed: 0,
      paymentHandle: '@couple',
      paymentHandleType: 'Venmo',
    };
    const experienceFund = {
      id: 'fund-2',
      itemType: 'EXPERIENCE_FUND',
      isGroupGift: true,
      price: 500,
      amountContributed: 0,
      paymentHandle: '@couple',
      paymentHandleType: 'Venmo',
    };
    const fractionalPhysical = {
      id: 'phys-partial',
      itemType: 'PHYSICAL',
      isGroupGift: true,
      price: 300,
      amountContributed: 75,
      paymentHandle: '@couple',
      paymentHandleType: 'Venmo',
    };
    const wholeUnitPhysicalGroup = {
      id: 'phys-whole',
      itemType: 'PHYSICAL',
      isGroupGift: true,
      price: 300,
      amountContributed: 0,
      paymentHandle: '@couple',
      paymentHandleType: 'Venmo',
    };

    expect(projectGuestRegistryItem(cashFund, false)).toBeNull();
    expect(projectGuestRegistryItem(experienceFund, false)).toBeNull();
    expect(projectGuestRegistryItem(fractionalPhysical, false)).toBeNull();

    const projected = projectGuestRegistryItems(
      [cashFund, experienceFund, fractionalPhysical, wholeUnitPhysicalGroup],
      false
    );
    expect(projected).toEqual([
      {
        ...wholeUnitPhysicalGroup,
        isGroupGift: false,
        paymentHandle: null,
        paymentHandleType: null,
      },
    ]);
  });
});
