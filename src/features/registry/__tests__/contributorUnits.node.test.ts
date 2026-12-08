import { prisma } from '@/lib/prisma';
import {
  registryRepository,
  assertGroupGiftMutationAllowed,
  recomputeRegistryItemLedger,
} from '../repository';
import { getItemUnitCounts, getItemRemainingAmount } from '../lib/registryStatusUtils';
import {
  dispatchContributionNotifications,
  dispatchConfirmedContributionAlert,
} from '../notifications';
import type { RegistryItem } from '../types';

const mockSendEmail = jest.fn().mockResolvedValue({ success: true });
jest.mock('@/features/broadcast', () => ({
  MultiChannelMessagingProvider: jest.fn().mockImplementation(() => ({
    sendEmail: (...args: unknown[]) => mockSendEmail(...args),
  })),
  escapeHtmlEntities: (value: string) => value,
  sanitizeEmailSubject: (value: string) => value,
}));

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({
    coupleNames: 'Elena & Julian',
    contactEmail: 'couple@example.com',
    emailProvider: 'smtp',
    smtpHost: 'smtp.example.com',
    smtpPort: 587,
    smtpUser: 'user',
    smtpPass: 'pass',
    smtpFrom: 'no-reply@example.com',
  }),
}));

jest.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: jest.fn(),
    registryItem: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    contributor: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      count: jest.fn(),
    },
    appConfig: {
      findFirst: jest.fn(),
    },
    snapshotVersion: {
      create: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn(),
    },
  },
}));

