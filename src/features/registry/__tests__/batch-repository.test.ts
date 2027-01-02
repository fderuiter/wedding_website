/** @jest-environment node */

jest.mock('@/lib/uploadAccessCache', () => {
  const actual = jest.requireActual('@/lib/uploadAccessCache');
  return {
    ...actual,
    invalidateUploadAccessCacheForUrls: jest.fn((...args: unknown[]) =>
      actual.invalidateUploadAccessCacheForUrls(...args)
    ),
  };
});

jest.mock('@/lib/photoPollSnapshotCache', () => {
  const actual = jest.requireActual('@/lib/photoPollSnapshotCache');
  return {
    ...actual,
    invalidatePhotoPollSnapshotCache: jest.fn((...args: unknown[]) =>
      actual.invalidatePhotoPollSnapshotCache(...args)
    ),
  };
});

import { createRegistryRepository } from '../repository';
import { RegistryItemSchema } from '../schemas';
import { createMockCreateRegistryItemInput } from '@/testing/factories/registryFactory';
import { invalidateUploadAccessCacheForUrls } from '@/lib/uploadAccessCache';
import { invalidatePhotoPollSnapshotCache } from '@/lib/photoPollSnapshotCache';

const mockInvalidateUploadAccessCacheForUrls =
  invalidateUploadAccessCacheForUrls as jest.Mock;
const mockInvalidatePhotoPollSnapshotCache =
  invalidatePhotoPollSnapshotCache as jest.Mock;

describe('RegistryRepository createBatchItems transaction atomicity', () => {
  it('rolls back all insertions if an item in the batch fails', async () => {
    const mockTxClient = {
      media: {
        create: jest.fn().mockResolvedValue({ id: 'media-1', url: '/images/item.png' }),
      },
      snapshotVersion: {
        create: jest.fn().mockResolvedValue({ id: 'snapshot-1' }),
      },
      registryItem: {
        create: jest
          .fn()
          .mockResolvedValueOnce({
            id: 'item-1',
            name: 'Item 1',
            price: 50,
            quantity: 1,
            category: 'Kitchen',
            description: '',
            imageId: 'media-1',
            vendorUrl: null,
            isGroupGift: false,
            isMostWanted: false,
            displayOrder: 0,
            purchased: false,
            amountContributed: 0,
            contributors: [],
          })
          .mockRejectedValueOnce(new Error('Simulated database write failure')),
      },
    };

    const mockPrisma = {
      $transaction: jest.fn().mockImplementation(async (callback) => {
        return callback(mockTxClient);
      }),
    };

    const repository = createRegistryRepository(mockPrisma);

    await expect(
      repository.createBatchItems([
        createMockCreateRegistryItemInput({ name: 'Item 1', price: 50, category: 'Kitchen' }),
        createMockCreateRegistryItemInput({ name: 'Item 2', price: 100, category: 'Kitchen' }),
      ])
    ).rejects.toThrow('Simulated database write failure');

    // Verify $transaction was used to wrap the batch operation
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockTxClient.registryItem.create).toHaveBeenCalledTimes(2);
  });

  it('persists all items in transaction when all are valid', async () => {
    const mockTxClient = {
      media: {
        create: jest.fn().mockResolvedValue({ id: 'media-1', url: '/images/placeholder.png' }),
      },
      snapshotVersion: {
        create: jest.fn().mockResolvedValue({ id: 'snapshot-1' }),
      },
      registryItem: {
        create: jest.fn().mockImplementation(({ data }) => ({
          id: `item-${data.name}`,
          ...data,
          purchased: false,
          amountContributed: 0,
          contributors: [],
        })),
      },
    };

    const mockPrisma = {
      $transaction: jest.fn().mockImplementation(async (callback) => {
        return callback(mockTxClient);
      }),
    };

    const repository = createRegistryRepository(mockPrisma);

    const created = await repository.createBatchItems([
      createMockCreateRegistryItemInput({ name: 'Item 1', price: 50, category: 'Kitchen' }),
      createMockCreateRegistryItemInput({ name: 'Item 2', price: 75, category: 'Kitchen' }),
    ]);

    expect(created).toHaveLength(2);
    expect(created[0].name).toBe('Item 1');
    expect(created[1].name).toBe('Item 2');
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
  });
});

