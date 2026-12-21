/** @jest-environment node */

import { NextRequest } from 'next/server';

const mockGetAppConfig = jest.fn();
const mockSanitizeImage = jest.fn();
const mockStorageUpload = jest.fn();
const mockStorageDelete = jest.fn();
const mockCreateMedia = jest.fn();
const mockCreateGuestPhotosBatch = jest.fn();
const mockCreateContentNode = jest.fn();
const mockFindFirstAppConfig = jest.fn();
const mockFindUniqueAppConfig = jest.fn();
const mockRevalidatePath = jest.fn();
const mockMediaRepository: {
  createMedia: (..._args: unknown[]) => unknown;
  createGuestPhotosBatch?: (..._args: unknown[]) => unknown;
} = {
  createMedia: (...args: unknown[]) => mockCreateMedia(...args),
};

jest.mock('next/cache', () => ({
  revalidatePath: (...args: unknown[]) => mockRevalidatePath(...args),
}));

jest.mock('@/lib/config', () => ({
  getAppConfig: (...args: unknown[]) => mockGetAppConfig(...args),
  getAuthoritativeAppConfig: (...args: unknown[]) => mockGetAppConfig(...args),
}));

jest.mock('@/utils/imageProcessor', () => ({
  sanitizeImage: (...args: unknown[]) => mockSanitizeImage(...args),
}));

jest.mock('@/utils/storage', () => ({
  getStorageProvider: () => ({
    upload: (...args: unknown[]) => mockStorageUpload(...args),
    delete: (...args: unknown[]) => mockStorageDelete(...args),
  }),
}));

jest.mock('@/features/media', () => ({
  get mediaRepository() {
    return mockMediaRepository;
  },
}));

jest.mock('@/features/content', () => ({
  contentRepository: {
    createNode: (...args: unknown[]) => mockCreateContentNode(...args),
  },
}));

jest.mock('@/lib/prisma', () => ({
  prisma: {
    appConfig: {
      findUnique: (...args: unknown[]) => mockFindUniqueAppConfig(...args),
      findFirst: (...args: unknown[]) => mockFindFirstAppConfig(...args),
    },
    invitationCode: {
      findUnique: jest.fn().mockImplementation(async ({ where }: { where?: { code?: string } }) =>
        where?.code ? { id: `inv-${where.code}`, code: where.code, guestName: 'Invited Guest', isSample: false } : null
      ),
    },
  },
}));

import { POST as uploadGuestPhoto } from '../route';
import { GUEST_COOKIE, signGuestToken } from '@/core/auth/guest.server';
import {
  GUEST_INVITE_COOKIE,
  signGuestInviteSessionToken,
} from '@/core/auth/guestInviteToken';
import {
  GUEST_PHOTO_COOKIE,
  signPhotoUploadSessionToken,
} from '@/core/auth/photoUploadToken';
import { createVerifiedSocketIpHeaders } from '@/lib/socket-ip-boundary.js';
import { resetRateLimitsForTesting } from '@/utils/rateLimit';