describe('Persisted contributor units (Node / Ledger / Repository / Emails)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('AC1: Price edits preserve claimedUnits and purchased status', () => {
    const baseItem = (price: number): RegistryItem => ({
      id: 'item-towels',
      name: 'Plush Bath Towel Set',
      description: 'Organic cotton bath towels',
      category: 'Bath',
      price,
      quantity: 4,
      imageId: 'img-1',
      itemType: 'PHYSICAL',
      isGroupGift: false,
      isMostWanted: false,
      displayOrder: 0,
      isSample: false,
      purchased: false,
      amountContributed: 100,
      contributors: [
        {
          id: 'c-1',
          name: 'Alex Rivera',
          isPlusOne: false,
          amount: 100,
          refundedAmount: 0,
          unitCount: 2,
          status: 'CONFIRMED',
          coverFee: false,
          feeAmount: 0,
          date: new Date().toISOString(),
          thankYouStatus: 'Unsent',
          thankYouSentAt: null,
          transactionTimestamp: null,
        },
      ],
    });

    it.each([25, 55, 100])(
      'keeps claimedUnits=2, remainingUnits=2, and purchased=false when price changes to $%s',
      async (newPrice) => {
        const item = baseItem(newPrice);
        const counts = getItemUnitCounts(item);
        expect(counts).toEqual({
          requestedUnits: 4,
          claimedUnits: 2,
          remainingUnits: 2,
        });
        expect(getItemRemainingAmount(item)).toBe(2 * newPrice);

        const tx = {
          registryItem: {
            findUnique: jest.fn().mockResolvedValue({
              id: 'item-towels',
              price: newPrice,
              quantity: 4,
              isGroupGift: false,
              itemType: 'PHYSICAL',
              amountContributed: 100,
              purchased: false,
              contributors: [
                {
                  id: 'c-1',
                  amount: 100,
                  unitCount: 2,
                  refundedAmount: 0,
                  status: 'CONFIRMED',
                },
              ],
            }),
            update: jest.fn().mockImplementation(async ({ data }) => ({
              id: 'item-towels',
              ...data,
            })),
          },
        };
        const ledger = await recomputeRegistryItemLedger(tx, 'item-towels');
        expect(ledger?.purchased).toBe(false);
        expect(ledger?.amountContributed).toBe(100);
      }
    );

    it('falls back to dividing legacy unitCount=null dollar rows by price', () => {
      const legacyItem: RegistryItem = {
        id: 'item-legacy',
        name: 'Legacy Wine Glasses',
        description: 'Set of glasses',
        category: 'Kitchen',
        price: 50,
        quantity: 4,
        imageId: 'img-2',
        itemType: 'PHYSICAL',
        isGroupGift: false,
        isMostWanted: false,
        displayOrder: 0,
        isSample: false,
        purchased: false,
        amountContributed: 100,
        contributors: [
          {
            id: 'c-legacy',
            name: 'Legacy Guest',
            isPlusOne: false,
            amount: 100,
            refundedAmount: 0,
            unitCount: null,
            status: 'CONFIRMED',
            coverFee: false,
            feeAmount: 0,
            date: new Date().toISOString(),
            thankYouStatus: 'Unsent',
            thankYouSentAt: null,
            transactionTimestamp: null,
          },
        ],
      };
      expect(getItemUnitCounts(legacyItem)).toEqual({
        requestedUnits: 4,
        claimedUnits: 2,
        remainingUnits: 2,
      });
    });
  });

  describe('AC2: Remaining balance after price edit prevents stranded remainders', () => {
    it('allows claiming 1 remaining unit at $55 after an earlier $50 claim on a 2-unit item and marks purchased=true', async () => {
      const existingItem = {
        id: 'item-2unit',
        name: 'Linen Napkin Set',
        description: 'Organic linen napkins',
        category: 'Dining',
        imageId: 'img-2unit',
        price: 55,
        quantity: 2,
        itemType: 'PHYSICAL',
        isGroupGift: false,
        purchased: false,
        amountContributed: 50,
        contributors: [
          {
            id: 'c-first',
            name: 'First Guest',
            amount: 50,
            unitCount: 1,
            refundedAmount: 0,
            status: 'CONFIRMED',
            date: new Date(),
          },
        ],
      };

      const tx = {
        registryItem: {
          findUnique: jest.fn().mockResolvedValue(existingItem),
          update: jest.fn().mockImplementation(async ({ data }) => ({
            ...existingItem,
            amountContributed: data.amountContributed,
            purchased: data.purchased,
            image: null,
            contributors: [
              ...existingItem.contributors,
              { id: 'c-second', ...data.contributors.create },
            ],
          })),
        },
        snapshotVersion: {
          create: jest.fn(),
          findMany: jest.fn().mockResolvedValue([]),
          deleteMany: jest.fn(),
        },
      };
      (prisma.$transaction as jest.Mock).mockImplementation((cb) => cb(tx));

      const updated = await registryRepository.contributeToItem('item-2unit', {
        name: 'Second Guest',
        amount: 55,
        unitCount: 1,
      });

      expect(updated.purchased).toBe(true);
      expect(updated.amountContributed).toBe(105);
      expect(tx.registryItem.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            purchased: true,
            amountContributed: 105,
            contributors: {
              create: expect.objectContaining({
                amount: 55,
                unitCount: 1,
              }),
            },
          }),
        })
      );
    });
  });

  describe('AC3: Quantity floor & non-fractional unit claim guardrails', () => {
    it('throws HTTP 409 when lowering quantity below claimed units', () => {
      expect(() =>
        assertGroupGiftMutationAllowed(
          {
            price: 50,
            quantity: 4,
            isGroupGift: false,
            itemType: 'PHYSICAL',
            contributors: [
              {
                amount: 150,
                unitCount: 3,
                refundedAmount: 0,
                status: 'CONFIRMED',
              },
            ],
          },
          { quantity: 2 }
        )
      ).toThrow(/Cannot lower quantity to 2 because 3 units are already claimed/);

      try {
        assertGroupGiftMutationAllowed(
          {
            price: 50,
            quantity: 4,
            isGroupGift: false,
            itemType: 'PHYSICAL',
            contributors: [
              {
                amount: 150,
                unitCount: 3,
                refundedAmount: 0,
                status: 'CONFIRMED',
              },
            ],
          },
          { quantity: 2 }
        );
      } catch (err: unknown) {
        expect((err as { statusCode?: number }).statusCode).toBe(409);
      }
    });

    it('allows disabling isGroupGift and editing price when active claims have persisted unitCount', () => {
      expect(() =>
        assertGroupGiftMutationAllowed(
          {
            price: 50,
            quantity: 4,
            isGroupGift: true,
            itemType: 'PHYSICAL',
            contributors: [
              {
                amount: 100,
                unitCount: 2,
                refundedAmount: 0,
                status: 'CONFIRMED',
              },
            ],
          },
          { isGroupGift: false, price: 55 }
        )
      ).not.toThrow();
    });
  });

  describe('AC4: Confirmation and couple alert emails format unit counts', () => {
    it('includes formatted unit counts in guest confirmation and couple alert emails', async () => {
      const mockConfig = {
        coupleNames: 'Elena & Julian',
        contactEmail: 'couple@example.com',
        emailProvider: 'resend',
        resendApiKey: 're_test_123456',
        emailFromAddress: 'no-reply@example.com',
      };
      (prisma.contributor.update as jest.Mock).mockResolvedValue({});

      await dispatchContributionNotifications({
        itemId: 'item-plates',
        config: mockConfig,
        isReservation: true,
        allowPasscodeReservationEmail: true,
        targetItem: {
          id: 'item-plates',
          name: 'Ceramic Dinner Plates',
          itemType: 'PHYSICAL',
          isGroupGift: false,
          price: 45,
          quantity: 4,
        },
        updatedItem: {
          id: 'item-plates',
          name: 'Ceramic Dinner Plates',
          itemType: 'PHYSICAL',
          isGroupGift: false,
          price: 45,
          quantity: 4,
          contributors: [
            {
              id: 'c-email-1',
              name: 'Jordan Lee',
              email: 'jordan@example.com',
              amount: 135,
              unitCount: 3,
              status: 'RESERVED',
              date: new Date(),
            },
          ],
        },
        contribution: {
          name: 'Jordan Lee',
          email: 'jordan@example.com',
          amount: 135,
          unitCount: 3,
          coverFee: false,
        },
      });

      expect(mockSendEmail).toHaveBeenCalled();
      const guestCall = mockSendEmail.mock.calls.find(
        (call) => (call[0] as { to?: string })?.to === 'jordan@example.com'
      );
      expect(guestCall).toBeDefined();
      expect((guestCall?.[0] as { body?: string }).body).toContain('3 units');

      mockSendEmail.mockClear();

      await dispatchConfirmedContributionAlert({
        config: mockConfig,
        contributor: {
          id: 'c-email-1',
          name: 'Jordan Lee',
          email: 'jordan@example.com',
          amount: 135,
          unitCount: 3,
          status: 'CONFIRMED',
          date: new Date(),
        },
        item: {
          id: 'item-plates',
          name: 'Ceramic Dinner Plates',
          itemType: 'PHYSICAL',
          isGroupGift: false,
          price: 45,
          quantity: 4,
        },
      });

      const coupleCall = mockSendEmail.mock.calls.find(
        (call) => (call[0] as { to?: string })?.to === 'couple@example.com'
      );
      expect(coupleCall).toBeDefined();
      expect((coupleCall?.[0] as { body?: string }).body).toContain('3 units');
    });
  });

  describe('AC5: Partial-unit confirmation in confirmContribution', () => {
    it('reduces unitCount and recalculates amount and ledger when confirming fewer units', async () => {
      const reservedContributor = {
        id: 'c-partial',
        registryItemId: 'item-plates',
        name: 'Jordan Lee',
        amount: 135,
        unitCount: 3,
        status: 'RESERVED',
        refundedAmount: 0,
        confirmedAt: null,
        retailerOrderNumber: null,
        carrier: null,
        trackingNumber: null,
        date: new Date(),
        registryItem: {
          id: 'item-plates',
          name: 'Ceramic Dinner Plates',
          description: 'Stoneware dinner plates',
          category: 'Dining',
          imageId: 'img-plates',
          price: 45,
          quantity: 4,
          isGroupGift: false,
          itemType: 'PHYSICAL',
          amountContributed: 135,
          purchased: false,
        },
      };

      const tx = {
        contributor: {
          findUnique: jest.fn().mockResolvedValue(reservedContributor),
          update: jest.fn().mockImplementation(async ({ data }) => ({
            ...reservedContributor,
            ...data,
          })),
        },
        registryItem: {
          findUnique: jest.fn().mockResolvedValue({
            ...reservedContributor.registryItem,
            contributors: [
              {
                id: 'c-partial',
                name: 'Jordan Lee',
                amount: 90,
                unitCount: 2,
                refundedAmount: 0,
                status: 'CONFIRMED',
                date: new Date(),
              },
            ],
          }),
          update: jest.fn().mockResolvedValue({
            ...reservedContributor.registryItem,
            amountContributed: 90,
            purchased: false,
            image: null,
            contributors: [
              {
                id: 'c-partial',
                name: 'Jordan Lee',
                amount: 90,
                unitCount: 2,
                refundedAmount: 0,
                status: 'CONFIRMED',
                date: new Date(),
              },
            ],
          }),
        },
        snapshotVersion: {
          create: jest.fn(),
          findMany: jest.fn().mockResolvedValue([]),
          deleteMany: jest.fn(),
        },
      };
      (prisma.$transaction as jest.Mock).mockImplementation((cb) => cb(tx));

      const result = await registryRepository.confirmContribution!('c-partial', 'Guest', {
        confirmedUnitCount: 2,
        retailerOrderNumber: 'ORD-5521',
      });

      expect(result?.changed).toBe(true);
      expect(result?.contributor.unitCount).toBe(2);
      expect(result?.contributor.amount).toBe(90);
      expect(tx.contributor.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'c-partial' },
          data: expect.objectContaining({
            status: 'CONFIRMED',
            unitCount: 2,
            amount: 90,
            retailerOrderNumber: 'ORD-5521',
          }),
        })
      );
    });
  });
});
