/** @jest-environment node */

import { NextRequest } from 'next/server';
import { GET as getSettings, PUT as putSettings, POST as postSettings } from '@/app/api/admin/settings/route';
import { GET as getVersions } from '@/app/api/admin/versions/route';
import { POST as restoreVersion } from '@/app/api/admin/versions/[id]/restore/route';
import { GET as exportMaintenance } from '@/app/api/admin/maintenance/export/route';
import { POST as importMaintenance } from '@/app/api/admin/maintenance/import/route';
import { GET as getFeatures, PUT as putFeatures } from '@/app/api/admin/features/route';
import { POST as postTestConnection } from '@/app/api/admin/broadcast/test-connection/route';
import { POST as postBroadcastPreview } from '@/app/api/admin/broadcast/preview/route';
import { POST as postBroadcastTestSend } from '@/app/api/admin/broadcast/test-send/route';
import { POST as postBroadcastSend } from '@/app/api/admin/broadcast/send/route';
import { POST as postBroadcastRetry } from '@/app/api/admin/broadcast/retry/route';
import {
  ADMIN_COOKIE,
  getVerifiedAdminSession,
  signAdminToken,
} from '@/core/auth/auth.server';
import { clearAppConfigCache } from '@/lib/appConfigCache';
import { prisma } from '@/lib/prisma';
import { contentRepository } from '@/features/content';
import { BroadcastService, MultiChannelMessagingProvider } from '@/features/broadcast';
import { resetRateLimitsForTesting } from '@/utils/rateLimit';

jest.mock('next/headers', () => ({
  cookies: jest.fn(async () => ({ get: () => undefined, getAll: () => [] })),
  headers: jest.fn(() => {
    throw new Error('headers() called outside request scope');
  }),
}));

jest.mock('next/cache', () => ({
  revalidatePath: jest.fn(),
}));

jest.mock('@/lib/geocoding', () => ({
  geocodeBestMatch: jest.fn().mockResolvedValue(null),
}));

jest.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: jest.fn(),
    appConfig: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      upsert: jest.fn(),
    },
    snapshotVersion: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      deleteMany: jest.fn(),
    },
    contentNode: { findMany: jest.fn().mockResolvedValue([]) },
    media: { findMany: jest.fn().mockResolvedValue([]) },
    seatingTable: { findMany: jest.fn().mockResolvedValue([]) },
    invitationCode: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(1),
    },
    householdMember: { findMany: jest.fn().mockResolvedValue([]) },
    weddingPartyMember: { findMany: jest.fn().mockResolvedValue([]) },
    attraction: { findMany: jest.fn().mockResolvedValue([]) },
    registryItem: { findMany: jest.fn().mockResolvedValue([]) },
    externalRegistry: { findMany: jest.fn().mockResolvedValue([]) },
    contributor: { findMany: jest.fn().mockResolvedValue([]) },
    subEvent: { findMany: jest.fn().mockResolvedValue([]) },
    subEventAccess: { findMany: jest.fn().mockResolvedValue([]) },
    subEventRsvp: { findMany: jest.fn().mockResolvedValue([]) },
    subEventMemberRsvp: { findMany: jest.fn().mockResolvedValue([]) },
    broadcastMessage: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    broadcastRecipient: {
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
    },
  },
}));

