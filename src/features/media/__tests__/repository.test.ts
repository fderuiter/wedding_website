/** @jest-environment node */

import { MediaRepository } from '../repository';

describe('MediaRepository.getAllMedia', () => {
  let mockPrisma: any;
  let repo: MediaRepository;

  beforeEach(() => {
    mockPrisma = {
      media: {
        count: jest.fn(),
        findMany: jest.fn(),
      },
    };
    repo = new MediaRepository(mockPrisma);
  });

  test('applies default pagination parameters (page=1, limit=20) when options are omitted', async () => {
    mockPrisma.media.count.mockResolvedValue(5);
    mockPrisma.media.findMany.mockResolvedValue([
      { id: '1', url: 'https://example.com/1.jpg', altText: 'One', isDecorative: false, createdAt: new Date(), updatedAt: new Date() },
    ]);

    const result = await repo.getAllMedia();

    expect(mockPrisma.media.count).toHaveBeenCalledTimes(1);
    expect(mockPrisma.media.findMany).toHaveBeenCalledWith({
      skip: 0,
      take: 20,
      orderBy: { createdAt: 'desc' },
    });

    expect(result).toEqual({
      data: expect.arrayContaining([
        expect.objectContaining({ id: '1', url: 'https://example.com/1.jpg' }),
      ]),
      total: 5,
      page: 1,
      limit: 20,
      totalPages: 1,
    });
  });

  test('applies explicit page and limit skip/take parameters', async () => {
    mockPrisma.media.count.mockResolvedValue(25);
    mockPrisma.media.findMany.mockResolvedValue([]);

    const result = await repo.getAllMedia({ page: 2, limit: 10 });

    expect(mockPrisma.media.findMany).toHaveBeenCalledWith({
      skip: 10,
      take: 10,
      orderBy: { createdAt: 'desc' },
    });

    expect(result).toEqual({
      data: [],
      total: 25,
      page: 2,
      limit: 10,
      totalPages: 3,
    });
  });

  test('caps limit at maximum of 100 items', async () => {
    mockPrisma.media.count.mockResolvedValue(150);
    mockPrisma.media.findMany.mockResolvedValue([]);

    const result = await repo.getAllMedia({ page: 1, limit: 500 });

    expect(mockPrisma.media.findMany).toHaveBeenCalledWith({
      skip: 0,
      take: 100,
      orderBy: { createdAt: 'desc' },
    });

    expect(result.limit).toBe(100);
    expect(result.totalPages).toBe(2);
  });

  test('falls back safely to page=1 and limit=20 for invalid or out-of-bounds parameters', async () => {
    mockPrisma.media.count.mockResolvedValue(0);
    mockPrisma.media.findMany.mockResolvedValue([]);

    const result = await repo.getAllMedia({ page: -5, limit: -10 });

    expect(mockPrisma.media.findMany).toHaveBeenCalledWith({
      skip: 0,
      take: 20,
      orderBy: { createdAt: 'desc' },
    });

    expect(result.page).toBe(1);
    expect(result.limit).toBe(20);
    expect(result.totalPages).toBe(0);
  });

  test('handles non-numeric strings or NaN parameters safely', async () => {
    mockPrisma.media.count.mockResolvedValue(12);
    mockPrisma.media.findMany.mockResolvedValue([]);

    const result = await repo.getAllMedia({ page: 'abc' as any, limit: 'xyz' as any });

    expect(mockPrisma.media.findMany).toHaveBeenCalledWith({
      skip: 0,
      take: 20,
      orderBy: { createdAt: 'desc' },
    });

    expect(result.page).toBe(1);
    expect(result.limit).toBe(20);
    expect(result.totalPages).toBe(1);
  });
});

