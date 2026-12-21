/** @jest-environment node */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';
import { S3Client, GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';

const mockGetAppConfig = jest.fn();
const mockFindManyContentNode = jest.fn();
const mockFindManyMedia = jest.fn();
const mockFindUniqueInvitation = jest.fn();
const mockFindUniqueAppConfig = jest.fn();
const mockFindFirstAppConfig = jest.fn();

jest.mock('@/lib/config', () => ({
  getAppConfig: (...args: unknown[]) => mockGetAppConfig(...args),
  getAuthoritativeAppConfig: (...args: unknown[]) => mockGetAppConfig(...args),
}));

jest.mock('@/lib/prisma', () => ({
  prisma: {
    contentNode: {
      findMany: (...args: unknown[]) => mockFindManyContentNode(...args),
    },
    media: {
      findMany: (...args: unknown[]) => mockFindManyMedia(...args),
    },
    invitationCode: {
      findUnique: (...args: unknown[]) => mockFindUniqueInvitation(...args),
    },
    appConfig: {
      findUnique: (...args: unknown[]) => mockFindUniqueAppConfig(...args),
      findFirst: (...args: unknown[]) => mockFindFirstAppConfig(...args),
    },
  },
}));

import { GET, HEAD } from '../[...path]/route';
import { proxy } from '@/proxy';
import { CSP_NONCE_HEADER } from '@/lib/csp';
import { LocalStorageProvider, resetStorageProvider } from '@/utils/storage';
import { resetRateLimitsForTesting } from '@/utils/rateLimit';
import { createVerifiedSocketIpHeaders } from '@/lib/socket-ip-boundary.js';
import { clearUploadAccessCache } from '@/lib/uploadAccessCache';
// eslint-disable-next-line no-restricted-imports
import { ContentRepository } from '@/features/content/repository';
import { ADMIN_COOKIE, signAdminToken } from '@/core/auth/auth.server';
import { GUEST_COOKIE, signGuestToken } from '@/core/auth/guest.server';
import { GUEST_INVITE_COOKIE, signGuestInviteSessionToken } from '@/core/auth/guestInviteToken';
import { GUEST_PHOTO_COOKIE, signPhotoUploadSessionToken } from '@/core/auth/photoUploadToken';

describe('Uploads Serving Route (/api/uploads/[...path]) — Auth, Moderation, Caching, & S3 Streaming', () => {
  const uploadsRoot = path.join(process.cwd(), 'public', 'uploads');
  const testSubdirName = `__test_stream_${crypto.randomBytes(6).toString('hex')}`;
  const testSubdirPath = path.join(uploadsRoot, testSubdirName);
  const photosDirPath = path.join(uploadsRoot, 'photos');
  const createdPhotoFiles: string[] = [];
  const originalEnv = { ...process.env };

  let adminCookieHeader: string;
  let guestCookieHeader: string;
  let inviteCookieHeader: string;
  let photoCookieHeader: string;

  beforeEach(async () => {
    jest.clearAllMocks();
    resetRateLimitsForTesting();
    resetStorageProvider();
    clearUploadAccessCache();
    process.env = {
      ...originalEnv,
      GUEST_SESSION_SECRET: 'uploads-route-test-secret-at-least-32-characters',
      GUEST_PASSCODE: 'distinct-uploads-route-passcode',
    };
    delete process.env.S3_BUCKET;
    delete process.env.S3_REGION;
    delete process.env.S3_ACCESS_KEY_ID;
    delete process.env.S3_SECRET_ACCESS_KEY;
    delete process.env.S3_ENDPOINT;
    delete process.env.S3_PUBLIC_URL;

    fs.mkdirSync(testSubdirPath, { recursive: true });
    fs.mkdirSync(photosDirPath, { recursive: true });

    const adminToken = await signAdminToken({ isAdmin: true, iat: Date.now() });
    adminCookieHeader = `${ADMIN_COOKIE}=${adminToken}`;

    const guestToken = await signGuestToken({ guest: true, exp: Date.now() + 3600_000 });
    guestCookieHeader = `${GUEST_COOKIE}=${guestToken}`;

    const inviteToken = await signGuestInviteSessionToken({
      code: 'DARCY26',
      guestName: 'Darcy Family',
    });
    inviteCookieHeader = `${GUEST_INVITE_COOKIE}=${inviteToken}`;

    const photoToken = await signPhotoUploadSessionToken({ v: 1 });
    photoCookieHeader = `${GUEST_PHOTO_COOKIE}=${photoToken}`;

    mockGetAppConfig.mockResolvedValue({
      ogImageUrl: '/images/sunset-embrace.jpg',
      faviconUrl: '/assets/favicon.png',
      brandLogoUrl: null,
      heroImageUrl: null,
      brandWatermarkUrl: null,
      badgeGraphicUrl: null,
      guestPhotoQrTokenVersion: 1,
    });
    mockFindManyContentNode.mockResolvedValue([]);
    mockFindManyMedia.mockResolvedValue([]);
    mockFindUniqueInvitation.mockResolvedValue({
      id: 'inv-1',
      code: 'DARCY26',
      guestName: 'Darcy Family',
      isSample: false,
    });
    mockFindUniqueAppConfig.mockResolvedValue({ guestPhotoQrTokenVersion: 1 });
    mockFindFirstAppConfig.mockResolvedValue({ guestPhotoQrTokenVersion: 1 });
  });

  afterEach(() => {
    fs.rmSync(testSubdirPath, { recursive: true, force: true });
    while (createdPhotoFiles.length > 0) {
      const filePath = createdPhotoFiles.pop();
      if (filePath) {
        fs.rmSync(filePath, { force: true });
      }
    }
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  function createTestPhotoFile(filename: string, payload: Buffer): string {
    const uniqueName = `${testSubdirName}-${filename}`;
    const fullPath = path.join(photosDirPath, uniqueName);
    fs.writeFileSync(fullPath, payload);
    createdPhotoFiles.push(fullPath);
    return uniqueName;
  }

  it('returns HTTP 401 on unauthenticated GET and HEAD to /uploads/photos/* and non-allowlisted /uploads/* without leaking file existence', async () => {
    const existingPhotoName = createTestPhotoFile('secret.jpg', Buffer.from([0xff, 0xd8, 0xff]));
    fs.writeFileSync(path.join(testSubdirPath, 'private-doc.png'), Buffer.from([1, 2, 3]));

    for (const [segments, urlPath] of [
      [['photos', existingPhotoName], `/uploads/photos/${existingPhotoName}`],
      [['photos', 'missing-does-not-exist.jpg'], '/api/uploads/photos/missing-does-not-exist.jpg'],
      [[testSubdirName, 'private-doc.png'], `/uploads/${testSubdirName}/private-doc.png`],
      [[testSubdirName, 'nonexistent.png'], `/uploads/${testSubdirName}/nonexistent.png`],
    ] as Array<[string[], string]>) {
      const getRes = await GET(new NextRequest(`http://localhost:3000${urlPath}`), {
        params: Promise.resolve({ path: segments }),
      });
      expect(getRes.status).toBe(401);
      expect(getRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(getRes.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
      expect(getRes.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
      expect(getRes.headers.get('Vary')).toBe('Cookie');
      expect(await getRes.json()).toEqual({ error: 'Unauthorized' });

      const headRes = await HEAD(
        new NextRequest(`http://localhost:3000${urlPath}`, { method: 'HEAD' }),
        { params: Promise.resolve({ path: segments }) }
      );
      expect(headRes.status).toBe(401);
      expect(headRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(headRes.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
      expect(headRes.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
      expect((await headRes.arrayBuffer()).byteLength).toBe(0);
    }
  });

  it('allows unauthenticated GET and HEAD reads exclusively for uploaded AppConfig.ogImageUrl and AppConfig.faviconUrl assets', async () => {
    const ogBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const favBytes = Buffer.from([0x00, 0x00, 0x01, 0x00]);
    fs.writeFileSync(path.join(testSubdirPath, 'og-custom.png'), ogBytes);
    fs.writeFileSync(path.join(testSubdirPath, 'fav-custom.ico'), favBytes);
    fs.writeFileSync(path.join(testSubdirPath, 'other-asset.png'), ogBytes);

    mockGetAppConfig.mockResolvedValue({
      ogImageUrl: `/uploads/${testSubdirName}/og-custom.png`,
      faviconUrl: `https://wedding.example.com/uploads/${testSubdirName}/fav-custom.ico?v=2`,
    });

    const ogRes = await GET(
      new NextRequest(`http://localhost:3000/uploads/${testSubdirName}/og-custom.png`),
      { params: Promise.resolve({ path: [testSubdirName, 'og-custom.png'] }) }
    );
    expect(ogRes.status).toBe(200);
    expect(ogRes.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(ogRes.headers.get('Vary')).toBe('Cookie');
    expect(Buffer.from(await ogRes.arrayBuffer())).toEqual(ogBytes);

    const favHeadRes = await HEAD(
      new NextRequest(`http://localhost:3000/uploads/${testSubdirName}/fav-custom.ico`, {
        method: 'HEAD',
      }),
      { params: Promise.resolve({ path: [testSubdirName, 'fav-custom.ico'] }) }
    );
    expect(favHeadRes.status).toBe(200);
    expect(favHeadRes.headers.get('Content-Type')).toBe('image/x-icon');
    expect(favHeadRes.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
    expect(favHeadRes.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(favHeadRes.headers.get('Content-Disposition')).toBeNull();
    expect(favHeadRes.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(favHeadRes.headers.get('Vary')).toBe('Cookie');

    const otherRes = await GET(
      new NextRequest(`http://localhost:3000/uploads/${testSubdirName}/other-asset.png`),
      { params: Promise.resolve({ path: [testSubdirName, 'other-asset.png'] }) }
    );
    expect(otherRes.status).toBe(401);
  });

  it('returns HTTP 404 to authenticated guests for PENDING, REJECTED, hidden, or orphaned photos while returning HTTP 200 with Cache-Control: private, no-store to admins', async () => {
    const payload = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const pendingName = createTestPhotoFile('pending.jpg', payload);
    const rejectedName = createTestPhotoFile('rejected.jpg', payload);
    const orphanName = createTestPhotoFile('orphan.jpg', payload);
    const approvedName = createTestPhotoFile('approved.jpg', payload);

    mockFindManyContentNode.mockImplementation(async (query: { where?: { OR?: Array<{ data?: { equals?: string } }> } }) => {
      const targetUrl = query?.where?.OR?.[0]?.data?.equals;
      if (targetUrl === `/uploads/photos/${pendingName}`) {
        return [{ data: { url: targetUrl, status: 'PENDING', isVisible: false } }];
      }
      if (targetUrl === `/uploads/photos/${rejectedName}`) {
        return [{ data: { url: targetUrl, status: 'REJECTED', isVisible: false } }];
      }
      if (targetUrl === `/uploads/photos/${approvedName}`) {
        return [{ data: { url: targetUrl, status: 'APPROVED', isVisible: true } }];
      }
      return [];
    });

    // Authenticated guests (passcode, invite session, and QR photo session) get 404 on PENDING, REJECTED, and orphaned photos
    for (const cookie of [guestCookieHeader, inviteCookieHeader, photoCookieHeader]) {
      for (const blockedName of [pendingName, rejectedName, orphanName]) {
        const guestRes = await GET(
          new NextRequest(`http://localhost:3000/uploads/photos/${blockedName}`, {
            headers: { cookie },
          }),
          { params: Promise.resolve({ path: ['photos', blockedName] }) }
        );
        expect(guestRes.status).toBe(404);
      }

      // Approved visible photo returns 200 with private, no-cache and Vary: Cookie
      const approvedRes = await GET(
        new NextRequest(`http://localhost:3000/uploads/photos/${approvedName}`, {
          headers: { cookie },
        }),
        { params: Promise.resolve({ path: ['photos', approvedName] }) }
      );
      expect(approvedRes.status).toBe(200);
      expect(approvedRes.headers.get('Cache-Control')).toBe('private, no-cache');
      expect(approvedRes.headers.get('Vary')).toBe('Cookie');
      expect(approvedRes.headers.get('Cache-Control')).not.toContain('public');
      expect(approvedRes.headers.get('Cache-Control')).not.toContain('immutable');
    }

    // Admin receives 200 with Cache-Control: private, no-store on PENDING photo preview
    const adminPendingRes = await GET(
      new NextRequest(`http://localhost:3000/uploads/photos/${pendingName}`, {
        headers: { cookie: adminCookieHeader },
      }),
      { params: Promise.resolve({ path: ['photos', pendingName] }) }
    );
    expect(adminPendingRes.status).toBe(200);
    expect(adminPendingRes.headers.get('Cache-Control')).toBe('private, no-store');
    expect(adminPendingRes.headers.get('Vary')).toBe('Cookie');
    expect(Buffer.from(await adminPendingRes.arrayBuffer())).toEqual(payload);
  });

  it('rejects revoked guest_invite_session and rotated guest_photo_session cookies with HTTP 401', async () => {
    const approvedName = createTestPhotoFile('approved-revoked.jpg', Buffer.from([1, 2, 3]));
    mockFindManyContentNode.mockResolvedValue([
      { data: { url: `/uploads/photos/${approvedName}`, status: 'APPROVED', isVisible: true } },
    ]);

    // Revoke invitation code in DB
    mockFindUniqueInvitation.mockResolvedValueOnce(null);
    const revokedInviteRes = await GET(
      new NextRequest(`http://localhost:3000/uploads/photos/${approvedName}`, {
        headers: { cookie: inviteCookieHeader },
      }),
      { params: Promise.resolve({ path: ['photos', approvedName] }) }
    );
    expect(revokedInviteRes.status).toBe(401);

    // Rotate QR token version in DB / AppConfig cache
    mockGetAppConfig.mockResolvedValueOnce({
      ogImageUrl: '/images/sunset-embrace.jpg',
      faviconUrl: '/assets/favicon.png',
      brandLogoUrl: null,
      heroImageUrl: null,
      brandWatermarkUrl: null,
      badgeGraphicUrl: null,
      guestPhotoQrTokenVersion: 2,
    });
    mockFindUniqueAppConfig.mockResolvedValueOnce({ guestPhotoQrTokenVersion: 2 });
    const rotatedPhotoRes = await GET(
      new NextRequest(`http://localhost:3000/uploads/photos/${approvedName}`, {
        headers: { cookie: photoCookieHeader },
      }),
      { params: Promise.resolve({ path: ['photos', approvedName] }) }
    );
    expect(rotatedPhotoRes.status).toBe(401);
  });

  it('streams PNG, WebP, and ICO files for authorized sessions and streams S3 objects when S3 is configured', async () => {
    const pngPayload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const webpPayload = Buffer.from('RIFF\x0c\x00\x00\x00WEBP', 'binary');
    const icoPayload = Buffer.from([0x00, 0x00, 0x01, 0x00]);

    fs.writeFileSync(path.join(testSubdirPath, 'fresh.png'), pngPayload);
    fs.writeFileSync(path.join(testSubdirPath, 'gallery.webp'), webpPayload);
    fs.writeFileSync(path.join(testSubdirPath, 'favicon.ico'), icoPayload);

    mockFindManyMedia.mockImplementation(async () => [
      { id: 'm-1', url: `/uploads/${testSubdirName}/fresh.png` },
      { id: 'm-2', url: `/uploads/${testSubdirName}/gallery.webp` },
      { id: 'm-3', url: `/uploads/${testSubdirName}/favicon.ico` },
    ]);

    const pngRes = await GET(
      new NextRequest(`http://localhost:3000/uploads/${testSubdirName}/fresh.png`, {
        headers: { cookie: guestCookieHeader },
      }),
      { params: Promise.resolve({ path: [testSubdirName, 'fresh.png'] }) }
    );
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get('Content-Type')).toBe('image/png');
    expect(pngRes.headers.get('Content-Length')).toBe(String(pngPayload.length));
    expect(pngRes.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(pngRes.headers.get('Vary')).toBe('Cookie');
    expect(pngRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(pngRes.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
    expect(pngRes.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(pngRes.headers.get('Content-Disposition')).toBeNull();
    expect(Buffer.from(await pngRes.arrayBuffer())).toEqual(pngPayload);

    const headRes = await HEAD(
      new NextRequest(`http://localhost:3000/uploads/${testSubdirName}/favicon.ico`, {
        method: 'HEAD',
        headers: { cookie: guestCookieHeader },
      }),
      { params: Promise.resolve({ path: [testSubdirName, 'favicon.ico'] }) }
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('Content-Type')).toBe('image/x-icon');
    expect(headRes.headers.get('Content-Length')).toBe(String(icoPayload.length));
    expect(headRes.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
    expect(headRes.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect((await headRes.arrayBuffer()).byteLength).toBe(0);

    // S3 streaming via getStorageProvider().openReadStream ignores untrusted S3 ContentType metadata
    process.env.S3_BUCKET = 'wedding-s3-bucket';
    process.env.S3_REGION = 'us-east-1';
    process.env.S3_ACCESS_KEY_ID = 's3-key';
    process.env.S3_SECRET_ACCESS_KEY = 's3-secret';
    resetStorageProvider();

    mockFindManyContentNode.mockResolvedValueOnce([
      { data: { url: '/uploads/photos/s3-streamed.webp', status: 'APPROVED', isVisible: true } },
    ]);

    const s3SendSpy = jest
      .spyOn(S3Client.prototype, 'send')
      .mockImplementationOnce(async (cmd) => {
        expect(cmd).toBeInstanceOf(GetObjectCommand);
        return {
          ContentLength: webpPayload.byteLength,
          ContentType: 'text/html; charset=utf-8',
          LastModified: new Date('2026-07-01T00:00:00Z'),
          Body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(webpPayload));
              controller.close();
            },
          }),
        } as never;
      })
      .mockImplementationOnce(async (cmd) => {
        expect(cmd).toBeInstanceOf(HeadObjectCommand);
        return {
          ContentLength: webpPayload.byteLength,
          ContentType: 'text/html',
          LastModified: new Date('2026-07-01T00:00:00Z'),
        } as never;
      });

    const s3GetRes = await GET(
      new NextRequest('http://localhost:3000/uploads/photos/s3-streamed.webp', {
        headers: { cookie: guestCookieHeader },
      }),
      { params: Promise.resolve({ path: ['photos', 's3-streamed.webp'] }) }
    );
    expect(s3GetRes.status).toBe(200);
    expect(s3GetRes.headers.get('Content-Type')).toBe('image/webp');
    expect(s3GetRes.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
    expect(s3GetRes.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(s3GetRes.headers.get('Content-Disposition')).toBeNull();
    expect(s3GetRes.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(s3GetRes.headers.get('Vary')).toBe('Cookie');
    expect(Buffer.from(await s3GetRes.arrayBuffer())).toEqual(webpPayload);

    mockFindManyContentNode.mockResolvedValueOnce([
      { data: { url: '/uploads/photos/s3-streamed.webp', status: 'APPROVED', isVisible: true } },
    ]);
    const s3HeadRes = await HEAD(
      new NextRequest('http://localhost:3000/uploads/photos/s3-streamed.webp', {
        method: 'HEAD',
        headers: { cookie: guestCookieHeader },
      }),
      { params: Promise.resolve({ path: ['photos', 's3-streamed.webp'] }) }
    );
    expect(s3HeadRes.status).toBe(200);
    expect(s3HeadRes.headers.get('Content-Type')).toBe('image/webp');
    expect(s3HeadRes.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
    expect(s3HeadRes.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(s3HeadRes.headers.get('Content-Length')).toBe(String(webpPayload.byteLength));
    expect((await s3HeadRes.arrayBuffer()).byteLength).toBe(0);

    s3SendSpy.mockRestore();
  });

  it('rejects dot-dot, percent-encoded, backslash, and null-byte path traversal with HTTP 400 and nosniff', async () => {
    const traversalCases: Array<{ rawUrl: string; segments: string[] }> = [
      { rawUrl: 'http://localhost:3000/uploads/..%2fpackage.json', segments: ['..', 'package.json'] },
      { rawUrl: 'http://localhost:3000/uploads/%2e%2e/package.json', segments: ['..', 'package.json'] },
      { rawUrl: 'http://localhost:3000/uploads/..%5cpackage.json', segments: ['..\\package.json'] },
      { rawUrl: 'http://localhost:3000/uploads/evil%00.png', segments: ['evil\0.png'] },
      { rawUrl: 'http://localhost:3000/api/uploads/..%2f.env', segments: ['../.env'] },
    ];

    for (const testCase of traversalCases) {
      const res = await GET(
        new NextRequest(testCase.rawUrl, { headers: { cookie: adminCookieHeader } }),
        { params: Promise.resolve({ path: testCase.segments }) }
      );
      expect(res.status).toBe(400);
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    }
  });

  it('rejects symbolic links escaping uploads or pointing within uploads with HTTP 400 and nosniff', async () => {
    const validTarget = path.join(testSubdirPath, 'real.png');
    fs.writeFileSync(validTarget, Buffer.from([1, 2, 3, 4]));

    const escapeSymlink = path.join(testSubdirPath, 'escape-pkg.png');
    fs.symlinkSync(path.join(process.cwd(), 'package.json'), escapeSymlink);

    const internalSymlink = path.join(testSubdirPath, 'alias.png');
    fs.symlinkSync(validTarget, internalSymlink);

    const escapeRes = await GET(
      new NextRequest(`http://localhost:3000/uploads/${testSubdirName}/escape-pkg.png`, {
        headers: { cookie: adminCookieHeader },
      }),
      { params: Promise.resolve({ path: [testSubdirName, 'escape-pkg.png'] }) }
    );
    expect(escapeRes.status).toBe(400);
    expect(escapeRes.headers.get('X-Content-Type-Options')).toBe('nosniff');

    const internalRes = await GET(
      new NextRequest(`http://localhost:3000/uploads/${testSubdirName}/alias.png`, {
        headers: { cookie: adminCookieHeader },
      }),
      { params: Promise.resolve({ path: [testSubdirName, 'alias.png'] }) }
    );
    expect(internalRes.status).toBe(400);
    expect(internalRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('returns HTTP 404 with X-Content-Type-Options: nosniff for missing files and directories', async () => {
    const missingRes = await GET(
      new NextRequest(`http://localhost:3000/uploads/${testSubdirName}/does-not-exist.png`, {
        headers: { cookie: adminCookieHeader },
      }),
      { params: Promise.resolve({ path: [testSubdirName, 'does-not-exist.png'] }) }
    );
    expect(missingRes.status).toBe(404);
    expect(missingRes.headers.get('X-Content-Type-Options')).toBe('nosniff');

    const dirRes = await GET(
      new NextRequest(`http://localhost:3000/uploads/${testSubdirName}`, {
        headers: { cookie: adminCookieHeader },
      }),
      { params: Promise.resolve({ path: [testSubdirName] }) }
    );
    expect(dirRes.status).toBe(404);
    expect(dirRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(dirRes.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
    expect(dirRes.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
  });

  it('forces Content-Disposition: attachment on fallback application/octet-stream uploads (local & S3) and prevents duplicate CSP headers from middleware', async () => {
    const svgPayload = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    fs.writeFileSync(path.join(testSubdirPath, 'legacy-vector.svg'), svgPayload);
    mockFindManyMedia.mockResolvedValue([
      { id: 'm-svg', url: `/uploads/${testSubdirName}/legacy-vector.svg` },
    ]);

    const localFallbackRes = await GET(
      new NextRequest(`http://localhost:3000/uploads/${testSubdirName}/legacy-vector.svg`, {
        headers: { cookie: guestCookieHeader },
      }),
      { params: Promise.resolve({ path: [testSubdirName, 'legacy-vector.svg'] }) }
    );
    expect(localFallbackRes.status).toBe(200);
    expect(localFallbackRes.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(localFallbackRes.headers.get('Content-Disposition')).toBe('attachment');
    expect(localFallbackRes.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
    expect(localFallbackRes.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');

    // S3 fallback stream with malicious ContentType metadata must still serve application/octet-stream + attachment
    process.env.S3_BUCKET = 'wedding-s3-bucket';
    process.env.S3_REGION = 'us-east-1';
    process.env.S3_ACCESS_KEY_ID = 's3-key';
    process.env.S3_SECRET_ACCESS_KEY = 's3-secret';
    resetStorageProvider();

    const s3SendSpy = jest.spyOn(S3Client.prototype, 'send').mockResolvedValueOnce({
      ContentLength: svgPayload.byteLength,
      ContentType: 'image/svg+xml',
      LastModified: new Date('2026-07-02T00:00:00Z'),
      Body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(svgPayload));
          controller.close();
        },
      }),
    } as never);

    const s3FallbackRes = await GET(
      new NextRequest(`http://localhost:3000/uploads/${testSubdirName}/legacy-vector.svg`, {
        headers: { cookie: guestCookieHeader },
      }),
      { params: Promise.resolve({ path: [testSubdirName, 'legacy-vector.svg'] }) }
    );
    expect(s3FallbackRes.status).toBe(200);
    expect(s3FallbackRes.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(s3FallbackRes.headers.get('Content-Disposition')).toBe('attachment');
    expect(s3FallbackRes.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
    s3SendSpy.mockRestore();

    // Middleware emits nonced CSP + x-nonce on page routes, while skipping /uploads/* and /api/uploads/*
    const pageMwRes = await proxy(
      new NextRequest('http://localhost:3000/guest/login', {
        headers: { host: 'localhost:3000' },
      })
    );
    const pageNonce = pageMwRes.headers.get(CSP_NONCE_HEADER);
    expect(pageNonce).toBeTruthy();
    expect(pageMwRes.headers.get('Content-Security-Policy')).toContain(`'nonce-${pageNonce}'`);

    for (const uploadUrl of [
      `http://localhost:3000/uploads/${testSubdirName}/legacy-vector.svg`,
      `http://localhost:3000/api/uploads/${testSubdirName}/legacy-vector.svg`,
      'http://localhost:3000/uploads/photos/approved.jpg',
    ]) {
      const uploadMwRes = await proxy(
        new NextRequest(uploadUrl, {
          headers: { host: 'localhost:3000', cookie: guestCookieHeader },
        })
      );
      expect(uploadMwRes.headers.get(CSP_NONCE_HEADER)).toBeNull();
      expect(uploadMwRes.headers.get('Content-Security-Policy')).toBeNull();
    }
  });

  it('authorizes guest_photo_session for brandLogoUrl and approved curated Photo nodes while blocking non-photo Media rows and other site assets', async () => {
    const imgBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    fs.writeFileSync(path.join(testSubdirPath, 'brand-logo.png'), imgBytes);
    fs.writeFileSync(path.join(testSubdirPath, 'curated-photo.png'), imgBytes);
    fs.writeFileSync(path.join(testSubdirPath, 'hero-banner.png'), imgBytes);
    fs.writeFileSync(path.join(testSubdirPath, 'non-photo-media.png'), imgBytes);

    mockGetAppConfig.mockResolvedValue({
      ogImageUrl: null,
      faviconUrl: null,
      brandLogoUrl: `/uploads/${testSubdirName}/brand-logo.png`,
      heroImageUrl: `/uploads/${testSubdirName}/hero-banner.png`,
      brandWatermarkUrl: `/uploads/${testSubdirName}/hero-banner.png`,
      badgeGraphicUrl: `/uploads/${testSubdirName}/hero-banner.png`,
      guestPhotoQrTokenVersion: 1,
    });

    mockFindManyMedia.mockImplementation(async () => [
      { id: 'media-curated-1', url: `/uploads/${testSubdirName}/curated-photo.png` },
      { id: 'media-doc-1', url: `/uploads/${testSubdirName}/non-photo-media.png` },
    ]);

    mockFindManyContentNode.mockImplementation(async (query: { where?: { OR?: Array<Record<string, unknown>> } }) => {
      const serialized = JSON.stringify(query?.where?.OR ?? []);
      if (serialized.includes('curated-photo.png') || serialized.includes('media-curated-1')) {
        return [
          {
            id: 'photo-curated-1',
            type: 'Photo',
            data: {
              mediaId: 'media-curated-1',
              url: `/uploads/${testSubdirName}/curated-photo.png`,
              status: 'APPROVED',
              isVisible: true,
            },
          },
        ];
      }
      return [];
    });

    // 1. brandLogoUrl -> HTTP 200 for QR session
    const logoRes = await GET(
      new NextRequest(`http://localhost:3000/uploads/${testSubdirName}/brand-logo.png`, {
        headers: { cookie: photoCookieHeader },
      }),
      { params: Promise.resolve({ path: [testSubdirName, 'brand-logo.png'] }) }
    );
    expect(logoRes.status).toBe(200);

    // 2. Approved curated Photo node at uploads/<hash> -> HTTP 200 (and download=1 sets attachment filename)
    const curatedRes = await GET(
      new NextRequest(
        `http://localhost:3000/uploads/${testSubdirName}/curated-photo.png?download=1&filename=Garden_Vows.png`,
        { headers: { cookie: photoCookieHeader } }
      ),
      { params: Promise.resolve({ path: [testSubdirName, 'curated-photo.png'] }) }
    );
    expect(curatedRes.status).toBe(200);
    expect(curatedRes.headers.get('Content-Disposition')).toBe(
      'attachment; filename="Garden_Vows.png"'
    );

    // 3. heroImageUrl / brandWatermarkUrl / badgeGraphicUrl -> HTTP 404 for QR session
    const heroRes = await GET(
      new NextRequest(`http://localhost:3000/uploads/${testSubdirName}/hero-banner.png`, {
        headers: { cookie: photoCookieHeader },
      }),
      { params: Promise.resolve({ path: [testSubdirName, 'hero-banner.png'] }) }
    );
    expect(heroRes.status).toBe(404);

    // 4. Non-photo Media row -> HTTP 404 for QR session (even though full guest session gets 200)
    const qrMediaRes = await GET(
      new NextRequest(`http://localhost:3000/uploads/${testSubdirName}/non-photo-media.png`, {
        headers: { cookie: photoCookieHeader },
      }),
      { params: Promise.resolve({ path: [testSubdirName, 'non-photo-media.png'] }) }
    );
    expect(qrMediaRes.status).toBe(404);

    // 5. Rotated QR session -> HTTP 401 and clears stale guest_photo_session cookie
    mockGetAppConfig.mockResolvedValueOnce({
      ogImageUrl: '/images/sunset-embrace.jpg',
      faviconUrl: '/assets/favicon.png',
      brandLogoUrl: `/uploads/${testSubdirName}/brand-logo.png`,
      heroImageUrl: `/uploads/${testSubdirName}/hero-banner.png`,
      brandWatermarkUrl: null,
      badgeGraphicUrl: null,
      guestPhotoQrTokenVersion: 2,
    });
    mockFindUniqueAppConfig.mockResolvedValueOnce({ guestPhotoQrTokenVersion: 2 });
    mockFindFirstAppConfig.mockResolvedValueOnce({ guestPhotoQrTokenVersion: 2 });
    const rotatedRes = await GET(
      new NextRequest(`http://localhost:3000/uploads/${testSubdirName}/curated-photo.png`, {
        headers: { cookie: photoCookieHeader },
      }),
      { params: Promise.resolve({ path: [testSubdirName, 'curated-photo.png'] }) }
    );
    expect(rotatedRes.status).toBe(401);
    expect(rotatedRes.headers.get('set-cookie') ?? '').toContain(`${GUEST_PHOTO_COOKIE}=;`);
  });

  it('returns HTTP 304 on matching If-None-Match or If-Modified-Since with empty body, security headers, and zero read streams (local and S3)', async () => {
    const payload = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const photoName = createTestPhotoFile('conditional.jpg', payload);
    const photoUrl = `/uploads/photos/${photoName}`;

    mockFindManyContentNode.mockResolvedValue([
      { data: { url: photoUrl, status: 'APPROVED', isVisible: true } },
    ]);

    const initialRes = await GET(
      new NextRequest(`http://localhost:3000${photoUrl}`, {
        headers: { cookie: guestCookieHeader },
      }),
      { params: Promise.resolve({ path: ['photos', photoName] }) }
    );
    expect(initialRes.status).toBe(200);
    const etag = initialRes.headers.get('ETag');
    const lastModified = initialRes.headers.get('Last-Modified');
    expect(etag).toBeTruthy();
    expect(lastModified).toBeTruthy();
    expect(mockFindManyMedia).not.toHaveBeenCalled();

    const openReadStreamSpy = jest.spyOn(LocalStorageProvider.prototype, 'openReadStream');

    // 1. Matching If-None-Match -> 304 without opening a read stream or re-querying DB
    const etag304Res = await GET(
      new NextRequest(`http://localhost:3000${photoUrl}`, {
        headers: {
          cookie: guestCookieHeader,
          'if-none-match': etag!,
        },
      }),
      { params: Promise.resolve({ path: ['photos', photoName] }) }
    );
    expect(etag304Res.status).toBe(304);
    expect((await etag304Res.arrayBuffer()).byteLength).toBe(0);
    expect(etag304Res.headers.get('ETag')).toBe(etag);
    expect(etag304Res.headers.get('Last-Modified')).toBe(lastModified);
    expect(etag304Res.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(etag304Res.headers.get('Vary')).toBe('Cookie');
    expect(etag304Res.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
    expect(etag304Res.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(etag304Res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(openReadStreamSpy).toHaveBeenCalledTimes(1);
    expect(openReadStreamSpy).toHaveBeenLastCalledWith(`uploads/photos/${photoName}`, {
      headOnly: true,
    });
    expect(mockFindManyContentNode).toHaveBeenCalledTimes(1);
    expect(mockFindManyMedia).not.toHaveBeenCalled();

    // 2. Matching If-Modified-Since (when If-None-Match is absent) -> 304 at whole-second precision
    const ims304Res = await GET(
      new NextRequest(`http://localhost:3000${photoUrl}`, {
        headers: {
          cookie: guestCookieHeader,
          'if-modified-since': lastModified!,
        },
      }),
      { params: Promise.resolve({ path: ['photos', photoName] }) }
    );
    expect(ims304Res.status).toBe(304);
    expect((await ims304Res.arrayBuffer()).byteLength).toBe(0);
    expect(openReadStreamSpy).toHaveBeenCalledTimes(2);
    expect(openReadStreamSpy).toHaveBeenLastCalledWith(`uploads/photos/${photoName}`, {
      headOnly: true,
    });

    // 3. RFC 9110 precedence: non-matching If-None-Match ignores matching If-Modified-Since -> 200
    const mismatchRes = await GET(
      new NextRequest(`http://localhost:3000${photoUrl}`, {
        headers: {
          cookie: guestCookieHeader,
          'if-none-match': '"stale-etag"',
          'if-modified-since': lastModified!,
        },
      }),
      { params: Promise.resolve({ path: ['photos', photoName] }) }
    );
    expect(mismatchRes.status).toBe(200);
    expect(Buffer.from(await mismatchRes.arrayBuffer())).toEqual(payload);
    expect(openReadStreamSpy).toHaveBeenLastCalledWith(`uploads/photos/${photoName}`, {
      headOnly: false,
    });

    openReadStreamSpy.mockRestore();

    // 4. S3 conditional revisit uses HeadObjectCommand and never invokes GetObjectCommand
    process.env.S3_BUCKET = 'wedding-s3-bucket';
    process.env.S3_REGION = 'us-east-1';
    process.env.S3_ACCESS_KEY_ID = 's3-key';
    process.env.S3_SECRET_ACCESS_KEY = 's3-secret';
    resetStorageProvider();

    const s3SendSpy = jest.spyOn(S3Client.prototype, 'send').mockImplementation(async (cmd) => {
      expect(cmd).toBeInstanceOf(HeadObjectCommand);
      return {
        ContentLength: payload.byteLength,
        ETag: '"s3-photo-etag"',
        LastModified: new Date('2026-07-01T12:00:00Z'),
      } as never;
    });

    const s3304Res = await GET(
      new NextRequest(`http://localhost:3000${photoUrl}`, {
        headers: {
          cookie: guestCookieHeader,
          'if-none-match': '"s3-photo-etag"',
        },
      }),
      { params: Promise.resolve({ path: ['photos', photoName] }) }
    );
    expect(s3304Res.status).toBe(304);
    expect(s3304Res.headers.get('ETag')).toBe('"s3-photo-etag"');
    expect((await s3304Res.arrayBuffer()).byteLength).toBe(0);
    expect(s3SendSpy).toHaveBeenCalledTimes(1);
    expect(s3SendSpy.mock.calls[0][0]).toBeInstanceOf(HeadObjectCommand);
    s3SendSpy.mockRestore();
  });

  it('serves a 20-image conditional gallery revisit with 20 HTTP 304s, zero Media queries, zero ContentNode queries on warm cache, and zero createReadStream calls', async () => {
    const payload = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const photos = Array.from({ length: 20 }, (_, i) => {
      const name = createTestPhotoFile(`gallery-${i}.jpg`, payload);
      return { name, url: `/uploads/photos/${name}` };
    });

    mockFindManyContentNode.mockImplementation(
      async (query: { where?: { OR?: Array<{ data?: { equals?: string } }> } }) => {
        const targetUrl = query?.where?.OR?.[0]?.data?.equals;
        return [{ data: { url: targetUrl, status: 'APPROVED', isVisible: true } }];
      }
    );

    // Cold load populates browser validators and warms the in-process access cache
    const validators: Array<{ name: string; url: string; etag: string }> = [];
    for (const photo of photos) {
      const res = await GET(
        new NextRequest(`http://localhost:3000${photo.url}`, {
          headers: { cookie: guestCookieHeader },
        }),
        { params: Promise.resolve({ path: ['photos', photo.name] }) }
      );
      expect(res.status).toBe(200);
      validators.push({ ...photo, etag: res.headers.get('ETag')! });
    }

    expect(mockFindManyMedia).not.toHaveBeenCalled();
    expect(mockFindManyContentNode).toHaveBeenCalledTimes(20);

    mockFindManyContentNode.mockClear();
    const openReadStreamSpy = jest.spyOn(LocalStorageProvider.prototype, 'openReadStream');

    // Warm conditional revisit
    for (const item of validators) {
      const revisitRes = await GET(
        new NextRequest(`http://localhost:3000${item.url}`, {
          headers: {
            cookie: guestCookieHeader,
            'if-none-match': item.etag,
          },
        }),
        { params: Promise.resolve({ path: ['photos', item.name] }) }
      );
      expect(revisitRes.status).toBe(304);
      expect((await revisitRes.arrayBuffer()).byteLength).toBe(0);
    }

    expect(mockFindManyMedia).not.toHaveBeenCalled();
    expect(mockFindManyContentNode).not.toHaveBeenCalled();
    expect(openReadStreamSpy).toHaveBeenCalledTimes(20);
    expect(openReadStreamSpy.mock.calls.every((call) => call[1]?.headOnly === true)).toBe(true);
    openReadStreamSpy.mockRestore();
  });

  it('bypasses 304 for admin no-store previews and rejects revoked/missing sessions with 401 even when conditional headers match', async () => {
    const payload = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const pendingName = createTestPhotoFile('admin-pending-304.jpg', payload);
    const pendingUrl = `/uploads/photos/${pendingName}`;
    const approvedName = createTestPhotoFile('revoked-304.jpg', payload);
    const approvedUrl = `/uploads/photos/${approvedName}`;

    mockFindManyContentNode.mockImplementation(
      async (query: { where?: { OR?: Array<{ data?: { equals?: string } }> } }) => {
        const targetUrl = query?.where?.OR?.[0]?.data?.equals;
        if (targetUrl === pendingUrl) {
          return [{ data: { url: pendingUrl, status: 'PENDING', isVisible: false } }];
        }
        return [{ data: { url: approvedUrl, status: 'APPROVED', isVisible: true } }];
      }
    );

    const firstAdminPreview = await GET(
      new NextRequest(`http://localhost:3000${pendingUrl}`, {
        headers: { cookie: adminCookieHeader },
      }),
      { params: Promise.resolve({ path: ['photos', pendingName] }) }
    );
    expect(firstAdminPreview.status).toBe(200);
    expect(firstAdminPreview.headers.get('Cache-Control')).toBe('private, no-store');
    const pendingEtag = firstAdminPreview.headers.get('ETag')!;
    const pendingLastMod = firstAdminPreview.headers.get('Last-Modified')!;

    // Admin conditional revisit of PENDING photo must bypass 304 and return 200 with private, no-store
    const conditionalAdminPreview = await GET(
      new NextRequest(`http://localhost:3000${pendingUrl}`, {
        headers: {
          cookie: adminCookieHeader,
          'if-none-match': pendingEtag,
          'if-modified-since': pendingLastMod,
        },
      }),
      { params: Promise.resolve({ path: ['photos', pendingName] }) }
    );
    expect(conditionalAdminPreview.status).toBe(200);
    expect(conditionalAdminPreview.headers.get('Cache-Control')).toBe('private, no-store');
    expect(conditionalAdminPreview.headers.get('Vary')).toBe('Cookie');
    expect(Buffer.from(await conditionalAdminPreview.arrayBuffer())).toEqual(payload);

    // Missing session with wildcard If-None-Match still returns 401
    const unauthRes = await GET(
      new NextRequest(`http://localhost:3000${approvedUrl}`, {
        headers: { 'if-none-match': '*' },
      }),
      { params: Promise.resolve({ path: ['photos', approvedName] }) }
    );
    expect(unauthRes.status).toBe(401);

    // Revoked invite session with matching If-None-Match still returns 401
    mockFindUniqueInvitation.mockResolvedValueOnce(null);
    const revokedInviteRes = await GET(
      new NextRequest(`http://localhost:3000${approvedUrl}`, {
        headers: {
          cookie: inviteCookieHeader,
          'if-none-match': '*',
        },
      }),
      { params: Promise.resolve({ path: ['photos', approvedName] }) }
    );
    expect(revokedInviteRes.status).toBe(401);
  });

  it('invalidates cached upload access immediately when moderation updates hide or reject a photo', async () => {
    const payload = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const photoName = createTestPhotoFile('moderated-invalidation.jpg', payload);
    const photoUrl = `/uploads/photos/${photoName}`;

    let currentStatus: 'APPROVED' | 'REJECTED' = 'APPROVED';
    let currentVisible = true;

    mockFindManyContentNode.mockImplementation(async () => [
      { data: { url: photoUrl, status: currentStatus, isVisible: currentVisible } },
    ]);

    // 1. Guest loads approved photo and gets 200 + ETag (warms access cache)
    const initialRes = await GET(
      new NextRequest(`http://localhost:3000${photoUrl}`, {
        headers: { cookie: guestCookieHeader },
      }),
      { params: Promise.resolve({ path: ['photos', photoName] }) }
    );
    expect(initialRes.status).toBe(200);
    const etag = initialRes.headers.get('ETag')!;

    // 2. Warm revisit returns 304 without querying DB again
    const cached304Res = await GET(
      new NextRequest(`http://localhost:3000${photoUrl}`, {
        headers: { cookie: guestCookieHeader, 'if-none-match': etag },
      }),
      { params: Promise.resolve({ path: ['photos', photoName] }) }
    );
    expect(cached304Res.status).toBe(304);
    expect(mockFindManyContentNode).toHaveBeenCalledTimes(1);

    // 3. Admin rejects/hides the photo via ContentRepository.updateNode -> cache invalidated immediately
    currentStatus = 'REJECTED';
    currentVisible = false;
    const now = new Date();
    const mockTxClient = {
      contentNode: {
        update: jest.fn().mockResolvedValue({
          id: 'photo-node-1',
          type: 'Photo',
          tags: ['gallery'],
          data: { url: photoUrl, status: 'REJECTED', isVisible: false },
          createdAt: now,
          updatedAt: now,
        }),
      },
      snapshotVersion: {
        create: jest.fn().mockResolvedValue({ id: 'snap-1' }),
      },
    };
    const contentRepo = new ContentRepository(mockTxClient);
    await contentRepo.updateNode(
      'photo-node-1',
      { data: { url: photoUrl, status: 'REJECTED', isVisible: false } },
      'Admin'
    );

    // 4. Subsequent guest conditional request re-queries DB and receives 404 instead of 304
    const afterModerationRes = await GET(
      new NextRequest(`http://localhost:3000${photoUrl}`, {
        headers: { cookie: guestCookieHeader, 'if-none-match': etag },
      }),
      { params: Promise.resolve({ path: ['photos', photoName] }) }
    );
    expect(afterModerationRes.status).toBe(404);
    expect(mockFindManyContentNode).toHaveBeenCalledTimes(2);
  });

  it('runs exact-match lookup first without suffix query when matched, and falls back to suffix matching for legacy full-URL Photo and Media rows', async () => {
    const payload = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const exactPhotoName = createTestPhotoFile('exact-hit.jpg', payload);
    const exactPhotoUrl = `/uploads/photos/${exactPhotoName}`;
    const legacyApprovedName = createTestPhotoFile('legacy-approved.jpg', payload);
    const legacyApprovedUrl = `/uploads/photos/${legacyApprovedName}`;
    const legacyPendingName = createTestPhotoFile('legacy-pending.jpg', payload);
    const legacyPendingUrl = `/uploads/photos/${legacyPendingName}`;
    const legacyMediaName = 'legacy-media-asset.png';
    fs.writeFileSync(path.join(testSubdirPath, legacyMediaName), payload);
    const legacyMediaUrl = `/uploads/${testSubdirName}/${legacyMediaName}`;

    // 1. Exact-match Photo hit -> only 1 contentNode query (no suffix fallback)
    mockFindManyContentNode.mockResolvedValueOnce([
      { data: { url: exactPhotoUrl, status: 'APPROVED', isVisible: true } },
    ]);

    const exactRes = await GET(
      new NextRequest(`http://localhost:3000${exactPhotoUrl}`, {
        headers: { cookie: guestCookieHeader },
      }),
      { params: Promise.resolve({ path: ['photos', exactPhotoName] }) }
    );
    expect(exactRes.status).toBe(200);
    expect(mockFindManyContentNode).toHaveBeenCalledTimes(1);
    expect(mockFindManyContentNode).toHaveBeenCalledWith({
      where: {
        type: 'Photo',
        OR: [
          { data: { path: ['url'], equals: exactPhotoUrl } },
          { data: { path: ['url'], equals: `uploads/photos/${exactPhotoName}` } },
        ],
      },
      select: { data: true },
    });

    // 2. Legacy full-URL approved Photo -> exact returns [], suffix returns full-URL row -> 200
    mockFindManyContentNode.mockClear();
    mockFindManyContentNode
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          data: {
            url: `https://cdn.example.com${legacyApprovedUrl}`,
            status: 'APPROVED',
            isVisible: true,
          },
        },
      ]);

    const legacyApprovedRes = await GET(
      new NextRequest(`http://localhost:3000${legacyApprovedUrl}`, {
        headers: { cookie: guestCookieHeader },
      }),
      { params: Promise.resolve({ path: ['photos', legacyApprovedName] }) }
    );
    expect(legacyApprovedRes.status).toBe(200);
    expect(mockFindManyContentNode).toHaveBeenCalledTimes(2);
    expect(mockFindManyContentNode).toHaveBeenNthCalledWith(2, {
      where: {
        type: 'Photo',
        data: { path: ['url'], string_ends_with: legacyApprovedUrl },
      },
      select: { data: true },
    });

    // 3. Legacy full-URL PENDING Photo -> suffix fallback still blocks non-admin guests with 404
    mockFindManyContentNode.mockClear();
    mockFindManyContentNode
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          data: {
            url: `https://cdn.example.com${legacyPendingUrl}`,
            status: 'PENDING',
            isVisible: false,
          },
        },
      ]);

    const legacyPendingRes = await GET(
      new NextRequest(`http://localhost:3000${legacyPendingUrl}`, {
        headers: { cookie: guestCookieHeader },
      }),
      { params: Promise.resolve({ path: ['photos', legacyPendingName] }) }
    );
    expect(legacyPendingRes.status).toBe(404);
    expect(mockFindManyContentNode).toHaveBeenCalledTimes(2);

    // 4. Legacy full-URL Media row -> exact returns [], suffix returns full-URL row -> 200
    mockFindManyContentNode.mockReset();
    mockFindManyContentNode.mockResolvedValue([]);
    mockFindManyMedia.mockClear();
    mockFindManyMedia
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 'media-legacy-1', url: `https://cdn.example.com${legacyMediaUrl}` },
      ]);

    const legacyMediaRes = await GET(
      new NextRequest(`http://localhost:3000${legacyMediaUrl}`, {
        headers: { cookie: guestCookieHeader },
      }),
      { params: Promise.resolve({ path: [testSubdirName, legacyMediaName] }) }
    );
    expect(legacyMediaRes.status).toBe(200);
    expect(mockFindManyMedia).toHaveBeenCalledTimes(2);
    expect(mockFindManyMedia).toHaveBeenNthCalledWith(1, {
      where: {
        url: { in: [legacyMediaUrl, `uploads/${testSubdirName}/${legacyMediaName}`] },
      },
      select: { id: true, url: true },
    });
    expect(mockFindManyMedia).toHaveBeenNthCalledWith(2, {
      where: {
        url: { endsWith: legacyMediaUrl },
      },
      select: { id: true, url: true },
    });
  });

  it('throttles unauthenticated GET and HEAD bursts with HTTP 429 before calling getAppConfig, Prisma, or storage providers while preserving security headers and HEAD null body', async () => {
    const clientHeaders = createVerifiedSocketIpHeaders('203.0.113.88');
    const openReadStreamSpy = jest.spyOn(LocalStorageProvider.prototype, 'openReadStream');

    // Exhaust the 100 req/min general limit using varying unauthenticated paths under /uploads/* and /api/uploads/*
    for (let i = 0; i < 100; i += 1) {
      const urlPath =
        i % 2 === 0
          ? `/uploads/${testSubdirName}/probe-${i}.png`
          : `/api/uploads/${testSubdirName}/probe-${i}.png`;
      const res = await GET(
        new NextRequest(`http://localhost:3000${urlPath}`, {
          headers: clientHeaders,
        }),
        { params: Promise.resolve({ path: [testSubdirName, `probe-${i}.png`] }) }
      );
      expect(res.status).toBe(401);
    }

    mockGetAppConfig.mockClear();
    mockFindManyContentNode.mockClear();
    mockFindManyMedia.mockClear();
    openReadStreamSpy.mockClear();

    // 101st GET request returns HTTP 429 with BASE_SECURITY_HEADERS and Cache-Control: private, no-store
    const throttledGetRes = await GET(
      new NextRequest(`http://localhost:3000/uploads/${testSubdirName}/probe-101.png`, {
        headers: clientHeaders,
      }),
      { params: Promise.resolve({ path: [testSubdirName, 'probe-101.png'] }) }
    );
    expect(throttledGetRes.status).toBe(429);
    expect(throttledGetRes.headers.get('Cache-Control')).toBe('private, no-store');
    expect(throttledGetRes.headers.get('Vary')).toBe('Cookie');
    expect(throttledGetRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(throttledGetRes.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
    expect(throttledGetRes.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');

    // 102nd HEAD request returns HTTP 429 with null body and BASE_SECURITY_HEADERS
    const throttledHeadRes = await HEAD(
      new NextRequest(`http://localhost:3000/api/uploads/${testSubdirName}/probe-102.png`, {
        method: 'HEAD',
        headers: clientHeaders,
      }),
      { params: Promise.resolve({ path: [testSubdirName, 'probe-102.png'] }) }
    );
    expect(throttledHeadRes.status).toBe(429);
    expect(throttledHeadRes.body ?? null).toBeNull();
    expect((await throttledHeadRes.arrayBuffer()).byteLength).toBe(0);
    expect(throttledHeadRes.headers.get('Cache-Control')).toBe('private, no-store');
    expect(throttledHeadRes.headers.get('Vary')).toBe('Cookie');
    expect(throttledHeadRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(throttledHeadRes.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
    expect(throttledHeadRes.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');

    // Zero downstream work executed on throttled requests
    expect(mockGetAppConfig).not.toHaveBeenCalled();
    expect(mockFindManyContentNode).not.toHaveBeenCalled();
    expect(mockFindManyMedia).not.toHaveBeenCalled();
    expect(openReadStreamSpy).not.toHaveBeenCalled();

    openReadStreamSpy.mockRestore();
  });

  it('returns null body on HEAD requests across 200, 304, 400, 401, and 404 responses', async () => {
    const payload = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const photoName = createTestPhotoFile('head-statuses.jpg', payload);
    const photoUrl = `/uploads/photos/${photoName}`;

    mockFindManyContentNode.mockResolvedValue([
      { data: { url: photoUrl, status: 'APPROVED', isVisible: true } },
    ]);

    // 200 HEAD
    const head200 = await HEAD(
      new NextRequest(`http://localhost:3000${photoUrl}`, {
        method: 'HEAD',
        headers: { cookie: guestCookieHeader },
      }),
      { params: Promise.resolve({ path: ['photos', photoName] }) }
    );
    expect(head200.status).toBe(200);
    expect(head200.body ?? null).toBeNull();
    expect((await head200.arrayBuffer()).byteLength).toBe(0);
    const etag = head200.headers.get('ETag')!;
    expect(etag).toBeTruthy();

    // 304 HEAD
    const head304 = await HEAD(
      new NextRequest(`http://localhost:3000${photoUrl}`, {
        method: 'HEAD',
        headers: { cookie: guestCookieHeader, 'if-none-match': etag },
      }),
      { params: Promise.resolve({ path: ['photos', photoName] }) }
    );
    expect(head304.status).toBe(304);
    expect(head304.body ?? null).toBeNull();
    expect((await head304.arrayBuffer()).byteLength).toBe(0);

    // 400 HEAD (traversal)
    const head400 = await HEAD(
      new NextRequest('http://localhost:3000/uploads/..%2fpackage.json', {
        method: 'HEAD',
        headers: { cookie: adminCookieHeader },
      }),
      { params: Promise.resolve({ path: ['..', 'package.json'] }) }
    );
    expect(head400.status).toBe(400);
    expect(head400.body ?? null).toBeNull();
    expect((await head400.arrayBuffer()).byteLength).toBe(0);

    // 401 HEAD (unauthenticated)
    const head401 = await HEAD(
      new NextRequest(`http://localhost:3000${photoUrl}`, { method: 'HEAD' }),
      { params: Promise.resolve({ path: ['photos', photoName] }) }
    );
    expect(head401.status).toBe(401);
    expect(head401.body ?? null).toBeNull();
    expect((await head401.arrayBuffer()).byteLength).toBe(0);

    // 404 HEAD (missing file)
    const head404 = await HEAD(
      new NextRequest(`http://localhost:3000/uploads/${testSubdirName}/missing.jpg`, {
        method: 'HEAD',
        headers: { cookie: adminCookieHeader },
      }),
      { params: Promise.resolve({ path: [testSubdirName, 'missing.jpg'] }) }
    );
    expect(head404.status).toBe(404);
    expect(head404.body ?? null).toBeNull();
    expect((await head404.arrayBuffer()).byteLength).toBe(0);
  });
});
