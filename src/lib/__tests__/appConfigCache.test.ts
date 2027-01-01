/** @jest-environment node */

import { NextRequest } from 'next/server';
import { headers } from 'next/headers';
import {
  clearAppConfigCache,
  getAppConfig,
  getAuthoritativeAppConfig,
  getAuthoritativeSessionVersions,
  invalidateAppConfigCache,
  toPublicAppConfig,
  toUnauthenticatedAppConfig,
} from '@/lib/config';
import { prisma } from '@/lib/prisma';
import { AppConfigSchema, PublicAppConfigSchema, contentRepository, contentService } from '@/features/content';
import { getActivePhotoUploadSession } from '@/core/auth/guestInviteSession';
import { resolveActiveTenantSessionVersion } from '@/core/auth/sessionVersion.node';
import { runWithRequestContext } from '@/lib/requestContext';
import {
  GUEST_PHOTO_COOKIE,
  signPhotoUploadSessionToken,
} from '@/core/auth/photoUploadToken';
import { GET as getPhotos } from '@/app/api/photos/route';
import { PUT as putAdminSettings, POST as postAdminSettings } from '@/app/api/admin/settings/route';
import { POST as postAdminSetup } from '@/app/api/admin/setup/route';
import { POST as postAdminPhotoQr } from '@/app/api/admin/photos/qr/route';
import { POST as postRestoreVersion } from '@/app/api/admin/versions/[id]/restore/route';
import { POST as postMaintenanceImport } from '@/app/api/admin/maintenance/import/route';
import { getVerifiedAdminSession, isAdminRequest } from '@/core/auth/auth.server';

jest.mock('next/headers', () => ({
  headers: jest.fn(),
  cookies: jest.fn(async () => ({ get: () => undefined, getAll: () => [] })),
}));

jest.mock('next/cache', () => ({
  revalidatePath: jest.fn(),
}));

jest.mock('@/lib/geocoding', () => ({
  geocodeBestMatch: jest.fn().mockResolvedValue(null),
}));

jest.mock('@/core/auth/auth.server', () => {
  const actual = jest.requireActual('@/core/auth/auth.server');
  return {
    ...actual,
    isAdminRequest: jest.fn().mockResolvedValue(true),
    getVerifiedAdminSession: jest.fn().mockResolvedValue({
      siteId: 'global',
      subdomain: null,
      isGlobalAdmin: true,
    }),
    signAdminToken: jest.fn().mockResolvedValue('mock-admin-token'),
  };
});

