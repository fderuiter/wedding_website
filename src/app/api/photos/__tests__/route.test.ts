/** @jest-environment node */

import { GET } from '../route';
import { NextRequest } from 'next/server';
import { contentService } from '@/features/content';
import { getAppConfig } from '@/lib/config';
import { invalidatePhotoPollSnapshotCache } from '@/lib/photoPollSnapshotCache';

jest.mock('@/features/content', () => ({
  contentService: {
    getPublicPhotos: jest.fn(),
    getActivePublicPhotoIds: jest.fn(),
  },
}));

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn(),
}));

const mockFindFirstPrismaAppConfig = jest.fn();
jest.mock('@/lib/prisma', () => ({
  prisma: {
    appConfig: {
      findFirst: (...args: unknown[]) => mockFindFirstPrismaAppConfig(...args),
    },
  },
}));

const mockGetPublicPhotos = contentService.getPublicPhotos as jest.MockedFunction<
  typeof contentService.getPublicPhotos
>;
const mockGetActivePublicPhotoIds = contentService.getActivePublicPhotoIds as jest.MockedFunction<
  typeof contentService.getActivePublicPhotoIds
>;
const mockGetAppConfig = getAppConfig as jest.MockedFunction<typeof getAppConfig>;

describe('GET /api/photos', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    invalidatePhotoPollSnapshotCache();
    process.env.GUEST_SESSION_SECRET = 'test-photos-route-secret-at-least-32-characters';
    mockGetAppConfig.mockResolvedValue({
      modules: { gallery: true },
      baseUrl: 'https://wedding.example.com',
    } as any);
    mockFindFirstPrismaAppConfig.mockResolvedValue({ guestPhotoQrTokenVersion: 1 });
    mockGetActivePublicPhotoIds.mockResolvedValue(['photo-1', 'photo-2']);
  });

  it('returns approved public photos successfully', async () => {
    const mockNodes = [
      {
        id: 'photo-1',
        type: 'Photo',
        createdAt: new Date('2026-06-20T18:00:00.000Z'),
        updatedAt: new Date('2026-06-20T18:00:00.000Z'),
        data: {
          url: 'https://example.com/photo1.jpg',
          title: 'First Dance',
          altText: 'Couple first dance',
          status: 'APPROVED',
          isVisible: true,
        },
      },
      {
        id: 'photo-2',
        type: 'Photo',
        createdAt: new Date('2026-06-20T18:30:00.000Z'),
        updatedAt: new Date('2026-06-20T18:30:00.000Z'),
        data: {
          url: 'https://example.com/photo2.jpg',
          title: 'Cake Cutting',
          status: 'APPROVED',
          isVisible: true,
        },
      },
    ];

    mockGetPublicPhotos.mockResolvedValue(mockNodes as any);

    const req = new NextRequest('http://localhost/api/photos');
    const res = await GET(req);

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data).toBeUndefined(); // Verifies duplicate raw nodes are excluded
    expect(mockGetPublicPhotos).toHaveBeenCalledWith();
    expect(json.photos).toHaveLength(2);
    expect(json.photos[0]).toEqual({
      id: 'photo-1',
      url: 'https://example.com/photo1.jpg',
      title: 'First Dance',
      altText: 'Couple first dance',
      createdAt: '2026-06-20T18:00:00.000Z',
      updatedAt: '2026-06-20T18:00:00.000Z',
    });
    expect(json.photos[1]).toEqual({
      id: 'photo-2',
      url: 'https://example.com/photo2.jpg',
      title: 'Cake Cutting',
      altText: 'Cake Cutting',
      createdAt: '2026-06-20T18:30:00.000Z',
      updatedAt: '2026-06-20T18:30:00.000Z',
    });
  });

  it('includes guest caption, uploaderName, updatedAt, and prioritizes explicit title over caption', async () => {
    mockGetPublicPhotos.mockResolvedValue([
      {
        id: 'guest-node-1',
        type: 'Photo',
        tags: ['gallery', 'guest-upload'],
        createdAt: new Date('2026-06-20T20:00:00.000Z'),
        updatedAt: new Date('2026-06-20T20:05:00.000Z'),
        data: {
          url: '/uploads/photos/sparklers.jpg',
          title: 'Admin Polished Title',
          altText: 'Sparkler exit!',
          caption: 'Sparkler exit!',
          uploaderName: 'Aunt Clara',
          status: 'APPROVED',
          isVisible: true,
        },
      },
    ] as any);

    const req = new NextRequest('http://localhost/api/photos');
    const res = await GET(req);

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.photos).toEqual([
      {
        id: 'guest-node-1',
        url: '/uploads/photos/sparklers.jpg',
        title: 'Admin Polished Title',
        altText: 'Sparkler exit!',
        caption: 'Sparkler exit!',
        uploaderName: 'Aunt Clara',
        isGuestUpload: true,
        createdAt: '2026-06-20T20:00:00.000Z',
        updatedAt: '2026-06-20T20:05:00.000Z',
      },
    ]);
  });

  it('queries only photos created after since cursor and includes activeIds when since query parameter is present', async () => {
    mockGetPublicPhotos.mockResolvedValue([]);
    mockGetActivePublicPhotoIds.mockResolvedValueOnce(['photo-1', 'photo-3']);

    const req = new NextRequest('http://localhost/api/photos?since=2026-06-20T18:00:00.000Z');
    const res = await GET(req);

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.photos).toEqual([]);
    expect(json.activeIds).toEqual(['photo-1', 'photo-3']);
    expect(json.data).toBeUndefined();
    expect(mockGetPublicPhotos).toHaveBeenCalledWith({
      since: new Date('2026-06-20T18:00:00.000Z'),
    });
    expect(mockGetActivePublicPhotoIds).toHaveBeenCalledTimes(1);
  });

  it('returns 400 when since query parameter is not a valid date', async () => {
    const req = new NextRequest('http://localhost/api/photos?since=invalid-date');
    const res = await GET(req);

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error).toContain('Invalid "since" parameter');
  });

  it('returns empty array when no approved photos exist', async () => {
    mockGetPublicPhotos.mockResolvedValue([]);

    const req = new NextRequest('http://localhost/api/photos');
    const res = await GET(req);

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.photos).toEqual([]);
  });

  it('returns 404 when gallery module is disabled', async () => {
    mockGetAppConfig.mockResolvedValue({
      modules: { gallery: false },
    } as any);

    const req = new NextRequest('http://localhost/api/photos');
    const res = await GET(req);

    expect(res.status).toBe(404);
  });

  it('returns >50 approved photos without truncation, includes mediaId, and refreshes QR URLs when guestPhotoQrTokenVersion rotates', async () => {
    const sixtyFiveNodes = Array.from({ length: 65 }, (_, i) => ({
      id: `photo-node-${i + 1}`,
      type: 'Photo',
      createdAt: new Date('2026-06-20T18:00:00.000Z'),
      updatedAt: new Date('2026-06-20T18:00:00.000Z'),
      data: {
        mediaId: `media-${i + 1}`,
        url: `/uploads/photos/photo-${i + 1}.jpg`,
        title: `Photo ${i + 1}`,
        status: 'APPROVED',
        isVisible: true,
      },
    }));
    mockGetPublicPhotos.mockResolvedValue(sixtyFiveNodes as any);
    mockGetAppConfig.mockResolvedValueOnce({
      id: 'global',
      modules: { gallery: true },
      baseUrl: 'https://wedding.example.com',
      guestPhotoQrTokenVersion: 1,
    } as any);

    const resV1 = await GET(new NextRequest('http://localhost:3000/api/photos'));
    const jsonV1 = await resV1.json();
    expect(resV1.status).toBe(200);
    expect(jsonV1.photos).toHaveLength(65);
    expect(jsonV1.photos[0].mediaId).toBe('media-1');
    expect(jsonV1.tokenVersion).toBe(1);
    expect(jsonV1.activeUploadUrl).toContain('http://localhost:3000/photos?qr=');
    expect(jsonV1.configuredUploadUrl).toContain('https://wedding.example.com/photos?qr=');

    // Rotate guestPhotoQrTokenVersion to 2 -> invalidated getAppConfig returns updated signed QR URLs without extra prisma.appConfig queries
    mockGetAppConfig.mockResolvedValueOnce({
      id: 'global',
      modules: { gallery: true },
      baseUrl: 'https://wedding.example.com',
      guestPhotoQrTokenVersion: 2,
    } as any);
    const resV2 = await GET(new NextRequest('http://localhost:3000/api/photos'));
    const jsonV2 = await resV2.json();
    expect(jsonV2.tokenVersion).toBe(2);
    expect(jsonV2.activeUploadUrl).not.toBe(jsonV1.activeUploadUrl);
    expect(jsonV2.uploadUrl).toBe(jsonV2.configuredUploadUrl);
    expect(mockFindFirstPrismaAppConfig).not.toHaveBeenCalled();
  });

  it('skips AppConfig token lookup and omits signed QR URLs when includeQr=false is requested', async () => {
    mockGetPublicPhotos.mockResolvedValueOnce([
      {
        id: 'photo-ordered-1',
        type: 'Photo',
        createdAt: new Date('2026-06-20T18:00:00.000Z'),
        updatedAt: new Date('2026-06-20T18:05:00.000Z'),
        data: {
          url: '/uploads/photos/ordered-1.jpg',
          title: 'Ordered Photo',
          displayOrder: 3,
          status: 'APPROVED',
          isVisible: true,
        },
      },
    ] as any);
    mockGetActivePublicPhotoIds.mockResolvedValueOnce(['photo-ordered-1']);

    const req = new NextRequest(
      'http://localhost:3000/api/photos?since=2026-06-20T18:00:00.000Z&includeQr=false'
    );
    const res = await GET(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.activeIds).toEqual(['photo-ordered-1']);
    expect(json.photos).toEqual([
      expect.objectContaining({
        id: 'photo-ordered-1',
        displayOrder: 3,
      }),
    ]);
    expect(json.uploadUrl).toBeUndefined();
    expect(json.activeUploadUrl).toBeUndefined();
    expect(json.configuredUploadUrl).toBeUndefined();
    expect(json.tokenVersion).toBeUndefined();
    expect(mockFindFirstPrismaAppConfig).not.toHaveBeenCalled();
    expect(mockGetPublicPhotos).toHaveBeenCalledWith({
      since: new Date('2026-06-20T18:00:00.000Z'),
    });
    expect(mockGetActivePublicPhotoIds).toHaveBeenCalledTimes(1);
  });

  it('coalesces concurrent incremental polls into one snapshot query and returns 304 Not Modified when If-None-Match matches', async () => {
    const mockGetSnapshot = jest.fn(async () => ({
      activeIds: ['photo-1', 'photo-2'],
      maxUpdatedAt: new Date('2026-06-20T18:30:00.000Z'),
    }));
    (contentService as unknown as { getActivePublicPhotoSnapshot?: typeof mockGetSnapshot }).getActivePublicPhotoSnapshot =
      mockGetSnapshot;

    try {
      // 10 concurrent polls with since >= cachedMaxUpdatedAt share a single snapshot query and skip getPublicPhotos
      const responses = await Promise.all(
        Array.from({ length: 10 }, () =>
          GET(
            new NextRequest(
              'http://localhost:3000/api/photos?since=2026-06-20T18:30:00.000Z&includeQr=false'
            )
          )
        )
      );

      expect(mockGetSnapshot).toHaveBeenCalledTimes(1);
      expect(mockGetPublicPhotos).not.toHaveBeenCalled();

      const firstRes = responses[0];
      expect(firstRes.status).toBe(200);
      const etag = firstRes.headers.get('etag');
      expect(etag).toBeTruthy();
      expect(firstRes.headers.get('cache-control')).toBe('private, no-cache');
      expect(firstRes.headers.get('vary')).toBe('Cookie');

      const firstJson = await firstRes.json();
      expect(firstJson.photos).toEqual([]);
      expect(firstJson.activeIds).toEqual(['photo-1', 'photo-2']);

      // Conditional poll with matching If-None-Match returns 304 with empty body and zero DB queries
      const conditionalRes = await GET(
        new NextRequest(
          'http://localhost:3000/api/photos?since=2026-06-20T18:30:00.000Z&includeQr=false',
          {
            headers: { 'if-none-match': etag! },
          }
        )
      );

      expect(conditionalRes.status).toBe(304);
      expect(conditionalRes.headers.get('etag')).toBe(etag);
      expect(conditionalRes.headers.get('cache-control')).toBe('private, no-cache');
      expect(conditionalRes.headers.get('vary')).toBe('Cookie');
      expect(conditionalRes.headers.get('x-api-version')).toBe('v2');
      expect(await conditionalRes.text()).toBe('');
      expect(mockGetSnapshot).toHaveBeenCalledTimes(1);
      expect(mockGetPublicPhotos).not.toHaveBeenCalled();
    } finally {
      delete (contentService as unknown as { getActivePublicPhotoSnapshot?: unknown })
        .getActivePublicPhotoSnapshot;
    }
  });

  it('reloads snapshot and returns 200 OK with a new ETag after cache invalidation or QR token rotation', async () => {
    const mockGetSnapshot = jest
      .fn()
      .mockResolvedValueOnce({
        activeIds: ['photo-1'],
        maxUpdatedAt: new Date('2026-06-20T18:00:00.000Z'),
      })
      .mockResolvedValueOnce({
        activeIds: ['photo-1', 'photo-2'],
        maxUpdatedAt: new Date('2026-06-20T18:10:00.000Z'),
      });
    (contentService as unknown as { getActivePublicPhotoSnapshot?: typeof mockGetSnapshot }).getActivePublicPhotoSnapshot =
      mockGetSnapshot;

    try {
      mockGetAppConfig.mockResolvedValue({
        modules: { gallery: true },
        baseUrl: 'https://wedding.example.com',
        guestPhotoQrTokenVersion: 1,
      } as any);

      const initialRes = await GET(
        new NextRequest('http://localhost:3000/api/photos?since=2026-06-20T18:00:00.000Z')
      );
      expect(initialRes.status).toBe(200);
      const etagV1 = initialRes.headers.get('etag')!;
      expect(etagV1).toBeTruthy();

      // Rotating guestPhotoQrTokenVersion changes ETag even while snapshot is cached
      mockGetAppConfig.mockResolvedValue({
        modules: { gallery: true },
        baseUrl: 'https://wedding.example.com',
        guestPhotoQrTokenVersion: 2,
      } as any);
      const rotatedRes = await GET(
        new NextRequest('http://localhost:3000/api/photos?since=2026-06-20T18:00:00.000Z', {
          headers: { 'if-none-match': etagV1 },
        })
      );
      expect(rotatedRes.status).toBe(200);
      const etagV2 = rotatedRes.headers.get('etag')!;
      expect(etagV2).not.toBe(etagV1);
      const rotatedJson = await rotatedRes.json();
      expect(rotatedJson.tokenVersion).toBe(2);
      expect(mockGetSnapshot).toHaveBeenCalledTimes(1);

      // Invalidating the snapshot cache triggers a reload and returns 200 with newly added photo
      invalidatePhotoPollSnapshotCache();
      mockGetPublicPhotos.mockResolvedValueOnce([
        {
          id: 'photo-2',
          type: 'Photo',
          createdAt: new Date('2026-06-20T18:10:00.000Z'),
          updatedAt: new Date('2026-06-20T18:10:00.000Z'),
          data: {
            url: '/uploads/photos/photo-2.jpg',
            title: 'New Photo',
            status: 'APPROVED',
            isVisible: true,
          },
        },
      ] as any);

      const mutatedRes = await GET(
        new NextRequest('http://localhost:3000/api/photos?since=2026-06-20T18:00:00.000Z', {
          headers: { 'if-none-match': etagV2 },
        })
      );
      expect(mutatedRes.status).toBe(200);
      const etagV3 = mutatedRes.headers.get('etag')!;
      expect(etagV3).not.toBe(etagV2);
      const mutatedJson = await mutatedRes.json();
      expect(mutatedJson.activeIds).toEqual(['photo-1', 'photo-2']);
      expect(mutatedJson.photos).toHaveLength(1);
      expect(mutatedJson.photos[0].id).toBe('photo-2');
      expect(mockGetSnapshot).toHaveBeenCalledTimes(2);
    } finally {
      delete (contentService as unknown as { getActivePublicPhotoSnapshot?: unknown })
        .getActivePublicPhotoSnapshot;
    }
  });

  it('supports cursor, limit, and category pagination with nextCursor, hasMore, and per-category counts', async () => {
    const mockGetCounts = jest.fn().mockResolvedValue({ curated: 3, guest: 2 });
    (contentService as unknown as { getPublicPhotoCounts?: typeof mockGetCounts }).getPublicPhotoCounts =
      mockGetCounts;

    try {
      const t3 = new Date('2026-06-20T18:03:00.000Z');
      const t2 = new Date('2026-06-20T18:02:00.000Z');
      const t1 = new Date('2026-06-20T18:01:00.000Z');

      // Page 1: limit=2 returns 3 rows (peekNext: true), so hasMore=true and nextCursor encodes photo-2
      mockGetPublicPhotos.mockResolvedValueOnce([
        {
          id: 'curated-3',
          type: 'Photo',
          tags: ['gallery'],
          createdAt: t3,
          updatedAt: t3,
          data: { url: '/uploads/c3.jpg', title: 'C3', status: 'APPROVED', isVisible: true },
        },
        {
          id: 'curated-2',
          type: 'Photo',
          tags: ['gallery'],
          createdAt: t2,
          updatedAt: t2,
          data: { url: '/uploads/c2.jpg', title: 'C2', status: 'APPROVED', isVisible: true },
        },
        {
          id: 'curated-1',
          type: 'Photo',
          tags: ['gallery'],
          createdAt: t1,
          updatedAt: t1,
          data: { url: '/uploads/c1.jpg', title: 'C1', status: 'APPROVED', isVisible: true },
        },
      ] as any);

      const page1Res = await GET(
        new NextRequest('http://localhost:3000/api/photos?category=curated&limit=2&includeQr=false')
      );
      expect(page1Res.status).toBe(200);
      const page1Json = await page1Res.json();
      expect(page1Json.photos).toHaveLength(2);
      expect(page1Json.photos.map((p: { id: string }) => p.id)).toEqual(['curated-3', 'curated-2']);
      expect(page1Json.hasMore).toBe(true);
      expect(typeof page1Json.nextCursor).toBe('string');
      expect(page1Json.counts).toEqual({ curated: 3, guest: 2 });
      expect(mockGetPublicPhotos).toHaveBeenCalledWith({
        category: 'curated',
        limit: 2,
        peekNext: true,
      });

      // Page 2 using nextCursor returns the final photo with hasMore=false and nextCursor=null
      mockGetPublicPhotos.mockResolvedValueOnce([
        {
          id: 'curated-1',
          type: 'Photo',
          tags: ['gallery'],
          createdAt: t1,
          updatedAt: t1,
          data: { url: '/uploads/c1.jpg', title: 'C1', status: 'APPROVED', isVisible: true },
        },
      ] as any);

      const page2Res = await GET(
        new NextRequest(
          `http://localhost:3000/api/photos?category=curated&limit=2&cursor=${encodeURIComponent(page1Json.nextCursor)}&includeQr=false`
        )
      );
      expect(page2Res.status).toBe(200);
      const page2Json = await page2Res.json();
      expect(page2Json.photos.map((p: { id: string }) => p.id)).toEqual(['curated-1']);
      expect(page2Json.hasMore).toBe(false);
      expect(page2Json.nextCursor).toBeNull();
      expect(page2Json.counts).toEqual({ curated: 3, guest: 2 });
      expect(mockGetPublicPhotos).toHaveBeenLastCalledWith({
        category: 'curated',
        cursor: page1Json.nextCursor,
        limit: 2,
        peekNext: true,
      });
    } finally {
      delete (contentService as unknown as { getPublicPhotoCounts?: unknown }).getPublicPhotoCounts;
    }
  });

  it('returns 400 for invalid category, limit, or cursor query parameters', async () => {
    const badCategory = await GET(new NextRequest('http://localhost/api/photos?category=invalid'));
    expect(badCategory.status).toBe(400);

    const badLimit = await GET(new NextRequest('http://localhost/api/photos?limit=0'));
    expect(badLimit.status).toBe(400);

    const badCursor = await GET(new NextRequest('http://localhost/api/photos?cursor=not-a-valid-cursor'));
    expect(badCursor.status).toBe(400);
  });

  it('derives hasMore as false when encodePhotoCursor returns null for the last item on the page', async () => {
    const mockGetCounts = jest.fn().mockResolvedValue({ curated: 2, guest: 0 });
    (contentService as unknown as { getPublicPhotoCounts?: typeof mockGetCounts }).getPublicPhotoCounts =
      mockGetCounts;

    try {
      mockGetPublicPhotos.mockResolvedValueOnce([
        {
          id: '',
          type: 'Photo',
          tags: ['gallery'],
          createdAt: new Date('2026-06-20T18:03:00.000Z'),
          updatedAt: new Date('2026-06-20T18:03:00.000Z'),
          data: { url: '/uploads/c1.jpg', title: 'C1', status: 'APPROVED', isVisible: true },
        },
        {
          id: 'curated-2',
          type: 'Photo',
          tags: ['gallery'],
          createdAt: new Date('2026-06-20T18:02:00.000Z'),
          updatedAt: new Date('2026-06-20T18:02:00.000Z'),
          data: { url: '/uploads/c2.jpg', title: 'C2', status: 'APPROVED', isVisible: true },
        },
      ] as any);

      const res = await GET(
        new NextRequest('http://localhost:3000/api/photos?category=curated&limit=1&includeQr=false')
      );
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.nextCursor).toBeNull();
      expect(json.hasMore).toBe(false);
    } finally {
      delete (contentService as unknown as { getPublicPhotoCounts?: unknown }).getPublicPhotoCounts;
    }
  });

  it('reuses cached counts across repeated paginated requests within TTL and reloads after invalidation', async () => {
    const mockGetCounts = jest
      .fn()
      .mockResolvedValueOnce({ curated: 10, guest: 5 })
      .mockResolvedValueOnce({ curated: 11, guest: 5 });
    (contentService as unknown as { getPublicPhotoCounts?: typeof mockGetCounts }).getPublicPhotoCounts =
      mockGetCounts;
    mockGetPublicPhotos.mockResolvedValue([]);

    try {
      for (let i = 0; i < 5; i += 1) {
        const res = await GET(
          new NextRequest('http://localhost:3000/api/photos?category=curated&limit=24&includeQr=false')
        );
        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.counts).toEqual({ curated: 10, guest: 5 });
      }

      expect(mockGetCounts).toHaveBeenCalledTimes(1);

      invalidatePhotoPollSnapshotCache();

      const afterInvalidationRes = await GET(
        new NextRequest('http://localhost:3000/api/photos?category=curated&limit=24&includeQr=false')
      );
      expect(afterInvalidationRes.status).toBe(200);
      const afterInvalidationJson = await afterInvalidationRes.json();
      expect(afterInvalidationJson.counts).toEqual({ curated: 11, guest: 5 });
      expect(mockGetCounts).toHaveBeenCalledTimes(2);
    } finally {
      delete (contentService as unknown as { getPublicPhotoCounts?: unknown }).getPublicPhotoCounts;
    }
  });

  it('coalesces concurrent cold paginated count misses and reuses counts from a warm polling snapshot', async () => {
    let resolveCounts!: (value: { curated: number; guest: number }) => void;
    const mockGetCounts = jest.fn(
      () =>
        new Promise<{ curated: number; guest: number }>((resolve) => {
          resolveCounts = resolve;
        })
    );
    (contentService as unknown as { getPublicPhotoCounts?: typeof mockGetCounts }).getPublicPhotoCounts =
      mockGetCounts;
    mockGetPublicPhotos.mockResolvedValue([]);

    try {
      const concurrentRequests = Array.from({ length: 5 }, () =>
        GET(
          new NextRequest('http://localhost:3000/api/photos?category=curated&limit=24&includeQr=false')
        )
      );

      // Let async middleware reach Promise.all
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(mockGetCounts).toHaveBeenCalledTimes(1);

      resolveCounts({ curated: 20, guest: 7 });
      const responses = await Promise.all(concurrentRequests);
      for (const res of responses) {
        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.counts).toEqual({ curated: 20, guest: 7 });
      }
      expect(mockGetCounts).toHaveBeenCalledTimes(1);

      // Now invalidate and warm via polling snapshot with counts
      invalidatePhotoPollSnapshotCache();
      mockGetCounts.mockClear();

      const mockGetSnapshot = jest.fn(async () => ({
        activeIds: ['photo-1', 'photo-2'],
        maxUpdatedAt: new Date('2026-06-20T18:30:00.000Z'),
        counts: { curated: 15, guest: 9 },
      }));
      (contentService as unknown as { getActivePublicPhotoSnapshot?: typeof mockGetSnapshot }).getActivePublicPhotoSnapshot =
        mockGetSnapshot;

      try {
        const pollRes = await GET(
          new NextRequest(
            'http://localhost:3000/api/photos?since=2026-06-20T18:30:00.000Z&includeQr=false'
          )
        );
        expect(pollRes.status).toBe(200);
        expect(mockGetSnapshot).toHaveBeenCalledTimes(1);

        const paginatedRes = await GET(
          new NextRequest('http://localhost:3000/api/photos?category=guest&limit=24&includeQr=false')
        );
        expect(paginatedRes.status).toBe(200);
        const paginatedJson = await paginatedRes.json();
        expect(paginatedJson.counts).toEqual({ curated: 15, guest: 9 });
        expect(mockGetCounts).not.toHaveBeenCalled();
      } finally {
        delete (contentService as unknown as { getActivePublicPhotoSnapshot?: unknown })
          .getActivePublicPhotoSnapshot;
      }
    } finally {
      delete (contentService as unknown as { getPublicPhotoCounts?: unknown }).getPublicPhotoCounts;
    }
  });

  it('emits Cache-Control: private, no-store and Vary: Cookie, Host, X-Forwarded-Host for includeQr=true across 200 and both 304 branches', async () => {
    const mockGetSnapshot = jest.fn(async () => ({
      activeIds: ['photo-1'],
      maxUpdatedAt: new Date('2026-06-20T18:00:00.000Z'),
    }));
    (contentService as unknown as { getActivePublicPhotoSnapshot?: typeof mockGetSnapshot }).getActivePublicPhotoSnapshot =
      mockGetSnapshot;

    const sampleNodes = [
      {
        id: 'photo-1',
        type: 'Photo',
        tags: ['gallery'],
        createdAt: new Date('2026-06-20T18:00:00.000Z'),
        updatedAt: new Date('2026-06-20T18:00:00.000Z'),
        data: { url: '/uploads/photo-1.jpg', title: 'Photo 1', status: 'APPROVED', isVisible: true },
      },
    ];
    mockGetPublicPhotos.mockResolvedValue(sampleNodes as any);

    try {
      // 1. Default includeQr=true 200 response
      const res200 = await GET(new NextRequest('http://localhost:3000/api/photos'));
      expect(res200.status).toBe(200);
      expect(res200.headers.get('cache-control')).toBe('private, no-store');
      expect(res200.headers.get('vary')).toBe('Cookie, Host, X-Forwarded-Host');
      const pollEtag = res200.headers.get('etag')!;
      expect(pollEtag).toBeTruthy();

      // 2. Polling / If-None-Match 304 branch with includeQr=true
      const resPoll304 = await GET(
        new NextRequest('http://localhost:3000/api/photos', {
          headers: { 'if-none-match': pollEtag },
        })
      );
      expect(resPoll304.status).toBe(304);
      expect(resPoll304.headers.get('cache-control')).toBe('private, no-store');
      expect(resPoll304.headers.get('vary')).toBe('Cookie, Host, X-Forwarded-Host');

      // 3. Paginated 200 and 304 branches with includeQr=true
      const resPaginated200 = await GET(
        new NextRequest('http://localhost:3000/api/photos?category=curated&limit=10')
      );
      expect(resPaginated200.status).toBe(200);
      expect(resPaginated200.headers.get('cache-control')).toBe('private, no-store');
      expect(resPaginated200.headers.get('vary')).toBe('Cookie, Host, X-Forwarded-Host');
      const paginatedEtag = resPaginated200.headers.get('etag')!;

      const resPaginated304 = await GET(
        new NextRequest('http://localhost:3000/api/photos?category=curated&limit=10', {
          headers: { 'if-none-match': paginatedEtag },
        })
      );
      expect(resPaginated304.status).toBe(304);
      expect(resPaginated304.headers.get('cache-control')).toBe('private, no-store');
      expect(resPaginated304.headers.get('vary')).toBe('Cookie, Host, X-Forwarded-Host');

      // 4. Paginated 200 and 304 branches with includeQr=false
      const resNoQrPaginated200 = await GET(
        new NextRequest('http://localhost:3000/api/photos?category=curated&limit=10&includeQr=false')
      );
      expect(resNoQrPaginated200.status).toBe(200);
      expect(resNoQrPaginated200.headers.get('cache-control')).toBe('private, no-cache');
      expect(resNoQrPaginated200.headers.get('vary')).toBe('Cookie');
      const noQrPaginatedEtag = resNoQrPaginated200.headers.get('etag')!;

      const resNoQrPaginated304 = await GET(
        new NextRequest('http://localhost:3000/api/photos?category=curated&limit=10&includeQr=false', {
          headers: { 'if-none-match': noQrPaginatedEtag },
        })
      );
      expect(resNoQrPaginated304.status).toBe(304);
      expect(resNoQrPaginated304.headers.get('cache-control')).toBe('private, no-cache');
      expect(resNoQrPaginated304.headers.get('vary')).toBe('Cookie');
    } finally {
      delete (contentService as unknown as { getActivePublicPhotoSnapshot?: unknown })
        .getActivePublicPhotoSnapshot;
    }
  });
});
