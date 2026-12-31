/** @jest-environment node */

import {
  buildPhotoPollSnapshot,
  getOrLoadPhotoPollSnapshot,
  getOrLoadPublicPhotoCounts,
  invalidatePhotoPollSnapshotCache,
} from '../photoPollSnapshotCache';
import { contentRepository } from '@/features/content';
import { WeddingPartyAdminService } from '@/features/wedding-party';
import { AttractionAdminService } from '@/features/attractions';
import { RegistryItemAdminService } from '@/features/registry';

jest.mock('@/lib/audit', () => ({
  createAuditSnapshot: jest.fn().mockResolvedValue(undefined),
  createBatchAuditSnapshots: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/lib/geocoding', () => ({
  geocodeBestMatch: jest.fn().mockResolvedValue(null),
}));

describe('photoPollSnapshotCache invalidation hooks', () => {
  const seedSnapshot = async (id: string) => {
    const loader = jest.fn(async () =>
      buildPhotoPollSnapshot([id], new Date('2026-06-20T18:00:00.000Z'))
    );
    await getOrLoadPhotoPollSnapshot(loader, { ttlMs: 60_000 });
    return loader;
  };

  const expectCacheInvalidated = async () => {
    const probeLoader = jest.fn(async () =>
      buildPhotoPollSnapshot(['reloaded'], new Date('2026-06-20T19:00:00.000Z'))
    );
    const result = await getOrLoadPhotoPollSnapshot(probeLoader, { ttlMs: 60_000 });
    expect(probeLoader).toHaveBeenCalledTimes(1);
    expect(result.activeIds).toEqual(['reloaded']);
  };

  beforeEach(() => {
    invalidatePhotoPollSnapshotCache();
  });

  it('invalidates snapshot cache on ContentRepository photo create, update, delete, approvePhotosBatch, and rejectPhotosBatch', async () => {
    const now = new Date('2026-06-20T18:00:00.000Z');
    const photoRow = {
      id: 'photo-1',
      type: 'Photo',
      tags: ['gallery'],
      data: { url: '/uploads/photos/1.jpg', status: 'APPROVED', isVisible: true },
      createdAt: now,
      updatedAt: now,
    };

    const mockClient: Record<string, unknown> = {
      contentNode: {
        create: jest.fn().mockResolvedValue(photoRow),
        update: jest.fn().mockResolvedValue(photoRow),
        findUnique: jest.fn().mockResolvedValue(photoRow),
        delete: jest.fn().mockResolvedValue(photoRow),
        findMany: jest.fn().mockResolvedValue([photoRow]),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      media: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>): Promise<unknown> => fn(mockClient)),
    };

    const ContentRepoCtor = contentRepository.constructor as new (
      client: unknown
    ) => typeof contentRepository;
    const repo = new ContentRepoCtor(mockClient);

    await seedSnapshot('before-create');
    await repo.createNode({ type: 'Photo', data: photoRow.data });
    await expectCacheInvalidated();

    await seedSnapshot('before-update');
    await repo.updateNode('photo-1', { data: { ...photoRow.data, caption: 'Updated' } });
    await expectCacheInvalidated();

    await seedSnapshot('before-delete');
    await repo.deleteNode('photo-1');
    await expectCacheInvalidated();

    await seedSnapshot('before-approve');
    await repo.approvePhotosBatch(['photo-1']);
    await expectCacheInvalidated();

    await seedSnapshot('before-reject');
    await repo.rejectPhotosBatch(['photo-1']);
    await expectCacheInvalidated();
  });

  it('invalidates snapshot cache when WeddingPartyAdminService changes photoId bindings', async () => {
    const mockClient: Record<string, unknown> = {
      weddingPartyMember: {
        create: jest.fn().mockResolvedValue({ id: 'wpm-1', name: 'Alex', role: 'Best Person', photoId: 'media-1' }),
        update: jest.fn().mockResolvedValue({ id: 'wpm-1', name: 'Alex', role: 'Best Person', photoId: 'media-2' }),
        delete: jest.fn().mockResolvedValue({ id: 'wpm-1', name: 'Alex', role: 'Best Person', photoId: 'media-2' }),
      },
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>): Promise<unknown> => fn(mockClient)),
    };

    const service = new WeddingPartyAdminService(mockClient);

    await seedSnapshot('before-wpm-create');
    await service.create({ name: 'Alex', role: 'Best Person', bio: 'Friend', order: 0, photoId: 'media-1' });
    await expectCacheInvalidated();

    await seedSnapshot('before-wpm-update');
    await service.update('wpm-1', { name: 'Alex', role: 'Best Person', bio: 'Friend', order: 0, photoId: 'media-2' });
    await expectCacheInvalidated();

    await seedSnapshot('before-wpm-delete');
    await service.delete('wpm-1');
    await expectCacheInvalidated();
  });

  it('invalidates snapshot cache when AttractionAdminService changes imageId bindings', async () => {
    const service = new AttractionAdminService();
    const mockClient: Record<string, unknown> = {
      attraction: {
        findUnique: jest.fn().mockResolvedValue({ id: 'att-1', imageId: 'media-1' }),
        create: jest.fn().mockResolvedValue({ id: 'att-1', name: 'Hotel', imageId: 'media-1' }),
        update: jest.fn().mockResolvedValue({ id: 'att-1', name: 'Hotel', imageId: 'media-2' }),
        delete: jest.fn().mockResolvedValue({ id: 'att-1', name: 'Hotel', imageId: 'media-2' }),
      },
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>): Promise<unknown> => fn(mockClient)),
    };
    service.repo.client = mockClient;

    await seedSnapshot('before-att-create');
    await service.create({
      name: 'Grand Hotel',
      description: 'Downtown hotel',
      category: 'Hotel',
      website: 'https://grandhotel.example.com',
      directions: '123 Main St',
      latitude: 41.8998,
      longitude: -87.6233,
      isVisible: true,
      imageId: 'media-1',
    });
    await expectCacheInvalidated();

    await seedSnapshot('before-att-update');
    await service.update('att-1', {
      name: 'Grand Hotel',
      description: 'Downtown hotel',
      category: 'Hotel',
      imageId: 'media-2',
    });
    await expectCacheInvalidated();

    await seedSnapshot('before-att-delete');
    await service.delete('att-1');
    await expectCacheInvalidated();
  });

  it('invalidates snapshot cache when RegistryItemAdminService changes imageId bindings', async () => {
    const now = new Date('2026-06-20T18:00:00.000Z');
    const registryItemRow = {
      id: 'reg-1',
      itemType: 'PHYSICAL',
      paymentHandleType: null,
      paymentHandle: null,
      name: 'Espresso Machine',
      price: 500,
      quantity: 1,
      category: 'Kitchen',
      description: 'Coffee maker',
      imageId: 'media-1',
      image: {
        id: 'media-1',
        url: '/uploads/espresso.jpg',
        altText: 'Espresso Machine',
        isDecorative: false,
        createdAt: now,
        updatedAt: now,
      },
      vendorUrl: null,
      isGroupGift: false,
      isMostWanted: false,
      displayOrder: 0,
      amountContributed: 0,
      purchased: false,
      contributors: [],
      createdAt: now,
      updatedAt: now,
    };

    const mockClient: Record<string, unknown> = {
      registryItem: {
        create: jest.fn().mockResolvedValue(registryItemRow),
        update: jest.fn().mockResolvedValue({ ...registryItemRow, imageId: 'media-2' }),
        delete: jest.fn().mockResolvedValue(registryItemRow),
      },
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>): Promise<unknown> => fn(mockClient)),
    };

    const service = new RegistryItemAdminService(mockClient);

    await seedSnapshot('before-reg-create');
    await service.create({
      name: 'Espresso Machine',
      price: 500,
      category: 'Kitchen',
      description: 'Coffee maker',
      imageId: 'media-1',
    });
    await expectCacheInvalidated();

    await seedSnapshot('before-reg-update');
    await service.update('reg-1', { imageId: 'media-2' });
    await expectCacheInvalidated();

    await seedSnapshot('before-reg-delete');
    await service.delete('reg-1');
    await expectCacheInvalidated();
  });

  it('also invalidates dedicated cached public photo counts on mutation hooks', async () => {
    const now = new Date('2026-06-20T18:00:00.000Z');
    const photoRow = {
      id: 'photo-1',
      type: 'Photo',
      tags: ['gallery'],
      data: { url: '/uploads/photos/1.jpg', status: 'APPROVED', isVisible: true },
      createdAt: now,
      updatedAt: now,
    };

    const mockClient: Record<string, unknown> = {
      contentNode: {
        create: jest.fn().mockResolvedValue(photoRow),
      },
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>): Promise<unknown> => fn(mockClient)),
    };

    const ContentRepoCtor = contentRepository.constructor as new (
      client: unknown
    ) => typeof contentRepository;
    const repo = new ContentRepoCtor(mockClient);

    const initialCountsLoader = jest.fn(async () => ({ curated: 3, guest: 2 }));
    await getOrLoadPublicPhotoCounts(initialCountsLoader, { ttlMs: 60_000 });
    expect(initialCountsLoader).toHaveBeenCalledTimes(1);

    await repo.createNode({ type: 'Photo', data: photoRow.data });

    const reloadedCountsLoader = jest.fn(async () => ({ curated: 4, guest: 2 }));
    const reloaded = await getOrLoadPublicPhotoCounts(reloadedCountsLoader, { ttlMs: 60_000 });
    expect(reloadedCountsLoader).toHaveBeenCalledTimes(1);
    expect(reloaded).toEqual({ curated: 4, guest: 2 });
  });
});