jest.mock('@/lib/prisma', () => ({
  prisma: {
    appConfig: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      update: jest.fn(),
      upsert: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    snapshotVersion: {
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({ id: 'snap-1' }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    contentNode: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    media: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    weddingPartyMember: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    attraction: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    registryItem: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    contributor: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(prisma)),
    $executeRaw: jest.fn().mockResolvedValue(0),
  },
  withPostgresQueryTimeout: jest.fn(async (_timeoutMs: number, fn: () => Promise<unknown>) => fn()),
}));

function makeDbConfig(overrides: Record<string, unknown> = {}) {
  return {
    id: 'global',
    subdomain: null,
    partner1Name: 'Clara',
    partner2Name: 'Julian',
    brideName: 'Clara',
    groomName: 'Julian',
    weddingDate: new Date('2026-08-22T17:00:00.000Z'),
    baseUrl: 'https://clara-and-julian.example.com',
    venueName: 'Botanical Conservatory',
    venueAddress: '100 Conservatory Way',
    venueCity: 'Chicago',
    venueState: 'IL',
    venueZip: '60614',
    latitude: 41.922,
    longitude: -87.635,
    storyText: 'Our story text',
    venueDescription: 'Glass conservatory',
    travelAdvice: 'Fly into ORD',
    heroTitle: 'Clara & Julian',
    heroSubtitle: 'Celebrate with us',
    seoTitle: 'Clara & Julian Wedding',
    seoDescription: 'Join us in Chicago',
    contactEmail: 'hosts@example.com',
    photoAlbumUrl: 'https://photos.example.com/album',
    autoApproveGuestPhotos: false,
    guestPhotoQrTokenVersion: 1,
    faviconUrl: '/assets/favicon.png',
    ogImageUrl: '/images/placeholder.png',
    seoKeywords: 'wedding, chicago',
    colorPrimary: '#B91C1C',
    colorSecondary: '#B45309',
    themePreset: 'classic',
    themeTokens: {},
    timezone: 'UTC',
    showCountdown: true,
    showAddToCalendar: true,
    rsvpOpen: true,
    rsvpDeadlineDate: '',
    rsvpGracePeriodHours: 0,
    rsvpClosedMessage: '',
    rsvpAccessMode: 'PASSCODE_AND_NAME',
    emailProvider: 'smtp',
    smtpHost: 'smtp.example.com',
    smtpPort: 587,
    smtpUser: 'mailer@example.com',
    smtpPass: 'super-secret-smtp-pass',
    smtpFrom: 'noreply@example.com',
    smtpSecure: true,
    resendApiKey: 're_secret_key_123',
    resendFrom: '',
    sendgridApiKey: 'SG.secret_key_456',
    sendgridFrom: '',
    smsProvider: 'twilio',
    twilioAccountSid: `AC${'0123456789abcdef'.repeat(2)}`,
    twilioAuthToken: 'twilio-secret-auth-token',
    twilioFromNumber: '+15550101234',
    broadcastBatchSize: 50,
    broadcastBatchDelayMs: 500,
    setupCompleted: true,
    modules: { gallery: true, countdown: true, addToCalendar: true },
    features: [
      { id: 'story', type: 'story', title: 'Our Story', content: 'Visible', visible: true },
      { id: 'secret', type: 'custom', title: 'Hidden Title', content: 'Hidden Copy', visible: false },
    ],
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

describe('AppConfig bounded in-process LRU TTL cache', () => {
  const originalEnv = process.env;
  const mockFindUnique = prisma.appConfig.findUnique as jest.Mock;
  const mockFindFirst = prisma.appConfig.findFirst as jest.Mock;
  const mockCreate = prisma.appConfig.create as jest.Mock;
  const mockUpdate = prisma.appConfig.update as jest.Mock;
  const mockUpsert = prisma.appConfig.upsert as jest.Mock;
  const mockHeaders = headers as jest.Mock;
  const mockIsAdminRequest = isAdminRequest as jest.Mock;
  const mockGetVerifiedAdminSession = getVerifiedAdminSession as jest.Mock;

  function enableProductionCacheMode() {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    delete process.env.JEST_WORKER_ID;
    delete process.env.STATIC_EXPORT;
    delete process.env.npm_lifecycle_event;
    delete process.env.E2E_TEST;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockFindUnique.mockReset();
    mockFindFirst.mockReset();
    mockCreate.mockReset();
    mockUpdate.mockReset();
    mockUpsert.mockReset();
    jest.useRealTimers();
    process.env = {
      ...originalEnv,
      GUEST_SESSION_SECRET: 'app-config-cache-test-secret-at-least-32-chars',
      ADMIN_SESSION_SECRET: 'app-config-cache-admin-secret-at-least-32-chars',
      GUEST_PASSCODE: 'distinct-cache-test-passcode',
      ADMIN_PASSWORD: 'test-admin-password',
      ALLOWED_HOSTS: 'localhost,127.0.0.1,*.example.com',
    };
    mockIsAdminRequest.mockResolvedValue(true);
    mockGetVerifiedAdminSession.mockResolvedValue({
      siteId: 'global',
      subdomain: null,
      isGlobalAdmin: true,
    });
    mockHeaders.mockImplementation(() => {
      throw new Error('headers() called outside request scope');
    });
    clearAppConfigCache();
  });

  afterEach(() => {
    jest.useRealTimers();
    clearAppConfigCache();
    process.env = originalEnv;
  });

  it('executes 1 DB query, 1 AppConfigSchema.parse, and 1 PublicAppConfigSchema.safeParse across 200 sequential getAppConfig + toPublicAppConfig calls in a non-test environment', async () => {
    enableProductionCacheMode();
    mockFindUnique.mockResolvedValue(makeDbConfig());

    const parseSpy = jest.spyOn(AppConfigSchema, 'parse');
    const publicSafeParseSpy = jest.spyOn(PublicAppConfigSchema, 'safeParse');

    try {
      for (let i = 0; i < 200; i += 1) {
        const cfg = await getAppConfig();
        const pub = toPublicAppConfig(cfg);
        expect(pub.partner1Name).toBe('Clara');
        expect((pub as Record<string, unknown>).smtpPass).toBeUndefined();
        expect((pub as Record<string, unknown>).resendApiKey).toBeUndefined();
        expect((pub as Record<string, unknown>).sendgridApiKey).toBeUndefined();
        expect((pub as Record<string, unknown>).twilioAuthToken).toBeUndefined();
      }

      expect(mockFindUnique).toHaveBeenCalledTimes(1);
      expect(parseSpy).toHaveBeenCalledTimes(1);
      expect(publicSafeParseSpy).toHaveBeenCalledTimes(1);
    } finally {
      parseSpy.mockRestore();
      publicSafeParseSpy.mockRestore();
    }
  });

  it('skips PublicAppConfigSchema.safeParse for toUnauthenticatedAppConfig, strips secrets, and recomputes isRsvpOpen on every read', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-06-01T11:59:58.000Z'));
    enableProductionCacheMode();

    mockFindUnique.mockResolvedValue(
      makeDbConfig({
        rsvpOpen: true,
        rsvpDeadlineDate: '2026-06-01',
        rsvpGracePeriodHours: 0,
        timezone: 'UTC',
      }),
    );

    const publicSafeParseSpy = jest.spyOn(PublicAppConfigSchema, 'safeParse');

    try {
      const cfg = await getAppConfig();
      expect(publicSafeParseSpy).toHaveBeenCalledTimes(1);

      const pubBefore = toPublicAppConfig(cfg);
      const unauthBefore = toUnauthenticatedAppConfig(cfg);
      expect(pubBefore.isRsvpOpen).toBe(true);
      expect(unauthBefore.isRsvpOpen).toBe(true);
      expect(unauthBefore.partner1Name).toBe('');
      expect(unauthBefore.venueName).toBe('');
      expect(unauthBefore.features).toEqual([]);
      expect((unauthBefore as Record<string, unknown>).smtpPass).toBeUndefined();
      expect((unauthBefore as Record<string, unknown>).resendApiKey).toBeUndefined();
      expect((unauthBefore as Record<string, unknown>).sendgridApiKey).toBeUndefined();
      expect((unauthBefore as Record<string, unknown>).twilioAuthToken).toBeUndefined();

      // Advance time past end of 2026-06-01 UTC while cache is still warm? Wait: 12h+ exceeds 15s TTL,
      // so test exact 23:59:59 -> 00:00:01 boundary within the 15-second TTL window.
      clearAppConfigCache();
      jest.setSystemTime(new Date('2026-06-01T23:59:58.000Z'));
      const cfgNearCutoff = await getAppConfig();
      expect(toPublicAppConfig(cfgNearCutoff).isRsvpOpen).toBe(true);
      expect(toUnauthenticatedAppConfig(cfgNearCutoff).isRsvpOpen).toBe(true);

      // Advance 5 seconds (still inside 15s TTL, but now past 2026-06-01T23:59:59.999Z)
      jest.advanceTimersByTime(5_000);
      const cfgStillCached = await getAppConfig();
      expect(cfgStillCached).toBe(cfgNearCutoff);
      expect(toPublicAppConfig(cfgStillCached).isRsvpOpen).toBe(false);
      expect(toUnauthenticatedAppConfig(cfgStillCached).isRsvpOpen).toBe(false);

      // Only 2 total PublicAppConfigSchema.safeParse calls (one per cache fill), zero on reads
      expect(publicSafeParseSpy).toHaveBeenCalledTimes(2);
      expect(mockFindUnique).toHaveBeenCalledTimes(2);
    } finally {
      publicSafeParseSpy.mockRestore();
    }
  });

  it('coalesces concurrent cold misses via in-flight promise deduplication', async () => {
    enableProductionCacheMode();

    let resolveDb!: (value: unknown) => void;
    mockFindUnique.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDb = resolve;
        }),
    );

    const pendingCalls = Array.from({ length: 15 }, () => getAppConfig());
    await Promise.resolve();
    resolveDb(makeDbConfig({ partner1Name: 'Coalesced' }));

    const results = await Promise.all(pendingCalls);
    expect(mockFindUnique).toHaveBeenCalledTimes(1);
    for (const result of results) {
      expect(result.partner1Name).toBe('Coalesced');
    }
  });

  it('never caches fallback error states or rejected promises across requests', async () => {
    enableProductionCacheMode();
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      mockFindUnique.mockRejectedValueOnce(new Error('ECONNREFUSED'));
      const fallback = await getAppConfig();
      expect(fallback.partner1Name).toBe('');

      mockFindUnique.mockResolvedValueOnce(makeDbConfig({ partner1Name: 'Recovered' }));
      const recovered = await getAppConfig();
      expect(recovered.partner1Name).toBe('Recovered');
      expect(mockFindUnique).toHaveBeenCalledTimes(2);

      // Subsequent call hits the warm cache populated by the recovered load
      const cached = await getAppConfig();
      expect(cached.partner1Name).toBe('Recovered');
      expect(mockFindUnique).toHaveBeenCalledTimes(2);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('expires cached entries after the 15-second default TTL', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-06-10T12:00:00.000Z'));
    enableProductionCacheMode();

    mockFindUnique.mockResolvedValueOnce(makeDbConfig({ partner1Name: 'BeforeTTL' }));
    const first = await getAppConfig();
    expect(first.partner1Name).toBe('BeforeTTL');

    jest.advanceTimersByTime(14_999);
    const stillCached = await getAppConfig();
    expect(stillCached.partner1Name).toBe('BeforeTTL');
    expect(mockFindUnique).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1);
    mockFindUnique.mockResolvedValueOnce(makeDbConfig({ partner1Name: 'AfterTTL' }));
    const refreshed = await getAppConfig();
    expect(refreshed.partner1Name).toBe('AfterTTL');
    expect(mockFindUnique).toHaveBeenCalledTimes(2);
  });

  it('isolates multisite tenants by canonical key, enforces 128-entry LRU cap, and evicts aliased id/subdomain keys', async () => {
    enableProductionCacheMode();
    process.env.MULTISITE_ENABLED = 'true';

    // Subdomain header resolution vs explicit profile ID
    mockHeaders.mockResolvedValue({
      get: (name: string) => (name.toLowerCase() === 'host' ? 'alice.example.com' : null),
    });
    mockFindFirst.mockImplementation(async ({ where }: { where?: { subdomain?: string } }) => {
      if (where?.subdomain === 'alice') {
        return makeDbConfig({ id: 'profile-alice', subdomain: 'alice', partner1Name: 'Alice' });
      }
      if (where?.subdomain === 'bob') {
        return makeDbConfig({ id: 'profile-bob', subdomain: 'bob', partner1Name: 'Bob' });
      }
      return null;
    });

    const aliceFromHeader = await getAppConfig();
    expect(aliceFromHeader.partner1Name).toBe('Alice');
    expect(mockFindFirst).toHaveBeenCalledTimes(1);

    // Explicit subdomain call shares the exact same canonical key ('alice') -> 0 extra DB calls
    const aliceExplicit = await getAppConfig('alice');
    expect(aliceExplicit.partner1Name).toBe('Alice');
    expect(mockFindFirst).toHaveBeenCalledTimes(1);

    // Different subdomain caches independently without leaking Alice's data
    mockHeaders.mockResolvedValue({
      get: (name: string) => (name.toLowerCase() === 'host' ? 'bob.example.com' : null),
    });
    const bobFromHeader = await getAppConfig();
    expect(bobFromHeader.partner1Name).toBe('Bob');
    expect(mockFindFirst).toHaveBeenCalledTimes(2);

    // Invalidating by profile ID evicts the entry cached under subdomain key 'alice' without touching 'bob'
    invalidateAppConfigCache('profile-alice');
    const bobStillCached = await getAppConfig('bob');
    expect(bobStillCached.partner1Name).toBe('Bob');
    expect(mockFindFirst).toHaveBeenCalledTimes(2);

    mockFindFirst.mockResolvedValueOnce(
      makeDbConfig({ id: 'profile-alice', subdomain: 'alice', partner1Name: 'AliceUpdated' }),
    );
    const aliceRefreshed = await getAppConfig('alice');
    expect(aliceRefreshed.partner1Name).toBe('AliceUpdated');
    expect(mockFindFirst).toHaveBeenCalledTimes(3);

    // LRU cap test (128 entries)
    clearAppConfigCache();
    mockFindUnique.mockClear();
    mockFindUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      makeDbConfig({ id: where.id, partner1Name: `Partner-${where.id}` }),
    );

    for (let i = 0; i < 128; i += 1) {
      await getAppConfig(`tenant-${i}`);
    }
    expect(mockFindUnique).toHaveBeenCalledTimes(128);

    // Touch tenant-0 so tenant-1 becomes least recently used
    const touched0 = await getAppConfig('tenant-0');
    expect(touched0.partner1Name).toBe('Partner-tenant-0');
    expect(mockFindUnique).toHaveBeenCalledTimes(128);

    // Insert 129th tenant -> evicts tenant-1, retains tenant-0 and tenant-128
    await getAppConfig('tenant-128');
    expect(mockFindUnique).toHaveBeenCalledTimes(129);

    await getAppConfig('tenant-0');
    expect(mockFindUnique).toHaveBeenCalledTimes(129);

    await getAppConfig('tenant-128');
    expect(mockFindUnique).toHaveBeenCalledTimes(129);

    await getAppConfig('tenant-1');
    expect(mockFindUnique).toHaveBeenCalledTimes(130);
  });

  it('prevents stale in-flight reads from populating the cache when invalidated mid-flight', async () => {
    enableProductionCacheMode();

    let resolveStale!: (value: unknown) => void;
    mockFindUnique.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
    );

    const inflight = getAppConfig();
    await Promise.resolve();

    // Mutation invalidates cache while read is still in flight
    invalidateAppConfigCache('global');

    resolveStale(makeDbConfig({ partner1Name: 'StaleValue' }));
    const staleResult = await inflight;
    expect(staleResult.partner1Name).toBe('StaleValue');

    // Next read must miss the cache and load the updated DB row
    mockFindUnique.mockResolvedValueOnce(makeDbConfig({ partner1Name: 'FreshValue' }));
    const fresh = await getAppConfig();
    expect(fresh.partner1Name).toBe('FreshValue');
    expect(mockFindUnique).toHaveBeenCalledTimes(2);
  });

  it('bypasses cross-request caching during STATIC_EXPORT and Jest tests and preserves Layer 1 SITE_* overrides', async () => {
    // Default Jest environment (NODE_ENV=test / JEST_WORKER_ID set) bypasses cross-request cache
    mockFindUnique.mockResolvedValueOnce(makeDbConfig({ partner1Name: 'FirstDb' }));
    expect((await runWithRequestContext(undefined, () => getAppConfig())).partner1Name).toBe('FirstDb');

    mockFindUnique.mockResolvedValueOnce(makeDbConfig({ partner1Name: 'SecondDb' }));
    expect((await runWithRequestContext(undefined, () => getAppConfig())).partner1Name).toBe('SecondDb');
    expect(mockFindUnique).toHaveBeenCalledTimes(2);

    // Non-test environment with STATIC_EXPORT=true also bypasses cross-request cache
    enableProductionCacheMode();
    process.env.STATIC_EXPORT = 'true';
    process.env.SITE_PARTNER1_NAME = 'StaticEnvOne';
    expect((await runWithRequestContext(undefined, () => getAppConfig())).partner1Name).toBe('StaticEnvOne');

    process.env.SITE_PARTNER1_NAME = 'StaticEnvTwo';
    expect((await runWithRequestContext(undefined, () => getAppConfig())).partner1Name).toBe('StaticEnvTwo');

    // Non-test non-static preserves Layer 1 SITE_* override precedence
    delete process.env.STATIC_EXPORT;
    process.env.SITE_PARTNER1_NAME = 'EnvOverridePartner';
    mockFindUnique.mockResolvedValueOnce(makeDbConfig({ partner1Name: 'DbPartner' }));
    const resolved = await getAppConfig();
    expect(resolved.partner1Name).toBe('EnvOverridePartner');
  });

  it('executes zero extra prisma.appConfig queries on warm cache hits for GET /api/photos, deduplicates projected version reads in getActivePhotoUploadSession per request, and immediately rejects rotated QR tokens', async () => {
    enableProductionCacheMode();
    const getPublicPhotosSpy = jest
      .spyOn(contentService, 'getPublicPhotos')
      .mockResolvedValue([]);

    try {
      mockFindUnique.mockResolvedValue(
        makeDbConfig({ guestPhotoQrTokenVersion: 1, modules: { gallery: true } }),
      );

      // Warm cache via first GET /api/photos
      const photosRes1 = await getPhotos(new NextRequest('http://localhost:3000/api/photos'));
      expect(photosRes1.status).toBe(200);
      expect((await photosRes1.json()).tokenVersion).toBe(1);
      expect(mockFindUnique).toHaveBeenCalledTimes(1);

      // Second GET /api/photos hits warm appConfigCache -> 0 extra DB queries
      const photosRes2 = await getPhotos(new NextRequest('http://localhost:3000/api/photos'));
      expect(photosRes2.status).toBe(200);
      expect((await photosRes2.json()).tokenVersion).toBe(1);
      expect(mockFindUnique).toHaveBeenCalledTimes(1);

      const v1Cookie = await signPhotoUploadSessionToken({ v: 1 });
      const photoReq = new NextRequest('http://localhost:3000/photos', {
        headers: { cookie: `${GUEST_PHOTO_COOKIE}=${v1Cookie}` },
      });

      // Multiple getActivePhotoUploadSession calls in one request share 1 projected DB lookup
      await runWithRequestContext(photoReq, async () => {
        const activeSession1 = await getActivePhotoUploadSession(photoReq);
        const activeSession2 = await getActivePhotoUploadSession(photoReq);
        expect(activeSession1?.v).toBe(1);
        expect(activeSession2?.v).toBe(1);
      });
      expect(mockFindUnique).toHaveBeenCalledTimes(2);
      expect(mockFindUnique).toHaveBeenLastCalledWith({
        where: { id: 'global' },
        select: {
          id: true,
          adminSessionVersion: true,
          guestSessionVersion: true,
          guestPhotoQrTokenVersion: true,
        },
      });
      expect(mockFindFirst).not.toHaveBeenCalled();

      // Rotate QR token via POST /api/admin/photos/qr -> invalidates cache immediately
      mockUpsert.mockResolvedValueOnce({
        id: 'global',
        subdomain: null,
        guestPhotoQrTokenVersion: 2,
        autoApproveGuestPhotos: false,
      });
      const rotateRes = await postAdminPhotoQr(
        new NextRequest('http://localhost:3000/api/admin/photos/qr', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'rotate' }),
        }),
      );
      expect(rotateRes.status).toBe(200);
      expect((await rotateRes.json()).tokenVersion).toBe(2);

      // Next read queries DB directly and immediately rejects the rotated v1 session cookie
      mockFindUnique.mockResolvedValueOnce({
        id: 'global',
        adminSessionVersion: 1,
        guestSessionVersion: 1,
        guestPhotoQrTokenVersion: 2,
      });
      const rejectedSession = await getActivePhotoUploadSession(photoReq);
      expect(rejectedSession).toBeNull();
      expect(mockFindUnique).toHaveBeenCalledTimes(3);
    } finally {
      getPublicPhotosSpy.mockRestore();
    }
  });

  it('invalidates or clears the cache across all six mutation paths and fallback upsert', async () => {
    enableProductionCacheMode();

    // 1. Fallback upsert in config.ts
    mockFindUnique.mockResolvedValueOnce(null);
    mockUpsert.mockResolvedValueOnce(makeDbConfig({ partner1Name: 'UpsertedGlobal' }));
    const upserted = await getAppConfig();
    expect(upserted.partner1Name).toBe('UpsertedGlobal');
    // Fallback upsert invalidated cache, so next call fetches from DB
    mockFindUnique.mockResolvedValueOnce(makeDbConfig({ partner1Name: 'WarmAfterUpsert' }));
    expect((await getAppConfig()).partner1Name).toBe('WarmAfterUpsert');

    // 2. PUT /api/admin/settings
    mockUpdate.mockResolvedValueOnce(makeDbConfig({ partner1Name: 'SettingsUpdated' }));
    mockFindUnique.mockResolvedValueOnce(makeDbConfig({ partner1Name: 'WarmAfterUpsert' }));
    const putRes = await putAdminSettings(
      new NextRequest('http://localhost:3000/api/admin/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          partner1Name: 'SettingsUpdated',
          partner2Name: 'Julian',
          brideName: 'SettingsUpdated',
          groomName: 'Julian',
          weddingDate: '2026-08-22T17:00:00.000Z',
          baseUrl: 'https://clara-and-julian.example.com',
          venueName: 'Botanical Conservatory',
          venueAddress: '100 Conservatory Way',
          venueCity: 'Chicago',
          venueState: 'IL',
          venueZip: '60614',
          latitude: 41.922,
          longitude: -87.635,
          storyText: 'Our story text',
          venueDescription: 'Glass conservatory',
          travelAdvice: 'Fly into ORD',
          heroTitle: 'Clara & Julian',
          heroSubtitle: 'Celebrate with us',
          seoTitle: 'Clara & Julian Wedding',
          seoDescription: 'Join us in Chicago',
          faviconUrl: '/assets/favicon.png',
          ogImageUrl: '/images/placeholder.png',
          seoKeywords: 'wedding, chicago',
          colorPrimary: '#B91C1C',
          colorSecondary: '#B45309',
          timezone: 'UTC',
        }),
      }),
    );
    expect(putRes.status).toBe(200);
    mockFindUnique.mockResolvedValueOnce(makeDbConfig({ partner1Name: 'SettingsUpdated' }));
    expect((await getAppConfig()).partner1Name).toBe('SettingsUpdated');

    // 3. POST /api/admin/settings (multisite profile creation)
    process.env.MULTISITE_ENABLED = 'true';
    mockFindUnique.mockResolvedValueOnce(null); // duplicate subdomain check
    mockCreate.mockResolvedValueOnce(
      makeDbConfig({ id: 'profile-new', subdomain: 'newsite', partner1Name: 'NewProfile' }),
    );
    const postSettingsRes = await postAdminSettings(
      new NextRequest('http://localhost:3000/api/admin/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: 'profile-new',
          subdomain: 'newsite',
          partner1Name: 'NewProfile',
          partner2Name: 'Partner2',
          weddingDate: '2026-08-22T17:00:00.000Z',
          baseUrl: 'https://newsite.example.com',
        }),
      }),
    );
    expect(postSettingsRes.status).toBe(200);
    delete process.env.MULTISITE_ENABLED;

    // 4. POST /api/admin/setup (partial setup upsert)
    mockUpsert.mockResolvedValueOnce(makeDbConfig({ setupCompleted: true }));
    const setupRes = await postAdminSetup(
      new NextRequest('http://localhost:3000/api/admin/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          adminPassword: 'test-admin-password',
          authOnly: true,
          setupCompleted: true,
        }),
      }),
    );
    expect(setupRes.status).toBe(200);
    mockFindUnique.mockResolvedValueOnce(makeDbConfig({ partner1Name: 'AfterSetup' }));
    expect((await getAppConfig()).partner1Name).toBe('AfterSetup');

    // 5. POST /api/admin/versions/[id]/restore (AppConfig feature delta)
    (prisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'snap-appconfig-1',
      entityType: 'AppConfig',
      entityId: 'global',
      data: {
        previous: [],
        current: [{ id: 'faq', type: 'faq', title: 'FAQ', content: 'Updated', visible: true }],
      },
    });
    mockUpsert.mockResolvedValueOnce(makeDbConfig());
    const restoreRes = await postRestoreVersion(
      new NextRequest('http://localhost:3000/api/admin/versions/snap-appconfig-1/restore', {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: 'snap-appconfig-1' }) },
    );
    expect(restoreRes.status).toBe(200);
    mockFindUnique.mockResolvedValueOnce(makeDbConfig({ partner1Name: 'AfterRestore' }));
    expect((await getAppConfig()).partner1Name).toBe('AfterRestore');

    // 6. contentRepository.updateFeatures
    const repoWithClient = contentRepository as unknown as { client: typeof prisma };
    const originalRepoClient = repoWithClient.client;
    repoWithClient.client = prisma;
    try {
      mockFindUnique.mockResolvedValue(makeDbConfig({ partner1Name: 'AfterRestore' }));
      mockUpdate.mockResolvedValueOnce(
        makeDbConfig({
          partner1Name: 'AfterFeatureUpdate',
          features: [{ id: 'story', type: 'story', title: 'Story', content: 'New', visible: true }],
        }),
      );
      await contentRepository.updateFeatures(
        [{ id: 'story', type: 'story', title: 'Story', content: 'New', visible: true }],
        'Admin',
        'global',
      );
    } finally {
      repoWithClient.client = originalRepoClient;
    }
    mockFindUnique.mockResolvedValueOnce(makeDbConfig({ partner1Name: 'AfterFeatureUpdate' }));
    expect((await getAppConfig()).partner1Name).toBe('AfterFeatureUpdate');

    // 7. POST /api/admin/maintenance/import (clears entire cache)
    const importRes = await postMaintenanceImport(
      new NextRequest('http://localhost:3000/api/admin/maintenance/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          schemaVersion: '2.0',
          exportedAt: '2026-01-01T00:00:00.000Z',
          appConfig: [makeDbConfig({ partner1Name: 'ImportedPartner' })],
          contentNode: [],
          media: [],
          weddingPartyMember: [],
          attraction: [],
          registryItem: [],
          contributor: [],
          snapshotVersion: [],
        }),
      }),
    );
    expect(importRes.status).toBe(200);
    mockFindUnique.mockResolvedValueOnce(makeDbConfig({ partner1Name: 'ImportedPartner' }));
    expect((await getAppConfig()).partner1Name).toBe('ImportedPartner');
  });

  it('bypasses the cross-request in-process cache when E2E_TEST=true even in NODE_ENV=production', async () => {
    enableProductionCacheMode();
    process.env.E2E_TEST = 'true';
    mockFindUnique
      .mockResolvedValueOnce(makeDbConfig({ seoTitle: 'Before Direct SQL Update' }))
      .mockResolvedValueOnce(makeDbConfig({ seoTitle: 'After Direct SQL Update' }));

    const first = await runWithRequestContext(
      new NextRequest('http://localhost:3000/guest/login'),
      () => getAppConfig(),
    );
    const second = await runWithRequestContext(
      new NextRequest('http://localhost:3000/guest/login'),
      () => getAppConfig(),
    );

    expect(first.seoTitle).toBe('Before Direct SQL Update');
    expect(second.seoTitle).toBe('After Direct SQL Update');
    expect(mockFindUnique).toHaveBeenCalledTimes(2);
  });

  it('fails closed in getAuthoritativeAppConfig and getActivePhotoUploadSession on DB errors without leaking request-scoped getAppConfig fallbacks, while preserving getAppConfig fallback', async () => {
    const dbError = new Error('Database unreachable');
    mockFindUnique.mockRejectedValue(dbError);

    const v1Cookie = await signPhotoUploadSessionToken({ v: 1 });
    const photoReq = new NextRequest('http://localhost:3000/photos', {
      headers: { cookie: `${GUEST_PHOTO_COOKIE}=${v1Cookie}` },
    });

    await runWithRequestContext(photoReq, async () => {
      // Non-auth getAppConfig preserves graceful APP_DEFAULTS fallback (version 1)
      const fallbackConfig = await getAppConfig();
      expect(fallbackConfig.guestPhotoQrTokenVersion).toBe(1);

      // Authoritative config lookup must NOT reuse the request-scoped fallback
      await expect(getAuthoritativeAppConfig()).resolves.toBeNull();

      // Photo upload session check fails closed with null
      await expect(getActivePhotoUploadSession(photoReq)).resolves.toBeNull();
    });

    // Static export mode also fails closed in getAuthoritativeAppConfig
    process.env.STATIC_EXPORT = 'true';
    await expect(getAuthoritativeAppConfig()).resolves.toBeNull();
  });

  it('reuses warm appConfigCache hits with zero extra prisma.appConfig queries in getAuthoritativeAppConfig while getActivePhotoUploadSession reads projected DB versions directly and fails closed if DB rejects', async () => {
    enableProductionCacheMode();
    mockFindUnique.mockResolvedValueOnce(
      makeDbConfig({ guestPhotoQrTokenVersion: 2, modules: { gallery: true } }),
    );

    // Warm the cross-request cache
    const warmed = await getAppConfig();
    expect(warmed.guestPhotoQrTokenVersion).toBe(2);
    expect(mockFindUnique).toHaveBeenCalledTimes(1);

    // Warm cache hits for getAuthoritativeAppConfig run 0 extra DB queries
    const authoritative = await getAuthoritativeAppConfig();
    expect(authoritative?.guestPhotoQrTokenVersion).toBe(2);
    expect(mockFindUnique).toHaveBeenCalledTimes(1);

    // getActivePhotoUploadSession bypasses appConfigCache and runs a projected query
    mockFindUnique.mockResolvedValueOnce({
      id: 'global',
      adminSessionVersion: 1,
      guestSessionVersion: 1,
      guestPhotoQrTokenVersion: 2,
    });
    const v2Cookie = await signPhotoUploadSessionToken({ v: 2 });
    const v2Req = new NextRequest('http://localhost:3000/photos', {
      headers: { cookie: `${GUEST_PHOTO_COOKIE}=${v2Cookie}` },
    });
    const activeSession = await getActivePhotoUploadSession(v2Req);
    expect(activeSession?.v).toBe(2);
    expect(mockFindUnique).toHaveBeenCalledTimes(2);
    expect(mockFindFirst).not.toHaveBeenCalled();

    // After cache invalidation, DB outage fails closed for both getAuthoritativeAppConfig and v1 cookies
    invalidateAppConfigCache('global');
    mockFindUnique.mockRejectedValue(new Error('PostgreSQL connection lost'));

    await expect(getAuthoritativeAppConfig()).resolves.toBeNull();

    const v1Cookie = await signPhotoUploadSessionToken({ v: 1 });
    const v1Req = new NextRequest('http://localhost:3000/photos', {
      headers: { cookie: `${GUEST_PHOTO_COOKIE}=${v1Cookie}` },
    });
    await expect(getActivePhotoUploadSession(v1Req)).resolves.toBeNull();
  });

  it('bypasses warm appConfigCache so resolveActiveTenantSessionVersion and getActivePhotoUploadSession immediately see DB version 2 without local invalidation or AppConfigSchema.parse', async () => {
    enableProductionCacheMode();

    // Warm appConfigCache with version 1
    mockFindUnique.mockResolvedValueOnce(
      makeDbConfig({
        adminSessionVersion: 1,
        guestSessionVersion: 1,
        guestPhotoQrTokenVersion: 1,
      }),
    );
    const warmed = await getAppConfig();
    expect(warmed.guestPhotoQrTokenVersion).toBe(1);
    expect(mockFindUnique).toHaveBeenCalledTimes(1);

    // Simulate another server instance updating PostgreSQL directly to version 2 (NO local invalidateAppConfigCache)
    mockFindUnique.mockResolvedValue({
      id: 'global',
      adminSessionVersion: 2,
      guestSessionVersion: 2,
      guestPhotoQrTokenVersion: 2,
    });

    const parseSpy = jest.spyOn(AppConfigSchema, 'parse');
    try {
      const v1Cookie = await signPhotoUploadSessionToken({ v: 1 });
      const v2Cookie = await signPhotoUploadSessionToken({ v: 2 });
      const v1Req = new NextRequest('http://localhost:3000/photos', {
        headers: { cookie: `${GUEST_PHOTO_COOKIE}=${v1Cookie}` },
      });
      const v2Req = new NextRequest('http://localhost:3000/photos', {
        headers: { cookie: `${GUEST_PHOTO_COOKIE}=${v2Cookie}` },
      });

      expect(await resolveActiveTenantSessionVersion('admin')).toBe(2);
      expect(await resolveActiveTenantSessionVersion('guest')).toBe(2);
      expect(await getActivePhotoUploadSession(v1Req)).toBeNull();
      expect((await getActivePhotoUploadSession(v2Req))?.v).toBe(2);

      // Narrow 4-column projection only; never parses full AppConfigSchema
      expect(parseSpy).not.toHaveBeenCalled();
      expect(mockFindUnique).toHaveBeenLastCalledWith({
        where: { id: 'global' },
        select: {
          id: true,
          adminSessionVersion: true,
          guestSessionVersion: true,
          guestPhotoQrTokenVersion: true,
        },
      });
    } finally {
      parseSpy.mockRestore();
    }
  });

  it('deduplicates projected version queries across resolveActiveTenantSessionVersion and getActivePhotoUploadSession within one runWithRequestContext and clears on invalidateAppConfigCache', async () => {
    enableProductionCacheMode();

    mockFindUnique.mockResolvedValueOnce({
      id: 'global',
      adminSessionVersion: 3,
      guestSessionVersion: 4,
      guestPhotoQrTokenVersion: 5,
    });

    const v5Cookie = await signPhotoUploadSessionToken({ v: 5 });
    const v6Cookie = await signPhotoUploadSessionToken({ v: 6 });
    const req = new NextRequest('http://localhost:3000/photos', {
      headers: { cookie: `${GUEST_PHOTO_COOKIE}=${v5Cookie}` },
    });

    await runWithRequestContext(req, async () => {
      const [adminV1, guestV1, photo1] = await Promise.all([
        resolveActiveTenantSessionVersion('admin'),
        resolveActiveTenantSessionVersion('guest'),
        getActivePhotoUploadSession(req),
      ]);
      const adminV2 = await resolveActiveTenantSessionVersion('admin', 'global');
      const photo2 = await getActivePhotoUploadSession(req);

      expect(adminV1).toBe(3);
      expect(adminV2).toBe(3);
      expect(guestV1).toBe(4);
      expect(photo1?.v).toBe(5);
      expect(photo2?.v).toBe(5);
      expect(mockFindUnique).toHaveBeenCalledTimes(1);

      // Same-request invalidation clears the per-request version cache entry
      invalidateAppConfigCache('global');
      mockFindUnique.mockResolvedValueOnce({
        id: 'global',
        adminSessionVersion: 6,
        guestSessionVersion: 6,
        guestPhotoQrTokenVersion: 6,
      });

      expect(await resolveActiveTenantSessionVersion('admin')).toBe(6);
      expect(await getActivePhotoUploadSession(req)).toBeNull();
      const v6Req = new NextRequest('http://localhost:3000/photos', {
        headers: { cookie: `${GUEST_PHOTO_COOKIE}=${v6Cookie}` },
      });
      expect((await getActivePhotoUploadSession(v6Req))?.v).toBe(6);
      expect(mockFindUnique).toHaveBeenCalledTimes(2);
    });
  });

  it('fails closed in resolveActiveTenantSessionVersion and getActivePhotoUploadSession on DB errors, invalid persisted versions, or STATIC_EXPORT=true even after getAppConfig fallback in the same request', async () => {
    const v1Cookie = await signPhotoUploadSessionToken({ v: 1 });
    const photoReq = new NextRequest('http://localhost:3000/photos', {
      headers: { cookie: `${GUEST_PHOTO_COOKIE}=${v1Cookie}` },
    });

    // 1. PostgreSQL error after getAppConfig returned APP_DEFAULTS fallback in the same request
    mockFindUnique.mockRejectedValue(new Error('PostgreSQL connection refused'));
    await runWithRequestContext(photoReq, async () => {
      const fallbackConfig = await getAppConfig();
      expect(fallbackConfig.guestPhotoQrTokenVersion).toBe(1);

      await expect(resolveActiveTenantSessionVersion('admin')).resolves.toBeNull();
      await expect(resolveActiveTenantSessionVersion('guest')).resolves.toBeNull();
      await expect(getActivePhotoUploadSession(photoReq)).resolves.toBeNull();
    });

    // 2. Invalid persisted versions fail closed with null
    mockFindUnique.mockReset();
    mockFindUnique.mockResolvedValue({
      id: 'global',
      adminSessionVersion: 0,
      guestSessionVersion: -1,
      guestPhotoQrTokenVersion: 0,
    });
    await expect(resolveActiveTenantSessionVersion('admin')).resolves.toBeNull();
    await expect(resolveActiveTenantSessionVersion('guest')).resolves.toBeNull();
    await expect(getActivePhotoUploadSession(photoReq)).resolves.toBeNull();

    // 3. STATIC_EXPORT=true fails closed even if getAppConfig returned static mock config earlier in the request
    mockFindUnique.mockReset();
    process.env.STATIC_EXPORT = 'true';
    await runWithRequestContext(photoReq, async () => {
      const staticConfig = await getAppConfig();
      expect(staticConfig.guestPhotoQrTokenVersion).toBe(1);

      await expect(resolveActiveTenantSessionVersion('admin')).resolves.toBeNull();
      await expect(resolveActiveTenantSessionVersion('guest')).resolves.toBeNull();
      await expect(getActivePhotoUploadSession(photoReq)).resolves.toBeNull();
    });
    expect(mockFindUnique).not.toHaveBeenCalled();
  });

  it('supports multisite id and subdomain resolution with narrow column projection without reading appConfigCache', async () => {
    enableProductionCacheMode();
    process.env.MULTISITE_ENABLED = 'true';

    const expectedSelect = {
      id: true,
      adminSessionVersion: true,
      guestSessionVersion: true,
      guestPhotoQrTokenVersion: true,
    };

    // 1. Lookup by explicit profile id
    mockFindUnique.mockResolvedValueOnce({
      id: 'site-alpha',
      adminSessionVersion: 4,
      guestSessionVersion: 2,
      guestPhotoQrTokenVersion: 3,
    });
    const byId = await getAuthoritativeSessionVersions('site-alpha');
    expect(byId).toEqual({
      id: 'site-alpha',
      adminSessionVersion: 4,
      guestSessionVersion: 2,
      guestPhotoQrTokenVersion: 3,
    });
    expect(mockFindUnique).toHaveBeenCalledWith({
      where: { id: 'site-alpha' },
      select: expectedSelect,
    });

    // 2. Lookup by explicit subdomain when id lookup misses
    mockFindUnique.mockResolvedValueOnce(null);
    mockFindFirst.mockResolvedValueOnce({
      id: 'site-beta',
      adminSessionVersion: 7,
      guestSessionVersion: 5,
      guestPhotoQrTokenVersion: 8,
    });
    const bySubdomain = await getAuthoritativeSessionVersions('beta');
    expect(bySubdomain).toEqual({
      id: 'site-beta',
      adminSessionVersion: 7,
      guestSessionVersion: 5,
      guestPhotoQrTokenVersion: 8,
    });
    expect(mockFindFirst).toHaveBeenCalledWith({
      where: { subdomain: 'beta' },
      select: expectedSelect,
    });

    // 3. Lookup via request Host header subdomain
    mockHeaders.mockResolvedValue({
      get: (name: string) => (name.toLowerCase() === 'host' ? 'gamma.example.com' : null),
    });
    mockFindFirst.mockResolvedValueOnce({
      id: 'site-gamma',
      adminSessionVersion: 9,
      guestSessionVersion: 10,
      guestPhotoQrTokenVersion: 11,
    });
    const byHeader = await getAuthoritativeSessionVersions();
    expect(byHeader).toEqual({
      id: 'site-gamma',
      adminSessionVersion: 9,
      guestSessionVersion: 10,
      guestPhotoQrTokenVersion: 11,
    });
    expect(mockFindFirst).toHaveBeenLastCalledWith({
      where: { subdomain: 'gamma' },
      select: expectedSelect,
    });
  });
});