describe('RegistryRepository createBatchItems bulk createMany optimization', () => {
  beforeEach(() => {
    mockInvalidateUploadAccessCacheForUrls.mockClear();
    mockInvalidatePhotoPollSnapshotCache.mockClear();
  });

  function createCountingBulkMock(options?: {
    existingMedia?: Array<{
      id: string;
      url: string;
      altText: string | null;
      isDecorative: boolean;
      isSample: boolean;
      createdAt: Date;
      updatedAt: Date;
    }>;
    latencyMs?: number;
    onWrite?: () => void;
  }) {
    const delay = async () => {
      if (options?.latencyMs && options.latencyMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, options.latencyMs));
      }
      options?.onWrite?.();
    };

    const mockTxClient = {
      media: {
        createMany: jest.fn().mockImplementation(async ({ data }) => {
          await delay();
          return { count: data.length };
        }),
        create: jest.fn(),
        findMany: jest.fn().mockImplementation(async ({ where }) => {
          await delay();
          const ids = new Set<string>(where?.id?.in ?? []);
          return (options?.existingMedia ?? []).filter((m) => ids.has(m.id));
        }),
      },
      registryItem: {
        createMany: jest.fn().mockImplementation(async ({ data }) => {
          await delay();
          return { count: data.length };
        }),
        create: jest.fn(),
      },
      snapshotVersion: {
        createMany: jest.fn().mockImplementation(async ({ data }) => {
          await delay();
          return { count: data.length };
        }),
        create: jest.fn(),
      },
    };

    const mockPrisma = {
      $transaction: jest.fn().mockImplementation(async (callback) => {
        return callback(mockTxClient);
      }),
    };

    return { mockPrisma, mockTxClient };
  }

  it('inserts 100 items using 3 bulk createMany queries in 1 transaction with zero mid-transaction cache evictions', async () => {
    let cacheCallsDuringTx = 0;
    const { mockPrisma, mockTxClient } = createCountingBulkMock({
      latencyMs: 2,
      onWrite: () => {
        cacheCallsDuringTx +=
          mockInvalidateUploadAccessCacheForUrls.mock.calls.length +
          mockInvalidatePhotoPollSnapshotCache.mock.calls.length;
      },
    });

    const inputs = Array.from({ length: 100 }, (_, i) =>
      createMockCreateRegistryItemInput({
        name: `Registry Item ${i + 1}`,
        price: 25 + i,
        category: i % 2 === 0 ? 'Kitchen' : 'Dining',
        imageUrl: i % 10 === 0 ? `/uploads/item-${i}.jpg` : '/images/placeholder.png',
      })
    );

    const repository = createRegistryRepository(mockPrisma);
    const startMs = Date.now();
    const created = await repository.createBatchItems(inputs);
    const elapsedMs = Date.now() - startMs;

    // 3 bulk write queries inside 1 transaction, 0 sequential creates, 0 findMany
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockTxClient.media.createMany).toHaveBeenCalledTimes(1);
    expect(mockTxClient.media.findMany).not.toHaveBeenCalled();
    expect(mockTxClient.registryItem.createMany).toHaveBeenCalledTimes(1);
    expect(mockTxClient.snapshotVersion.createMany).toHaveBeenCalledTimes(1);
    expect(mockTxClient.media.create).not.toHaveBeenCalled();
    expect(mockTxClient.registryItem.create).not.toHaveBeenCalled();
    expect(mockTxClient.snapshotVersion.create).not.toHaveBeenCalled();

    // Verify 100 distinct Media rows (1 per item so updateItem inline media mutation stays safe)
    const insertedMedia = mockTxClient.media.createMany.mock.calls[0][0].data;
    expect(insertedMedia).toHaveLength(100);
    const uniqueMediaIds = new Set(insertedMedia.map((m: { id: string }) => m.id));
    expect(uniqueMediaIds.size).toBe(100);

    // Verify monotonic timestamps
    for (let i = 1; i < insertedMedia.length; i += 1) {
      expect(insertedMedia[i].createdAt.getTime()).toBeGreaterThan(
        insertedMedia[i - 1].createdAt.getTime()
      );
    }

    // Verify audit snapshots
    const insertedSnapshots = mockTxClient.snapshotVersion.createMany.mock.calls[0][0].data;
    expect(insertedSnapshots).toHaveLength(100);
    expect(insertedSnapshots[0].entityType).toBe('RegistryItem');
    expect(insertedSnapshots[0].author).toBe('Admin');
    expect(insertedSnapshots[0].data.image).toBeDefined();

    // Verify 0 cache invalidations during uncommitted transaction
    expect(cacheCallsDuringTx).toBe(0);

    // Verify post-commit deduplicated cache invalidations (1 call each)
    expect(mockInvalidateUploadAccessCacheForUrls).toHaveBeenCalledTimes(1);
    const invalidatedUrls = Array.from(mockInvalidateUploadAccessCacheForUrls.mock.calls[0][0]);
    expect(invalidatedUrls).toHaveLength(11); // 10 unique /uploads/item-*.jpg + 1 /images/placeholder.png
    expect(mockInvalidatePhotoPollSnapshotCache).toHaveBeenCalledTimes(1);

    // Verify DTOs match exact input order, pass schema validation, and have image + empty contributors
    expect(created).toHaveLength(100);
    created.forEach((item, index) => {
      expect(() => RegistryItemSchema.parse(item)).not.toThrow();
      expect(item.name).toBe(`Registry Item ${index + 1}`);
      expect(item.image).toBeDefined();
      expect(item.image?.id).toBe(item.imageId);
      expect(item.contributors).toEqual([]);
    });

    // Latency regression guard: 3 queries at 2ms each should stay far below sequential 300-query latency
    expect(elapsedMs).toBeLessThan(200);
  });

  it('does not invalidate caches when a bulk write fails inside the transaction', async () => {
    const { mockPrisma, mockTxClient } = createCountingBulkMock();
    mockTxClient.registryItem.createMany.mockRejectedValueOnce(
      new Error('Unique constraint violation')
    );

    const repository = createRegistryRepository(mockPrisma);

    await expect(
      repository.createBatchItems([
        createMockCreateRegistryItemInput({ name: 'Item A', imageUrl: '/uploads/a.png' }),
        createMockCreateRegistryItemInput({ name: 'Item B', imageUrl: '/uploads/b.png' }),
      ])
    ).rejects.toThrow('Unique constraint violation');

    expect(mockInvalidateUploadAccessCacheForUrls).not.toHaveBeenCalled();
    expect(mockInvalidatePhotoPollSnapshotCache).not.toHaveBeenCalled();
  });

  it('fetches existing imageId records in one media.findMany call for mixed batches', async () => {
    const now = new Date();
    const existingMedia = [
      {
        id: 'existing-media-1',
        url: '/uploads/existing-1.jpg',
        altText: 'Existing photo 1',
        isDecorative: false,
        isSample: false,
        createdAt: now,
        updatedAt: now,
      },
    ];

    const { mockPrisma, mockTxClient } = createCountingBulkMock({ existingMedia });
    const repository = createRegistryRepository(mockPrisma);

    const created = await repository.createBatchItems([
      createMockCreateRegistryItemInput({
        name: 'With Existing Image 1',
        imageId: 'existing-media-1',
      }),
      createMockCreateRegistryItemInput({
        name: 'With New Image',
        imageUrl: '/uploads/new-photo.jpg',
        imageAlt: 'New photo alt',
      }),
      createMockCreateRegistryItemInput({
        name: 'With Existing Image 2',
        imageId: 'existing-media-1',
      }),
    ]);

    // Only 1 new media row created, 1 deduplicated findMany for existing imageIds
    expect(mockTxClient.media.createMany).toHaveBeenCalledTimes(1);
    expect(mockTxClient.media.createMany.mock.calls[0][0].data).toHaveLength(1);
    expect(mockTxClient.media.findMany).toHaveBeenCalledTimes(1);
    expect(mockTxClient.media.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['existing-media-1'] } },
    });

    // Returned DTOs and audit snapshots both include resolved image objects
    expect(created).toHaveLength(3);
    expect(created[0].image?.url).toBe('/uploads/existing-1.jpg');
    expect(created[1].image?.url).toBe('/uploads/new-photo.jpg');
    expect(created[1].image?.altText).toBe('New photo alt');
    expect(created[2].image?.url).toBe('/uploads/existing-1.jpg');

    const snapshots = mockTxClient.snapshotVersion.createMany.mock.calls[0][0].data;
    expect(snapshots[0].data.image.id).toBe('existing-media-1');
    expect(snapshots[1].data.image.url).toBe('/uploads/new-photo.jpg');

    // Only newly created media URLs are evicted from uploadAccessCache
    expect(mockInvalidateUploadAccessCacheForUrls).toHaveBeenCalledTimes(1);
    expect(Array.from(mockInvalidateUploadAccessCacheForUrls.mock.calls[0][0])).toEqual([
      '/uploads/new-photo.jpg',
    ]);
    expect(mockInvalidatePhotoPollSnapshotCache).toHaveBeenCalledTimes(1);
  });

  it('skips media.createMany and upload cache invalidation when all items use existing imageIds', async () => {
    const now = new Date();
    const { mockPrisma, mockTxClient } = createCountingBulkMock({
      existingMedia: [
        {
          id: 'media-existing',
          url: '/uploads/shared.jpg',
          altText: 'Shared',
          isDecorative: false,
          isSample: false,
          createdAt: now,
          updatedAt: now,
        },
      ],
    });

    const repository = createRegistryRepository(mockPrisma);
    const created = await repository.createBatchItems([
      createMockCreateRegistryItemInput({ name: 'Existing Only', imageId: 'media-existing' }),
    ]);

    expect(mockTxClient.media.createMany).not.toHaveBeenCalled();
    expect(mockTxClient.media.findMany).toHaveBeenCalledTimes(1);
    expect(created[0].image?.id).toBe('media-existing');
    expect(mockInvalidateUploadAccessCacheForUrls).not.toHaveBeenCalled();
    expect(mockInvalidatePhotoPollSnapshotCache).toHaveBeenCalledTimes(1);
  });

  it('preserves exact persistItem field defaults including Uncategorized fallback and fund rules', async () => {
    const { mockPrisma, mockTxClient } = createCountingBulkMock();
    const repository = createRegistryRepository(mockPrisma);

    const created = await repository.createBatchItems([
      createMockCreateRegistryItemInput({
        name: 'Default Physical Item',
        price: 45,
        category: '',
        description: undefined,
        quantity: undefined,
        isGroupGift: undefined,
        isMostWanted: undefined,
        displayOrder: undefined,
        vendorUrl: undefined,
      }),
      createMockCreateRegistryItemInput({
        name: 'Honeymoon Cash Fund',
        itemType: 'CASH_FUND',
        price: 500,
        quantity: 5,
        isGroupGift: false,
        category: 'Honeymoon',
        paymentHandleType: 'venmo',
        paymentHandle: '@couple',
      }),
      createMockCreateRegistryItemInput({
        name: 'Dinner Experience Fund',
        itemType: 'EXPERIENCE_FUND',
        price: 200,
        quantity: 3,
        isGroupGift: false,
        category: 'Experiences',
        imageUrl: '/uploads/dinner.jpg',
        imageDecorative: false,
      }),
    ]);

    const insertedMedia = mockTxClient.media.createMany.mock.calls[0][0].data;
    // Item 0 has no image props -> default decorative placeholder
    expect(insertedMedia[0]).toMatchObject({
      url: '/images/placeholder.png',
      altText: null,
      isDecorative: true,
    });
    // Item 2 has imageUrl + imageDecorative: false
    expect(insertedMedia[2]).toMatchObject({
      url: '/uploads/dinner.jpg',
      altText: null,
      isDecorative: false,
    });

    // Item 0: Uncategorized fallback + physical defaults
    expect(created[0]).toMatchObject({
      itemType: 'PHYSICAL',
      category: 'Uncategorized',
      description: '',
      quantity: 1,
      isGroupGift: false,
      isMostWanted: false,
      displayOrder: 0,
      vendorUrl: null,
      paymentHandleType: null,
      paymentHandle: null,
      purchased: false,
      amountContributed: 0,
      contributors: [],
    });

    // Item 1: CASH_FUND forces quantity: 1 and isGroupGift: true
    expect(created[1]).toMatchObject({
      itemType: 'CASH_FUND',
      quantity: 1,
      isGroupGift: true,
      paymentHandleType: 'venmo',
      paymentHandle: '@couple',
    });

    // Item 2: EXPERIENCE_FUND forces quantity: 1 and isGroupGift: true
    expect(created[2]).toMatchObject({
      itemType: 'EXPERIENCE_FUND',
      quantity: 1,
      isGroupGift: true,
    });
  });

  it('returns an empty array without opening a transaction or evicting caches when given an empty batch', async () => {
    const { mockPrisma } = createCountingBulkMock();
    const repository = createRegistryRepository(mockPrisma);

    const created = await repository.createBatchItems([]);

    expect(created).toEqual([]);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockInvalidateUploadAccessCacheForUrls).not.toHaveBeenCalled();
    expect(mockInvalidatePhotoPollSnapshotCache).not.toHaveBeenCalled();
  });
});