describe('MediaRepository.deleteMedia storage cleanup', () => {
  it('deletes underlying storage object after DB transaction commits and skips storage delete when transaction fails', async () => {
    const events: string[] = [];
    const { LocalStorageProvider, resetStorageProvider } = await import('@/utils/storage');
    resetStorageProvider();
    const deleteSpy = jest
      .spyOn(LocalStorageProvider.prototype, 'delete')
      .mockImplementation(async () => {
        events.push('storage.delete');
      });

    const now = new Date();
    const txClient = {
      contentNode: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'photo-node-1',
            type: 'Photo',
            tags: ['gallery'],
            data: { mediaId: 'media-1', url: '/uploads/photos/cleanup.jpg' },
          },
        ]),
        delete: jest.fn(async () => {
          events.push('tx.contentNode.delete');
        }),
      },
      media: {
        delete: jest.fn(async () => {
          events.push('tx.media.delete');
          return {
            id: 'media-1',
            url: '/uploads/photos/cleanup.jpg',
            altText: 'Cleanup Photo',
            isDecorative: false,
            isSample: false,
            createdAt: now,
            updatedAt: now,
          };
        }),
      },
      snapshotVersion: {
        create: jest.fn(async () => {
          events.push('tx.snapshot.create');
        }),
      },
    };

    const mockClient = {
      $transaction: jest.fn(async (fn: (_tx: typeof txClient) => Promise<unknown>) => {
        events.push('tx.begin');
        const res = await fn(txClient);
        events.push('tx.commit');
        return res;
      }),
    };

    try {
      const repo = new MediaRepository(mockClient);
      const deleted = await repo.deleteMedia('media-1', 'Admin');

      expect(deleted.id).toBe('media-1');
      expect(deleteSpy).toHaveBeenCalledTimes(1);
      expect(deleteSpy).toHaveBeenCalledWith('/uploads/photos/cleanup.jpg');
      expect(events.indexOf('tx.commit')).toBeGreaterThan(-1);
      expect(events.indexOf('storage.delete')).toBeGreaterThan(events.indexOf('tx.commit'));

      // Verify rollback does NOT invoke storage.delete
      deleteSpy.mockClear();
      const failingClient = {
        $transaction: jest.fn(async () => {
          throw new Error('DB deadlock rollback');
        }),
      };
      const failingRepo = new MediaRepository(failingClient);
      await expect(failingRepo.deleteMedia('media-1', 'Admin')).rejects.toThrow('DB deadlock rollback');
      expect(deleteSpy).not.toHaveBeenCalled();
    } finally {
      deleteSpy.mockRestore();
      resetStorageProvider();
    }
  });
});

