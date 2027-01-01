/** @jest-environment node */

import crypto from 'node:crypto';
import { NextRequest } from 'next/server';
import { GET, POST } from '../setup/route';
import { signAdminToken } from '@/core/auth/auth.server';
import { prisma } from '@/lib/prisma';
import { clearAppConfigCache, isSiteInitialized } from '@/lib/config';
import {
  APP_CONFIG_BACKUP_KEYS,
  APP_CONFIG_SECRET_KEYS,
} from '@/lib/backupPersistence';
import { AppConfigSchema } from '@/features/content';
import { geocodeBestMatch } from '@/lib/geocoding';
import { resetRateLimitsForTesting } from '@/utils/rateLimit';

jest.mock('@/lib/geocoding', () => ({
  geocodeBestMatch: jest.fn().mockResolvedValue(null),
}));

jest.mock('@/lib/prisma', () => ({
  prisma: {
    appConfig: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn(),
      upsert: jest.fn(),
    },
    snapshotVersion: {
      create: jest.fn(),
    },
    contentNode: {
      count: jest.fn().mockResolvedValue(1),
    },
  },
}));

describe('Setup API Route (/api/admin/setup)', () => {
  const mockPrisma = prisma as jest.Mocked<typeof prisma>;

  const uninitializedConfig = {
    id: 'global',
    brideName: '',
    groomName: '',
    baseUrl: '',
    weddingDate: new Date(),
    venueName: '',
    venueAddress: '',
    venueCity: '',
    venueState: '',
    venueZip: '',
    latitude: 0,
    longitude: 0,
    storyText: '',
    venueDescription: '',
    travelAdvice: '',
    heroTitle: '',
    heroSubtitle: '',
    seoTitle: '',
    seoDescription: '',
    faviconUrl: '/assets/favicon.png',
    ogImageUrl: '/images/sunset.jpg',
    seoKeywords: '',
    colorPrimary: '#B91C1C',
    colorSecondary: '#B45309',
    timezone: 'America/Chicago',
    showCountdown: true,
    showAddToCalendar: true,
    features: '[]',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const initializedConfig = {
    id: 'global',
    brideName: 'Alice',
    groomName: 'Bob',
    baseUrl: 'https://ourwedding.com',
    weddingDate: new Date(),
    venueName: 'The Venue',
    venueAddress: '123 St',
    venueCity: 'City',
    venueState: 'ST',
    venueZip: '12345',
    latitude: 0,
    longitude: 0,
    storyText: '',
    venueDescription: '',
    travelAdvice: '',
    heroTitle: '',
    heroSubtitle: '',
    seoTitle: '',
    seoDescription: '',
    faviconUrl: '',
    ogImageUrl: '',
    seoKeywords: '',
    colorPrimary: '#B91C1C',
    colorSecondary: '#B45309',
    timezone: 'America/Chicago',
    showCountdown: true,
    showAddToCalendar: true,
    features: '[]',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    resetRateLimitsForTesting();
    // Valid scrypt hash for password 'secret'
    process.env.ADMIN_PASSWORD =
      'scrypt:8R6mvU36W2Cqp3C8vq+r1g==:XlhFCFplIJUauzo9FzPUPVgA5458RRwbTpQtFCRWjoLN4AI6VCH76jOksMQdQX/5f45ALowp67Xxo58mFrcb3g==';
  });

  describe('GET /api/admin/setup', () => {
    test('returns initialized false when site is uninitialized', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        uninitializedConfig,
      );

      const res = await GET();
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.initialized).toBe(false);
      expect(json.requiresSetup).toBe(true);
    });

    test('returns initialized true when site is fully initialized', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        initializedConfig,
      );

      const res = await GET();
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.initialized).toBe(true);
      expect(json.setupCompleted).toBe(true);
      expect(json.requiresSetup).toBe(false);
    });

    test('returns requiresSetup true when Step 2 initialized site has setupCompleted false', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue({
        ...initializedConfig,
        setupCompleted: false,
      });

      const res = await GET();
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.initialized).toBe(true);
      expect(json.setupCompleted).toBe(false);
      expect(json.requiresSetup).toBe(true);
    });
  });

  describe('POST /api/admin/setup', () => {
    test('uninitialized setup fails when wrong password is provided', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        uninitializedConfig,
      );

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'wrongpassword' }),
      });

      const res = await POST(req);
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.error).toBe('Invalid admin password.');
    });

    test('returns 400 when ogImageUrl contains parent traversal sequence', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        uninitializedConfig,
      );

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: 'secret',
          brideName: 'Alice',
          groomName: 'Bob',
          baseUrl: 'https://ourwedding.com',
          ogImageUrl: '/../canary-outside-public.svg',
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(400);
      expect(mockPrisma.appConfig.upsert).not.toHaveBeenCalled();
    });

    test('uninitialized setup succeeds and returns session cookie with correct password', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        uninitializedConfig,
      );

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'secret' }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      const setCookie = res.cookies.get('admin_auth')?.value;
      expect(setCookie).toBeTruthy();
    });

    test('uninitialized setup completes configuration and marks site initialized', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        uninitializedConfig,
      );

      const mockSavedConfig = {
        id: 'global',
        subdomain: null,
        brideName: 'Alice',
        groomName: 'Bob',
        weddingDate: new Date('2026-06-20T16:00:00.000Z'),
        baseUrl: 'https://ourwedding.com',
        venueName: 'The Glasshouse',
        venueAddress: '123 Main St',
        venueCity: 'Seattle',
        venueState: 'WA',
        venueZip: '98101',
        latitude: 47.6,
        longitude: -122.3,
        storyText: 'Our story...',
        venueDescription: 'Venue description...',
        travelAdvice: 'Fly to SEA',
        heroTitle: 'We Tied the Knot!',
        heroSubtitle: 'Welcome!',
        seoTitle: 'Alice & Bob Wedding',
        seoDescription: 'Join Alice and Bob',
        faviconUrl: '/assets/favicon.png',
        ogImageUrl: '/images/sunset.jpg',
        brandMonogram: null,
        brandLogoUrl: null,
        brandLogoAlt: null,
        heroImageUrl: null,
        heroImageAlt: null,
        brandWatermarkUrl: null,
        brandWatermarkAlt: null,
        badgeGraphicUrl: null,
        badgeGraphicAlt: null,
        seoKeywords: 'wedding, seattle',
        colorPrimary: '#B91C1C',
        colorSecondary: '#B45309',
        timezone: 'America/Los_Angeles',
        showCountdown: true,
        showAddToCalendar: true,
        rsvpGracePeriodHours: 24,
        smtpHost: 'smtp.setup.example.com',
        smtpPass: 'setup-smtp-secret',
        twilioAccountSid: 'AC_SETUP',
        twilioAuthToken: 'setup-twilio-secret',
        shippingRecipientName: 'Alice & Bob',
        shippingAddressLine1: '123 Main St',
        defaultPaymentHandleType: 'Venmo',
        defaultPaymentHandle: '@alice-bob',
        features: '[]',
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      (mockPrisma.appConfig.upsert as jest.Mock).mockResolvedValue(
        mockSavedConfig,
      );

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: 'secret',
          brideName: 'Alice',
          groomName: 'Bob',
          weddingDate: '2026-06-20T16:00:00.000Z',
          baseUrl: 'https://ourwedding.com',
          venueName: 'The Glasshouse',
          venueCity: 'Seattle',
          venueState: 'WA',
          timezone: 'America/Los_Angeles',
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.brideName).toBe('Alice');
      expect(json.groomName).toBe('Bob');
      expect(json.baseUrl).toBe('https://ourwedding.com');
      expect(json.timezone).toBe('America/Los_Angeles');
      expect(json.rsvpGracePeriodHours).toBeUndefined();
      expect(json.twilioAccountSid).toBeUndefined();
      expect(json.shippingRecipientName).toBeUndefined();
      expect(json.defaultPaymentHandle).toBeUndefined();
      expect(json.smtpPass).toBeUndefined();

      const setupSnapCall = (
        mockPrisma.snapshotVersion.create as jest.Mock
      ).mock.calls.at(-1)?.[0];
      expect(setupSnapCall.data.author).toBe('Admin (Setup)');
      expect(Object.keys(setupSnapCall.data.data).sort()).toEqual(
        [...APP_CONFIG_BACKUP_KEYS].sort(),
      );
      expect(setupSnapCall.data.data.rsvpGracePeriodHours).toBe(24);
      expect(setupSnapCall.data.data.smtpHost).toBe('smtp.setup.example.com');
      expect(setupSnapCall.data.data.twilioAccountSid).toBe('AC_SETUP');
      expect(setupSnapCall.data.data.shippingRecipientName).toBe('Alice & Bob');
      expect(setupSnapCall.data.data.defaultPaymentHandle).toBe('@alice-bob');
      for (const secretKey of APP_CONFIG_SECRET_KEYS) {
        expect(setupSnapCall.data.data[secretKey]).toBeUndefined();
      }
      expect(setupSnapCall.data.data.multisiteEnabled).toBeUndefined();
      expect(setupSnapCall.data.data.isRsvpOpen).toBeUndefined();
      expect(setupSnapCall.data.data.typographyScale).toBeUndefined();

      expect(mockPrisma.appConfig.upsert).toHaveBeenCalledWith({
        where: { id: 'global' },
        update: expect.objectContaining({
          brideName: 'Alice',
          groomName: 'Bob',
          partner1Name: 'Alice',
          partner2Name: 'Bob',
          baseUrl: 'https://ourwedding.com',
          timezone: 'America/Los_Angeles',
        }),
        create: expect.objectContaining({
          id: 'global',
          brideName: 'Alice',
          groomName: 'Bob',
          partner1Name: 'Alice',
          partner2Name: 'Bob',
          baseUrl: 'https://ourwedding.com',
          timezone: 'America/Los_Angeles',
        }),
      });
    });

    test('strips unchanged light preset defaults from themeTokens during setup save', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        uninitializedConfig,
      );
      (mockPrisma.appConfig.upsert as jest.Mock).mockImplementation(
        async ({ create }) => ({
          ...uninitializedConfig,
          ...create,
          features: '[]',
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      );

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: 'secret',
          partner1Name: 'Alice',
          partner2Name: 'Bob',
          weddingDate: '2026-06-20T16:00:00.000Z',
          baseUrl: 'https://ourwedding.com',
          venueName: 'The Glasshouse',
          venueCity: 'Seattle',
          venueState: 'WA',
          themePreset: 'editorial',
          themeTokens: {
            '--card-bg': '#ffffff',
            '--btn-radius': '0.125rem',
            '--custom-hero-gap': '3rem',
          },
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(mockPrisma.appConfig.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            themePreset: 'editorial',
            themeTokens: {
              '--custom-hero-gap': '3rem',
            },
          }),
        }),
      );
    });

    test('persists trimmed partner1Name and partner2Name and marks isSiteInitialized true', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        uninitializedConfig,
      );

      let savedRecord: Record<string, unknown> | null = null;
      (mockPrisma.appConfig.upsert as jest.Mock).mockImplementation(
        async ({ create }) => {
          savedRecord = {
            ...uninitializedConfig,
            ...create,
            features: '[]',
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          return savedRecord;
        },
      );

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: 'secret',
          partner1Name: '  Alex  ',
          partner2Name: '  Sam  ',
          weddingDate: '2026-06-20T16:00:00.000Z',
          baseUrl: '  https://alexandsam.com  ',
          venueName: 'The Glasshouse',
          venueCity: 'Seattle',
          venueState: 'WA',
          timezone: 'America/Los_Angeles',
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.partner1Name).toBe('Alex');
      expect(json.partner2Name).toBe('Sam');
      expect(json.brideName).toBe('Alex');
      expect(json.groomName).toBe('Sam');
      expect(json.baseUrl).toBe('https://alexandsam.com');

      expect(savedRecord).not.toBeNull();
      const parsedConfig = AppConfigSchema.parse(savedRecord);
      expect(isSiteInitialized(parsedConfig)).toBe(true);

      (
        globalThis as unknown as { globalFallbackStore?: Map<unknown, unknown> }
      ).globalFallbackStore?.clear();
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        savedRecord,
      );
      const statusRes = await GET();
      const statusJson = await statusRes.json();
      expect(statusJson.initialized).toBe(true);
      expect(statusJson.requiresSetup).toBe(false);
    });

    test('synchronizes legacy brideName and groomName from partner names even when empty legacy strings are sent', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        uninitializedConfig,
      );

      let savedRecord: Record<string, unknown> | null = null;
      (mockPrisma.appConfig.upsert as jest.Mock).mockImplementation(
        async ({ create }) => {
          savedRecord = {
            ...uninitializedConfig,
            ...create,
            features: '[]',
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          return savedRecord;
        },
      );

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: 'secret',
          partner1Name: 'Jordan',
          partner2Name: 'Taylor',
          brideName: '',
          groomName: '   ',
          weddingDate: '2026-06-20T16:00:00.000Z',
          baseUrl: 'https://jordantaylor.com',
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.partner1Name).toBe('Jordan');
      expect(json.partner2Name).toBe('Taylor');
      expect(json.brideName).toBe('Jordan');
      expect(json.groomName).toBe('Taylor');
      expect(isSiteInitialized(AppConfigSchema.parse(savedRecord))).toBe(true);
    });

    test('falls back to trimmed legacy brideName and groomName when partner fields are blank or omitted', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        uninitializedConfig,
      );

      let savedRecord: Record<string, unknown> | null = null;
      (mockPrisma.appConfig.upsert as jest.Mock).mockImplementation(
        async ({ create }) => {
          savedRecord = {
            ...uninitializedConfig,
            ...create,
            features: '[]',
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          return savedRecord;
        },
      );

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: 'secret',
          partner1Name: '   ',
          brideName: '  Alice  ',
          groomName: '  Bob  ',
          weddingDate: '2026-06-20T16:00:00.000Z',
          baseUrl: 'https://aliceandbob.com',
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.partner1Name).toBe('Alice');
      expect(json.partner2Name).toBe('Bob');
      expect(json.brideName).toBe('Alice');
      expect(json.groomName).toBe('Bob');
      expect(isSiteInitialized(AppConfigSchema.parse(savedRecord))).toBe(true);
    });

    test.each([
      {
        label: 'blank partner1Name',
        payload: {
          partner1Name: '   ',
          partner2Name: 'Sam',
          baseUrl: 'https://ourwedding.com',
        },
      },
      {
        label: 'blank partner2Name without baseUrl',
        payload: { partner1Name: 'Alex', partner2Name: '' },
      },
      {
        label: 'reserved placeholder partner names',
        payload: {
          partner1Name: 'Partner 1',
          partner2Name: 'Partner 2',
          baseUrl: 'https://ourwedding.com',
        },
      },
      {
        label: 'blank baseUrl',
        payload: { partner1Name: 'Alex', partner2Name: 'Sam', baseUrl: '   ' },
      },
      {
        label: 'reserved wedding.example baseUrl',
        payload: {
          partner1Name: 'Alex',
          partner2Name: 'Sam',
          baseUrl: 'https://wedding.example',
        },
      },
      {
        label: 'reserved example.com baseUrl',
        payload: {
          partner1Name: 'Alex',
          partner2Name: 'Sam',
          baseUrl: 'https://example.com',
        },
      },
      {
        label: 'reserved placeholder contactEmail',
        payload: {
          partner1Name: 'Alex',
          partner2Name: 'Sam',
          baseUrl: 'https://ourwedding.com',
          contactEmail: 'hosts@wedding.example',
        },
      },
      {
        label: 'malformed contactEmail',
        payload: {
          partner1Name: 'Alex',
          partner2Name: 'Sam',
          baseUrl: 'https://ourwedding.com',
          contactEmail: 'not-an-email',
        },
      },
    ])(
      'rejects invalid setup payload ($label) with 400 before upserting AppConfig',
      async ({ payload }) => {
        (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
          uninitializedConfig,
        );

        const req = new NextRequest('http://localhost/api/admin/setup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            password: 'secret',
            ...payload,
          }),
        });

        const res = await POST(req);
        expect(res.status).toBe(400);
        expect(mockPrisma.appConfig.upsert).not.toHaveBeenCalled();
      },
    );

    test('uninitialized setup saves themePreset and layout tokens during configuration', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        uninitializedConfig,
      );

      const mockSavedConfig = {
        id: 'global',
        brideName: 'Alice',
        groomName: 'Bob',
        weddingDate: new Date('2026-06-20T16:00:00.000Z'),
        baseUrl: 'https://ourwedding.com',
        venueName: 'The Glasshouse',
        venueAddress: '123 Main St',
        venueCity: 'Seattle',
        venueState: 'WA',
        venueZip: '98101',
        latitude: 47.6,
        longitude: -122.3,
        storyText: 'Our story...',
        venueDescription: 'Venue description...',
        travelAdvice: 'Fly to SEA',
        heroTitle: 'We Tied the Knot!',
        heroSubtitle: 'Welcome!',
        seoTitle: 'Alice & Bob Wedding',
        seoDescription: 'Join Alice and Bob',
        faviconUrl: '/assets/favicon.png',
        ogImageUrl: '/images/sunset.jpg',
        seoKeywords: 'wedding, seattle',
        colorPrimary: '#B91C1C',
        colorSecondary: '#B45309',
        themePreset: 'romantic',
        layoutContainerMaxWidth: '70rem',
        layoutGridGap: '2rem',
        layoutCardPadding: '2.5rem',
        layoutBorderRadius: '1.5rem',
        timezone: 'America/Los_Angeles',
        showCountdown: true,
        showAddToCalendar: true,
        features: '[]',
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      (mockPrisma.appConfig.upsert as jest.Mock).mockResolvedValue(
        mockSavedConfig,
      );

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: 'secret',
          brideName: 'Alice',
          groomName: 'Bob',
          weddingDate: '2026-06-20T16:00:00.000Z',
          baseUrl: 'https://ourwedding.com',
          venueName: 'The Glasshouse',
          venueCity: 'Seattle',
          venueState: 'WA',
          themePreset: 'romantic',
          layoutContainerMaxWidth: '70rem',
          layoutGridGap: '2rem',
          layoutCardPadding: '2.5rem',
          layoutBorderRadius: '1.5rem',
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(mockPrisma.appConfig.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            themePreset: 'romantic',
            layoutContainerMaxWidth: '70rem',
            layoutGridGap: '2rem',
            layoutCardPadding: '2.5rem',
            layoutBorderRadius: '1.5rem',
          }),
        }),
      );
    });

    test('replay attack fails with 403 Forbidden once site is initialized and caller is unauthenticated', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        initializedConfig,
      );

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: 'secret',
          brideName: 'Attacker',
          groomName: 'Malicious',
          baseUrl: 'https://evil.com',
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error).toBe('Site is already initialized.');
    });

    test('rejects full-config POST once setupCompleted is true even for an authenticated admin', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue({
        ...initializedConfig,
        setupCompleted: true,
      });

      const token = await signAdminToken({ isAdmin: true, iat: Date.now() });

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie: `admin_auth=${token}`,
        },
        body: JSON.stringify({
          brideName: 'Alice Updated',
          groomName: 'Bob Updated',
          weddingDate: '2026-06-20T16:00:00.000Z',
          baseUrl: 'https://ourwedding.com',
          venueName: 'The Glasshouse',
          venueCity: 'Seattle',
          venueState: 'WA',
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error).toContain('Initial setup is already completed');
      expect(mockPrisma.appConfig.upsert).not.toHaveBeenCalled();
    });

    test('resumed Step 2 setup patches only wizard-owned fields, preserves custom narratives, branding, and secrets, and resets coordinates on geocode miss', async () => {
      const resumedConfig = {
        ...initializedConfig,
        setupCompleted: false,
        venueName: 'Old Ballroom',
        venueAddress: '100 Old St',
        venueCity: 'Portland',
        venueState: 'OR',
        venueZip: '97201',
        latitude: 45.5152,
        longitude: -122.6784,
        storyText: 'We met under the northern lights in Iceland.',
        venueDescription: 'Custom conservatory notes.',
        travelAdvice: 'Take the light rail from the airport.',
        heroTitle: 'Custom Hero Headline',
        heroSubtitle: 'Custom Hero Subtitle',
        seoTitle: 'Custom SEO Title',
        seoDescription: 'Custom SEO Description',
        themeTokens: '{"--radius-card":"12px"}',
        faviconUrl: '/uploads/custom-favicon.png',
        ogImageUrl: '/uploads/custom-og.jpg',
        brandLogoUrl: '/uploads/custom-logo.png',
        smtpPass: 'stored-smtp-secret',
        resendApiKey: 're_stored_secret',
        sendgridApiKey: 'SG.stored_secret',
        twilioAuthToken: 'twilio-stored-secret',
      };
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        resumedConfig,
      );
      const mockGeocodeBestMatch = geocodeBestMatch as jest.MockedFunction<
        typeof geocodeBestMatch
      >;
      mockGeocodeBestMatch.mockClear();
      mockGeocodeBestMatch.mockResolvedValueOnce(null);

      (mockPrisma.appConfig.upsert as jest.Mock).mockImplementation(
        async ({ update }: { update: Record<string, unknown> }) => ({
          ...resumedConfig,
          ...update,
        }),
      );

      const token = await signAdminToken({ isAdmin: true, iat: Date.now() });

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie: `admin_auth=${token}`,
        },
        body: JSON.stringify({
          brideName: 'Alice Updated',
          groomName: 'Bob Updated',
          weddingDate: '2028-06-20T16:00:00.000Z',
          baseUrl: 'https://ourwedding.com',
          venueName: 'The Glasshouse',
          venueAddress: '999 Unmapped Lane',
          venueCity: 'Seattle',
          venueState: 'WA',
          venueZip: '98101',
          latitude: 45.5152,
          longitude: -122.6784,
          // Wizard Step 2 sends synthesized starter strings and empty venueDescription/travelAdvice
          storyText: 'Alice Updated and Bob Updated cannot wait to celebrate...',
          venueDescription: '',
          travelAdvice: '',
          heroTitle: 'Alice Updated & Bob Updated',
          heroSubtitle: 'Join us to celebrate our wedding on June 20, 2028.',
          seoTitle: "Alice Updated & Bob Updated's Wedding",
          seoDescription: 'Join Alice Updated and Bob Updated to celebrate.',
          setupCompleted: false,
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(mockGeocodeBestMatch).toHaveBeenCalledWith([
        'The Glasshouse',
        '999 Unmapped Lane',
        'Seattle',
        'WA',
        '98101',
      ]);

      const upsertCall = (mockPrisma.appConfig.upsert as jest.Mock).mock.calls[0][0];
      expect(upsertCall.update).toMatchObject({
        brideName: 'Alice Updated',
        groomName: 'Bob Updated',
        venueName: 'The Glasshouse',
        venueAddress: '999 Unmapped Lane',
        venueCity: 'Seattle',
        venueState: 'WA',
        venueZip: '98101',
        latitude: 0,
        longitude: 0,
      });
      // Custom narratives, branding, themeTokens, and secrets must not be overwritten
      expect(upsertCall.update.storyText).toBeUndefined();
      expect(upsertCall.update.venueDescription).toBeUndefined();
      expect(upsertCall.update.travelAdvice).toBeUndefined();
      expect(upsertCall.update.heroTitle).toBeUndefined();
      expect(upsertCall.update.heroSubtitle).toBeUndefined();
      expect(upsertCall.update.seoTitle).toBeUndefined();
      expect(upsertCall.update.seoDescription).toBeUndefined();
      expect(upsertCall.update.themeTokens).toBeUndefined();
      expect(upsertCall.update.faviconUrl).toBeUndefined();
      expect(upsertCall.update.ogImageUrl).toBeUndefined();
      expect(upsertCall.update.brandLogoUrl).toBeUndefined();
      expect(upsertCall.update.smtpPass).toBeUndefined();
      expect(upsertCall.update.resendApiKey).toBeUndefined();
      expect(upsertCall.update.sendgridApiKey).toBeUndefined();
      expect(upsertCall.update.twilioAuthToken).toBeUndefined();
      expect(mockPrisma.snapshotVersion.create).toHaveBeenCalled();
    });

    test('uninitialized setup succeeds with empty, whitespace, or omitted venue fields, stores clean empty strings, and synthesizes upcoming copy', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        uninitializedConfig,
      );

      const mockSavedConfig = {
        ...uninitializedConfig,
        brideName: 'Alice',
        groomName: 'Bob',
        weddingDate: new Date('2028-06-20T16:00:00.000Z'),
        baseUrl: 'https://ourwedding.com',
        venueName: '',
        venueAddress: '',
        venueCity: '',
        venueState: '',
        venueZip: '',
        setupCompleted: false,
      };

      (mockPrisma.appConfig.upsert as jest.Mock).mockResolvedValue(
        mockSavedConfig,
      );

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: 'secret',
          brideName: 'Alice',
          groomName: 'Bob',
          weddingDate: '2028-06-20T16:00:00.000Z',
          baseUrl: 'https://ourwedding.com',
          venueName: '   ',
          venueAddress: '',
          // venueCity omitted
          venueState: '  ',
          // venueZip omitted
          setupCompleted: false,
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);

      expect(mockPrisma.appConfig.upsert).toHaveBeenCalledWith({
        where: { id: 'global' },
        update: expect.objectContaining({
          venueName: '',
          venueAddress: '',
          venueCity: '',
          venueState: '',
          venueZip: '',
          venueDescription: '',
          travelAdvice: '',
          heroTitle: 'Alice & Bob',
          heroSubtitle: 'Join us to celebrate our wedding on June 20, 2028.',
          setupCompleted: false,
        }),
        create: expect.objectContaining({
          id: 'global',
          venueName: '',
          venueAddress: '',
          venueCity: '',
          venueState: '',
          venueZip: '',
          venueDescription: '',
          travelAdvice: '',
          heroTitle: 'Alice & Bob',
          heroSubtitle: 'Join us to celebrate our wedding on June 20, 2028.',
          setupCompleted: false,
        }),
      });
    });

    test('uninitialized setup synthesizes past-wedding copy when weddingDate is in the past', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(uninitializedConfig);
      (mockPrisma.appConfig.upsert as jest.Mock).mockResolvedValue({
        ...uninitializedConfig,
        brideName: 'Alice',
        groomName: 'Bob',
      });

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: 'secret',
          partner1Name: 'Alice',
          partner2Name: 'Bob',
          weddingDate: '2024-06-20T16:00:00.000Z',
          baseUrl: 'https://ourwedding.com',
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(mockPrisma.appConfig.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            heroTitle: 'We Tied the Knot!',
            heroSubtitle: expect.stringContaining('Thank you for celebrating with us on June 20, 2024.'),
          }),
        }),
      );
    });

    test('preserves 403 replay protection for unauthenticated callers after Step 2 saves setupCompleted false, while allowing authenticated Step 5 completion', async () => {
      const inProgressConfig = {
        ...initializedConfig,
        setupCompleted: false,
      };
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(inProgressConfig);

      const unauthenticatedReplay = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: 'secret',
          brideName: 'Mallory',
          groomName: 'Eve',
          baseUrl: 'https://attacker.example',
        }),
      });

      const blockedRes = await POST(unauthenticatedReplay);
      expect(blockedRes.status).toBe(403);
      expect(mockPrisma.appConfig.upsert).not.toHaveBeenCalled();

      (mockPrisma.appConfig.upsert as jest.Mock).mockResolvedValue({
        ...inProgressConfig,
        setupCompleted: true,
      });

      const token = await signAdminToken({ isAdmin: true, iat: Date.now() });
      const completeReq = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie: `admin_auth=${token}`,
        },
        body: JSON.stringify({
          setupCompleted: true,
        }),
      });

      const completeRes = await POST(completeReq);
      expect(completeRes.status).toBe(200);
      const completeJson = await completeRes.json();
      expect(completeJson.success).toBe(true);
      expect(completeJson.setupCompleted).toBe(true);
      expect(completeJson.requiresSetup).toBe(false);
      expect(mockPrisma.appConfig.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'global' },
          update: { setupCompleted: true },
        })
      );
    });

    test('uninitialized setup saves optional contactEmail when provided', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        uninitializedConfig,
      );

      const mockSavedConfig = {
        ...uninitializedConfig,
        brideName: 'Alice',
        groomName: 'Bob',
        weddingDate: new Date('2026-06-20T16:00:00.000Z'),
        baseUrl: 'https://ourwedding.com',
        contactEmail: 'hosts@ourwedding.com',
      };

      (mockPrisma.appConfig.upsert as jest.Mock).mockResolvedValue(
        mockSavedConfig,
      );

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: 'secret',
          partner1Name: 'Alice',
          partner2Name: 'Bob',
          weddingDate: '2026-06-20T16:00:00.000Z',
          baseUrl: 'https://ourwedding.com',
          contactEmail: '  hosts@ourwedding.com  ',
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);

      expect(mockPrisma.appConfig.upsert).toHaveBeenCalledWith({
        where: { id: 'global' },
        update: expect.objectContaining({
          contactEmail: 'hosts@ourwedding.com',
        }),
        create: expect.objectContaining({
          id: 'global',
          contactEmail: 'hosts@ourwedding.com',
        }),
      });
    });

    test('returns 429 on the 6th unauthenticated POST attempt within 15 minutes', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        uninitializedConfig,
      );

      for (let i = 1; i <= 5; i++) {
        const req = new NextRequest('http://localhost/api/admin/setup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: `wrong-setup-${i}` }),
        });
        const res = await POST(req);
        expect(res.status).toBe(401);
      }

      const req6 = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'wrong-setup-6' }),
      });
      const res6 = await POST(req6);
      expect(res6.status).toBe(429);
    });

    test('auto-geocodes non-placeholder venue address during setup save when coordinates are (0, 0)', async () => {
      resetRateLimitsForTesting();
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(uninitializedConfig);
      (mockPrisma.appConfig.upsert as jest.Mock).mockImplementation(async ({ create }) => ({
        ...uninitializedConfig,
        ...create,
        features: '[]',
        createdAt: new Date(),
        updatedAt: new Date(),
      }));

      const mockGeocode = geocodeBestMatch as jest.MockedFunction<typeof geocodeBestMatch>;
      mockGeocode.mockClear();
      mockGeocode.mockResolvedValueOnce({
        displayName: 'The Glasshouse, 660 12th Ave, New York, NY 10019, USA',
        name: 'The Glasshouse',
        streetAddress: '660 12th Ave',
        city: 'New York',
        state: 'NY',
        zip: '10019',
        country: 'USA',
        latitude: 40.7654,
        longitude: -73.9965,
      });

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: 'secret',
          partner1Name: 'Alice',
          partner2Name: 'Bob',
          weddingDate: '2026-06-20T16:00:00.000Z',
          baseUrl: 'https://ourwedding.com',
          venueName: 'The Glasshouse',
          venueAddress: '660 12th Ave',
          venueCity: 'New York',
          venueState: 'NY',
          venueZip: '10019',
          latitude: 0,
          longitude: 0,
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(mockGeocode).toHaveBeenCalledWith([
        'The Glasshouse',
        '660 12th Ave',
        'New York',
        'NY',
        '10019',
      ]);
      expect(mockPrisma.appConfig.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            latitude: 40.7654,
            longitude: -73.9965,
          }),
        })
      );
    });

    test('rejects 257-character password on uninitialized and initialized setup routes before crypto.scrypt executes', async () => {
      const scryptSpy = jest.spyOn(crypto, 'scrypt');
      try {
        (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(uninitializedConfig);
        const uninitReq = new NextRequest('http://localhost/api/admin/setup', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            password: 'a'.repeat(257),
          }),
        });
        const uninitRes = await POST(uninitReq);
        expect(uninitRes.status).toBe(400);
        expect(scryptSpy).not.toHaveBeenCalled();

        (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(initializedConfig);
        const adminToken = await signAdminToken({ isAdmin: true, iat: Date.now() });
        const initReq = new NextRequest('http://localhost/api/admin/setup', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            cookie: `admin_auth=${adminToken}`,
          },
          body: JSON.stringify({
            password: 'a'.repeat(257),
            setupCompleted: true,
          }),
        });
        const initRes = await POST(initReq);
        expect(initRes.status).toBe(400);
        expect(scryptSpy).not.toHaveBeenCalled();
      } finally {
        scryptSpy.mockRestore();
      }
    });

    test('persists Step 3 partial modules, showCountdown, and showAddToCalendar for authenticated admins while blocking unauthenticated callers with 403', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue({
        ...initializedConfig,
        setupCompleted: false,
      });
      (mockPrisma.appConfig.upsert as jest.Mock).mockImplementation(async (args) => ({
        ...initializedConfig,
        ...args.update,
      }));

      // Unauthenticated replay attempt must still be blocked with 403
      const anonReq = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          setupCompleted: false,
          modules: { registry: false, groupGifting: true },
          showCountdown: false,
          showAddToCalendar: false,
        }),
      });
      const anonRes = await POST(anonReq);
      expect(anonRes.status).toBe(403);
      expect(mockPrisma.appConfig.upsert).not.toHaveBeenCalled();

      // Authenticated admin Step 3 save persists normalized modules + countdown + calendar flags
      const adminToken = await signAdminToken({ isAdmin: true, iat: Date.now() });
      const adminReq = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie: `admin_auth=${adminToken}`,
        },
        body: JSON.stringify({
          setupCompleted: false,
          modules: { registry: false, groupGifting: true, countdown: false, addToCalendar: false },
          showCountdown: false,
          showAddToCalendar: false,
        }),
      });
      const adminRes = await POST(adminReq);
      expect(adminRes.status).toBe(200);
      expect(mockPrisma.appConfig.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            setupCompleted: false,
            showCountdown: false,
            showAddToCalendar: false,
            modules: expect.objectContaining({
              registry: false,
              groupGifting: false,
              countdown: false,
              addToCalendar: false,
            }),
          }),
        })
      );
    });

    test('normalizes date-only weddingDate and optional ceremonyTime in venue timezone during setup POST', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue({
        ...initializedConfig,
        setupCompleted: false,
      });
      (mockPrisma.appConfig.upsert as jest.Mock).mockImplementation(async (args) => ({
        ...initializedConfig,
        ...args.update,
      }));

      const adminToken = await signAdminToken({ isAdmin: true, iat: Date.now() });

      // 2027-06-20 with blank ceremonyTime defaults to 16:00 in America/Chicago (2027-06-20T21:00:00.000Z)
      const chicagoReq = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie: `admin_auth=${adminToken}`,
        },
        body: JSON.stringify({
          partner1Name: 'Maya',
          partner2Name: 'Liam',
          weddingDate: '2027-06-20',
          timezone: 'America/Chicago',
          baseUrl: 'https://mayaliam.org',
        }),
      });
      const chicagoRes = await POST(chicagoReq);
      expect(chicagoRes.status).toBe(200);
      const chicagoUpsertArg = (mockPrisma.appConfig.upsert as jest.Mock).mock.calls[0][0];
      expect((chicagoUpsertArg.update.weddingDate as Date).toISOString()).toBe(
        '2027-06-20T21:00:00.000Z'
      );
      expect(chicagoUpsertArg.update.heroSubtitle).toContain('June 20, 2027');

      (mockPrisma.appConfig.upsert as jest.Mock).mockClear();

      // Evening 19:30 ceremony in America/Los_Angeles -> 2027-06-21T02:30:00.000Z while starter copy stays June 20, 2027
      const laReq = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie: `admin_auth=${adminToken}`,
        },
        body: JSON.stringify({
          partner1Name: 'Maya',
          partner2Name: 'Liam',
          weddingDate: '2027-06-20',
          ceremonyTime: '19:30',
          timezone: 'America/Los_Angeles',
          baseUrl: 'https://mayaliam.org',
        }),
      });
      const laRes = await POST(laReq);
      expect(laRes.status).toBe(200);
      const laUpsertArg = (mockPrisma.appConfig.upsert as jest.Mock).mock.calls[0][0];
      expect((laUpsertArg.update.weddingDate as Date).toISOString()).toBe(
        '2027-06-21T02:30:00.000Z'
      );
      expect(laUpsertArg.update.heroSubtitle).toContain('June 20, 2027');
    });

    test('persists canonical scene3dConfig, migrates and strips legacy --3d-* tokens, and rejects invalid scene3dConfig with 400', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue({
        ...initializedConfig,
        setupCompleted: false,
      });
      (mockPrisma.appConfig.upsert as jest.Mock).mockImplementation(async (args) => ({
        ...initializedConfig,
        ...args.update,
      }));

      const adminToken = await signAdminToken({ isAdmin: true, iat: Date.now() });

      // Out-of-bounds / invalid scene3dConfig returns HTTP 400
      const invalidReq = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie: `admin_auth=${adminToken}`,
        },
        body: JSON.stringify({
          partner1Name: 'Alex',
          partner2Name: 'Taylor',
          weddingDate: '2027-10-18',
          timezone: 'America/Chicago',
          baseUrl: 'https://alexandtaylor.org',
          scene3dConfig: {
            schemaVersion: 1,
            extrusion: { bevelSegments: 99 },
          },
        }),
      });
      const invalidRes = await POST(invalidReq);
      expect(invalidRes.status).toBe(400);
      expect(mockPrisma.appConfig.upsert).not.toHaveBeenCalled();

      // Valid canonical scene3dConfig + legacy --3d-* token persists canonical scene3dConfig and strips --3d-* from themeTokens
      const validReq = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie: `admin_auth=${adminToken}`,
        },
        body: JSON.stringify({
          partner1Name: 'Alex',
          partner2Name: 'Taylor',
          weddingDate: '2027-10-18',
          timezone: 'America/Chicago',
          baseUrl: 'https://alexandtaylor.org',
          themeTokens: {
            '--print-bg': '#f8fafc',
            '--3d-roughness': '0.45',
          },
          scene3dConfig: {
            schemaVersion: 1,
            material: { metalness: 0.35, envMapIntensity: 1.0 },
            lighting: { ambientIntensity: 0.9, directionalIntensity: 1.4 },
          },
          setupCompleted: false,
        }),
      });
      const validRes = await POST(validReq);
      expect(validRes.status).toBe(200);
      expect(mockPrisma.appConfig.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            themeTokens: { '--print-bg': '#f8fafc' },
            scene3dConfig: {
              schemaVersion: 1,
              material: { metalness: 0.35, roughness: 0.45, envMapIntensity: 1.0 },
              lighting: { ambientIntensity: 0.9, directionalIntensity: 1.4 },
            },
          }),
        }),
      );
    });
  });

  describe('Browser Admin Password Bootstrap (ADMIN_SETUP_TOKEN + ADMIN_SESSION_SECRET)', () => {
    const savedAdminPassword = process.env.ADMIN_PASSWORD;
    const savedSetupToken = process.env.ADMIN_SETUP_TOKEN;
    const savedSessionSecret = process.env.ADMIN_SESSION_SECRET;

    beforeEach(() => {
      delete process.env.ADMIN_PASSWORD;
      process.env.ADMIN_SETUP_TOKEN = 'bootstrap-setup-token-16-chars-min';
      process.env.ADMIN_SESSION_SECRET = 'bootstrap-admin-session-secret-32-chars-min!';
    });

    afterEach(() => {
      if (savedAdminPassword === undefined) {
        delete process.env.ADMIN_PASSWORD;
      } else {
        process.env.ADMIN_PASSWORD = savedAdminPassword;
      }
      if (savedSetupToken === undefined) {
        delete process.env.ADMIN_SETUP_TOKEN;
      } else {
        process.env.ADMIN_SETUP_TOKEN = savedSetupToken;
      }
      if (savedSessionSecret === undefined) {
        delete process.env.ADMIN_SESSION_SECRET;
      } else {
        process.env.ADMIN_SESSION_SECRET = savedSessionSecret;
      }
    });

    test('GET /api/admin/setup reports bootstrapMode true only before adminPasswordHash is persisted', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue({
        ...uninitializedConfig,
        adminPasswordHash: null,
      });

      const res1 = await GET();
      expect(res1.status).toBe(200);
      const json1 = await res1.json();
      expect(json1.bootstrapMode).toBe(true);

      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue({
        ...uninitializedConfig,
        adminPasswordHash:
          'scrypt:8R6mvU36W2Cqp3C8vq+r1g==:XlhFCFplIJUauzo9FzPUPVgA5458RRwbTpQtFCRWjoLN4AI6VCH76jOksMQdQX/5f45ALowp67Xxo58mFrcb3g==',
      });

      const res2 = await GET();
      expect(res2.status).toBe(200);
      const json2 = await res2.json();
      expect(json2.bootstrapMode).toBe(false);
    });

    test('POST /api/admin/setup accepts valid setupToken + newPassword, persists scrypt adminPasswordHash atomically, and sets admin_auth cookie', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue({
        ...uninitializedConfig,
        setupCompleted: false,
        adminPasswordHash: null,
      });
      (mockPrisma.appConfig.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          setupToken: 'bootstrap-setup-token-16-chars-min',
          newPassword: 'MyStrongAdminPassword2026!',
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(res.cookies.get('admin_auth')?.value).toBeTruthy();

      expect(mockPrisma.appConfig.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'global',
          adminPasswordHash: null,
          setupCompleted: false,
        },
        data: {
          adminPasswordHash: expect.stringMatching(/^scrypt:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/),
          adminSessionVersion: { increment: 1 },
          setupCompleted: false,
        },
      });
      expect(mockPrisma.appConfig.upsert).not.toHaveBeenCalled();
    });

    test('POST /api/admin/setup creates AppConfig row when empty and rejects concurrent P2002 race with 403', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(null);
      (mockPrisma.appConfig.create as jest.Mock).mockRejectedValueOnce({ code: 'P2002' });

      const raceReq = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          setupToken: 'bootstrap-setup-token-16-chars-min',
          newPassword: 'MyStrongAdminPassword2026!',
        }),
      });

      const raceRes = await POST(raceReq);
      expect(raceRes.status).toBe(403);
      expect(mockPrisma.appConfig.create).toHaveBeenCalledWith({
        data: {
          id: 'global',
          adminPasswordHash: expect.stringMatching(/^scrypt:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/),
          adminSessionVersion: 2,
          setupCompleted: false,
        },
      });
    });

    test('POST /api/admin/setup rejects concurrent TOCTOU race with 403 when updateMany affects 0 rows', async () => {
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue({
        ...uninitializedConfig,
        setupCompleted: false,
        adminPasswordHash: null,
      });
      (mockPrisma.appConfig.updateMany as jest.Mock).mockResolvedValue({ count: 0 });

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          setupToken: 'bootstrap-setup-token-16-chars-min',
          newPassword: 'MyStrongAdminPassword2026!',
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(403);
    });

    test('POST /api/admin/setup bypasses stale AppConfig cache when setupToken is provided', async () => {
      // Simulate getAppConfig returning a stale uninitialized row (adminPasswordHash: null)
      // while the direct DB read (cache bypass) returns the committed row with adminPasswordHash set.
      (mockPrisma.appConfig.findUnique as jest.Mock)
        .mockResolvedValueOnce({
          ...uninitializedConfig,
          setupCompleted: false,
          adminPasswordHash: null,
        })
        .mockResolvedValueOnce({
          ...uninitializedConfig,
          setupCompleted: false,
          adminPasswordHash:
            'scrypt:8R6mvU36W2Cqp3C8vq+r1g==:XlhFCFplIJUauzo9FzPUPVgA5458RRwbTpQtFCRWjoLN4AI6VCH76jOksMQdQX/5f45ALowp67Xxo58mFrcb3g==',
        });

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          setupToken: 'bootstrap-setup-token-16-chars-min',
          newPassword: 'AttackerPassword2026!',
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(403);
      expect(mockPrisma.appConfig.findUnique).toHaveBeenCalledTimes(2);
      expect(mockPrisma.appConfig.updateMany).not.toHaveBeenCalled();
      expect(mockPrisma.appConfig.create).not.toHaveBeenCalled();
    });

    test('POST /api/admin/setup rejects setupToken replay with 403 once adminPasswordHash is already set or setupCompleted is true', async () => {
      // Replay rejected once adminPasswordHash is set
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue({
        ...uninitializedConfig,
        adminPasswordHash:
          'scrypt:8R6mvU36W2Cqp3C8vq+r1g==:XlhFCFplIJUauzo9FzPUPVgA5458RRwbTpQtFCRWjoLN4AI6VCH76jOksMQdQX/5f45ALowp67Xxo58mFrcb3g==',
      });

      const replayAfterHashReq = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          setupToken: 'bootstrap-setup-token-16-chars-min',
          newPassword: 'AttackerPassword2026!',
        }),
      });

      const replayAfterHashRes = await POST(replayAfterHashReq);
      expect(replayAfterHashRes.status).toBe(403);
      expect(mockPrisma.appConfig.upsert).not.toHaveBeenCalled();

      // Replay rejected once initialized && setupCompleted is true
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue({
        ...initializedConfig,
        setupCompleted: true,
        adminPasswordHash: null,
      });

      const replayAfterCompleteReq = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          setupToken: 'bootstrap-setup-token-16-chars-min',
          newPassword: 'AttackerPassword2026!',
        }),
      });

      const replayAfterCompleteRes = await POST(replayAfterCompleteReq);
      expect(replayAfterCompleteRes.status).toBe(403);
      expect(mockPrisma.appConfig.upsert).not.toHaveBeenCalled();
    });
  });

  describe('Multi-site tenant subdomain immutability', () => {
    const savedMultisiteEnabled = process.env.MULTISITE_ENABLED;
    const savedAllowedHosts = process.env.ALLOWED_HOSTS;
    const savedAdminPassword = process.env.ADMIN_PASSWORD;
    const savedSetupToken = process.env.ADMIN_SETUP_TOKEN;
    const savedSessionSecret = process.env.ADMIN_SESSION_SECRET;

    const uninitializedTenantConfig = {
      ...uninitializedConfig,
      id: 'site-alice',
      subdomain: 'alice',
      setupCompleted: false,
      adminSessionVersion: 1,
      adminPasswordHash: null,
    };

    const validTenantPayload = {
      partner1Name: 'Alice',
      partner2Name: 'Alex',
      weddingDate: '2027-06-20T16:00:00.000Z',
      baseUrl: 'https://alice.ourwedding.com',
      venueName: 'The Glasshouse',
      venueCity: 'Seattle',
      venueState: 'WA',
    };

    beforeEach(() => {
      clearAppConfigCache();
      process.env.MULTISITE_ENABLED = 'true';
      process.env.ALLOWED_HOSTS = 'wedding.example,*.wedding.example';
      process.env.ADMIN_SESSION_SECRET = 'multisite-setup-session-secret-32-chars-min!';
      (mockPrisma.appConfig.findFirst as jest.Mock).mockResolvedValue(
        uninitializedTenantConfig,
      );
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        uninitializedTenantConfig,
      );
      (mockPrisma.appConfig.upsert as jest.Mock).mockImplementation(
        async ({ create, update }: { create: Record<string, unknown>; update: Record<string, unknown> }) => ({
          ...uninitializedTenantConfig,
          ...create,
          ...update,
          features: '[]',
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      );
    });

    afterEach(() => {
      clearAppConfigCache();
      if (savedMultisiteEnabled === undefined) {
        delete process.env.MULTISITE_ENABLED;
      } else {
        process.env.MULTISITE_ENABLED = savedMultisiteEnabled;
      }
      if (savedAllowedHosts === undefined) {
        delete process.env.ALLOWED_HOSTS;
      } else {
        process.env.ALLOWED_HOSTS = savedAllowedHosts;
      }
      if (savedAdminPassword === undefined) {
        delete process.env.ADMIN_PASSWORD;
      } else {
        process.env.ADMIN_PASSWORD = savedAdminPassword;
      }
      if (savedSetupToken === undefined) {
        delete process.env.ADMIN_SETUP_TOKEN;
      } else {
        process.env.ADMIN_SETUP_TOKEN = savedSetupToken;
      }
      if (savedSessionSecret === undefined) {
        delete process.env.ADMIN_SESSION_SECRET;
      } else {
        process.env.ADMIN_SESSION_SECRET = savedSessionSecret;
      }
    });

    test.each([
      { label: 'different subdomain', subdomain: 'bob' },
      { label: 'null subdomain', subdomain: null },
      { label: 'empty string subdomain', subdomain: '' },
    ])(
      'rejects non-global tenant admin submitting $label with 403',
      async ({ subdomain }) => {
        const tenantToken = await signAdminToken({
          isAdmin: true,
          sv: 1,
          siteId: 'site-alice',
          subdomain: 'alice',
          iat: Date.now(),
        });

        const req = new NextRequest('http://alice.wedding.example/api/admin/setup', {
          method: 'POST',
          headers: {
            host: 'alice.wedding.example',
            'Content-Type': 'application/json',
            cookie: `admin_auth=${tenantToken}`,
          },
          body: JSON.stringify({
            ...validTenantPayload,
            subdomain,
          }),
        });

        const res = await POST(req);
        expect(res.status).toBe(403);
        const json = await res.json();
        expect(json.error).toBe('Forbidden: Tenant admins cannot change site subdomain');
        expect(mockPrisma.appConfig.upsert).not.toHaveBeenCalled();
      },
    );

    test.each([
      { label: 'different subdomain', subdomain: 'bob' },
      { label: 'null subdomain', subdomain: null },
      { label: 'empty string subdomain', subdomain: '' },
    ])(
      'rejects uninitialized tenant password bootstrap caller submitting $label with 403',
      async ({ subdomain }) => {
        const req = new NextRequest('http://alice.wedding.example/api/admin/setup', {
          method: 'POST',
          headers: {
            host: 'alice.wedding.example',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            password: 'secret',
            ...validTenantPayload,
            subdomain,
          }),
        });

        const res = await POST(req);
        expect(res.status).toBe(403);
        const json = await res.json();
        expect(json.error).toBe('Forbidden: Tenant admins cannot change site subdomain');
        expect(mockPrisma.appConfig.upsert).not.toHaveBeenCalled();
      },
    );

    test('rejects tenant setupToken bootstrap caller against committed freshConfigRow.subdomain with 403', async () => {
      delete process.env.ADMIN_PASSWORD;
      process.env.ADMIN_SETUP_TOKEN = 'bootstrap-setup-token-16-chars-min';

      // Initial cached/loaded config has stale subdomain: null, while direct DB read returns committed subdomain: 'alice'
      (mockPrisma.appConfig.findFirst as jest.Mock).mockResolvedValueOnce({
        ...uninitializedTenantConfig,
        subdomain: null,
      });
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValueOnce({
        ...uninitializedTenantConfig,
        subdomain: 'alice',
      });

      const req = new NextRequest('http://alice.wedding.example/api/admin/setup', {
        method: 'POST',
        headers: {
          host: 'alice.wedding.example',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          setupToken: 'bootstrap-setup-token-16-chars-min',
          newPassword: 'MyStrongAdminPassword2026!',
          ...validTenantPayload,
          subdomain: 'bob',
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error).toBe('Forbidden: Tenant admins cannot change site subdomain');
      expect(mockPrisma.appConfig.updateMany).not.toHaveBeenCalled();
      expect(mockPrisma.appConfig.upsert).not.toHaveBeenCalled();
    });

    test('allows case/whitespace-normalized submission of the tenant own subdomain and persists normalized value', async () => {
      const tenantToken = await signAdminToken({
        isAdmin: true,
        sv: 1,
        siteId: 'site-alice',
        subdomain: 'alice',
        iat: Date.now(),
      });

      const req = new NextRequest('http://alice.wedding.example/api/admin/setup', {
        method: 'POST',
        headers: {
          host: 'alice.wedding.example',
          'Content-Type': 'application/json',
          cookie: `admin_auth=${tenantToken}`,
        },
        body: JSON.stringify({
          ...validTenantPayload,
          subdomain: '  ALICE  ',
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(mockPrisma.appConfig.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'site-alice' },
          update: expect.objectContaining({
            subdomain: 'alice',
          }),
          create: expect.objectContaining({
            id: 'site-alice',
            subdomain: 'alice',
          }),
        }),
      );
    });

    test('preserves existing.subdomain when subdomain is omitted by a non-global tenant caller in multi-site mode', async () => {
      const req = new NextRequest('http://alice.wedding.example/api/admin/setup', {
        method: 'POST',
        headers: {
          host: 'alice.wedding.example',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          password: 'secret',
          ...validTenantPayload,
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(mockPrisma.appConfig.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'site-alice' },
          update: expect.objectContaining({
            subdomain: 'alice',
          }),
          create: expect.objectContaining({
            id: 'site-alice',
            subdomain: 'alice',
          }),
        }),
      );
    });

    test('allows global admin in multi-site mode to set subdomain', async () => {
      const globalUninitialized = {
        ...uninitializedConfig,
        id: 'global',
        subdomain: null,
        setupCompleted: false,
        adminSessionVersion: 1,
      };
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        globalUninitialized,
      );
      (mockPrisma.appConfig.findFirst as jest.Mock).mockResolvedValue(
        globalUninitialized,
      );

      const globalToken = await signAdminToken({
        isAdmin: true,
        sv: 1,
        siteId: 'global',
        subdomain: null,
        iat: Date.now(),
      });

      const req = new NextRequest('http://wedding.example/api/admin/setup', {
        method: 'POST',
        headers: {
          host: 'wedding.example',
          'Content-Type': 'application/json',
          cookie: `admin_auth=${globalToken}`,
        },
        body: JSON.stringify({
          ...validTenantPayload,
          subdomain: 'custom-sub',
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(mockPrisma.appConfig.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'global' },
          update: expect.objectContaining({
            subdomain: 'custom-sub',
          }),
        }),
      );
    });

    test('keeps single-site mode unchanged when MULTISITE_ENABLED is false', async () => {
      process.env.MULTISITE_ENABLED = 'false';
      const singleSiteConfig = {
        ...uninitializedConfig,
        id: 'global',
        subdomain: 'legacy',
        setupCompleted: false,
      };
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValue(
        singleSiteConfig,
      );

      const req = new NextRequest('http://localhost/api/admin/setup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          password: 'secret',
          ...validTenantPayload,
          subdomain: 'new-subdomain',
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(mockPrisma.appConfig.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'global' },
          update: expect.objectContaining({
            subdomain: 'new-subdomain',
          }),
        }),
      );
    });
  });
});
