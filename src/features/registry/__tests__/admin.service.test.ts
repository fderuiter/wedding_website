/** @jest-environment node */

import { RegistryItemAdminService } from '../admin.service';
import { touchesRegistryLedgerFields } from '../repository';
import { createAuditSnapshot, createBatchAuditSnapshots } from '@/lib/audit';

const mockTxQueryRaw = jest.fn();
const mockTxExecuteRaw = jest.fn();
const mockTxRegistryItemCreate = jest.fn();
const mockTxRegistryItemUpdate = jest.fn();
const mockTxRegistryItemUpdateManyAndReturn = jest.fn();
const mockTxRegistryItemFindMany = jest.fn();
const mockTxRegistryItemFindUnique = jest.fn();
const mockTxMediaCreate = jest.fn();
const mockTxMediaUpdate = jest.fn();

jest.mock('@/lib/prisma', () => {
  const mockTx = {
    $queryRaw: (...args: any[]) => mockTxQueryRaw(...args),
    registryItem: {
      create: (...args: any[]) => mockTxRegistryItemCreate(...args),
      update: (...args: any[]) => mockTxRegistryItemUpdate(...args),
      updateManyAndReturn: (...args: any[]) => mockTxRegistryItemUpdateManyAndReturn(...args),
      findMany: (...args: any[]) => mockTxRegistryItemFindMany(...args),
      findUnique: (...args: any[]) => mockTxRegistryItemFindUnique(...args),
    },
    media: {
      create: (...args: any[]) => mockTxMediaCreate(...args),
      update: (...args: any[]) => mockTxMediaUpdate(...args),
    },
  };

  return {
    prisma: {
      registryItem: {
        create: jest.fn(),
        update: jest.fn(),
        findMany: jest.fn(),
      },
      media: {
        create: jest.fn(),
        update: jest.fn(),
      },
      $transaction: jest.fn((callback) => callback(mockTx)),
    },
  };
});

jest.mock('@/lib/audit', () => ({
  createAuditSnapshot: jest.fn(),
  createBatchAuditSnapshots: jest.fn(),
}));

describe('RegistryItemAdminService Input Validation', () => {
  let adminService: RegistryItemAdminService;

  beforeEach(() => {
    adminService = new RegistryItemAdminService();
    jest.clearAllMocks();
  });

  it('validates valid registry item input payloads', async () => {
    const validData = {
      name: 'Coffee Maker',
      price: 99.99,
      category: 'Kitchen',
    };
    await expect(adminService['validate'](validData)).resolves.not.toThrow();
  });

  it('rejects invalid registry item input payloads and throws clear validation error', async () => {
    const invalidData = {
      name: '',
      price: -10,
    };
    await expect(adminService['validate'](invalidData)).rejects.toThrow(/Validation Error/);
  });
});