describe('MediaRepository.deleteMediaBatch post-commit bounded storage cleanup', () => {
  it('commits batch deletion in one transaction, deduplicates shared URLs, caps concurrent storage deletes at 8 workers, and tolerates storage errors', async () => {
    const events: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const { LocalStorageProvider, resetStorageProvider } = await import('@/utils/storage');
    const { logger } = await import('@/lib/logger');
    resetStorageProvider();

    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const deleteSpy = jest
      .spyOn(LocalStorageProvider.prototype, 'delete')
      .mockImplementation(async (url: string) => {
        events.push(`storage.delete:${url}`);
        inFlight += 1;
        if (inFlight > maxInFlight) {
          maxInFlight = inFlight;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight -= 1;
        if (url === '/uploads/photos/fail-unlink.jpg') {
          throw new Error('Simulated S3 transient 503');
        }
      });

    const now = new Date();
    const mediaRows = Array.from({ length: 22 }, (_, i) => {
      const url =
        i < 3
          ? '/uploads/photos/shared-asset.jpg'
          : i === 3
            ? '/uploads/photos/fail-unlink.jpg'
            : i === 4
              ? '/../outside-root-canary.txt'
              : `/uploads/photos/batch-${i}.jpg`;
      return {
        id: `media-batch-${i}`,
        url,
        altText: `Photo ${i}`,
        isDecorative: false,
        isSample: false,
        createdAt: now,
        updatedAt: now,
      };
    });

    const txClient = {
      contentNode: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      media: {
        findMany: jest.fn().mockResolvedValue(mediaRows),
        deleteMany: jest.fn(async () => {
          events.push('tx.media.deleteMany');
          return { count: mediaRows.length };
        }),
      },
      snapshotVersion: {
        createMany: jest.fn(async () => {
          events.push('tx.snapshot.createMany');
          return { count: mediaRows.length };
        }),
      },
    };

    const mockClient = {
      $transaction: jest.fn(async (fn: (_tx: typeof txClient) => Promise<unknown>) => {
        events.push('tx.begin');
        const res = await fn(txClient);
        events.push('tx.commit');
        return res;
      }),
    };

    try {
      const repo = new MediaRepository(mockClient);
      const deleted = await repo.deleteMediaBatch(
        mediaRows.map((m) => m.id),
        'AdminBatch'
      );

      expect(mockClient.$transaction).toHaveBeenCalledTimes(1);
      expect(deleted).toHaveLength(22);

      // 3 items share '/uploads/photos/shared-asset.jpg' (1 call), 1 fails gracefully (1 call),
      // 1 is out-of-root '/../outside-root-canary.txt' (0 calls), and 17 are distinct '/uploads/photos/batch-*.jpg' = 19 calls
      expect(deleteSpy).toHaveBeenCalledTimes(19);
      expect(deleteSpy).not.toHaveBeenCalledWith('/../outside-root-canary.txt');
      expect(maxInFlight).toBeLessThanOrEqual(8);
      expect(maxInFlight).toBeGreaterThan(1);

      const commitIdx = events.indexOf('tx.commit');
      const firstStorageIdx = events.findIndex((entry) => entry.startsWith('storage.delete:'));
      expect(commitIdx).toBeGreaterThan(-1);
      expect(firstStorageIdx).toBeGreaterThan(commitIdx);
      expect(warnSpy).toHaveBeenCalledWith(
        '[MediaRepository.deleteMediaBatch] Storage cleanup failed after DB commit',
        expect.objectContaining({
          url: '/uploads/photos/fail-unlink.jpg',
          error: 'Simulated S3 transient 503',
        })
      );

      // Verify DB transaction failure aborts before any storage delete runs
      deleteSpy.mockClear();
      const rollbackClient = {
        $transaction: jest.fn(async () => {
          throw new Error('Serialization failure');
        }),
      };
      const rollbackRepo = new MediaRepository(rollbackClient);
      await expect(
        rollbackRepo.deleteMediaBatch(['media-batch-0', 'media-batch-1'], 'AdminBatch')
      ).rejects.toThrow('Serialization failure');
      expect(deleteSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
      deleteSpy.mockRestore();
      resetStorageProvider();
    }
  });
});

describe('MediaRepository.createGuestPhotosBatch', () => {
  it('returns early without starting a transaction when the input list is empty', async () => {
    const mockClient = {
      $transaction: jest.fn(),
    };
    const repo = new MediaRepository(mockClient);

    const result = await repo.createGuestPhotosBatch([], 'Guest');
    expect(result).toEqual([]);
    expect(mockClient.$transaction).not.toHaveBeenCalled();
  });

  it('bulk-inserts Media, Photo ContentNodes, and Audit Snapshots in one transaction via createMany', async () => {
    const txClient = {
      media: {
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      contentNode: {
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      snapshotVersion: {
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
    };
    const mockClient = {
      $transaction: jest.fn(async (fn: (_tx: typeof txClient) => Promise<unknown>) => fn(txClient)),
    };

    const repo = new MediaRepository(mockClient);
    const created = await repo.createGuestPhotosBatch(
      [
        {
          url: '/uploads/photos/one.jpg',
          title: 'First Dance',
          altText: 'First Dance',
          status: 'PENDING',
          isVisible: false,
          uploaderName: 'Aunt Clara',
          caption: 'First Dance',
          originalFilename: 'IMG_0001.JPG',
        },
        {
          url: '/uploads/photos/two.jpg',
          status: 'APPROVED',
          isVisible: true,
          uploaderName: 'Aunt Clara',
          originalFilename: 'IMG_0002.JPG',
        },
      ],
      'Aunt Clara'
    );

    expect(mockClient.$transaction).toHaveBeenCalledTimes(1);
    expect(txClient.media.createMany).toHaveBeenCalledTimes(1);
    expect(txClient.contentNode.createMany).toHaveBeenCalledTimes(1);
    expect(txClient.snapshotVersion.createMany).toHaveBeenCalledTimes(2);
    const secondSnapshotCall = txClient.snapshotVersion.createMany.mock.calls[1][0] as {
      data: Array<{ entityType: string }>;
    };
    expect(secondSnapshotCall.data.every((entry) => entry.entityType === 'ContentNode')).toBe(true);
    expect(created).toHaveLength(2);
    expect((created[0].node.data as Record<string, unknown>).mediaId).toBe(created[0].media.id);
    expect((created[1].node.data as Record<string, unknown>).mediaId).toBe(created[1].media.id);
    expect((created[1].node.data as Record<string, unknown>).title).toBe('Photo by Aunt Clara');
  });

  it('falls back to sequential tx.media.create, tx.contentNode.create, and snapshotVersion.create when createMany is omitted', async () => {
    const txClient = {
      $executeRaw: jest.fn(),
      media: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => data),
      },
      contentNode: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => data),
      },
      snapshotVersion: {
        create: jest.fn().mockResolvedValue({ id: 'snap-fallback' }),
      },
    };
    const mockClient = {
      $executeRaw: jest.fn(),
      $transaction: jest.fn(async (fn: (_tx: typeof txClient) => Promise<unknown>) => fn(txClient)),
    };

    const repo = new MediaRepository(mockClient);
    const created = await repo.createGuestPhotosBatch(
      [
        { url: '/uploads/photos/fb-1.jpg', caption: 'Toast 1' },
        { url: '/uploads/photos/fb-2.jpg', caption: 'Toast 2' },
      ],
      'Uncle Bob'
    );

    await Promise.resolve();
    await Promise.resolve();

    expect(mockClient.$transaction).toHaveBeenCalledTimes(1);
    expect(txClient.media.create).toHaveBeenCalledTimes(2);
    expect(txClient.contentNode.create).toHaveBeenCalledTimes(2);
    expect(txClient.snapshotVersion.create).toHaveBeenCalledTimes(4);
    expect(txClient.$executeRaw).not.toHaveBeenCalled();
    expect(mockClient.$executeRaw).not.toHaveBeenCalled();
    expect(created).toHaveLength(2);
    expect((created[0].node.data as Record<string, unknown>).mediaId).toBe(created[0].media.id);
    expect((created[1].node.data as Record<string, unknown>).mediaId).toBe(created[1].media.id);
  });
});

describe('MediaRepository indexed $queryRaw paths and parallel enrichment', () => {
  it('runs ContentNode mediaId lookup and entity-binding UNION query concurrently via Promise.all in getAllMedia', async () => {
    const now = new Date('2026-06-20T12:00:00.000Z');
    let inFlight = 0;
    let maxInFlight = 0;
    let resolveFirst!: (_value: unknown) => void;
    let resolveSecond!: (_value: unknown) => void;

    const queryRaw = jest.fn().mockImplementation((sqlArg: { strings?: string[]; sql?: string }) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const sqlText = Array.isArray(sqlArg?.strings) ? sqlArg.strings.join('') : String(sqlArg?.sql ?? '');
      if (sqlText.includes('FROM') && sqlText.includes('ContentNode')) {
        return new Promise((resolve) => {
          resolveFirst = (val) => {
            inFlight -= 1;
            resolve(val);
          };
        });
      }
      return new Promise((resolve) => {
        resolveSecond = (val) => {
          inFlight -= 1;
          resolve(val);
        };
      });
    });

    const mockClient = {
      $queryRaw: queryRaw,
      media: {
        count: jest.fn().mockResolvedValue(2),
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'media-1',
            url: '/uploads/photos/one.jpg',
            altText: 'One',
            isDecorative: false,
            isSample: false,
            createdAt: now,
            updatedAt: now,
          },
          {
            id: 'media-2',
            url: '/uploads/photos/two.jpg',
            altText: 'Two',
            isDecorative: false,
            isSample: false,
            createdAt: now,
            updatedAt: now,
          },
        ]),
      },
    };

    const repo = new MediaRepository(mockClient);
    const pendingResult = repo.getAllMedia({ page: 1, limit: 20 });

    // Wait for media.findMany + count to settle and launch both enrichment queries
    await new Promise((resolve) => setImmediate(resolve));

    expect(queryRaw).toHaveBeenCalledTimes(2);
    expect(maxInFlight).toBe(2);

    resolveFirst([
      {
        tags: ['gallery'],
        data: {
          mediaId: 'media-1',
          url: '/uploads/photos/one.jpg',
          status: 'APPROVED',
          isVisible: true,
          publishToGallery: true,
          caption: 'First dance',
        },
      },
    ]);
    resolveSecond([{ mediaId: 'media-2' }]);

    const result = await pendingResult;
    expect(result.data).toHaveLength(2);
    expect(result.data[0].publishToGallery).toBe(true);
    expect(result.data[0].caption).toBe('First dance');
    expect(result.data[1].publishToGallery).toBe(false);
    expect(result.data[1].exportEligible).toBe(false);
  });

  it('uses indexed ("data"->>\'mediaId\') SQL lookup via tx.$queryRaw in updateMedia and deleteMedia', async () => {
    const now = new Date('2026-06-20T12:00:00.000Z');
    const queryRaw = jest.fn().mockResolvedValue([
      {
        id: 'photo-node-raw-1',
        type: 'Photo',
        tags: ['gallery'],
        data: {
          mediaId: 'media-raw-1',
          url: '/uploads/photos/raw-1.jpg',
          status: 'APPROVED',
          isVisible: true,
        },
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      },
    ]);

    const txClient = {
      $queryRaw: queryRaw,
      media: {
        update: jest.fn().mockResolvedValue({
          id: 'media-raw-1',
          url: '/uploads/photos/raw-1.jpg',
          altText: 'Updated alt',
          isDecorative: false,
          isSample: false,
          createdAt: now,
          updatedAt: now,
        }),
        findUnique: jest.fn().mockResolvedValue({
          id: 'media-raw-1',
          weddingPartyMembers: [],
          attractions: [],
          registryItems: [],
        }),
        delete: jest.fn().mockResolvedValue({
          id: 'media-raw-1',
          url: '/uploads/photos/raw-1.jpg',
          altText: 'Updated alt',
          isDecorative: false,
          isSample: false,
          createdAt: now,
          updatedAt: now,
        }),
      },
      contentNode: {
        findMany: jest.fn(),
        update: jest.fn().mockResolvedValue({
          id: 'photo-node-raw-1',
          type: 'Photo',
          tags: ['gallery'],
          data: {
            mediaId: 'media-raw-1',
            url: '/uploads/photos/raw-1.jpg',
            altText: 'Updated alt',
            status: 'APPROVED',
            isVisible: true,
          },
          createdAt: now,
          updatedAt: now,
        }),
        delete: jest.fn().mockResolvedValue({ id: 'photo-node-raw-1' }),
      },
      snapshotVersion: {
        create: jest.fn().mockResolvedValue({ id: 'snap-1' }),
      },
    };

    const mockClient = {
      $transaction: jest.fn(async (fn: (_tx: typeof txClient) => Promise<unknown>) => fn(txClient)),
    };

    const repo = new MediaRepository(mockClient);

    await repo.updateMedia('media-raw-1', { altText: 'Updated alt' }, 'Admin');
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(txClient.contentNode.findMany).not.toHaveBeenCalled();
    const updateSqlArg = queryRaw.mock.calls[0][0];
    const updateSqlText = Array.isArray(updateSqlArg?.strings)
      ? updateSqlArg.strings.join('')
      : String(updateSqlArg?.sql ?? '');
    expect(updateSqlText).toContain('("data"->>\'mediaId\') =');

    await repo.deleteMedia('media-raw-1', 'Admin');
    expect(queryRaw).toHaveBeenCalledTimes(2);
    expect(txClient.contentNode.findMany).not.toHaveBeenCalled();
    expect(txClient.contentNode.delete).toHaveBeenCalledWith({ where: { id: 'photo-node-raw-1' } });
  });
});

