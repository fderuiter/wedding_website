/** @jest-environment node */

import { GET } from '../route';
import { NextRequest } from 'next/server';
import { contentService } from '@/features/content';
import { getAppConfig } from '@/lib/config';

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
});