const BASE_CONFIG = {
  partner1Name: 'Global1',
  partner2Name: 'Global2',
  brideName: 'Global1',
  groomName: 'Global2',
  weddingDate: new Date('2027-06-20T16:00:00.000Z'),
  baseUrl: 'https://wedding.example',
  venueName: 'Grand Hall',
  venueAddress: '1 Main St',
  venueCity: 'Austin',
  venueState: 'TX',
  venueZip: '78701',
  latitude: 30.2672,
  longitude: -97.7431,
  storyText: 'Global story',
  venueDescription: 'Venue desc',
  travelAdvice: 'Travel',
  heroTitle: 'Global Hero',
  heroSubtitle: 'Global Subtitle',
  seoTitle: 'Global SEO',
  seoDescription: 'Global SEO Desc',
  contactEmail: 'global@wedding.example',
  photoAlbumUrl: '',
  autoApproveGuestPhotos: false,
  guestPhotoQrTokenVersion: 1,
  faviconUrl: '/assets/favicon.png',
  ogImageUrl: '/api/og',
  seoKeywords: '',
  colorPrimary: '#B91C1C',
  colorSecondary: '#B45309',
  themePreset: 'classic',
  themeTokens: {},
  timezone: 'America/Chicago',
  showCountdown: true,
  showAddToCalendar: true,
  setupCompleted: true,
  emailProvider: 'smtp',
  smtpHost: 'smtp.global.example',
  smtpPort: 587,
  smtpUser: 'global-user',
  smtpPass: 'global-secret-pass',
  smtpFrom: 'global@wedding.example',
  smtpSecure: false,
  resendApiKey: '',
  resendFrom: '',
  sendgridApiKey: '',
  sendgridFrom: '',
  smsProvider: 'none',
  twilioAccountSid: '',
  twilioAuthToken: '',
  twilioFromNumber: '',
  features: [{ id: 'global-f1', type: 'story', title: 'Global Story', visible: true }],
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

const GLOBAL_CONFIG = {
  ...BASE_CONFIG,
  id: 'global',
  subdomain: null,
};

const ALICE_CONFIG = {
  ...BASE_CONFIG,
  id: 'site-alice',
  subdomain: 'alice',
  partner1Name: 'Alice',
  partner2Name: 'Alex',
  brideName: 'Alice',
  groomName: 'Alex',
  baseUrl: 'https://alice.wedding.example',
  contactEmail: 'alice@wedding.example',
  smtpHost: 'smtp.alice.example',
  smtpUser: 'alice-user',
  smtpPass: 'alice-secret-pass',
  smtpFrom: 'alice@wedding.example',
  features: [{ id: 'alice-f1', type: 'story', title: 'Alice Story', visible: true }],
};

const BOB_CONFIG = {
  ...BASE_CONFIG,
  id: 'site-bob',
  subdomain: 'bob',
  partner1Name: 'Bob',
  partner2Name: 'Blair',
  brideName: 'Bob',
  groomName: 'Blair',
  baseUrl: 'https://bob.wedding.example',
  contactEmail: 'bob@wedding.example',
  smtpHost: 'smtp.bob.example',
  smtpUser: 'bob-user',
  smtpPass: 'bob-secret-pass',
  smtpFrom: 'bob@wedding.example',
  features: [{ id: 'bob-f1', type: 'story', title: 'Bob Story', visible: true }],
};

const VALID_SETTINGS_UPDATE = {
  partner1Name: 'Alice Updated',
  partner2Name: 'Alex Updated',
  brideName: 'Alice Updated',
  groomName: 'Alex Updated',
  weddingDate: '2027-06-20T16:00:00.000Z',
  baseUrl: 'https://alice.wedding.example',
  venueName: 'Garden Hall',
  venueAddress: '100 Main St',
  venueCity: 'Austin',
  venueState: 'TX',
  venueZip: '78701',
  latitude: 30.2672,
  longitude: -97.7431,
  storyText: 'Alice story',
  venueDescription: 'Venue desc',
  travelAdvice: 'Travel',
  heroTitle: 'Alice Hero',
  heroSubtitle: 'Alice Subtitle',
  seoTitle: 'Alice SEO',
  seoDescription: 'Alice SEO Desc',
  faviconUrl: '/assets/favicon.png',
  ogImageUrl: '/api/og',
  seoKeywords: '',
  colorPrimary: '#B91C1C',
  colorSecondary: '#B45309',
  timezone: 'America/Chicago',
};

describe('Multi-site admin tenant isolation (OWASP A01:2025)', () => {
  const originalEnv = { ...process.env };
  let aliceToken: string;
  let globalToken: string;

  async function makeAdminRequest(
    url: string,
    options: {
      method?: string;
      host: string;
      token: string;
      body?: unknown;
    }
  ): Promise<NextRequest> {
    const method = options.method ?? 'GET';
    const headers: Record<string, string> = {
      host: options.host,
      cookie: `${ADMIN_COOKIE}=${options.token}`,
    };
    if (method !== 'GET' && method !== 'HEAD') {
      headers.origin = `https://${options.host}`;
      headers['sec-fetch-site'] = 'same-origin';
    }
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    return new NextRequest(url, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  }

  beforeEach(async () => {
    jest.clearAllMocks();
    clearAppConfigCache();
    resetRateLimitsForTesting();

    process.env = {
      ...originalEnv,
      ALLOWED_HOSTS: 'localhost,127.0.0.1,wedding.example,*.wedding.example',
      MULTISITE_ENABLED: 'true',
      TRUST_PROXY: 'false',
      ADMIN_PASSWORD:
        'scrypt:8R6mvU36W2Cqp3C8vq+r1g==:XlhFCFplIJUauzo9FzPUPVgA5458RRwbTpQtFCRWjoLN4AI6VCH76jOksMQdQX/5f45ALowp67Xxo58mFrcb3g==',
    };

    aliceToken = await signAdminToken({
      isAdmin: true,
      siteId: 'site-alice',
      subdomain: 'alice',
    });
    globalToken = await signAdminToken({
      isAdmin: true,
      siteId: 'global',
      subdomain: null,
    });

    (prisma.$transaction as jest.Mock).mockImplementation(
      async (callback: (tx: typeof prisma) => Promise<unknown>) => callback(prisma)
    );

    (prisma.appConfig.findUnique as jest.Mock).mockImplementation(
      async ({ where }: { where: { id?: string; subdomain?: string } }) => {
        if (where.id === 'site-alice' || where.subdomain === 'alice') return ALICE_CONFIG;
        if (where.id === 'site-bob' || where.subdomain === 'bob') return BOB_CONFIG;
        if (where.id === 'global') return GLOBAL_CONFIG;
        return null;
      }
    );

    (prisma.appConfig.findFirst as jest.Mock).mockImplementation(
      async ({ where }: { where: { id?: string; subdomain?: string } }) => {
        if (where.id === 'site-alice' || where.subdomain === 'alice') return ALICE_CONFIG;
        if (where.id === 'site-bob' || where.subdomain === 'bob') return BOB_CONFIG;
        if (where.id === 'global') return GLOBAL_CONFIG;
        return null;
      }
    );

    (prisma.appConfig.findMany as jest.Mock).mockResolvedValue([
      GLOBAL_CONFIG,
      ALICE_CONFIG,
      BOB_CONFIG,
    ]);

    (prisma.appConfig.update as jest.Mock).mockImplementation(
      async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const base =
          where.id === 'site-alice'
            ? ALICE_CONFIG
            : where.id === 'site-bob'
              ? BOB_CONFIG
              : GLOBAL_CONFIG;
        return { ...base, ...data, id: where.id };
      }
    );

    (prisma.appConfig.create as jest.Mock).mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        ...BASE_CONFIG,
        ...data,
      })
    );

    (prisma.appConfig.upsert as jest.Mock).mockResolvedValue(ALICE_CONFIG);
    (prisma.snapshotVersion.create as jest.Mock).mockResolvedValue({ id: 'snap-created' });
    (prisma.snapshotVersion.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.snapshotVersion.count as jest.Mock).mockResolvedValue(0);
  });

  afterAll(() => {
    process.env = originalEnv;
    clearAppConfigCache();
  });

  describe('getVerifiedAdminSession', () => {
    it('returns verified tenant session for alice admin on alice.wedding.example', async () => {
      const req = await makeAdminRequest('https://alice.wedding.example/api/admin/settings', {
        host: 'alice.wedding.example',
        token: aliceToken,
      });

      const session = await getVerifiedAdminSession(req);
      expect(session).toEqual({
        siteId: 'site-alice',
        subdomain: 'alice',
        isGlobalAdmin: false,
      });
    });

    it('returns verified global session for apex admin on wedding.example', async () => {
      const req = await makeAdminRequest('https://wedding.example/api/admin/settings', {
        host: 'wedding.example',
        token: globalToken,
      });

      const session = await getVerifiedAdminSession(req);
      expect(session).toEqual({
        siteId: 'global',
        subdomain: null,
        isGlobalAdmin: true,
      });
    });

    it('rejects alice cookie replayed against bob.wedding.example', async () => {
      const req = await makeAdminRequest('https://bob.wedding.example/api/admin/settings', {
        host: 'bob.wedding.example',
        token: aliceToken,
      });

      expect(await getVerifiedAdminSession(req)).toBeNull();
    });

    it('preserves global single-site session when MULTISITE_ENABLED=false', async () => {
      process.env.MULTISITE_ENABLED = 'false';
      const req = await makeAdminRequest('https://alice.wedding.example/api/admin/settings', {
        host: 'alice.wedding.example',
        token: aliceToken,
      });

      expect(await getVerifiedAdminSession(req)).toEqual({
        siteId: 'global',
        subdomain: null,
        isGlobalAdmin: true,
      });
    });
  });

  describe('/api/admin/settings', () => {
    it('scopes GET ?list=true to caller profile for tenant admin and returns all profiles for global admin', async () => {
      const tenantReq = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/settings?list=true',
        { host: 'alice.wedding.example', token: aliceToken }
      );
      const tenantRes = await getSettings(tenantReq);
      expect(tenantRes.status).toBe(200);
      const tenantBody = await tenantRes.json();
      expect(tenantBody.data).toHaveLength(1);
      expect(tenantBody.data[0].id).toBe('site-alice');
      expect(prisma.appConfig.findMany).not.toHaveBeenCalled();

      const globalReq = await makeAdminRequest(
        'https://wedding.example/api/admin/settings?list=true',
        { host: 'wedding.example', token: globalToken }
      );
      const globalRes = await getSettings(globalReq);
      expect(globalRes.status).toBe(200);
      const globalBody = await globalRes.json();
      expect(globalBody.data).toHaveLength(3);
    });

    it('returns 403 when tenant admin queries another id or subdomain via GET', async () => {
      for (const query of ['?id=global', '?id=site-bob', '?subdomain=bob']) {
        const req = await makeAdminRequest(
          `https://alice.wedding.example/api/admin/settings${query}`,
          { host: 'alice.wedding.example', token: aliceToken }
        );
        const res = await getSettings(req);
        expect(res.status).toBe(403);
      }
    });

    it('returns 403 when tenant admin attempts PUT against another tenant or changes subdomain', async () => {
      const crossTenantReq = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/settings?id=site-bob',
        {
          method: 'PUT',
          host: 'alice.wedding.example',
          token: aliceToken,
          body: VALID_SETTINGS_UPDATE,
        }
      );
      expect((await putSettings(crossTenantReq)).status).toBe(403);
      expect(prisma.appConfig.update).not.toHaveBeenCalled();

      const changeSubdomainReq = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/settings?id=site-alice',
        {
          method: 'PUT',
          host: 'alice.wedding.example',
          token: aliceToken,
          body: { ...VALID_SETTINGS_UPDATE, subdomain: 'bob' },
        }
      );
      expect((await putSettings(changeSubdomainReq)).status).toBe(403);
      expect(prisma.appConfig.update).not.toHaveBeenCalled();
    });

    it('updates caller siteId and preserves subdomain when tenant admin omits id and subdomain in PUT', async () => {
      const req = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/settings',
        {
          method: 'PUT',
          host: 'alice.wedding.example',
          token: aliceToken,
          body: VALID_SETTINGS_UPDATE,
        }
      );
      const res = await putSettings(req);
      expect(res.status).toBe(200);
      expect(prisma.appConfig.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'site-alice' },
          data: expect.objectContaining({ subdomain: 'alice' }),
        })
      );
    });

    it('returns 403 for tenant admin POST and allows global admin POST to create profiles', async () => {
      const tenantPost = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/settings',
        {
          method: 'POST',
          host: 'alice.wedding.example',
          token: aliceToken,
          body: { ...VALID_SETTINGS_UPDATE, id: 'site-charlie', subdomain: 'charlie' },
        }
      );
      expect((await postSettings(tenantPost)).status).toBe(403);
      expect(prisma.appConfig.create).not.toHaveBeenCalled();

      const globalPost = await makeAdminRequest(
        'https://wedding.example/api/admin/settings',
        {
          method: 'POST',
          host: 'wedding.example',
          token: globalToken,
          body: { ...VALID_SETTINGS_UPDATE, id: 'site-charlie', subdomain: 'charlie' },
        }
      );
      expect((await postSettings(globalPost)).status).toBe(200);
      expect(prisma.appConfig.create).toHaveBeenCalledTimes(1);
    });
  });

  describe('/api/admin/versions and /api/admin/versions/[id]/restore', () => {
    it('rejects cross-tenant AppConfig version queries with 403 and scopes own queries to caller siteId', async () => {
      const crossReq = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/versions?entityType=AppConfig&entityId=global',
        { host: 'alice.wedding.example', token: aliceToken }
      );
      expect((await getVersions(crossReq)).status).toBe(403);

      const ownReq = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/versions?entityType=AppConfig',
        { host: 'alice.wedding.example', token: aliceToken }
      );
      expect((await getVersions(ownReq)).status).toBe(200);
      expect(prisma.snapshotVersion.count).toHaveBeenCalledWith({
        where: { entityType: 'AppConfig', entityId: 'site-alice' },
      });

      const unfilteredReq = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/versions',
        { host: 'alice.wedding.example', token: aliceToken }
      );
      expect((await getVersions(unfilteredReq)).status).toBe(200);
      expect(prisma.snapshotVersion.count).toHaveBeenCalledWith({
        where: {
          OR: [
            { entityType: { not: 'AppConfig' } },
            { entityType: 'AppConfig', entityId: 'site-alice' },
          ],
        },
      });
    });

    it('returns 403 when tenant admin attempts to restore another tenant AppConfig snapshot', async () => {
      (prisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'snap-bob',
        entityType: 'AppConfig',
        entityId: 'site-bob',
        author: 'Admin',
        data: { previous: [], current: [{ id: 'f1', type: 'story', title: 'S', visible: true }] },
        createdAt: new Date(),
      });

      const req = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/versions/snap-bob/restore',
        { method: 'POST', host: 'alice.wedding.example', token: aliceToken }
      );
      const res = await restoreVersion(req, { params: Promise.resolve({ id: 'snap-bob' }) });
      expect(res.status).toBe(403);
      expect(prisma.appConfig.upsert).not.toHaveBeenCalled();
    });

    it('allows tenant admin to restore their own AppConfig snapshot and global admin to restore any', async () => {
      (prisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'snap-alice',
        entityType: 'AppConfig',
        entityId: 'site-alice',
        author: 'Admin',
        data: { previous: [], current: [{ id: 'f1', type: 'story', title: 'Alice', visible: true }] },
        createdAt: new Date(),
      });

      const tenantReq = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/versions/snap-alice/restore',
        { method: 'POST', host: 'alice.wedding.example', token: aliceToken }
      );
      const tenantRes = await restoreVersion(tenantReq, {
        params: Promise.resolve({ id: 'snap-alice' }),
      });
      expect(tenantRes.status).toBe(200);
      expect(prisma.appConfig.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'site-alice' } })
      );

      (prisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'snap-bob',
        entityType: 'AppConfig',
        entityId: 'site-bob',
        author: 'Admin',
        data: { previous: [], current: [{ id: 'f1', type: 'story', title: 'Bob', visible: true }] },
        createdAt: new Date(),
      });
      const globalReq = await makeAdminRequest(
        'https://wedding.example/api/admin/versions/snap-bob/restore',
        { method: 'POST', host: 'wedding.example', token: globalToken }
      );
      const globalRes = await restoreVersion(globalReq, {
        params: Promise.resolve({ id: 'snap-bob' }),
      });
      expect(globalRes.status).toBe(200);
      expect(prisma.appConfig.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'site-bob' } })
      );
    });
  });

  describe('/api/admin/maintenance/export and /api/admin/maintenance/import', () => {
    it('returns 403 for tenant admin when MULTISITE_ENABLED=true', async () => {
      const exportReq = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/maintenance/export',
        { host: 'alice.wedding.example', token: aliceToken }
      );
      expect((await exportMaintenance(exportReq)).status).toBe(403);

      const importReq = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/maintenance/import',
        {
          method: 'POST',
          host: 'alice.wedding.example',
          token: aliceToken,
          body: { version: '2.0', appConfig: [], registryItem: [] },
        }
      );
      expect((await importMaintenance(importReq)).status).toBe(403);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('allows global admin export under MULTISITE_ENABLED=true and single-site export under MULTISITE_ENABLED=false', async () => {
      const globalExportReq = await makeAdminRequest(
        'https://wedding.example/api/admin/maintenance/export',
        { host: 'wedding.example', token: globalToken }
      );
      expect((await exportMaintenance(globalExportReq)).status).toBe(200);

      process.env.MULTISITE_ENABLED = 'false';
      const singleSiteExportReq = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/maintenance/export',
        { host: 'alice.wedding.example', token: aliceToken }
      );
      expect((await exportMaintenance(singleSiteExportReq)).status).toBe(200);
    });
  });

  describe('/api/admin/features and ContentRepository', () => {
    it('reads and updates only the tenant AppConfig.features row and never mutates global', async () => {
      const getReq = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/features',
        { host: 'alice.wedding.example', token: aliceToken }
      );
      const getRes = await getFeatures(getReq);
      expect(getRes.status).toBe(200);
      const getBody = await getRes.json();
      expect(getBody.data).toEqual(ALICE_CONFIG.features);

      const updatedFeatures = [{ id: 'alice-f2', type: 'rsvp', title: 'RSVP', visible: true }];
      const putReq = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/features',
        {
          method: 'PUT',
          host: 'alice.wedding.example',
          token: aliceToken,
          body: { features: updatedFeatures },
        }
      );
      const putRes = await putFeatures(putReq);
      expect(putRes.status).toBe(200);
      expect(prisma.appConfig.update).toHaveBeenCalledWith({
        where: { id: 'site-alice' },
        data: { features: updatedFeatures },
      });
      expect(prisma.snapshotVersion.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            entityType: 'AppConfig',
            entityId: 'site-alice',
          }),
        })
      );
    });

    it('rejects missing or unknown siteId in ContentRepository when MULTISITE_ENABLED=true instead of falling back to global', async () => {
      await expect(contentRepository.getFeatures()).rejects.toMatchObject({ statusCode: 403 });
      await expect(contentRepository.updateFeatures([])).rejects.toMatchObject({ statusCode: 403 });
      await expect(
        contentRepository.updateFeatures([], 'Admin', 'site-missing')
      ).rejects.toMatchObject({
        statusCode: 404,
      });
      expect(prisma.appConfig.update).not.toHaveBeenCalled();
    });
  });

  describe('/api/admin/broadcast/* and BroadcastService', () => {
    it('loads caller tenant AppConfig credentials on test-connection, preview, test-send, send, and retry', async () => {
      const testConnSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'testConnection')
        .mockResolvedValue({ success: true });
      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockResolvedValue({ success: true });

      const testConnReq = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/broadcast/test-connection',
        {
          method: 'POST',
          host: 'alice.wedding.example',
          token: aliceToken,
          body: { type: 'email', provider: 'smtp' },
        }
      );
      expect((await postTestConnection(testConnReq)).status).toBe(200);
      expect(testConnSpy).toHaveBeenCalledTimes(1);

      const previewReq = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/broadcast/preview',
        {
          method: 'POST',
          host: 'alice.wedding.example',
          token: aliceToken,
          body: { channel: 'EMAIL', subject: 'Hi', body: 'Visit {{rsvpUrl}}' },
        }
      );
      const previewRes = await postBroadcastPreview(previewReq);
      expect(previewRes.status).toBe(200);
      const previewBody = await previewRes.json();
      expect(previewBody.data.body).toContain('https://alice.wedding.example');

      const testSendReq = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/broadcast/test-send',
        {
          method: 'POST',
          host: 'alice.wedding.example',
          token: aliceToken,
          body: { channel: 'EMAIL', subject: 'Test', body: 'Hello' },
        }
      );
      const testSendRes = await postBroadcastTestSend(testSendReq);
      expect(testSendRes.status).toBe(200);
      const testSendBody = await testSendRes.json();
      expect(testSendBody.destination).toBe('alice@wedding.example');
      expect(sendEmailSpy).toHaveBeenCalledTimes(1);

      const futureDate = new Date(Date.now() + 3600_000).toISOString();
      (prisma.broadcastMessage.create as jest.Mock).mockResolvedValueOnce({
        id: 'b-sched-1',
        status: 'SCHEDULED',
        scheduledFor: new Date(futureDate),
        totalRecipients: 1,
      });
      const sendReq = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/broadcast/send',
        {
          method: 'POST',
          host: 'alice.wedding.example',
          token: aliceToken,
          body: {
            channel: 'EMAIL',
            subject: 'Later',
            body: 'Scheduled hello',
            scheduledFor: futureDate,
          },
        }
      );
      expect((await postBroadcastSend(sendReq)).status).toBe(200);

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'b-retry-1',
        channel: 'EMAIL',
        subject: 'Retry',
        body: 'Retry body',
        status: 'PARTIAL',
        recipients: [],
      });
      const retryReq = await makeAdminRequest(
        'https://alice.wedding.example/api/admin/broadcast/retry',
        {
          method: 'POST',
          host: 'alice.wedding.example',
          token: aliceToken,
          body: { broadcastId: 'b-retry-1' },
        }
      );
      expect((await postBroadcastRetry(retryReq)).status).toBe(200);

      // Verify 'global' AppConfig was NEVER queried for any tenant broadcast request
      const queriedIds = (prisma.appConfig.findUnique as jest.Mock).mock.calls.map(
        (call: Array<{ where?: { id?: string } }>) => call[0]?.where?.id
      );
      expect(queriedIds).not.toContain('global');

      testConnSpy.mockRestore();
      sendEmailSpy.mockRestore();
    });

    it('resolves per-tenant AppConfig in processScheduledBroadcasts without falling back to global in multi-site mode', async () => {
      (prisma.broadcastMessage.findMany as jest.Mock).mockResolvedValueOnce([]);
      await BroadcastService.processScheduledBroadcasts('https://wedding.example');

      expect(prisma.appConfig.findUnique).not.toHaveBeenCalled();

      (prisma.appConfig.findUnique as jest.Mock).mockClear();
      (prisma.broadcastMessage.findMany as jest.Mock).mockResolvedValueOnce([
        {
          id: 'b-sched-alice',
          siteId: 'site-alice',
          channel: 'EMAIL',
          subject: 'Alice Scheduled',
          body: 'Hello Alice guests',
          status: 'SCHEDULED',
          scheduledFor: new Date(Date.now() - 60_000),
          targetFilters: null,
        },
      ]);
      (prisma.broadcastMessage.updateMany as jest.Mock).mockResolvedValueOnce({ count: 1 });
      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValueOnce([]);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValueOnce({
        id: 'b-sched-alice',
        siteId: 'site-alice',
        status: 'SENT',
        sentCount: 0,
        failedCount: 0,
      });

      await BroadcastService.processScheduledBroadcasts('https://alice.wedding.example', {
        siteId: 'site-alice',
      });

      expect(prisma.broadcastMessage.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: 'SCHEDULED',
            siteId: 'site-alice',
          }),
        })
      );
      expect(prisma.appConfig.findUnique).toHaveBeenCalledWith({
        where: { id: 'site-alice' },
      });
      const queriedIds = (prisma.appConfig.findUnique as jest.Mock).mock.calls.map(
        (call: Array<{ where?: { id?: string } }>) => call[0]?.where?.id
      );
      expect(queriedIds).not.toContain('global');
    });
  });
});