describe('RegistryItemAdminService Reorder & Partial Updates', () => {
  let adminService: RegistryItemAdminService;

  beforeEach(() => {
    adminService = new RegistryItemAdminService();
    jest.clearAllMocks();
    mockTxQueryRaw.mockReset();
    mockTxExecuteRaw.mockReset();
    mockTxRegistryItemFindUnique.mockReset();
  });

  describe('reorder', () => {
    it('updates displayOrder sequentially in a transaction and records batch audit snapshots', async () => {
      const orderedIds = ['gift-3', 'gift-1', 'gift-2'];
      mockTxRegistryItemFindMany.mockResolvedValue([
        { id: 'gift-1' },
        { id: 'gift-2' },
        { id: 'gift-3' },
      ]);
      mockTxRegistryItemUpdate.mockImplementation((args: any) =>
        Promise.resolve({
          id: args.where.id,
          displayOrder: args.data.displayOrder,
          imageId: `media-${args.where.id}`,
        })
      );

      await adminService.reorder(orderedIds, 'Coordinator');

      expect(mockTxRegistryItemFindMany).toHaveBeenCalledWith({
        where: { id: { in: orderedIds } },
        select: { id: true },
      });
      expect(mockTxRegistryItemUpdate).toHaveBeenCalledTimes(3);
      expect(mockTxRegistryItemUpdate).toHaveBeenNthCalledWith(1, {
        where: { id: 'gift-3' },
        data: { displayOrder: 0 },
      });
      expect(mockTxRegistryItemUpdate).toHaveBeenNthCalledWith(2, {
        where: { id: 'gift-1' },
        data: { displayOrder: 1 },
      });
      expect(mockTxRegistryItemUpdate).toHaveBeenNthCalledWith(3, {
        where: { id: 'gift-2' },
        data: { displayOrder: 2 },
      });
      expect(createBatchAuditSnapshots).toHaveBeenCalledWith(
        'RegistryItem',
        [
          { id: 'gift-3', displayOrder: 0, imageId: 'media-gift-3' },
          { id: 'gift-1', displayOrder: 1, imageId: 'media-gift-1' },
          { id: 'gift-2', displayOrder: 2, imageId: 'media-gift-2' },
        ],
        'Coordinator',
        expect.any(Object)
      );
    });

    it('throws an error when an invalid registry item ID is supplied and performs no updates', async () => {
      mockTxRegistryItemFindMany.mockResolvedValue([{ id: 'gift-1' }]);

      await expect(adminService.reorder(['gift-1', 'unknown-gift'], 'Admin')).rejects.toThrow(
        'Invalid registry item ID(s): unknown-gift'
      );
      expect(mockTxRegistryItemUpdate).not.toHaveBeenCalled();
      expect(createBatchAuditSnapshots).not.toHaveBeenCalled();
    });

    it('throws an error when orderedIds is empty', async () => {
      await expect(adminService.reorder([], 'Admin')).rejects.toThrow(
        'Ordered IDs array cannot be empty'
      );
      expect(mockTxRegistryItemFindMany).not.toHaveBeenCalled();
    });

    it('throws an error when orderedIds contains duplicate IDs', async () => {
      await expect(adminService.reorder(['gift-1', 'gift-1'], 'Admin')).rejects.toThrow(
        'Duplicate registry item IDs are not allowed'
      );
      expect(mockTxRegistryItemFindMany).not.toHaveBeenCalled();
    });

    it('uses one parameterized $executeRaw UPDATE FROM VALUES query on displayOrder and captures full snapshots when $executeRaw exists', async () => {
      const mockExecuteRaw = jest.fn().mockResolvedValue(2);
      const mockFindMany = jest.fn().mockResolvedValue([
        {
          id: 'gift-1',
          itemType: 'PHYSICAL',
          name: 'Stand Mixer',
          description: '5-quart mixer',
          category: 'Kitchen',
          price: 399,
          imageId: 'media-gift-1',
          quantity: 1,
          isGroupGift: false,
          isMostWanted: true,
          displayOrder: 1,
          purchased: false,
          amountContributed: 0,
          isSample: false,
        },
        {
          id: 'gift-2',
          itemType: 'CASH_FUND',
          name: 'Honeymoon Fund',
          description: 'Flights',
          category: 'Travel',
          price: 1000,
          imageId: 'media-gift-2',
          quantity: 1,
          isGroupGift: true,
          isMostWanted: false,
          displayOrder: 0,
          purchased: false,
          amountContributed: 250,
          isSample: false,
        },
      ]);
      const mockUpdate = jest.fn();
      const rawTx: any = {
        registryItem: {
          findMany: mockFindMany,
          update: mockUpdate,
        },
        $executeRaw: mockExecuteRaw,
      };
      const rawClient = {
        $transaction: jest.fn((cb: any) => cb(rawTx)),
      };
      const rawAdminService = new RegistryItemAdminService(rawClient);

      await rawAdminService.reorder(['gift-2', 'gift-1'], 'Coordinator');

      expect(mockFindMany).toHaveBeenCalledWith({
        where: { id: { in: ['gift-2', 'gift-1'] } },
      });
      expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
      expect(mockUpdate).not.toHaveBeenCalled();

      const sqlArg = mockExecuteRaw.mock.calls[0][0];
      const normalizedSql = sqlArg.strings.join('?').replace(/\s+/g, ' ').trim();
      expect(normalizedSql).toContain('UPDATE "public"."RegistryItem" AS t');
      expect(normalizedSql).toContain('SET "displayOrder" = v."displayOrder", "updatedAt" = NOW()');
      expect(sqlArg.values).toEqual(['gift-2', 0, 'gift-1', 1]);

      expect(createBatchAuditSnapshots).toHaveBeenCalledWith(
        'RegistryItem',
        [
          expect.objectContaining({
            id: 'gift-2',
            name: 'Honeymoon Fund',
            imageId: 'media-gift-2',
            displayOrder: 0,
          }),
          expect.objectContaining({
            id: 'gift-1',
            name: 'Stand Mixer',
            imageId: 'media-gift-1',
            displayOrder: 1,
          }),
        ],
        'Coordinator',
        rawTx
      );
    });
  });

  describe('partial updates and imageId preservation', () => {
    it('preserves existing imageId and skips placeholder media creation when toggling isMostWanted', async () => {
      mockTxRegistryItemUpdate.mockResolvedValue({
        id: 'gift-1',
        name: 'Espresso Machine',
        price: 250,
        category: 'Kitchen',
        imageId: 'existing-media-id',
        isMostWanted: true,
        displayOrder: 0,
      });

      const updated = await adminService.update('gift-1', { isMostWanted: true }, 'Couple');

      expect(mockTxQueryRaw).not.toHaveBeenCalled();
      expect(mockTxRegistryItemFindUnique).not.toHaveBeenCalled();
      expect(mockTxMediaCreate).not.toHaveBeenCalled();
      expect(mockTxMediaUpdate).not.toHaveBeenCalled();
      expect(mockTxRegistryItemUpdate).toHaveBeenCalledTimes(1);
      expect(mockTxRegistryItemUpdate).toHaveBeenCalledWith({
        where: { id: 'gift-1' },
        data: { isMostWanted: true },
      });
      expect(updated.imageId).toBe('existing-media-id');
      expect(createAuditSnapshot).toHaveBeenCalledWith(
        'RegistryItem',
        'gift-1',
        expect.objectContaining({ id: 'gift-1', imageId: 'existing-media-id', isMostWanted: true }),
        'Couple',
        expect.any(Object)
      );
    });

    it('detects ledger-affecting fields accurately and skips ledger UPDATE when computed ledger state is unchanged', async () => {
      expect(touchesRegistryLedgerFields({ name: 'Renamed', description: 'Updated', isMostWanted: true })).toBe(false);
      expect(touchesRegistryLedgerFields({ price: 120 })).toBe(true);
      expect(touchesRegistryLedgerFields({ quantity: 2 })).toBe(true);
      expect(touchesRegistryLedgerFields({ itemType: 'CASH_FUND' })).toBe(true);
      expect(touchesRegistryLedgerFields({ isGroupGift: true })).toBe(true);
      expect(touchesRegistryLedgerFields({ amountContributed: 50 })).toBe(true);
      expect(touchesRegistryLedgerFields({ purchased: false })).toBe(true);
      expect(touchesRegistryLedgerFields({ purchaserName: null })).toBe(true);

      const claimedItem = {
        id: 'gift-unchanged-ledger',
        itemType: 'PHYSICAL',
        name: 'Dutch Oven',
        description: 'Original copy',
        category: 'Kitchen',
        price: 250,
        quantity: 1,
        imageId: 'media-dutch-oven',
        isGroupGift: false,
        isMostWanted: false,
        displayOrder: 2,
        amountContributed: 250,
        purchased: true,
        purchaserName: 'Taylor Guest',
        contributors: [
          {
            id: 'c-taylor',
            name: 'Taylor Guest',
            amount: 250,
            refundedAmount: 0,
            status: 'CONFIRMED',
            date: new Date('2026-06-01T00:00:00Z'),
          },
        ],
      };

      mockTxQueryRaw.mockResolvedValue([{ id: 'gift-unchanged-ledger' }]);
      mockTxRegistryItemFindUnique
        .mockResolvedValueOnce(claimedItem)
        .mockResolvedValueOnce({
          ...claimedItem,
          description: 'Updated description from full edit form',
        });
      mockTxRegistryItemUpdate.mockResolvedValueOnce({
        ...claimedItem,
        description: 'Updated description from full edit form',
      });

      const updated = await adminService.update(
        'gift-unchanged-ledger',
        {
          name: 'Dutch Oven',
          description: 'Updated description from full edit form',
          category: 'Kitchen',
          price: 250,
          quantity: 1,
          isGroupGift: false,
        },
        'Admin'
      );

      // Lock and findUnique run because financial fields were present in full-form payload,
      // but recomputeRegistryItemLedger performs ZERO extra ledger UPDATE calls.
      expect(mockTxQueryRaw).toHaveBeenCalledTimes(1);
      expect(mockTxRegistryItemFindUnique).toHaveBeenCalledTimes(2);
      expect(mockTxRegistryItemUpdate).toHaveBeenCalledTimes(1);
      expect(updated.description).toBe('Updated description from full edit form');
      expect(updated.purchased).toBe(true);
      expect(updated.amountContributed).toBe(250);
    });

    it('preserves existing imageId during updateBatch without media fields', async () => {
      mockTxRegistryItemUpdateManyAndReturn.mockResolvedValue([
        { id: 'gift-1', imageId: 'media-1', isMostWanted: false },
        { id: 'gift-2', imageId: 'media-2', isMostWanted: false },
      ]);

      const updated = await adminService.updateBatch(['gift-1', 'gift-2'], { isMostWanted: false }, 'Admin');

      expect(mockTxQueryRaw).not.toHaveBeenCalled();
      expect(mockTxRegistryItemFindMany).not.toHaveBeenCalled();
      expect(mockTxRegistryItemUpdate).not.toHaveBeenCalled();
      expect(mockTxMediaCreate).not.toHaveBeenCalled();
      expect(mockTxRegistryItemUpdateManyAndReturn).toHaveBeenCalledWith({
        where: { id: { in: ['gift-1', 'gift-2'] } },
        data: { isMostWanted: false },
      });
      expect(updated).toHaveLength(2);
      expect(createBatchAuditSnapshots).toHaveBeenCalledWith(
        'RegistryItem',
        updated,
        'Admin',
        expect.any(Object)
      );
    });

    it('skips locks, contributor fetches, and ledger updates for 100-item metadata-only updateBatch', async () => {
      const ids = Array.from({ length: 100 }, (_, i) => `gift-${i + 1}`);
      const returnedRows = ids.map((id, i) => ({
        id,
        name: `Gift ${i + 1}`,
        category: 'Home & Living',
        imageId: `media-${i + 1}`,
        isMostWanted: true,
      }));
      mockTxRegistryItemUpdateManyAndReturn.mockResolvedValue(returnedRows);

      const result = await adminService.updateBatch(
        ids,
        { category: 'Home & Living', isMostWanted: true },
        'Coordinator'
      );

      expect(result).toHaveLength(100);
      expect(mockTxQueryRaw).not.toHaveBeenCalled();
      expect(mockTxRegistryItemFindMany).not.toHaveBeenCalled();
      expect(mockTxRegistryItemFindUnique).not.toHaveBeenCalled();
      expect(mockTxRegistryItemUpdate).not.toHaveBeenCalled();
      expect(mockTxRegistryItemUpdateManyAndReturn).toHaveBeenCalledTimes(1);
      expect(createBatchAuditSnapshots).toHaveBeenCalledTimes(1);
    });

    it('batches price and quantity ledger updates in one $executeRaw VALUES query and skips unchanged items in updateBatch', async () => {
      const existingRows = [
        {
          id: 'gift-reopen',
          itemType: 'PHYSICAL',
          name: 'Claimed Plate Set',
          price: 100,
          quantity: 1,
          isGroupGift: false,
          amountContributed: 100,
          purchased: true,
          purchaserName: 'Morgan Guest',
          contributors: [
            {
              id: 'c-1',
              name: 'Morgan Guest',
              amount: 100,
              refundedAmount: 0,
              status: 'CONFIRMED',
              date: new Date('2026-06-01T00:00:00Z'),
            },
          ],
        },
        {
          id: 'gift-complete',
          itemType: 'PHYSICAL',
          name: 'Overfunded Glassware',
          price: 200,
          quantity: 2,
          isGroupGift: true,
          amountContributed: 300,
          purchased: false,
          purchaserName: null,
          contributors: [
            {
              id: 'c-2',
              name: 'Riley Guest',
              amount: 300,
              refundedAmount: 0,
              status: 'CONFIRMED',
              date: new Date('2026-06-02T00:00:00Z'),
            },
          ],
        },
        {
          id: 'gift-unclaimed',
          itemType: 'PHYSICAL',
          name: 'Unclaimed Vase',
          price: 80,
          quantity: 1,
          isGroupGift: false,
          amountContributed: 0,
          purchased: false,
          purchaserName: null,
          contributors: [],
        },
      ];

      const batchTx: any = {
        $queryRaw: mockTxQueryRaw.mockResolvedValue(existingRows.map((r) => ({ id: r.id }))),
        $executeRaw: mockTxExecuteRaw.mockResolvedValue(2),
        registryItem: {
          findMany: jest.fn().mockResolvedValue(existingRows),
          updateManyAndReturn: jest.fn().mockResolvedValue(
            existingRows.map(({ contributors: _c, ...scalar }) => ({
              ...scalar,
              price: 150,
              quantity: 2,
            }))
          ),
          update: jest.fn(),
        },
        media: { create: jest.fn(), update: jest.fn() },
      };

      const batchService = new RegistryItemAdminService({
        $transaction: jest.fn((cb: any) => cb(batchTx)),
      });

      const updated = await batchService.updateBatch(
        ['gift-reopen', 'gift-complete', 'gift-unclaimed'],
        { price: 150, quantity: 2 },
        'Admin'
      );

      expect(mockTxQueryRaw).toHaveBeenCalledTimes(1);
      expect(batchTx.registryItem.findMany).toHaveBeenCalledTimes(1);
      expect(batchTx.registryItem.updateManyAndReturn).toHaveBeenCalledTimes(1);
      expect(batchTx.registryItem.update).not.toHaveBeenCalled();
      expect(mockTxExecuteRaw).toHaveBeenCalledTimes(1);

      // Only gift-reopen (purchased true -> false) and gift-complete (purchased false -> true at 300 >= 150*2) changed;
      // gift-unclaimed remained unchanged and was excluded from the VALUES update.
      const sqlArg = mockTxExecuteRaw.mock.calls[0][0];
      const normalizedSql = sqlArg.strings.join('?').replace(/\s+/g, ' ').trim();
      expect(normalizedSql).toContain('UPDATE "public"."RegistryItem" AS t');
      expect(normalizedSql).toContain('FROM (VALUES');
      expect(sqlArg.values).toEqual([
        'gift-reopen',
        100,
        false,
        true,
        'Morgan Guest',
        'gift-complete',
        300,
        true,
        false,
        null,
      ]);

      expect(updated.find((r) => r.id === 'gift-reopen')?.purchased).toBe(false);
      expect(updated.find((r) => r.id === 'gift-complete')?.purchased).toBe(true);
      expect(updated.find((r) => r.id === 'gift-unclaimed')?.purchased).toBe(false);
      expect(createBatchAuditSnapshots).toHaveBeenCalledWith(
        'RegistryItem',
        updated,
        'Admin',
        batchTx
      );
    });

    it('rejects updateBatch with HTTP 409 before mutating rows when disabling isGroupGift violates whole-unit contributions', async () => {
      mockTxQueryRaw.mockResolvedValue([{ id: 'gift-1' }, { id: 'gift-fractional' }]);
      mockTxRegistryItemFindMany.mockResolvedValue([
        {
          id: 'gift-1',
          itemType: 'PHYSICAL',
          price: 100,
          quantity: 1,
          isGroupGift: true,
          amountContributed: 0,
          purchased: false,
          contributors: [],
        },
        {
          id: 'gift-fractional',
          itemType: 'PHYSICAL',
          price: 400,
          quantity: 1,
          isGroupGift: true,
          amountContributed: 150,
          purchased: false,
          contributors: [
            {
              id: 'c-frac',
              name: 'Partial Donor',
              amount: 150,
              refundedAmount: 0,
              status: 'CONFIRMED',
              date: new Date('2026-06-01T00:00:00Z'),
            },
          ],
        },
      ]);

      await expect(
        adminService.updateBatch(['gift-1', 'gift-fractional'], { isGroupGift: false }, 'Admin')
      ).rejects.toMatchObject({
        statusCode: 409,
        message: expect.stringMatching(/Cannot disable group gifting/i),
      });

      expect(mockTxQueryRaw).toHaveBeenCalledTimes(1);
      expect(mockTxRegistryItemUpdateManyAndReturn).not.toHaveBeenCalled();
      expect(mockTxRegistryItemUpdate).not.toHaveBeenCalled();
      expect(createBatchAuditSnapshots).not.toHaveBeenCalled();
    });

    it('falls back to registryItem.update only for changed items in updateBatch when mock omits $executeRaw', async () => {
      mockTxQueryRaw.mockResolvedValue([{ id: 'gift-changed' }, { id: 'gift-unchanged' }]);
      mockTxRegistryItemFindMany.mockResolvedValue([
        {
          id: 'gift-changed',
          itemType: 'PHYSICAL',
          price: 100,
          quantity: 1,
          isGroupGift: false,
          amountContributed: 100,
          purchased: true,
          purchaserName: 'Casey Guest',
          contributors: [
            {
              id: 'c-casey',
              name: 'Casey Guest',
              amount: 100,
              refundedAmount: 0,
              status: 'CONFIRMED',
              date: new Date('2026-06-01T00:00:00Z'),
            },
          ],
        },
        {
          id: 'gift-unchanged',
          itemType: 'PHYSICAL',
          price: 100,
          quantity: 1,
          isGroupGift: false,
          amountContributed: 0,
          purchased: false,
          purchaserName: null,
          contributors: [],
        },
      ]);
      mockTxRegistryItemUpdateManyAndReturn.mockResolvedValue([
        {
          id: 'gift-changed',
          itemType: 'PHYSICAL',
          price: 200,
          quantity: 1,
          isGroupGift: false,
          amountContributed: 100,
          purchased: true,
          purchaserName: 'Casey Guest',
        },
        {
          id: 'gift-unchanged',
          itemType: 'PHYSICAL',
          price: 200,
          quantity: 1,
          isGroupGift: false,
          amountContributed: 0,
          purchased: false,
          purchaserName: null,
        },
      ]);
      mockTxRegistryItemUpdate.mockImplementation(({ where, data }: any) =>
        Promise.resolve({
          id: where.id,
          itemType: 'PHYSICAL',
          price: 200,
          quantity: 1,
          isGroupGift: false,
          ...data,
        })
      );

      const updated = await adminService.updateBatch(
        ['gift-changed', 'gift-unchanged'],
        { price: 200 },
        'Admin'
      );

      expect(mockTxRegistryItemUpdate).toHaveBeenCalledTimes(1);
      expect(mockTxRegistryItemUpdate).toHaveBeenCalledWith({
        where: { id: 'gift-changed' },
        data: {
          amountContributed: 100,
          purchased: false,
          purchaserName: 'Casey Guest',
        },
      });
      expect(updated.find((r) => r.id === 'gift-changed')?.purchased).toBe(false);
      expect(updated.find((r) => r.id === 'gift-unchanged')?.purchased).toBe(false);
    });

    it('still creates a placeholder Media record when creating a new item without media fields', async () => {
      mockTxMediaCreate.mockResolvedValue({
        id: 'placeholder-media-1',
        url: '/images/placeholder.png',
        altText: null,
        isDecorative: true,
      });
      mockTxRegistryItemCreate.mockResolvedValue({
        id: 'gift-new',
        name: 'Stand Mixer',
        price: 399,
        category: 'Kitchen',
        imageId: 'placeholder-media-1',
      });

      const created = await adminService.create(
        { name: 'Stand Mixer', price: 399, category: 'Kitchen' },
        'Admin'
      );

      expect(mockTxMediaCreate).toHaveBeenCalledWith({
        data: {
          url: '/images/placeholder.png',
          altText: null,
          isDecorative: true,
        },
      });
      expect(created.imageId).toBe('placeholder-media-1');
    });

    it('updates associated Media when media fields are explicitly supplied on update', async () => {
      mockTxMediaUpdate.mockResolvedValue({
        id: 'existing-media-id',
        url: '/images/updated.jpg',
        altText: 'Updated photo',
        isDecorative: false,
      });
      mockTxRegistryItemUpdate.mockResolvedValue({
        id: 'gift-1',
        imageId: 'existing-media-id',
      });

      await adminService.update(
        'gift-1',
        {
          imageId: 'existing-media-id',
          imageUrl: '/images/updated.jpg',
          imageAlt: 'Updated photo',
        },
        'Admin'
      );

      expect(mockTxMediaCreate).not.toHaveBeenCalled();
      expect(mockTxMediaUpdate).toHaveBeenCalledWith({
        where: { id: 'existing-media-id' },
        data: {
          url: '/images/updated.jpg',
          altText: 'Updated photo',
        },
      });
    });

    it('recomputes ledger under FOR UPDATE lock on update and rejects disabling isGroupGift with fractional contributions (HTTP 409)', async () => {
      const activeContributor = {
        id: 'contrib-50',
        name: 'Casey Guest',
        amount: 50,
        refundedAmount: 0,
        status: 'CONFIRMED',
        date: new Date('2026-06-01T00:00:00Z'),
      };
      let currentRow: any = {
        id: 'gift-claimed-50',
        itemType: 'PHYSICAL',
        name: 'Linen Napkin Set',
        price: 50,
        quantity: 1,
        category: 'Dining',
        imageId: 'media-napkin',
        isGroupGift: false,
        isMostWanted: false,
        displayOrder: 0,
        amountContributed: 50,
        purchased: true,
        purchaserName: 'Casey Guest',
        contributors: [activeContributor],
      };

      const txWithLock: any = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: 'gift-claimed-50' }]),
        registryItem: {
          findUnique: jest.fn().mockImplementation(() => Promise.resolve(currentRow)),
          update: jest.fn().mockImplementation(({ data }: any) => {
            currentRow = { ...currentRow, ...data };
            return Promise.resolve(currentRow);
          }),
        },
        media: { create: jest.fn(), update: jest.fn() },
      };
      const customService = new RegistryItemAdminService({
        $transaction: jest.fn((cb: any) => cb(txWithLock)),
      });

      const reopened = await customService.update('gift-claimed-50', { quantity: 2 }, 'Admin');
      expect(txWithLock.$queryRaw).toHaveBeenCalledTimes(1);
      expect(reopened.quantity).toBe(2);
      expect(reopened.amountContributed).toBe(50);
      expect(reopened.purchased).toBe(false);
      expect(reopened.contributors).toHaveLength(1);

      // Fractional group-gift guardrail (HTTP 409)
      currentRow = {
        ...currentRow,
        id: 'gift-group-400',
        price: 400,
        quantity: 1,
        isGroupGift: true,
        amountContributed: 100,
        purchased: false,
        contributors: [
          {
            id: 'contrib-100',
            name: 'Alex Guest',
            amount: 100,
            refundedAmount: 0,
            status: 'RESERVED',
            date: new Date('2026-06-02T00:00:00Z'),
          },
        ],
      };
      txWithLock.registryItem.update.mockClear();

      await expect(
        customService.update('gift-group-400', { isGroupGift: false }, 'Admin')
      ).rejects.toMatchObject({
        statusCode: 409,
        message: expect.stringMatching(/Cannot disable group gifting/i),
      });
      expect(txWithLock.registryItem.update).not.toHaveBeenCalled();
    });
  });
});
