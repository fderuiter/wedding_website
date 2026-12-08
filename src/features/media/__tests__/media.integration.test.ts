/**
 * @jest-environment node
 */

import { MediaRepository } from '../repository';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { MediaSchema } from '../schemas';
// eslint-disable-next-line no-restricted-imports
import { ContentRepository } from '@/features/content/repository';
// eslint-disable-next-line no-restricted-imports
import { ContentService } from '@/features/content/service';

// Unmock @prisma/client for this test file so we can interact with the real PostgreSQL container
jest.unmock('@prisma/client');
jest.unmock('@prisma/adapter-pg');
jest.unmock('pg');

const { PrismaClient } = jest.requireActual('@prisma/client');

const connectionString = process.env.DATABASE_URL || 'postgresql://wedding:wedding123@localhost:5432/wedding_test?schema=public';

const pool = new Pool({ connectionString });
const adapter = new PrismaPg(pool);
const realPrisma = new PrismaClient({ adapter });

// Instantiate MediaRepository with the real PrismaClient
const realRepository = new MediaRepository(realPrisma);
const realContentRepository = new ContentRepository(realPrisma);
const realContentService = new ContentService(realContentRepository);

describe('Media Repository & Rollback Database Integration', () => {
  beforeEach(async () => {
    // Clean up database tables before each test
    await realPrisma.snapshotVersion.deleteMany();
    await realPrisma.contentNode.deleteMany();
    await realPrisma.weddingPartyMember.deleteMany();
    await realPrisma.attraction.deleteMany();
    await realPrisma.contributor.deleteMany();
    await realPrisma.registryItem.deleteMany();
    await realPrisma.media.deleteMany();
  });

  afterAll(async () => {
    // Perform final cleanup and close connections
    await realPrisma.snapshotVersion.deleteMany();
    await realPrisma.contentNode.deleteMany();
    await realPrisma.weddingPartyMember.deleteMany();
    await realPrisma.attraction.deleteMany();
    await realPrisma.contributor.deleteMany();
    await realPrisma.registryItem.deleteMany();
    await realPrisma.media.deleteMany();
    await realPrisma.$disconnect();
    if (pool) {
      await pool.end();
    }
  });

  test('createMedia inserts media successfully and records an audit snapshot', async () => {
    const data = {
      url: 'https://example.com/sunset.jpg',
      altText: 'Beautiful Sunset',
      isDecorative: false,
    };

    const created = await realRepository.createMedia(data, 'AdminUser');

    expect(created.id).toBeDefined();
    expect(created.url).toBe(data.url);
    expect(created.altText).toBe(data.altText);
    expect(created.isDecorative).toBe(data.isDecorative);

    // Verify record in database
    const dbRecord = await realPrisma.media.findUnique({
      where: { id: created.id },
    });
    expect(dbRecord).not.toBeNull();
    expect(dbRecord!.url).toBe(data.url);

    // Verify audit snapshot was created
    const snapshots = await realPrisma.snapshotVersion.findMany({
      where: { entityType: 'Media', entityId: created.id },
    });
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].author).toBe('AdminUser');
    expect((snapshots[0].data as any).url).toBe(data.url);
  });

  test('updateMedia modifies media and creates updated audit snapshot', async () => {
    const created = await realRepository.createMedia({
      url: 'https://example.com/sunset.jpg',
      altText: 'Beautiful Sunset',
      isDecorative: false,
    });

    const updated = await realRepository.updateMedia(
      created.id,
      {
        altText: 'Stunning sunset over mountains',
        isDecorative: true,
      },
      'EditorUser'
    );

    expect(updated.altText).toBe('Stunning sunset over mountains');
    expect(updated.isDecorative).toBe(true);
    expect(updated.url).toBe('https://example.com/sunset.jpg');

    // Verify in database
    const dbRecord = await realPrisma.media.findUnique({
      where: { id: created.id },
    });
    expect(dbRecord!.altText).toBe('Stunning sunset over mountains');
    expect(dbRecord!.isDecorative).toBe(true);

    // Verify audit snapshots: should have 2 snapshots now (one for create, one for update)
    const snapshots = await realPrisma.snapshotVersion.findMany({
      where: { entityType: 'Media', entityId: created.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(snapshots).toHaveLength(2);
    expect(snapshots[0].author).toBe('EditorUser');
    expect((snapshots[0].data as any).altText).toBe('Stunning sunset over mountains');
  });

  test('deleteMedia deletes the record and logs deletion audit snapshot', async () => {
    const created = await realRepository.createMedia({
      url: 'https://example.com/sunset.jpg',
      altText: 'Beautiful Sunset',
      isDecorative: false,
    });

    const deleted = await realRepository.deleteMedia(created.id, 'DeleterUser');
    expect(deleted.id).toBe(created.id);

    // Verify it is gone from active records
    const dbRecord = await realPrisma.media.findUnique({
      where: { id: created.id },
    });
    expect(dbRecord).toBeNull();

    // Verify deletion audit snapshot
    const snapshots = await realPrisma.snapshotVersion.findMany({
      where: { entityType: 'Media', entityId: created.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(snapshots).toHaveLength(2); // create + delete
    expect(snapshots[0].author).toBe('DeleterUser');
    expect((snapshots[0].data as any).deleted).toBe(true);
  });

  test('successfully executes media rollback / restore logic matching the endpoint', async () => {
    // 1. Create a media asset
    const media = await realRepository.createMedia({
      url: 'https://example.com/v1.jpg',
      altText: 'Version 1 Alt',
      isDecorative: false,
    });

    // 2. Modify it to a new state
    await realRepository.updateMedia(media.id, {
      url: 'https://example.com/v2.jpg',
      altText: 'Version 2 Alt',
      isDecorative: true,
    });

    // 3. Find the first snapshot (v1) to restore back to
    const snapshots = await realPrisma.snapshotVersion.findMany({
      where: { entityType: 'Media', entityId: media.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(snapshots).toHaveLength(2);

    const firstSnapshot = snapshots[0];
    const snapshotData = firstSnapshot.data as any;

    // 4. Simulate the POST /api/admin/versions/[id]/restore logic for Media
    const parsedData = MediaSchema.parse({
      id: firstSnapshot.entityId,
      url: snapshotData.url ?? '',
      altText: snapshotData.altText ?? null,
      isDecorative: snapshotData.isDecorative ?? false,
      createdAt: snapshotData.createdAt ? new Date(snapshotData.createdAt) : new Date(),
      updatedAt: snapshotData.updatedAt ? new Date(snapshotData.updatedAt) : new Date(),
    });

    const data = {
      url: parsedData.url,
      altText: parsedData.altText,
      isDecorative: parsedData.isDecorative,
      createdAt: parsedData.createdAt,
      updatedAt: parsedData.updatedAt,
    };

    // Execute the upsert
    await realPrisma.media.upsert({
      where: { id: firstSnapshot.entityId },
      update: data,
      create: { id: firstSnapshot.entityId, ...data },
    });

    // Create new snapshot for rollback tracking
    const rollbackSnapshot = await realPrisma.snapshotVersion.create({
      data: {
        entityType: firstSnapshot.entityType,
        entityId: firstSnapshot.entityId,
        data: snapshotData,
        author: 'Admin (Rollback)',
      },
    });

    // 5. Verify database matches snapshot v1 exactly
    const finalRecord = await realPrisma.media.findUnique({
      where: { id: media.id },
    });
    expect(finalRecord).not.toBeNull();
    expect(finalRecord!.url).toBe('https://example.com/v1.jpg');
    expect(finalRecord!.altText).toBe('Version 1 Alt');
    expect(finalRecord!.isDecorative).toBe(false);

    // 6. Verify that a rollback snapshot is created in logs
    expect(rollbackSnapshot.author).toBe('Admin (Rollback)');
    const latestSnapshot = await realPrisma.snapshotVersion.findFirst({
      where: { entityType: 'Media', entityId: media.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(latestSnapshot!.author).toBe('Admin (Rollback)');
  });

  test('synchronizes Photo ContentNode across create, update, unpublish, and delete inside transactions', async () => {
    const created = await realRepository.createMedia(
      {
        url: '/uploads/local-ceremony.jpg',
        altText: 'Ceremony Entrance',
        isDecorative: false,
        publishToGallery: true,
      },
      'CoupleAdmin'
    );

    expect(created.publishToGallery).toBe(true);

    let publicPhotos = await realContentService.getPublicPhotos();
    expect(publicPhotos).toHaveLength(1);
    expect((publicPhotos[0].data as any).url).toBe('/uploads/local-ceremony.jpg');
    expect((publicPhotos[0].data as any).altText).toBe('Ceremony Entrance');
    expect((publicPhotos[0].data as any).title).toBeUndefined();
    expect((publicPhotos[0].data as any).mediaId).toBe(created.id);

    // Updating Media altText/URL updates the linked Photo ContentNode
    await realRepository.updateMedia(
      created.id,
      {
        url: '/uploads/local-ceremony-edited.jpg',
        altText: 'Updated Ceremony Entrance',
      },
      'CoupleAdmin'
    );

    publicPhotos = await realContentService.getPublicPhotos();
    expect(publicPhotos).toHaveLength(1);
    expect((publicPhotos[0].data as any).url).toBe('/uploads/local-ceremony-edited.jpg');
    expect((publicPhotos[0].data as any).altText).toBe('Updated Ceremony Entrance');
    expect((publicPhotos[0].data as any).title).toBeUndefined();

    // Unpublishing removes linked Photo ContentNode, and re-publishing restores it
    await realRepository.updateMedia(created.id, { publishToGallery: false }, 'CoupleAdmin');
    expect(await realContentService.getPublicPhotos()).toHaveLength(0);

    await realRepository.updateMedia(created.id, { publishToGallery: true }, 'CoupleAdmin');
    expect(await realContentService.getPublicPhotos()).toHaveLength(1);

    // Deleting Media record deletes its linked Photo ContentNode
    await realRepository.deleteMedia(created.id, 'CoupleAdmin');
    expect(await realContentService.getPublicPhotos()).toHaveLength(0);
  });

  test('excludes registry item images from getPublicPhotos unless publishToGallery is enabled', async () => {
    const registryMedia = await realRepository.createMedia(
      {
        url: '/uploads/registry-kettle.jpg',
        altText: 'Electric Kettle',
        isDecorative: false,
      },
      'Admin'
    );

    await realPrisma.registryItem.create({
      data: {
        name: 'Electric Kettle',
        description: 'Matte black gooseneck kettle',
        price: 85,
        quantity: 1,
        category: 'Kitchen',
        vendorUrl: 'https://store.example.com/kettle',
        imageId: registryMedia.id,
      },
    });

    // Even if a legacy Photo ContentNode points to registryMedia without publishToGallery, it is excluded
    await realPrisma.contentNode.create({
      data: {
        type: 'Photo',
        tags: ['gallery'],
        data: {
          url: registryMedia.url,
          title: 'Electric Kettle',
          status: 'APPROVED',
          isVisible: true,
          mediaId: registryMedia.id,
        },
      },
    });

    expect(await realContentService.getPublicPhotos()).toHaveLength(0);

    // Enabling gallery publishing makes it appear in getPublicPhotos
    await realRepository.updateMedia(registryMedia.id, { publishToGallery: true }, 'Admin');
    const published = await realContentService.getPublicPhotos();
    expect(published).toHaveLength(1);
    expect((published[0].data as any).mediaId).toBe(registryMedia.id);
  });

  test('persists, surfaces, and clears caption and uploaderName on linked Photo ContentNode without failing Prisma Media writes', async () => {
    const created = await realRepository.createMedia(
      {
        url: '/uploads/photos/guest-toast.jpg',
        altText: 'Champagne Toast',
        isDecorative: false,
        publishToGallery: true,
        caption: 'To the happy couple!',
        uploaderName: 'Aunt Clara',
      },
      'Admin'
    );

    expect(created.caption).toBe('To the happy couple!');
    expect(created.uploaderName).toBe('Aunt Clara');

    const listed = await realRepository.getAllMedia();
    const matched = listed.data.find((item) => item.id === created.id);
    expect(matched?.caption).toBe('To the happy couple!');
    expect(matched?.uploaderName).toBe('Aunt Clara');

    // Update caption and clear uploaderName
    const updated = await realRepository.updateMedia(
      created.id,
      {
        caption: 'Polished Toast Caption',
        uploaderName: '   ',
      },
      'Admin'
    );
    expect(updated.caption).toBe('Polished Toast Caption');
    expect(updated.uploaderName).toBeUndefined();

    const publicPhotos = await realContentService.getPublicPhotos();
    expect(publicPhotos).toHaveLength(1);
    expect((publicPhotos[0].data as any).caption).toBe('Polished Toast Caption');
    expect((publicPhotos[0].data as any).uploaderName).toBeUndefined();
  });

  test('deleteMedia removes the Media row, linked Photo ContentNode, and the underlying local file on disk', async () => {
    const fs = await import('fs/promises');
    const path = await import('path');
    const filename = `__integration_cleanup_${process.pid}_${Date.now()}.jpg`;
    const uploadsPhotosDir = path.join(process.cwd(), 'public', 'uploads', 'photos');
    await fs.mkdir(uploadsPhotosDir, { recursive: true });
    const filePath = path.join(uploadsPhotosDir, filename);
    await fs.writeFile(filePath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    try {
      const created = await realRepository.createMedia(
        {
          url: `/uploads/photos/${filename}`,
          altText: 'Ephemeral Guest Photo',
          isDecorative: false,
          publishToGallery: true,
        },
        'Admin'
      );

      expect(await realContentService.getPublicPhotos()).toHaveLength(1);

      await realRepository.deleteMedia(created.id, 'Admin');

      expect(await realPrisma.media.findUnique({ where: { id: created.id } })).toBeNull();
      expect(await realContentService.getPublicPhotos()).toHaveLength(0);
      await expect(fs.access(filePath)).rejects.toThrow();
    } finally {
      await fs.rm(filePath, { force: true });
    }
  });

  test('preserves PENDING ContentNode status, guest-upload tags, caption, and uploaderName when editing unpublished or pending guest uploads', async () => {
    const guestMedia = await realRepository.createMedia(
      {
        url: '/uploads/photos/pending-guest.jpg',
        altText: 'Guest Upload Pending',
        isDecorative: false,
      },
      'Guest'
    );

    const pendingNode = await realPrisma.contentNode.create({
      data: {
        type: 'Photo',
        tags: ['gallery', 'guest-upload'],
        data: {
          url: guestMedia.url,
          mediaId: guestMedia.id,
          title: 'Raw Guest Caption',
          caption: 'Raw Guest Caption',
          uploaderName: 'Cousin Maya',
          originalFilename: 'IMG_9999.JPG',
          status: 'PENDING',
          isVisible: false,
        },
      },
    });

    // Admin edits altText in Media Library while publishToGallery remains false
    const editedPending = await realRepository.updateMedia(
      guestMedia.id,
      {
        altText: 'Polished Alt Text',
        publishToGallery: false,
      },
      'Admin'
    );
    expect(editedPending.publishToGallery).toBe(false);
    expect(editedPending.moderationStatus).toBe('PENDING');

    const preservedPending = await realPrisma.contentNode.findUnique({
      where: { id: pendingNode.id },
    });
    expect(preservedPending).not.toBeNull();
    expect(preservedPending!.tags).toEqual(['gallery', 'guest-upload']);
    expect((preservedPending!.data as any).status).toBe('PENDING');
    expect((preservedPending!.data as any).isVisible).toBe(false);
    expect((preservedPending!.data as any).caption).toBe('Raw Guest Caption');
    expect((preservedPending!.data as any).uploaderName).toBe('Cousin Maya');
    expect((preservedPending!.data as any).originalFilename).toBe('IMG_9999.JPG');

    // Publishing approves the node; unpublishing and re-publishing retains guest-upload tag and attribution
    const approved = await realRepository.updateMedia(
      guestMedia.id,
      { publishToGallery: true },
      'Admin'
    );
    expect(approved.publishToGallery).toBe(true);
    expect(approved.moderationStatus).toBe('APPROVED');

    const hidden = await realRepository.updateMedia(
      guestMedia.id,
      { publishToGallery: false },
      'Admin'
    );
    expect(hidden.publishToGallery).toBe(false);
    expect(hidden.moderationStatus).toBe('APPROVED');
    expect(await realContentService.getPublicPhotos()).toHaveLength(0);

    const republished = await realRepository.updateMedia(
      guestMedia.id,
      { publishToGallery: true },
      'Admin'
    );
    expect(republished.publishToGallery).toBe(true);
    expect(republished.caption).toBe('Raw Guest Caption');
    expect(republished.uploaderName).toBe('Cousin Maya');

    const publicPhotos = await realContentService.getPublicPhotos();
    expect(publicPhotos).toHaveLength(1);
    expect(publicPhotos[0].tags).toContain('guest-upload');
    expect((publicPhotos[0].data as any).caption).toBe('Raw Guest Caption');
    expect((publicPhotos[0].data as any).uploaderName).toBe('Cousin Maya');
  });

  test('guards deleteMedia with HTTP 409 ApiError naming linked WeddingPartyMember, Attraction, or RegistryItem records', async () => {
    const boundMedia = await realRepository.createMedia(
      {
        url: '/uploads/portrait.jpg',
        altText: 'Wedding Party Portrait',
        isDecorative: false,
      },
      'Admin'
    );

    await realPrisma.weddingPartyMember.create({
      data: {
        name: 'Jordan Taylor',
        role: 'Best Person',
        bio: 'Childhood friend',
        order: 1,
        photoId: boundMedia.id,
      },
    });

    await expect(realRepository.deleteMedia(boundMedia.id, 'Admin')).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining('WeddingPartyMember "Jordan Taylor"'),
    });

    expect(await realPrisma.media.findUnique({ where: { id: boundMedia.id } })).not.toBeNull();
  });

  test('createGuestPhotosBatch persists a 10-photo batch in one transaction with zero snapshot prunes and leaves zero orphans on rollback', async () => {
    const sharedPrismaModule = await import('@/lib/prisma');
    const originalTransaction = realPrisma.$transaction.bind(realPrisma);
    const txSpy = jest.spyOn(realPrisma, '$transaction');
    const realExecuteRawSpy = jest.spyOn(realPrisma, '$executeRaw');
    const sharedExecuteRawSpy =
      typeof sharedPrismaModule.prisma?.$executeRaw === 'function'
        ? jest.spyOn(sharedPrismaModule.prisma, '$executeRaw')
        : null;

    try {
      const batchInput = Array.from({ length: 10 }, (_, idx) => {
        const num = idx + 1;
        return {
          url: `/uploads/photos/guest-batch-${String(num).padStart(2, '0')}.jpg`,
          title: `Reception Moment ${num}`,
          altText: `Reception Moment ${num}`,
          isDecorative: false,
          status: (idx % 2 === 0 ? 'PENDING' : 'APPROVED') as 'PENDING' | 'APPROVED',
          isVisible: idx % 2 !== 0,
          uploaderName: 'Cousin Maya',
          caption: `Reception Moment ${num}`,
          originalFilename: `IMG_${String(num).padStart(4, '0')}.JPG`,
        };
      });

      const createdBatch = await realRepository.createGuestPhotosBatch(batchInput, 'Cousin Maya');

      // Flush microtasks where deferred post-commit pruning would run if scheduled
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(txSpy).toHaveBeenCalledTimes(1);
      expect(realExecuteRawSpy).not.toHaveBeenCalled();
      if (sharedExecuteRawSpy) {
        expect(sharedExecuteRawSpy).not.toHaveBeenCalled();
      }

      expect(createdBatch).toHaveLength(10);
      expect(createdBatch.map((entry) => entry.media.url)).toEqual(
        batchInput.map((item) => item.url)
      );

      const dbMedia = await realPrisma.media.findMany({
        orderBy: { createdAt: 'asc' },
      });
      const dbNodes = await realPrisma.contentNode.findMany({
        where: { type: 'Photo' },
        orderBy: { createdAt: 'asc' },
      });
      const dbSnapshots = await realPrisma.snapshotVersion.findMany();

      expect(dbMedia).toHaveLength(10);
      expect(dbNodes).toHaveLength(10);
      expect(dbSnapshots).toHaveLength(20);

      for (let i = 0; i < 10; i += 1) {
        expect(dbMedia[i].id).toBe(createdBatch[i].media.id);
        expect(dbNodes[i].id).toBe(createdBatch[i].node.id);
        expect(dbNodes[i].tags).toEqual(['gallery', 'guest-upload']);
        expect((dbNodes[i].data as Record<string, unknown>).mediaId).toBe(dbMedia[i].id);
        expect((dbNodes[i].data as Record<string, unknown>).originalFilename).toBe(
          batchInput[i].originalFilename
        );
      }

      const activePublicPhotoIds = await realContentRepository.getActivePublicPhotoIds();
      const expectedApprovedNodeIdsDesc = createdBatch
        .filter((_, idx) => idx % 2 !== 0)
        .map((entry) => entry.node.id)
        .reverse();
      expect(activePublicPhotoIds).toEqual(expectedApprovedNodeIdsDesc);

      // Clean up committed rows before testing mid-transaction rollback
      await realPrisma.snapshotVersion.deleteMany();
      await realPrisma.contentNode.deleteMany();
      await realPrisma.media.deleteMany();
      txSpy.mockClear();
      realExecuteRawSpy.mockClear();
      sharedExecuteRawSpy?.mockClear();

      // Simulate failure inside the single transaction AFTER tx.media.createMany has inserted 10 rows
      txSpy.mockImplementationOnce(async (arg: any, ...rest: any[]) => {
        if (typeof arg === 'function') {
          return originalTransaction(async (tx: any) => {
            const failingTx = Object.create(tx, {
              contentNode: {
                value: {
                  ...tx.contentNode,
                  createMany: async () => {
                    throw new Error('Simulated ContentNode insert failure after Media insert');
                  },
                },
              },
            });
            return arg(failingTx);
          }, ...rest);
        }
        return originalTransaction(arg, ...rest);
      });

      await expect(
        realRepository.createGuestPhotosBatch(batchInput, 'Cousin Maya')
      ).rejects.toThrow('Simulated ContentNode insert failure after Media insert');

      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(txSpy).toHaveBeenCalledTimes(1);
      expect(realExecuteRawSpy).not.toHaveBeenCalled();
      if (sharedExecuteRawSpy) {
        expect(sharedExecuteRawSpy).not.toHaveBeenCalled();
      }
      expect(await realPrisma.media.count()).toBe(0);
      expect(await realPrisma.contentNode.count()).toBe(0);
      expect(await realPrisma.snapshotVersion.count()).toBe(0);
    } finally {
      txSpy.mockRestore();
      realExecuteRawSpy.mockRestore();
      sharedExecuteRawSpy?.mockRestore();
    }
  });

  test('POST /api/guest/photos/upload persists 10 photos in one transaction with zero prunes and removes uploaded files + DB rows on rollback', async () => {
    const fs = await import('fs/promises');
    const path = await import('path');
    const { NextRequest } = await import('next/server');
    const { POST: uploadPost } = await import('@/app/api/guest/photos/upload/route');
    const { mediaRepository } = await import('../repository');
    const { GUEST_COOKIE, signGuestToken } = await import('@/core/auth/guest.server');
    const { resetStorageProvider } = await import('@/utils/storage');
    const { resetRateLimitsForTesting } = await import('@/utils/rateLimit');
    const sharedPrismaModule = await import('@/lib/prisma');

    const prevMediaClient = mediaRepository.client;
    mediaRepository.client = realPrisma;
    resetStorageProvider();
    resetRateLimitsForTesting();

    const originalTransaction = realPrisma.$transaction.bind(realPrisma);
    const txSpy = jest.spyOn(realPrisma, '$transaction');
    const realExecuteRawSpy = jest.spyOn(realPrisma, '$executeRaw');
    const sharedExecuteRawSpy =
      typeof sharedPrismaModule.prisma?.$executeRaw === 'function'
        ? jest.spyOn(sharedPrismaModule.prisma, '$executeRaw')
        : null;

    await realPrisma.appConfig.upsert({
      where: { id: 'global' },
      update: { autoApproveGuestPhotos: true, modules: { gallery: true } },
      create: { id: 'global', autoApproveGuestPhotos: true, modules: { gallery: true } },
    });

    const validPngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    );
    const createdDiskPaths: string[] = [];

    const buildTenPhotoRequest = async (): Promise<InstanceType<typeof NextRequest>> => {
      const token = await signGuestToken({ guest: true });
      const formData = new FormData();
      for (let i = 1; i <= 10; i += 1) {
        formData.append(
          'files',
          new File([validPngBytes], `upload-${String(i).padStart(2, '0')}.png`, {
            type: 'image/png',
          })
        );
        formData.append('captions', `Live Caption ${i}`);
      }
      formData.append('uploaderName', 'Uncle Leo');

      const req = new NextRequest('http://localhost:3000/api/guest/photos/upload', {
        method: 'POST',
        headers: {
          host: 'localhost:3000',
          cookie: `${GUEST_COOKIE}=${token}`,
        },
      });
      return Object.assign(req, { formData: async () => formData });
    };

    try {
      const res = await uploadPost(await buildTenPhotoRequest());
      const json = await res.json();

      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(res.status).toBe(201);
      expect(json.success).toBe(true);
      expect(json.data).toHaveLength(10);
      expect(txSpy).toHaveBeenCalledTimes(1);
      expect(realExecuteRawSpy).not.toHaveBeenCalled();
      if (sharedExecuteRawSpy) {
        expect(sharedExecuteRawSpy).not.toHaveBeenCalled();
      }

      for (const item of json.data) {
        const diskPath = path.join(process.cwd(), 'public', String(item.url).replace(/^\/+/, ''));
        createdDiskPaths.push(diskPath);
        await expect(fs.access(diskPath)).resolves.toBeUndefined();
      }

      expect(await realPrisma.media.count()).toBe(10);
      expect(await realPrisma.contentNode.count({ where: { type: 'Photo' } })).toBe(10);
      expect(await realPrisma.snapshotVersion.count()).toBe(20);

      // Clean up before rollback verification
      for (const diskPath of createdDiskPaths.splice(0)) {
        await fs.rm(diskPath, { force: true });
      }
      await realPrisma.snapshotVersion.deleteMany();
      await realPrisma.contentNode.deleteMany();
      await realPrisma.media.deleteMany();
      txSpy.mockClear();
      realExecuteRawSpy.mockClear();
      sharedExecuteRawSpy?.mockClear();

      const photosDir = path.join(process.cwd(), 'public', 'uploads', 'photos');
      await fs.mkdir(photosDir, { recursive: true });
      const baselineFiles = new Set(await fs.readdir(photosDir));

      txSpy.mockImplementationOnce(async (arg: any, ...rest: any[]) => {
        if (typeof arg === 'function') {
          return originalTransaction(async (tx: any) => {
            const failingTx = Object.create(tx, {
              contentNode: {
                value: {
                  ...tx.contentNode,
                  createMany: async () => {
                    throw new Error('Simulated DB failure during guest photo upload');
                  },
                },
              },
            });
            return arg(failingTx);
          }, ...rest);
        }
        return originalTransaction(arg, ...rest);
      });

      const failRes = await uploadPost(await buildTenPhotoRequest());
      expect(failRes.status).toBe(500);

      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(txSpy).toHaveBeenCalledTimes(1);
      expect(realExecuteRawSpy).not.toHaveBeenCalled();
      expect(await realPrisma.media.count()).toBe(0);
      expect(await realPrisma.contentNode.count()).toBe(0);
      expect(await realPrisma.snapshotVersion.count()).toBe(0);

      const postFailureFiles = (await fs.readdir(photosDir)).filter((f) => !baselineFiles.has(f));
      expect(postFailureFiles).toEqual([]);
    } finally {
      mediaRepository.client = prevMediaClient;
      txSpy.mockRestore();
      realExecuteRawSpy.mockRestore();
      sharedExecuteRawSpy?.mockRestore();
      resetRateLimitsForTesting();
      resetStorageProvider();
      for (const diskPath of createdDiskPaths) {
        await fs.rm(diskPath, { force: true });
      }
      await realPrisma.appConfig.deleteMany({ where: { id: 'global' } });
    }
  });

  test('executes unfiltered export preflight and download in 2 SQL queries total while enforcing eligibility, entity-bound exclusions, and blocked URL shadowing', async () => {
    const { NextRequest } = await import('next/server');
    const { GET: exportGet, processExportRequest } = await import('@/app/api/media/export/route');
    const { ADMIN_COOKIE, signAdminToken } = await import('@/core/auth/auth.server');
    const { prisma: sharedPrisma } = await import('@/lib/prisma');

    await realPrisma.appConfig.upsert({
      where: { id: 'global' },
      update: { modules: { gallery: true } },
      create: { id: 'global', modules: { gallery: true } },
    });

    const adminToken = await signAdminToken({ isAdmin: true });
    const makeAdminGet = (url: string) =>
      new NextRequest(url, {
        headers: {
          host: 'localhost:3000',
          cookie: `${ADMIN_COOKIE}=${adminToken}`,
        },
      });

    try {
      // Empty catalog -> preflight returns 404
      const emptyRes = await exportGet(
        makeAdminGet('http://localhost:3000/api/media/export?preflight=1')
      );
      expect(emptyRes.status).toBe(404);

      // 1. Eligible standalone Media (no Photo node)
      const standaloneMedia = await realPrisma.media.create({
        data: { url: '/uploads/photos/standalone.jpg', altText: 'Standalone', isSample: false },
      });

      // 2. Eligible Photo node linked to Media
      const approvedMedia = await realPrisma.media.create({
        data: { url: '/uploads/photos/approved.jpg', altText: 'Approved Alt', isSample: false },
      });
      await realPrisma.contentNode.create({
        data: {
          type: 'Photo',
          tags: ['gallery'],
          data: {
            url: approvedMedia.url,
            mediaId: approvedMedia.id,
            caption: 'Approved Caption',
            uploaderName: 'Aunt Clara',
            status: 'APPROVED',
            isVisible: true,
          },
        },
      });

      // 3. PENDING Photo node shadowing both its linked Media and another approved node sharing the same URL
      const pendingMedia = await realPrisma.media.create({
        data: { url: '/uploads/photos/shadowed-pending.jpg', altText: 'Pending', isSample: false },
      });
      await realPrisma.contentNode.create({
        data: {
          type: 'Photo',
          tags: ['gallery', 'guest-upload'],
          data: {
            url: pendingMedia.url,
            mediaId: pendingMedia.id,
            status: 'PENDING',
            isVisible: false,
          },
        },
      });
      await realPrisma.contentNode.create({
        data: {
          type: 'Photo',
          tags: ['gallery'],
          data: {
            url: pendingMedia.url,
            status: 'APPROVED',
            isVisible: true,
          },
        },
      });

      // 4. REJECTED, hidden, and sample Photo nodes
      await realPrisma.contentNode.createMany({
        data: [
          {
            type: 'Photo',
            tags: ['gallery'],
            data: { url: '/uploads/photos/rejected.jpg', status: 'REJECTED', isVisible: false },
          },
          {
            type: 'Photo',
            tags: ['gallery'],
            data: { url: '/uploads/photos/hidden.jpg', status: 'APPROVED', isVisible: false },
          },
          {
            type: 'Photo',
            tags: ['gallery'],
            data: { url: '/uploads/photos/sample-node.jpg', status: 'APPROVED', isVisible: true, isSample: true },
          },
        ],
      });

      // 5. Sample Media shadowing a Photo node with the same URL
      const sampleMedia = await realPrisma.media.create({
        data: { url: '/uploads/photos/sample-media.jpg', altText: 'Sample', isSample: true },
      });
      await realPrisma.contentNode.create({
        data: {
          type: 'Photo',
          tags: ['gallery'],
          data: { url: sampleMedia.url, status: 'APPROVED', isVisible: true },
        },
      });

      // 6. Entity-bound Media rows (WeddingPartyMember, Attraction, RegistryItem) excluded unless publishToGallery=true
      const partyMedia = await realPrisma.media.create({
        data: { url: '/uploads/party-member.jpg', altText: 'Party', isSample: false },
      });
      await realPrisma.weddingPartyMember.create({
        data: { name: 'Alex', role: 'Officiant', bio: 'Friend', photoId: partyMedia.id },
      });

      const attractionMedia = await realPrisma.media.create({
        data: { url: '/uploads/attraction.jpg', altText: 'Attraction', isSample: false },
      });
      await realPrisma.attraction.create({
        data: {
          name: 'Botanical Garden',
          description: 'Scenic garden',
          category: 'Parks',
          website: 'https://example.com',
          directions: 'North',
          latitude: 0,
          longitude: 0,
          imageId: attractionMedia.id,
        },
      });

      const registryExcludedMedia = await realPrisma.media.create({
        data: { url: '/uploads/registry-excluded.jpg', altText: 'Kettle', isSample: false },
      });
      await realPrisma.registryItem.create({
        data: {
          name: 'Kettle',
          description: 'Electric kettle',
          category: 'Kitchen',
          price: 50,
          imageId: registryExcludedMedia.id,
        },
      });
      await realPrisma.contentNode.create({
        data: {
          type: 'Photo',
          tags: ['gallery'],
          data: {
            url: registryExcludedMedia.url,
            mediaId: registryExcludedMedia.id,
            status: 'APPROVED',
            isVisible: true,
          },
        },
      });

      const registryPublishedMedia = await realPrisma.media.create({
        data: { url: '/uploads/registry-published.jpg', altText: 'Published Gift', isSample: false },
      });
      await realPrisma.registryItem.create({
        data: {
          name: 'Art Print',
          description: 'Framed print',
          category: 'Art',
          price: 120,
          imageId: registryPublishedMedia.id,
        },
      });
      await realPrisma.contentNode.create({
        data: {
          type: 'Photo',
          tags: ['gallery'],
          data: {
            url: registryPublishedMedia.url,
            mediaId: registryPublishedMedia.id,
            status: 'APPROVED',
            isVisible: true,
            publishToGallery: true,
          },
        },
      });

      const queryRawSpy = jest.spyOn(sharedPrisma, '$queryRaw');
      const mediaFindManySpy = jest.spyOn(sharedPrisma.media, 'findMany');
      const nodeFindManySpy = jest.spyOn(sharedPrisma.contentNode, 'findMany');

      try {
        // Preflight pass: 1 SQL query
        const preflightRes = await exportGet(
          makeAdminGet('http://localhost:3000/api/media/export?preflight=1&filename=all-photos.zip')
        );
        expect(preflightRes.status).toBe(200);
        expect(await preflightRes.json()).toEqual({
          success: true,
          data: { ready: true, count: 3, filename: 'all-photos.zip' },
        });
        expect(queryRawSpy).toHaveBeenCalledTimes(1);
        expect(mediaFindManySpy).not.toHaveBeenCalled();
        expect(nodeFindManySpy).not.toHaveBeenCalled();

        // Download pass: 1 SQL query (2 total across preflight + download)
        const items = await processExportRequest();
        expect(queryRawSpy).toHaveBeenCalledTimes(2);
        expect(mediaFindManySpy).not.toHaveBeenCalled();
        expect(nodeFindManySpy).not.toHaveBeenCalled();

        expect(items.map((item) => item.url).sort()).toEqual(
          [approvedMedia.url, registryPublishedMedia.url, standaloneMedia.url].sort()
        );
        const approvedItem = items.find((item) => item.url === approvedMedia.url);
        expect(approvedItem?.caption).toBe('Approved Caption');
        expect(approvedItem?.uploaderName).toBe('Aunt Clara');
      } finally {
        queryRawSpy.mockRestore();
        mediaFindManySpy.mockRestore();
        nodeFindManySpy.mockRestore();
      }
    } finally {
      await realPrisma.appConfig.deleteMany({ where: { id: 'global' } });
    }
  });

  test('preserves legacy tag=guest-upload fallback when zero tagged Photo nodes exist and suppresses it when a tagged node exists', async () => {
    const { processExportRequest } = await import('@/app/api/media/export/route');

    const orphanGuestMedia = await realPrisma.media.create({
      data: { url: '/uploads/photos/orphan-guest.jpg', altText: '', isSample: false },
    });
    await realPrisma.media.create({
      data: { url: '/uploads/other/not-guest.jpg', altText: 'Other', isSample: false },
    });
    await realPrisma.media.create({
      data: { url: '/uploads/photos/sample-guest.jpg', altText: 'Sample', isSample: true },
    });

    // Zero Photo nodes with tag=guest-upload -> legacy fallback returns orphanGuestMedia
    const fallbackItems = await processExportRequest(undefined, 'guest-upload');
    expect(fallbackItems).toHaveLength(1);
    expect(fallbackItems[0]).toMatchObject({
      id: orphanGuestMedia.id,
      url: orphanGuestMedia.url,
      altText: 'Guest Photo',
    });

    // Once a Photo node carries tag=guest-upload (even PENDING), legacy fallback does not trigger
    await realPrisma.contentNode.create({
      data: {
        type: 'Photo',
        tags: ['gallery', 'guest-upload'],
        data: {
          url: '/uploads/photos/pending-guest-node.jpg',
          status: 'PENDING',
          isVisible: false,
        },
      },
    });
    const suppressedItems = await processExportRequest(undefined, 'guest-upload');
    expect(suppressedItems).toHaveLength(0);
  });

  test('resolves 100-item MediaRepository.getAllMedia and selective export lookups via 2-parameter ANY($2::text[]) SQL queries', async () => {
    const { processExportRequest } = await import('@/app/api/media/export/route');
    const { prisma: sharedPrisma } = await import('@/lib/prisma');

    const mediaInputs = Array.from({ length: 100 }, (_, i) => ({
      url: `/uploads/photos/batch-100-${String(i + 1).padStart(3, '0')}.jpg`,
      altText: `Batch Photo ${i + 1}`,
      isDecorative: false,
      isSample: false,
    }));
    await realPrisma.media.createMany({ data: mediaInputs });

    const createdMedia = (await realPrisma.media.findMany({
      orderBy: { url: 'asc' },
    })) as Array<{ id: string; url: string }>;
    expect(createdMedia).toHaveLength(100);

    await realPrisma.contentNode.createMany({
      data: createdMedia.map((media, idx) => ({
        type: 'Photo',
        tags: ['gallery', 'guest-upload'],
        data: {
          url: media.url,
          mediaId: media.id,
          title: `Title ${idx + 1}`,
          caption: `Caption ${idx + 1}`,
          uploaderName: `Guest ${idx + 1}`,
          status: idx < 60 ? 'APPROVED' : 'PENDING',
          isVisible: idx < 60,
        },
      })),
    });

    const realQueryRawSpy = jest.spyOn(realPrisma, '$queryRaw');
    const realNodeFindManySpy = jest.spyOn(realPrisma.contentNode, 'findMany');
    try {
      const pageResult = await realRepository.getAllMedia({ page: 1, limit: 100 });
      expect(pageResult.data).toHaveLength(100);
      expect(realNodeFindManySpy).not.toHaveBeenCalled();
      expect(realQueryRawSpy).toHaveBeenCalledTimes(2);

      const firstSqlArg = realQueryRawSpy.mock.calls[0]?.[0] as { values?: unknown[] } | undefined;
      expect(firstSqlArg?.values).toHaveLength(2);

      const byId = new Map(pageResult.data.map((item) => [item.id, item]));
      expect(byId.get(createdMedia[0].id)).toMatchObject({
        publishToGallery: true,
        moderationStatus: 'APPROVED',
        caption: 'Caption 1',
        uploaderName: 'Guest 1',
      });
      expect(byId.get(createdMedia[99].id)).toMatchObject({
        publishToGallery: false,
        moderationStatus: 'PENDING',
        caption: 'Caption 100',
        uploaderName: 'Guest 100',
      });
    } finally {
      realQueryRawSpy.mockRestore();
      realNodeFindManySpy.mockRestore();
    }

    const sharedQueryRawSpy = jest.spyOn(sharedPrisma, '$queryRaw');
    const sharedMediaFindManySpy = jest.spyOn(sharedPrisma.media, 'findMany');
    try {
      const hundredIds = createdMedia.map((m) => m.id);
      const selectedItems = await processExportRequest(hundredIds);
      expect(selectedItems).toHaveLength(60);
      expect(sharedMediaFindManySpy).not.toHaveBeenCalled();

      const contentNodeLookupCall = sharedQueryRawSpy.mock.calls.find((call) => {
        const sqlArg = call[0] as { strings?: string[]; values?: unknown[] } | undefined;
        return Array.isArray(sqlArg?.strings) && sqlArg.strings.join('').includes('"data"->>\'mediaId\'');
      });
      expect(contentNodeLookupCall).toBeDefined();
      expect((contentNodeLookupCall?.[0] as { values?: unknown[] }).values).toHaveLength(2);
    } finally {
      sharedQueryRawSpy.mockRestore();
      sharedMediaFindManySpy.mockRestore();
    }
  });
});