describe('POST /api/guest/photos/upload (Scoped Auth, Sanitization, & Auto-Approval)', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    delete mockMediaRepository.createGuestPhotosBatch;
    resetRateLimitsForTesting();
    process.env = {
      ...originalEnv,
      GUEST_SESSION_SECRET: 'upload-route-test-secret-at-least-32-characters',
      GUEST_PASSCODE: 'distinct-upload-passcode',
    };
    mockGetAppConfig.mockResolvedValue({
      id: 'global',
      modules: { gallery: true },
      autoApproveGuestPhotos: false,
      guestPhotoQrTokenVersion: 1,
    });
    mockFindUniqueAppConfig.mockResolvedValue({
      guestPhotoQrTokenVersion: 1,
    });
    mockFindFirstAppConfig.mockResolvedValue({
      guestPhotoQrTokenVersion: 1,
    });
    mockSanitizeImage.mockResolvedValue(
      new File([Buffer.from('sanitized-jpeg-bytes')], 'sanitized.jpg', { type: 'image/jpeg' })
    );
    mockStorageUpload.mockResolvedValue({
      url: '/uploads/photos/sanitized.jpg',
    });
    mockCreateMedia.mockResolvedValue({
      id: 'media-123',
      url: '/uploads/photos/sanitized.jpg',
      altText: 'Sparkler Sendoff',
      isDecorative: false,
      createdAt: new Date('2026-06-20T22:00:00Z'),
    });
    mockCreateContentNode.mockImplementation(async (input: { data: Record<string, unknown> }) => ({
      id: 'node-456',
      type: 'Photo',
      tags: ['gallery', 'guest-upload'],
      data: input.data,
    }));
  });

  afterAll(() => {
    resetRateLimitsForTesting();
    process.env = originalEnv;
  });

  async function buildScopedUploadRequest(formData: FormData, version = 1): Promise<NextRequest> {
    const token = await signPhotoUploadSessionToken({ v: version });
    const req = new NextRequest('http://localhost:3000/api/guest/photos/upload', {
      method: 'POST',
      headers: {
        host: 'localhost:3000',
        cookie: `${GUEST_PHOTO_COOKIE}=${token}`,
      },
    });
    return Object.assign(req, {
      formData: async () => formData,
    });
  }

  it('records status PENDING and isVisible false when autoApproveGuestPhotos is disabled', async () => {
    const formData = new FormData();
    formData.append(
      'files',
      new File([Buffer.from('raw-image-bytes')], 'sparklers.jpg', { type: 'image/jpeg' })
    );
    formData.append('uploaderName', 'Cousin Sam');
    formData.append('caption', 'Sparkler Sendoff');

    const req = await buildScopedUploadRequest(formData);
    const res = await uploadGuestPhoto(req);
    const json = await res.json();

    expect(res.status).toBe(201);
    expect(mockSanitizeImage).toHaveBeenCalledTimes(1);
    expect(mockCreateContentNode).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'Photo',
        tags: ['gallery', 'guest-upload'],
        data: expect.objectContaining({
          status: 'PENDING',
          isVisible: false,
          uploaderName: 'Cousin Sam',
          caption: 'Sparkler Sendoff',
        }),
      }),
      'Cousin Sam'
    );
    expect(mockRevalidatePath).not.toHaveBeenCalled();
    expect(json.success).toBe(true);
    expect(json.data).toHaveLength(1);
    expect(json.data[0]).toEqual(
      expect.objectContaining({
        id: 'media-123',
        nodeId: 'node-456',
        status: 'PENDING',
        isVisible: false,
      })
    );
    expect('url' in json.data[0]).toBe(false);
  });

  it('records status APPROVED, isVisible true, and revalidates gallery/slideshow when autoApproveGuestPhotos is enabled', async () => {
    mockGetAppConfig.mockResolvedValue({
      id: 'global',
      modules: { gallery: true },
      autoApproveGuestPhotos: true,
      guestPhotoQrTokenVersion: 1,
    });

    const formData = new FormData();
    formData.append(
      'files',
      new File([Buffer.from('raw-heic-bytes')], 'IMG_9999.HEIC', { type: 'image/heic' })
    );
    formData.append('uploaderName', 'Aunt Clara');
    formData.append('caption', 'First Dance!');

    const req = await buildScopedUploadRequest(formData);
    const res = await uploadGuestPhoto(req);
    const json = await res.json();

    expect(res.status).toBe(201);
    expect(mockSanitizeImage).toHaveBeenCalledTimes(1);
    expect(mockCreateContentNode).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'APPROVED',
          isVisible: true,
          uploaderName: 'Aunt Clara',
          caption: 'First Dance!',
        }),
      }),
      'Aunt Clara'
    );
    expect(mockRevalidatePath).toHaveBeenCalledWith('/photos');
    expect(mockRevalidatePath).toHaveBeenCalledWith('/photos/slideshow');
    expect(json.data[0]).toEqual(
      expect.objectContaining({
        url: '/uploads/photos/sanitized.jpg',
        status: 'APPROVED',
        isVisible: true,
      })
    );
  });

  it('preserves 10 MB file size rejection even when autoApproveGuestPhotos is enabled', async () => {
    mockGetAppConfig.mockResolvedValue({
      id: 'global',
      modules: { gallery: true },
      autoApproveGuestPhotos: true,
      guestPhotoQrTokenVersion: 1,
    });

    const formData = new FormData();
    const oversizedBytes = new Uint8Array(10 * 1024 * 1024 + 512);
    formData.append(
      'files',
      new File([oversizedBytes], 'too-big.jpg', { type: 'image/jpeg' })
    );

    const req = await buildScopedUploadRequest(formData);
    const res = await uploadGuestPhoto(req);
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json.error).toMatch(/exceeds.*10\s*MB limit/i);
    expect(mockSanitizeImage).not.toHaveBeenCalled();
    expect(mockCreateContentNode).not.toHaveBeenCalled();
  });

  it('rejects rotated photo-scoped sessions with HTTP 401', async () => {
    mockGetAppConfig.mockResolvedValue({
      id: 'global',
      modules: { gallery: true },
      autoApproveGuestPhotos: false,
      guestPhotoQrTokenVersion: 3,
    });
    mockFindUniqueAppConfig.mockResolvedValue({
      guestPhotoQrTokenVersion: 3,
    });

    const formData = new FormData();
    formData.append(
      'files',
      new File([Buffer.from('raw-bytes')], 'dance.jpg', { type: 'image/jpeg' })
    );

    const rotatedReq = await buildScopedUploadRequest(formData, 1);
    const rotatedRes = await uploadGuestPhoto(rotatedReq);
    expect(rotatedRes.status).toBe(401);
  });

  it('allows 20 QR uploads plus invited and passcode guest uploads on a shared venue IP under the 300-req/min ceiling while capping above 300', async () => {
    const venueIp = '203.0.113.44';
    const buildCookieUploadReq = (ip: string, cookieHeader: string): NextRequest => {
      const formData = new FormData();
      formData.append(
        'files',
        new File([Buffer.from('raw-image-bytes')], 'party.jpg', { type: 'image/jpeg' })
      );
      const req = new NextRequest('http://localhost:3000/api/guest/photos/upload', {
        method: 'POST',
        headers: createVerifiedSocketIpHeaders(ip, {
          host: 'localhost:3000',
          cookie: cookieHeader,
        }),
      });
      return Object.assign(req, {
        formData: async () => formData,
      });
    };

    // 1. 20 QR uploads across two QR guests (10 + 10) on shared venueIp succeed without 429
    const qrTokenA = await signPhotoUploadSessionToken({ v: 1 });
    const qrTokenB = await signPhotoUploadSessionToken({ v: 1 });
    for (let i = 1; i <= 10; i += 1) {
      const resA = await uploadGuestPhoto(
        buildCookieUploadReq(venueIp, `${GUEST_PHOTO_COOKIE}=${qrTokenA}`)
      );
      const resB = await uploadGuestPhoto(
        buildCookieUploadReq(venueIp, `${GUEST_PHOTO_COOKIE}=${qrTokenB}`)
      );
      expect(resA.status).toBe(201);
      expect(resB.status).toBe(201);
    }

    // 2. Invited (session:invite:*) and passcode (session:guest:*) guests on the same venueIp also succeed (previously blocked at >20!)
    const inviteToken = await signGuestInviteSessionToken({
      code: 'BENNET26',
      guestName: 'Elizabeth Bennet',
    });
    const inviteRes = await uploadGuestPhoto(
      buildCookieUploadReq(venueIp, `${GUEST_INVITE_COOKIE}=${inviteToken}`)
    );
    expect(inviteRes.status).toBe(201);

    const passcodeToken = await signGuestToken({ guest: true, jti: 'venue-passcode-1' });
    const passcodeRes = await uploadGuestPhoto(
      buildCookieUploadReq(venueIp, `${GUEST_COOKIE}=${passcodeToken}`)
    );
    expect(passcodeRes.status).toBe(201);
    expect(mockSanitizeImage).toHaveBeenCalledTimes(22);

    // 3. Exhaust remaining 278 requests on venueIp across distinct jti tokens up to 300 total
    for (let i = 23; i <= 300; i += 1) {
      const tok = await signGuestToken({ guest: true, jti: `rotated-jti-${i}` });
      const res = await uploadGuestPhoto(
        buildCookieUploadReq(venueIp, `${GUEST_COOKIE}=${tok}`)
      );
      expect(res.status).toBe(201);
    }
    expect(mockSanitizeImage).toHaveBeenCalledTimes(300);

    // 301st request from the same IP with another fresh jti is blocked by ipLimit: 300
    const blockedTok = await signGuestToken({ guest: true, jti: 'rotated-jti-301' });
    const blockedRes = await uploadGuestPhoto(
      buildCookieUploadReq(venueIp, `${GUEST_COOKIE}=${blockedTok}`)
    );
    const blockedJson = await blockedRes.json();
    expect(blockedRes.status).toBe(429);
    expect(blockedJson.success).toBe(false);
    expect(mockSanitizeImage).toHaveBeenCalledTimes(300);

    // A distinct client IP remains unaffected
    const otherIpTok = await signGuestToken({ guest: true, jti: 'distinct-ip-jti-1' });
    const otherIpRes = await uploadGuestPhoto(
      buildCookieUploadReq('203.0.113.45', `${GUEST_COOKIE}=${otherIpTok}`)
    );
    expect(otherIpRes.status).toBe(201);
    expect(mockSanitizeImage).toHaveBeenCalledTimes(301);
  });

  it('applies aligned per-file captions in a multi-file batch while preserving fallback attribution for empty captions', async () => {
    const formData = new FormData();
    formData.append(
      'files',
      new File([Buffer.from('img-1')], 'one.jpg', { type: 'image/jpeg' })
    );
    formData.append(
      'files',
      new File([Buffer.from('img-2')], 'two.jpg', { type: 'image/jpeg' })
    );
    formData.append(
      'files',
      new File([Buffer.from('img-3')], 'three.jpg', { type: 'image/jpeg' })
    );
    formData.append('captions', 'Sparkler exit!');
    formData.append('captions', '   ');
    formData.append('captions', 'Table 4 toast');
    formData.append('uploaderName', 'Elena Rivera');

    const req = await buildScopedUploadRequest(formData);
    const res = await uploadGuestPhoto(req);
    const json = await res.json();

    expect(res.status).toBe(201);
    expect(json.data).toHaveLength(3);
    expect(mockCreateContentNode).toHaveBeenCalledTimes(3);

    expect(mockCreateContentNode.mock.calls[0][0].data).toEqual(
      expect.objectContaining({
        title: 'Sparkler exit!',
        altText: 'Sparkler exit!',
        caption: 'Sparkler exit!',
        uploaderName: 'Elena Rivera',
      })
    );
    expect(mockCreateContentNode.mock.calls[1][0].data).toEqual(
      expect.objectContaining({
        title: 'Photo by Elena Rivera',
        altText: 'Photo by Elena Rivera',
        uploaderName: 'Elena Rivera',
      })
    );
    expect(mockCreateContentNode.mock.calls[1][0].data.caption).toBeUndefined();
    expect(mockCreateContentNode.mock.calls[2][0].data).toEqual(
      expect.objectContaining({
        title: 'Table 4 toast',
        altText: 'Table 4 toast',
        caption: 'Table 4 toast',
        uploaderName: 'Elena Rivera',
      })
    );
  });

  it('gives distinct guest_photo_session cookies sharing one venue IP independent 15-request/min buckets without hitting 429', async () => {
    const tokenA = await signPhotoUploadSessionToken({ v: 1 });
    const tokenB = await signPhotoUploadSessionToken({ v: 1 });
    expect(tokenA).not.toBe(tokenB);

    const sendBatchForSession = async (token: string): Promise<Response> => {
      const formData = new FormData();
      formData.append(
        'files',
        new File([Buffer.from('venue-photo')], 'venue.jpg', { type: 'image/jpeg' })
      );
      const req = new NextRequest('http://localhost:3000/api/guest/photos/upload', {
        method: 'POST',
        headers: createVerifiedSocketIpHeaders('198.51.100.77', {
          host: 'localhost:3000',
          cookie: `${GUEST_PHOTO_COOKIE}=${token}`,
        }),
      });
      return uploadGuestPhoto(
        Object.assign(req, {
          formData: async () => formData,
        })
      );
    };

    // Guest A makes 15 upload requests on venue Wi-Fi IP 198.51.100.77 -> all 201
    for (let i = 0; i < 15; i += 1) {
      const resA = await sendBatchForSession(tokenA);
      expect(resA.status).toBe(201);
    }

    // Guest B on the exact same venue Wi-Fi IP 198.51.100.77 ALSO makes 15 upload requests -> all 201 (30 total on IP)
    for (let i = 0; i < 15; i += 1) {
      const resB = await sendBatchForSession(tokenB);
      expect(resB.status).toBe(201);
    }

    // Guest A's 16th request within the same minute is rate limited (per-session bucket = 15)
    const sixteenthA = await sendBatchForSession(tokenA);
    expect(sixteenthA.status).toBe(429);
  });

  describe('single-transaction batch persistence & storage failure cleanup', () => {
    it('persists a 10-photo batch via one createGuestPhotosBatch call and preserves exact input order', async () => {
      mockMediaRepository.createGuestPhotosBatch = mockCreateGuestPhotosBatch;
      mockGetAppConfig.mockResolvedValue({
        id: 'global',
        modules: { gallery: true },
        autoApproveGuestPhotos: true,
        guestPhotoQrTokenVersion: 1,
      });

      mockSanitizeImage.mockImplementation(async (file: File) => file);
      mockStorageUpload.mockImplementation(async (file: File) => {
        const delayMs = file.name.includes('01') ? 20 : 2;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        return {
          key: `uploads/photos/${file.name}`,
          url: `/uploads/photos/${file.name}`,
        };
      });

      mockCreateGuestPhotosBatch.mockImplementation(
        async (items: Array<Record<string, unknown>>) =>
          items.map((item, idx) => ({
            media: {
              id: `batch-media-${idx + 1}`,
              url: item.url,
              altText: item.altText,
              isDecorative: false,
              createdAt: new Date(`2026-06-20T22:00:${String(idx).padStart(2, '0')}Z`),
            },
            node: {
              id: `batch-node-${idx + 1}`,
              type: 'Photo',
              tags: ['gallery', 'guest-upload'],
              data: {
                ...item,
                mediaId: `batch-media-${idx + 1}`,
              },
            },
          }))
      );

      const formData = new FormData();
      const expectedFilenames: string[] = [];
      for (let i = 1; i <= 10; i += 1) {
        const filename = `photo-${String(i).padStart(2, '0')}.jpg`;
        expectedFilenames.push(filename);
        formData.append(
          'files',
          new File([Buffer.from(`img-${i}`)], filename, { type: 'image/jpeg' })
        );
        formData.append('captions', `Caption ${i}`);
      }
      formData.append('uploaderName', 'Cousin Leo');

      const req = await buildScopedUploadRequest(formData);
      const res = await uploadGuestPhoto(req);
      const json = await res.json();

      expect(res.status).toBe(201);
      expect(mockStorageUpload).toHaveBeenCalledTimes(10);
      expect(mockCreateGuestPhotosBatch).toHaveBeenCalledTimes(1);
      expect(mockCreateMedia).not.toHaveBeenCalled();
      expect(mockCreateContentNode).not.toHaveBeenCalled();
      expect(mockStorageDelete).not.toHaveBeenCalled();

      const [batchItemsArg, authorArg] = mockCreateGuestPhotosBatch.mock.calls[0];
      expect(authorArg).toBe('Cousin Leo');
      expect(batchItemsArg).toHaveLength(10);
      expect(batchItemsArg.map((entry: { originalFilename: string }) => entry.originalFilename)).toEqual(
        expectedFilenames
      );

      expect(json.success).toBe(true);
      expect(json.data).toHaveLength(10);
      expect(json.data.map((item: { originalFilename: string }) => item.originalFilename)).toEqual(
        expectedFilenames
      );
      expect(json.data.map((item: { id: string }) => item.id)).toEqual(
        Array.from({ length: 10 }, (_, idx) => `batch-media-${idx + 1}`)
      );
      expect(json.data.map((item: { nodeId: string }) => item.nodeId)).toEqual(
        Array.from({ length: 10 }, (_, idx) => `batch-node-${idx + 1}`)
      );
      expect(json.data[0].url).toBe('/uploads/photos/photo-01.jpg');
      expect(json.data[9].caption).toBe('Caption 10');
    });

    it('deletes all uploaded storage objects when createGuestPhotosBatch fails and swallows cleanup errors', async () => {
      mockMediaRepository.createGuestPhotosBatch = mockCreateGuestPhotosBatch;
      mockSanitizeImage.mockImplementation(async (file: File) => file);
      mockStorageUpload.mockImplementation(async (file: File) => ({
        key: `uploads/photos/${file.name}`,
        url: `/uploads/photos/${file.name}`,
      }));
      mockCreateGuestPhotosBatch.mockRejectedValueOnce(new Error('Database pool timeout'));
      mockStorageDelete.mockImplementation(async (keyOrUrl: string) => {
        if (keyOrUrl.endsWith('photo-03.jpg')) {
          throw new Error('Transient storage delete failure');
        }
      });

      const formData = new FormData();
      const expectedKeys: string[] = [];
      for (let i = 1; i <= 10; i += 1) {
        const filename = `photo-${String(i).padStart(2, '0')}.jpg`;
        expectedKeys.push(`uploads/photos/${filename}`);
        formData.append(
          'files',
          new File([Buffer.from(`img-${i}`)], filename, { type: 'image/jpeg' })
        );
      }

      const req = await buildScopedUploadRequest(formData);
      const res = await uploadGuestPhoto(req);

      expect(res.status).toBe(500);
      expect(mockCreateGuestPhotosBatch).toHaveBeenCalledTimes(1);
      expect(mockStorageDelete).toHaveBeenCalledTimes(10);
      const deletedTargets = mockStorageDelete.mock.calls.map((call) => call[0]).sort();
      expect(deletedTargets).toEqual([...expectedKeys].sort());
    });

    it('deletes already-uploaded storage objects when a concurrent storage.upload call fails mid-batch', async () => {
      mockMediaRepository.createGuestPhotosBatch = mockCreateGuestPhotosBatch;
      mockSanitizeImage.mockImplementation(async (file: File) => file);
      mockStorageUpload.mockImplementation(async (file: File) => {
        if (file.name === 'fail-upload.jpg') {
          throw new Error('S3 PutObject 503');
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
        return {
          key: `uploads/photos/${file.name}`,
          url: `/uploads/photos/${file.name}`,
        };
      });

      const formData = new FormData();
      formData.append('files', new File([Buffer.from('1')], 'ok-1.jpg', { type: 'image/jpeg' }));
      formData.append('files', new File([Buffer.from('2')], 'ok-2.jpg', { type: 'image/jpeg' }));
      formData.append(
        'files',
        new File([Buffer.from('3')], 'fail-upload.jpg', { type: 'image/jpeg' })
      );

      const req = await buildScopedUploadRequest(formData);
      const res = await uploadGuestPhoto(req);

      expect(res.status).toBe(500);
      expect(mockCreateGuestPhotosBatch).not.toHaveBeenCalled();
      const deletedTargets = mockStorageDelete.mock.calls.map((call) => call[0]).sort();
      expect(deletedTargets).toEqual(['uploads/photos/ok-1.jpg', 'uploads/photos/ok-2.jpg']);
    });

    it('returns 207 partial batch success while persisting all valid files in one createGuestPhotosBatch call and preserving result indices', async () => {
      mockMediaRepository.createGuestPhotosBatch = mockCreateGuestPhotosBatch;
      mockSanitizeImage.mockImplementation(async (file: File) => {
        if (file.name === 'corrupt-mid.jpg') {
          throw new Error('Corrupt JPEG marker');
        }
        return file;
      });
      mockStorageUpload.mockImplementation(async (file: File) => ({
        key: `uploads/photos/${file.name}`,
        url: `/uploads/photos/${file.name}`,
      }));
      mockCreateGuestPhotosBatch.mockImplementation(
        async (items: Array<Record<string, unknown>>) =>
          items.map((item, idx) => ({
            media: {
              id: `partial-media-${idx + 1}`,
              url: item.url,
              altText: item.altText,
              isDecorative: false,
              createdAt: new Date(`2026-06-20T22:00:0${idx + 1}Z`),
            },
            node: {
              id: `partial-node-${idx + 1}`,
              type: 'Photo',
              tags: ['gallery', 'guest-upload'],
              data: {
                ...item,
                mediaId: `partial-media-${idx + 1}`,
              },
            },
          }))
      );

      const formData = new FormData();
      formData.append('files', new File([Buffer.from('1')], 'valid-1.jpg', { type: 'image/jpeg' }));
      formData.append(
        'files',
        new File([Buffer.from('bad')], 'corrupt-mid.jpg', { type: 'image/jpeg' })
      );
      formData.append('files', new File([Buffer.from('3')], 'valid-3.jpg', { type: 'image/jpeg' }));

      const req = await buildScopedUploadRequest(formData);
      const res = await uploadGuestPhoto(req);
      const json = await res.json();

      expect(res.status).toBe(207);
      expect(json.partial).toBe(true);
      expect(json.uploadedCount).toBe(2);
      expect(json.failedCount).toBe(1);
      expect(mockStorageUpload).toHaveBeenCalledTimes(2);
      expect(mockCreateGuestPhotosBatch).toHaveBeenCalledTimes(1);
      expect(mockStorageDelete).not.toHaveBeenCalled();
      expect(json.data.map((d: { originalFilename: string }) => d.originalFilename)).toEqual([
        'valid-1.jpg',
        'valid-3.jpg',
      ]);
      expect(json.failed).toEqual([
        expect.objectContaining({
          index: 1,
          filename: 'corrupt-mid.jpg',
        }),
      ]);
      expect(json.results.map((r: { index: number; ok: boolean }) => [r.index, r.ok])).toEqual([
        [0, true],
        [1, false],
        [2, true],
      ]);
    });
  });
});
