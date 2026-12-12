/** @jest-environment node */

import { GET, PUT, POST } from '../settings/route';
import { NextRequest } from 'next/server';
import { geocodeBestMatch } from '@/lib/geocoding';

jest.mock('@/lib/geocoding', () => ({
  geocodeBestMatch: jest.fn().mockResolvedValue(null),
}));

jest.mock('@/lib/prisma', () => ({
  prisma: {
    appConfig: {
      update: jest.fn(),
      findUnique: jest.fn().mockImplementation(({ where }) => {
        if (where.id) {
          return Promise.resolve({ id: where.id, subdomain: null });
        }
        return Promise.resolve(null);
      }),
      findFirst: jest.fn().mockImplementation(({ where }) => {
        if (where.id) {
          return Promise.resolve({ id: where.id, subdomain: null });
        }
        return Promise.resolve(null);
      }),
      findMany: jest.fn(),
      create: jest.fn(),
    },
    snapshotVersion: {
      create: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn(),
    },
  },
}));

jest.mock('@/lib/config', () => {
  const actual = jest.requireActual('@/lib/config');
  return {
    ...actual,
    getAppConfig: jest.fn(),
    sanitizeAppConfigForBackup: jest.fn((config) =>
      actual.sanitizeAppConfigForBackup(config),
    ),
    toPublicAppConfig: jest.fn((config) => actual.toPublicAppConfig(config)),
    toAdminAppConfig: jest.fn((config) => actual.toAdminAppConfig(config)),
    isMultisiteEnabled: jest.fn(
      () =>
        process.env.MULTISITE_ENABLED === 'true' ||
        process.env.MULTISITE_ENABLED === '1',
    ),
  };
});

jest.mock('@/core/auth/auth.server', () => ({
  isAdminRequest: jest.fn(),
}));

jest.mock('next/cache', () => ({
  revalidatePath: jest.fn(),
}));

import { prisma } from '@/lib/prisma';
import {
  getAppConfig,
  sanitizeAppConfigForBackup,
  toAdminAppConfig,
} from '@/lib/config';
import {
  APP_CONFIG_BACKUP_KEYS,
  APP_CONFIG_SECRET_KEYS,
} from '@/lib/backupPersistence';
import { isAdminRequest } from '@/core/auth/auth.server';
import { revalidatePath } from 'next/cache';
import {
  AppConfigSchema,
  CreateAppConfigProfileSchema,
  UpdateAppConfigSchema,
  toAppConfigDbPayload,
} from '@/features/content';

const mockPrisma = prisma as jest.Mocked<typeof prisma>;
const mockGetAppConfig = getAppConfig as jest.MockedFunction<
  typeof getAppConfig
>;
const mockIsAdminRequest = isAdminRequest as jest.MockedFunction<
  typeof isAdminRequest
>;
const mockRevalidatePath = revalidatePath as jest.MockedFunction<
  typeof revalidatePath
>;

const validConfigData = {
  partner1Name: 'TestBride',
  partner2Name: 'TestGroom',
  brideName: 'TestBride',
  groomName: 'TestGroom',
  weddingDate: '2026-06-20T00:00:00.000Z',
  baseUrl: 'https://example.com',
  venueName: 'Test Venue',
  venueAddress: '123 Test St',
  venueCity: 'TestCity',
  venueState: 'TS',
  venueZip: '12345',
  latitude: 44.5,
  longitude: -93.5,
  storyText: 'Our story',
  venueDescription: 'A lovely place',
  travelAdvice: 'Fly here',
  heroTitle: 'Welcome',
  heroSubtitle: 'Join us',
  seoTitle: 'Test Wedding',
  seoDescription: 'Test description',
  contactEmail: '',
  faviconUrl: '/custom/favicon.ico',
  ogImageUrl: '/custom/og-image.jpg',
  seoKeywords: '{{brideName}} wedding, {{groomName}} wedding',
};

import { DEFAULT_MODULE_CONFIG } from '@/lib/modules';

const updatedConfig = AppConfigSchema.parse({
  id: 'global',
  ...validConfigData,
  weddingDate: new Date(validConfigData.weddingDate),
  colorPrimary: '#B91C1C',
  colorSecondary: '#B45309',
  themePreset: 'classic',
  themeTokens: {},
  layoutContainerMaxWidth: '64rem',
  layoutGridGap: '1.5rem',
  layoutCardPadding: '2rem',
  layoutBorderRadius: '1rem',
  brandLogoWidth: '120px',
  brandLogoHeight: '40px',
  brandHeroHeight: '400px',
  brandWatermarkWidth: '200px',
  brandWatermarkOpacity: '0.1',
  brandBadgeSize: '48px',
  timezone: 'America/Chicago',
  showCountdown: true,
  showAddToCalendar: true,
  emailProvider: 'smtp',
  smtpHost: '',
  smtpPort: 587,
  smtpUser: '',
  smtpPass: '',
  smtpFrom: '',
  smtpSecure: false,
  resendApiKey: '',
  resendFrom: '',
  sendgridApiKey: '',
  sendgridFrom: '',
  smsProvider: 'none',
  twilioAccountSid: '',
  twilioAuthToken: '',
  twilioFromNumber: '',
  broadcastBatchSize: 50,
  broadcastBatchDelayMs: 500,
  modules: DEFAULT_MODULE_CONFIG,
  features: [],
  createdAt: new Date(),
  updatedAt: new Date(),
});

function makeAuthReq(body?: object) {
  return new NextRequest('http://localhost/api/admin/settings', {
    method: body ? 'PUT' : 'GET',
    headers: {
      cookie: 'admin_auth=valid-token',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

function makeUnauthReq() {
  return new NextRequest('http://localhost/api/admin/settings', {
    method: 'GET',
  });
}

describe('GET /api/admin/settings', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsAdminRequest.mockResolvedValue(false);
  });

  it('returns 401 when no auth cookie is present', async () => {
    const req = makeUnauthReq();
    const res = await GET(req);

    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.error).toBe('Unauthorized');
  });

  it('returns 401 when token verification fails', async () => {
    mockIsAdminRequest.mockResolvedValue(false);
    const req = makeAuthReq();
    const res = await GET(req);

    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.error).toBe('Unauthorized');
  });

  it('returns masked admin config when authenticated and omits raw secrets', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const configWithSecrets = {
      ...updatedConfig,
      smtpUser: 'mailer@wedding.example',
      smtpPass: 'secret-smtp-pass',
      resendApiKey: 're_secret_123',
      sendgridApiKey: '',
      twilioAccountSid: 'AC12345',
      twilioAuthToken: 'twilio-secret-token',
    };
    mockGetAppConfig.mockResolvedValue(configWithSecrets as any);

    const req = makeAuthReq();
    const res = await GET(req);

    expect(res.status).toBe(200);
    expect(mockGetAppConfig).toHaveBeenCalled();
    expect(toAdminAppConfig).toHaveBeenCalledWith(configWithSecrets);

    const json = await res.json();
    expect(json.data.smtpUser).toBe('mailer@wedding.example');
    expect(json.data.twilioAccountSid).toBe('AC12345');
    expect(json.data.hasSmtpPass).toBe(true);
    expect(json.data.hasResendApiKey).toBe(true);
    expect(json.data.hasSendgridApiKey).toBe(false);
    expect(json.data.hasTwilioAuthToken).toBe(true);
    expect(json.data.smtpPass).toBeUndefined();
    expect(json.data.resendApiKey).toBeUndefined();
    expect(json.data.sendgridApiKey).toBeUndefined();
    expect(json.data.twilioAuthToken).toBeUndefined();
  });
});

describe('PUT /api/admin/settings', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsAdminRequest.mockResolvedValue(false);
    (mockPrisma.appConfig.update as jest.Mock).mockResolvedValue(updatedConfig);
    (mockPrisma.snapshotVersion.create as jest.Mock).mockResolvedValue({});
    (mockPrisma.snapshotVersion.findMany as jest.Mock).mockResolvedValue([]);
  });

  it('returns 401 when not authenticated', async () => {
    const req = makeUnauthReq();
    const res = await PUT(req);

    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.error).toBe('Unauthorized');
  });

  it('returns 401 when token is invalid', async () => {
    mockIsAdminRequest.mockResolvedValue(false);
    const req = makeAuthReq(validConfigData);
    const res = await PUT(req);

    expect(res.status).toBe(401);
  });

  it('persists faviconUrl to database', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const req = makeAuthReq({
      ...validConfigData,
      faviconUrl: '/uploads/abc123.ico',
    });
    await PUT(req);

    expect(mockPrisma.appConfig.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          faviconUrl: '/uploads/abc123.ico',
        }),
      }),
    );
  });

  it('persists ogImageUrl to database', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const req = makeAuthReq({
      ...validConfigData,
      ogImageUrl: '/uploads/def456.jpg',
    });
    await PUT(req);

    expect(mockPrisma.appConfig.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          ogImageUrl: '/uploads/def456.jpg',
        }),
      }),
    );
  });

  it('persists seoKeywords to database', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const req = makeAuthReq({
      ...validConfigData,
      seoKeywords: '{{brideName}} and {{groomName}} wedding, wedding website',
    });
    await PUT(req);

    expect(mockPrisma.appConfig.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          seoKeywords:
            '{{brideName}} and {{groomName}} wedding, wedding website',
        }),
      }),
    );
  });

  it('persists themePreset and themeTokens to database', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const customTokens = { '--btn-radius': '0.75rem', '--card-bg': '#fafafa' };
    const req = makeAuthReq({
      ...validConfigData,
      themePreset: 'modern',
      themeTokens: customTokens,
    });
    await PUT(req);

    expect(mockPrisma.appConfig.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          themePreset: 'modern',
          themeTokens: customTokens,
        }),
      }),
    );
  });

  it('strips stale light preset defaults from previous preset during PUT save while keeping explicit overrides', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const { getPresetTokens } = await import('@/lib/theme/presets');
    const classicDefaults = getPresetTokens(
      'classic',
      'light',
    ) as unknown as Record<string, unknown>;
    const hydratedClassicTokens: Record<string, string> = {};
    for (const [k, v] of Object.entries(classicDefaults)) {
      if (k.startsWith('--') && typeof v === 'string') {
        hydratedClassicTokens[k] = v;
      }
    }
    hydratedClassicTokens['--btn-radius'] = '0.625rem';

    const req = makeAuthReq({
      ...validConfigData,
      themePreset: 'romantic',
      themeTokens: hydratedClassicTokens,
    });
    await PUT(req);

    expect(mockPrisma.appConfig.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          themePreset: 'romantic',
          themeTokens: {
            '--btn-radius': '0.625rem',
          },
        }),
      }),
    );
  });

  it('persists themePreset and layout tokens to database', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const req = makeAuthReq({
      ...validConfigData,
      themePreset: 'modern',
      layoutContainerMaxWidth: '72rem',
      layoutGridGap: '2rem',
      layoutCardPadding: '2.5rem',
      layoutBorderRadius: '0.5rem',
    });
    await PUT(req);

    expect(mockPrisma.appConfig.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          themePreset: 'modern',
          layoutContainerMaxWidth: '72rem',
          layoutGridGap: '2rem',
          layoutCardPadding: '2.5rem',
          layoutBorderRadius: '0.5rem',
        }),
      }),
    );
  });

  it('persists all three new fields together', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const req = makeAuthReq({
      ...validConfigData,
      faviconUrl: '/uploads/favicon.ico',
      ogImageUrl: '/uploads/og.jpg',
      seoKeywords: 'custom keyword one, custom keyword two',
    });
    await PUT(req);

    expect(mockPrisma.appConfig.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          faviconUrl: '/uploads/favicon.ico',
          ogImageUrl: '/uploads/og.jpg',
          seoKeywords: 'custom keyword one, custom keyword two',
        }),
      }),
    );
  });

  it('calls revalidatePath("/", "layout") after successful update', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const req = makeAuthReq(validConfigData);
    await PUT(req);

    expect(mockRevalidatePath).toHaveBeenCalledWith('/', 'layout');
  });

  it('returns 400 for invalid latitude', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const req = makeAuthReq({
      ...validConfigData,
      latitude: 'not-a-number',
    });
    const res = await PUT(req);

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/Invalid coordinate format/);
  });

  it('returns 400 for invalid longitude', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const req = makeAuthReq({
      ...validConfigData,
      longitude: 'bad-coord',
    });
    const res = await PUT(req);

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/Invalid coordinate format/);
  });

  it('returns 400 when ogImageUrl or faviconUrl contains parent traversal or backslashes', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    for (const badUrl of [
      '/../canary-outside-public.svg',
      '/%2e%2e/canary-outside-public.svg',
      '/images\\og.svg',
      '/images/og.svg\0',
    ]) {
      const req = makeAuthReq({
        ...validConfigData,
        ogImageUrl: badUrl,
      });
      const res = await PUT(req);
      expect(res.status).toBe(400);
    }
    expect(mockPrisma.appConfig.update).not.toHaveBeenCalled();
  });

  it('does not call revalidatePath when update fails with invalid coordinates', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const req = makeAuthReq({
      ...validConfigData,
      latitude: 'invalid-coord',
    });
    await PUT(req);

    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });

  it('returns 500 when prisma update throws', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.appConfig.update as jest.Mock).mockRejectedValue(
      new Error('DB connection failed'),
    );

    const req = makeAuthReq(validConfigData);
    const res = await PUT(req);

    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.error).toBe('DB connection failed');
  });

  it('does not call revalidatePath when prisma throws', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.appConfig.update as jest.Mock).mockRejectedValue(
      new Error('DB error'),
    );

    const req = makeAuthReq(validConfigData);
    await PUT(req);

    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });

  it('returns the masked admin config and saves sanitized snapshot on success', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const savedRecord = {
      ...updatedConfig,
      subdomain: null,
      brandMonogram: 'A&T',
      brandLogoUrl: null,
      brandLogoAlt: null,
      heroImageUrl: null,
      heroImageAlt: null,
      brandWatermarkUrl: null,
      brandWatermarkAlt: null,
      badgeGraphicUrl: null,
      badgeGraphicAlt: null,
      rsvpOpen: false,
      rsvpDeadlineDate: '2026-08-15',
      rsvpGracePeriodHours: 48,
      rsvpClosedMessage: 'RSVPs closed',
      emailProvider: 'smtp',
      smtpHost: 'smtp.stored.example.com',
      smtpPort: 587,
      smtpUser: 'mailer',
      smtpPass: 'stored-smtp-pass',
      smtpFrom: 'invites@example.com',
      smtpSecure: true,
      resendApiKey: 're_stored_secret',
      resendFrom: 'resend@example.com',
      sendgridApiKey: 'SG.stored_secret',
      sendgridFrom: 'sendgrid@example.com',
      smsProvider: 'twilio',
      twilioAccountSid: 'AC_STORED',
      twilioAuthToken: 'stored-twilio-token',
      twilioFromNumber: '+15551234567',
      broadcastBatchSize: 75,
      broadcastBatchDelayMs: 750,
      shippingRecipientName: 'Alex & Taylor',
      shippingAddressLine1: '100 Maple St',
      shippingAddressLine2: 'Apt 4B',
      shippingCity: 'Chicago',
      shippingState: 'IL',
      shippingZip: '60601',
      shippingCountry: 'USA',
      shippingPhone: '555-0199',
      shippingDeliveryNotes: 'Leave with concierge',
      defaultPaymentHandleType: 'Venmo',
      defaultPaymentHandle: '@alex-taylor',
    };
    (mockPrisma.appConfig.update as jest.Mock).mockResolvedValue(savedRecord);

    const req = makeAuthReq(validConfigData);
    const res = await PUT(req);

    expect(res.status).toBe(200);
    const parsedSaved = AppConfigSchema.parse(savedRecord);
    expect(sanitizeAppConfigForBackup).toHaveBeenCalledWith(parsedSaved);
    expect(toAdminAppConfig).toHaveBeenCalledWith(parsedSaved);

    const json = await res.json();
    expect(json.data.hasSmtpPass).toBe(true);
    expect(json.data.hasTwilioAuthToken).toBe(true);
    expect(json.data.smtpPass).toBeUndefined();
    expect(json.data.twilioAuthToken).toBeUndefined();

    const snapshotCall = (mockPrisma.snapshotVersion.create as jest.Mock).mock
      .calls[0][0];
    const snapData = snapshotCall.data.data;
    expect(Object.keys(snapData).sort()).toEqual(
      [...APP_CONFIG_BACKUP_KEYS].sort(),
    );
    expect(snapData.twilioAccountSid).toBe('AC_STORED');
    expect(snapData.rsvpGracePeriodHours).toBe(48);
    expect(snapData.shippingRecipientName).toBe('Alex & Taylor');
    expect(snapData.defaultPaymentHandle).toBe('@alex-taylor');

    for (const secretKey of APP_CONFIG_SECRET_KEYS) {
      expect(snapData[secretKey]).toBeUndefined();
    }
    for (const virtualKey of [
      'multisiteEnabled',
      'isRsvpOpen',
      'typographyScale',
      'spacingScale',
      'borderTreatment',
      'brandDimensions',
      'brandLogoWidth',
      'brandLogoHeight',
      'brandHeroHeight',
      'brandWatermarkWidth',
      'brandWatermarkOpacity',
      'brandBadgeSize',
    ]) {
      expect(snapData[virtualKey]).toBeUndefined();
    }
  });

  it('preserves stored secrets when password inputs are blank and rotates when provided', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'global',
      subdomain: null,
      smtpPass: 'existing-smtp-pass',
      resendApiKey: 'existing-resend-key',
      sendgridApiKey: 'existing-sendgrid-key',
      twilioAuthToken: 'existing-twilio-token',
    });

    const req = makeAuthReq({
      ...validConfigData,
      smtpPass: '',
      resendApiKey: '   ',
      sendgridApiKey: 'SG.rotated_key',
      // twilioAuthToken omitted
    });
    const res = await PUT(req);

    expect(res.status).toBe(200);
    expect(mockPrisma.appConfig.update).toHaveBeenCalledWith({
      where: { id: 'global' },
      data: expect.objectContaining({
        smtpPass: 'existing-smtp-pass',
        resendApiKey: 'existing-resend-key',
        sendgridApiKey: 'SG.rotated_key',
        twilioAuthToken: 'existing-twilio-token',
      }),
    });
  });

  it('clears stored smtpPass when smtpHost changes or TLS/STARTTLS does not apply without a new password, while keeping it when normalized smtpHost matches', async () => {
    mockIsAdminRequest.mockResolvedValue(true);

    // 1. Changing smtpHost with blank smtpPass must clear existing.smtpPass
    (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'global',
      subdomain: null,
      smtpHost: 'smtp.mailgun.org',
      smtpPort: 587,
      smtpSecure: false,
      smtpPass: 'existing-smtp-pass',
    });
    const hostChangedReq = makeAuthReq({
      ...validConfigData,
      smtpHost: 'smtp.attacker.example.com',
      smtpPort: 587,
      smtpSecure: false,
      smtpPass: '',
    });
    const hostChangedRes = await PUT(hostChangedReq);
    expect(hostChangedRes.status).toBe(200);
    expect(mockPrisma.appConfig.update).toHaveBeenLastCalledWith({
      where: { id: 'global' },
      data: expect.objectContaining({
        smtpHost: 'smtp.attacker.example.com',
        smtpPass: '',
      }),
    });

    // 2. Matching normalized smtpHost (case/whitespace) on STARTTLS port 587 preserves existing.smtpPass
    (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'global',
      subdomain: null,
      smtpHost: 'smtp.mailgun.org',
      smtpPort: 587,
      smtpSecure: false,
      smtpPass: 'existing-smtp-pass',
    });
    const sameHostReq = makeAuthReq({
      ...validConfigData,
      smtpHost: '  SMTP.MAILGUN.ORG  ',
      smtpPort: 587,
      smtpSecure: false,
      smtpPass: '   ',
    });
    const sameHostRes = await PUT(sameHostReq);
    expect(sameHostRes.status).toBe(200);
    expect(mockPrisma.appConfig.update).toHaveBeenLastCalledWith({
      where: { id: 'global' },
      data: expect.objectContaining({
        smtpPass: 'existing-smtp-pass',
      }),
    });

    // 3. Downgrading to plain port 25 with smtpSecure: false and blank smtpPass clears existing.smtpPass
    (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'global',
      subdomain: null,
      smtpHost: 'smtp.mailgun.org',
      smtpPort: 587,
      smtpSecure: false,
      smtpPass: 'existing-smtp-pass',
    });
    const plainPort25Req = makeAuthReq({
      ...validConfigData,
      smtpHost: 'smtp.mailgun.org',
      smtpPort: 25,
      smtpSecure: false,
      smtpPass: '',
    });
    const plainPort25Res = await PUT(plainPort25Req);
    expect(plainPort25Res.status).toBe(200);
    expect(mockPrisma.appConfig.update).toHaveBeenLastCalledWith({
      where: { id: 'global' },
      data: expect.objectContaining({
        smtpPort: 25,
        smtpSecure: false,
        smtpPass: '',
      }),
    });

    // 4. Disallowed smtpPort is rejected with 400
    const badPortReq = makeAuthReq({
      ...validConfigData,
      smtpHost: 'smtp.mailgun.org',
      smtpPort: 6379,
    });
    const badPortRes = await PUT(badPortReq);
    expect(badPortRes.status).toBe(400);
  });

  it('persists a valid timezone to database', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const req = makeAuthReq({
      ...validConfigData,
      timezone: 'Europe/Paris',
    });
    await PUT(req);

    expect(mockPrisma.appConfig.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          timezone: 'Europe/Paris',
        }),
      }),
    );
  });

  it('returns 400 and does not save when an invalid timezone is provided', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const req = makeAuthReq({
      ...validConfigData,
      timezone: 'Invalid/Timezone_Name',
    });
    const res = await PUT(req);

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/Invalid standard IANA timezone identifier/);
    expect(mockPrisma.appConfig.update).not.toHaveBeenCalled();
  });
});

describe('Single-Site Default Architecture (MULTISITE_ENABLED=false)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsAdminRequest.mockResolvedValue(true);
    process.env.MULTISITE_ENABLED = 'false';
  });

  it('GET with list=true returns only canonical global profile in single-site mode', async () => {
    mockGetAppConfig.mockResolvedValue(updatedConfig as any);
    const req = new NextRequest(
      'http://localhost/api/admin/settings?list=true',
      {
        headers: { cookie: 'admin_auth=valid-token' },
      },
    );
    const res = await GET(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toHaveLength(1);
    expect(mockGetAppConfig).toHaveBeenCalledWith('global');
  });

  it('GET with id passes global to getAppConfig in single-site mode', async () => {
    mockGetAppConfig.mockResolvedValue(updatedConfig as any);
    const req = new NextRequest(
      'http://localhost/api/admin/settings?id=profile-1',
      {
        headers: { cookie: 'admin_auth=valid-token' },
      },
    );
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(mockGetAppConfig).toHaveBeenCalledWith('global');
  });

  it('POST /api/admin/settings rejects profile creation when multisite is disabled', async () => {
    const req = new NextRequest('http://localhost/api/admin/settings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie: 'admin_auth=valid-token' },
      body: JSON.stringify({
        brideName: 'StagingBride',
        groomName: 'StagingGroom',
        subdomain: 'staging',
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/Multi-site features are disabled/);
  });
});

describe('Multi-Profile Routing and Settings API (MULTISITE_ENABLED=true)', () => {
  let originalMultisite: string | undefined;

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsAdminRequest.mockResolvedValue(true);
    originalMultisite = process.env.MULTISITE_ENABLED;
    process.env.MULTISITE_ENABLED = 'true';
  });

  afterEach(() => {
    process.env.MULTISITE_ENABLED = originalMultisite;
  });

  it('GET with list=true lists all profiles', async () => {
    const mockConfigs = [
      {
        ...updatedConfig,
        id: 'global',
        partner1Name: 'Abby',
        partner2Name: 'Fred',
        brideName: 'Abby',
      },
      {
        ...updatedConfig,
        id: 'profile-1',
        partner1Name: 'Staging',
        partner2Name: 'Test',
        brideName: 'Staging',
        subdomain: 'staging',
      },
    ];
    const mockFindMany = jest
      .spyOn(prisma.appConfig, 'findMany')
      .mockResolvedValue(mockConfigs as any);

    const req = new NextRequest(
      'http://localhost/api/admin/settings?list=true',
      {
        headers: { cookie: 'admin_auth=valid-token' },
      },
    );
    const res = await GET(req);

    if (res.status !== 200) {
      console.log('GET list error:', await res.json());
    }

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toHaveLength(2);
    expect(json.data[1].subdomain).toBe('staging');
    mockFindMany.mockRestore();
  });

  it('GET with id fetches a specific profile', async () => {
    mockGetAppConfig.mockResolvedValue(updatedConfig as any);
    const req = new NextRequest(
      'http://localhost/api/admin/settings?id=profile-1',
      {
        headers: { cookie: 'admin_auth=valid-token' },
      },
    );
    const res = await GET(req);

    expect(res.status).toBe(200);
    expect(mockGetAppConfig).toHaveBeenCalledWith('profile-1');
  });

  it('POST /api/admin/settings creates a new profile', async () => {
    const mockCreate = jest
      .spyOn(prisma.appConfig, 'create')
      .mockResolvedValue({
        ...updatedConfig,
        id: 'profile-new',
        partner1Name: 'StagingBride',
        partner2Name: 'StagingGroom',
        brideName: 'StagingBride',
        groomName: 'StagingGroom',
        subdomain: 'staging',
        weddingDate: new Date(),
        baseUrl: 'https://example.com',
      } as any);

    const req = new NextRequest('http://localhost/api/admin/settings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie: 'admin_auth=valid-token' },
      body: JSON.stringify({
        partner1Name: 'StagingBride',
        partner2Name: 'StagingGroom',
        subdomain: 'staging',
      }),
    });
    const res = await POST(req);

    if (res.status !== 200) {
      console.log('POST error:', await res.json());
    }

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.subdomain).toBe('staging');
    expect(mockCreate).toHaveBeenCalled();
    mockCreate.mockRestore();
  });

  it('POST /api/admin/settings fails if subdomain is already in use', async () => {
    const mockFindUnique = jest
      .spyOn(prisma.appConfig, 'findUnique')
      .mockResolvedValue({
        id: 'existing-profile',
        subdomain: 'staging',
      } as any);

    const req = new NextRequest('http://localhost/api/admin/settings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie: 'admin_auth=valid-token' },
      body: JSON.stringify({
        brideName: 'NewBride',
        groomName: 'NewGroom',
        subdomain: 'staging',
      }),
    });
    const res = await POST(req);

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/already in use/);
    mockFindUnique.mockRestore();
  });
});

describe('toAppConfigDbPayload mapper', () => {
  it('correctly maps validated UpdateAppConfigSchema outputs into standard DB payload structure', () => {
    const rawData = {
      partner1Name: 'Alex',
      partner2Name: 'Jordan',
      brideName: 'Alex',
      groomName: 'Jordan',
      weddingDate: '2026-09-15T12:00:00.000Z',
      baseUrl: 'https://wedding.example',
      venueName: 'Grand Hall',
      venueAddress: '123 Main St',
      venueCity: 'Austin',
      venueState: 'TX',
      venueZip: '78701',
      latitude: 30.2672,
      longitude: -97.7431,
      storyText: 'Our story...',
      venueDescription: 'Beautiful venue',
      travelAdvice: 'Fly to AUS',
      heroTitle: 'Welcome',
      heroSubtitle: 'Join us',
      seoTitle: 'Alex & Jordan Wedding',
      seoDescription: 'Wedding details',
      faviconUrl: '/favicon.ico',
      ogImageUrl: '/og.jpg',
      seoKeywords: 'wedding, austin',
      colorPrimary: '#123456',
      colorSecondary: '#654321',
      timezone: 'America/Chicago',
      showCountdown: true,
      showAddToCalendar: true,
      subdomain: '',
    };

    const parsed = UpdateAppConfigSchema.parse(rawData);
    const dbPayload = toAppConfigDbPayload(parsed);

    expect(dbPayload).toEqual({
      partner1Name: 'Alex',
      partner2Name: 'Jordan',
      brideName: 'Alex',
      groomName: 'Jordan',
      subdomain: null,
      weddingDate: new Date('2026-09-15T12:00:00.000Z'),
      baseUrl: 'https://wedding.example',
      venueName: 'Grand Hall',
      venueAddress: '123 Main St',
      venueCity: 'Austin',
      venueState: 'TX',
      venueZip: '78701',
      latitude: 30.2672,
      longitude: -97.7431,
      storyText: 'Our story...',
      venueDescription: 'Beautiful venue',
      travelAdvice: 'Fly to AUS',
      heroTitle: 'Welcome',
      heroSubtitle: 'Join us',
      seoTitle: 'Alex & Jordan Wedding',
      seoDescription: 'Wedding details',
      faviconUrl: '/favicon.ico',
      ogImageUrl: '/og.jpg',
      brandMonogram: undefined,
      brandLogoUrl: undefined,
      brandLogoAlt: undefined,
      heroImageUrl: undefined,
      heroImageAlt: undefined,
      brandWatermarkUrl: undefined,
      brandWatermarkAlt: undefined,
      badgeGraphicUrl: undefined,
      badgeGraphicAlt: undefined,
      contactEmail: undefined,
      photoAlbumUrl: '',
      seoKeywords: 'wedding, austin',
      colorPrimary: '#123456',
      colorSecondary: '#654321',
      themePreset: 'classic',
      themeTokens: {},
      layoutContainerMaxWidth: '64rem',
      layoutGridGap: '1.5rem',
      layoutCardPadding: '2rem',
      layoutBorderRadius: '1rem',
      modules: DEFAULT_MODULE_CONFIG,
      timezone: 'America/Chicago',
      showCountdown: true,
      showAddToCalendar: true,
      emailProvider: 'smtp',
      smtpHost: '',
      smtpPort: 587,
      smtpUser: '',
      smtpPass: '',
      smtpFrom: '',
      smtpSecure: false,
      resendApiKey: '',
      resendFrom: '',
      sendgridApiKey: '',
      sendgridFrom: '',
      smsProvider: 'none',
      twilioAccountSid: '',
      twilioAuthToken: '',
      twilioFromNumber: '',
      broadcastBatchSize: 50,
      broadcastBatchDelayMs: 500,
    });
  });

  it('preserves non-empty subdomain when provided', () => {
    const rawData = {
      brideName: 'Alex',
      groomName: 'Jordan',
      weddingDate: '2026-09-15T12:00:00.000Z',
      baseUrl: 'https://wedding.example',
      venueName: 'Grand Hall',
      venueAddress: '123 Main St',
      venueCity: 'Austin',
      venueState: 'TX',
      venueZip: '78701',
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
      subdomain: 'alexjordan',
    };

    const parsed = UpdateAppConfigSchema.parse(rawData);
    const dbPayload = toAppConfigDbPayload(parsed);

    expect(dbPayload.subdomain).toBe('alexjordan');
  });

  it('persists, clears, and sanitizes RSVP cutoff date, grace window, manual toggle, and closing message', () => {
    const baseInput = {
      brideName: 'Alex',
      groomName: 'Jordan',
      weddingDate: '2026-09-15T12:00:00.000Z',
      baseUrl: 'https://wedding.example',
      venueName: 'Grand Hall',
      venueAddress: '123 Main St',
      venueCity: 'Austin',
      venueState: 'TX',
      venueZip: '78701',
      latitude: 0,
      longitude: 0,
      storyText: '',
      venueDescription: '',
      travelAdvice: '',
      heroTitle: '',
      heroSubtitle: '',
      seoTitle: '',
      seoDescription: '',
      faviconUrl: '/favicon.ico',
      ogImageUrl: '/og.jpg',
      seoKeywords: '',
    };

    const parsed = UpdateAppConfigSchema.parse({
      ...baseInput,
      rsvpOpen: false,
      rsvpDeadlineDate: '2026-08-15',
      rsvpGracePeriodHours: 48,
      rsvpClosedMessage:
        '<img src=x onerror=alert(1)>Please email hosts@wedding.example',
    });
    const dbPayload = toAppConfigDbPayload(parsed);

    expect(dbPayload.rsvpOpen).toBe(false);
    expect(dbPayload.rsvpDeadlineDate).toBe('2026-08-15');
    expect(dbPayload.rsvpGracePeriodHours).toBe(48);
    expect(dbPayload.rsvpClosedMessage).toBe(
      'Please email hosts@wedding.example',
    );

    // Clearing cutoff date with null or empty string normalizes to ''
    const cleared = toAppConfigDbPayload(
      UpdateAppConfigSchema.parse({
        ...baseInput,
        rsvpDeadlineDate: null,
        rsvpGracePeriodHours: '0',
      }),
    );
    expect(cleared.rsvpDeadlineDate).toBe('');
    expect(cleared.rsvpGracePeriodHours).toBe(0);

    // Rejects unsupported grace period hours
    expect(() =>
      UpdateAppConfigSchema.parse({
        ...baseInput,
        rsvpGracePeriodHours: 10,
      }),
    ).toThrow(/Grace period must be 0, 12, 24, 48, 72, or 168 hours/i);
  });

  it('validates minimal profile creation payload via CreateAppConfigProfileSchema in POST /api/admin/settings', async () => {
    const prevMultisite = process.env.MULTISITE_ENABLED;
    process.env.MULTISITE_ENABLED = 'true';
    try {
      mockIsAdminRequest.mockResolvedValue(true);
      (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValueOnce(
        null,
      );
      (mockPrisma.appConfig.create as jest.Mock).mockResolvedValueOnce({
        ...updatedConfig,
        id: 'profile-custom',
        subdomain: 'custom-site',
        brandMonogram: null,
        brandLogoUrl: null,
        brandLogoAlt: null,
        heroImageUrl: null,
        heroImageAlt: null,
        brandWatermarkUrl: null,
        brandWatermarkAlt: null,
        badgeGraphicUrl: null,
        badgeGraphicAlt: null,
      });

      const parsedMinimal = CreateAppConfigProfileSchema.parse({
        id: 'profile-custom',
      });
      expect(parsedMinimal.id).toBe('profile-custom');
      expect(parsedMinimal.venueName).toBe('TBD Venue');
      expect(parsedMinimal.partner1Name).toBe('Partner 1');
      expect(parsedMinimal.partner2Name).toBe('Partner 2');

      const req = new NextRequest('http://localhost/api/admin/settings', {
        method: 'POST',
        headers: {
          cookie: 'admin_auth=valid-token',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          id: 'profile-custom',
          subdomain: 'custom-site',
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(mockPrisma.appConfig.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            id: 'profile-custom',
            subdomain: 'custom-site',
            venueName: 'TBD Venue',
          }),
        }),
      );

      const postSnap = (
        mockPrisma.snapshotVersion.create as jest.Mock
      ).mock.calls.at(-1)?.[0];
      expect(postSnap.data.entityId).toBe('profile-custom');
      expect(Object.keys(postSnap.data.data).sort()).toEqual(
        [...APP_CONFIG_BACKUP_KEYS].sort(),
      );
      for (const secretKey of APP_CONFIG_SECRET_KEYS) {
        expect(postSnap.data.data[secretKey]).toBeUndefined();
      }
      expect(postSnap.data.data.multisiteEnabled).toBeUndefined();
      expect(postSnap.data.data.typographyScale).toBeUndefined();
    } finally {
      process.env.MULTISITE_ENABLED = prevMultisite;
    }
  });

  it('saves all 9 module flags via PUT /api/admin/settings, returns matching values, auto-disables groupGifting when registry is false, and syncs countdown/addToCalendar', async () => {
    mockIsAdminRequest.mockResolvedValue(true);

    const customModulesInput = {
      registry: false,
      groupGifting: true,
      weather: false,
      weddingParty: false,
      attractions: true,
      gallery: false,
      countdown: false,
      addToCalendar: false,
      interactive3D: false,
    };

    const expectedResolvedModules = {
      registry: false,
      groupGifting: false,
      weather: false,
      weddingParty: false,
      attractions: true,
      gallery: false,
      countdown: false,
      addToCalendar: false,
      interactive3D: false,
    };

    (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValueOnce({
      ...updatedConfig,
      id: 'global',
    });
    (mockPrisma.appConfig.update as jest.Mock).mockImplementationOnce(
      async ({ data }) => ({
        ...updatedConfig,
        ...data,
      }),
    );

    const req = makeAuthReq({
      ...validConfigData,
      showCountdown: true,
      showAddToCalendar: true,
      modules: customModulesInput,
    });
    const res = await PUT(req);
    expect(res.status).toBe(200);

    expect(mockPrisma.appConfig.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'global' },
        data: expect.objectContaining({
          modules: expectedResolvedModules,
          showCountdown: false,
          showAddToCalendar: false,
        }),
      }),
    );

    const json = await res.json();
    expect(json.data.modules).toEqual(expectedResolvedModules);
    expect(json.data.showCountdown).toBe(false);
    expect(json.data.showAddToCalendar).toBe(false);
  });
  it('auto-geocodes non-placeholder venue address on PUT when coordinates are (0, 0)', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValueOnce({
      ...updatedConfig,
      id: 'global',
      latitude: 0,
      longitude: 0,
    });
    (mockPrisma.appConfig.update as jest.Mock).mockImplementationOnce(
      async ({ data }) => ({
        ...updatedConfig,
        ...data,
      }),
    );

    const mockGeocode = geocodeBestMatch as jest.MockedFunction<
      typeof geocodeBestMatch
    >;
    mockGeocode.mockClear();
    mockGeocode.mockResolvedValueOnce({
      displayName: '500 Floral Way, Chicago, IL 60611, USA',
      name: 'Botanic Conservatory',
      streetAddress: '500 Floral Way',
      city: 'Chicago',
      state: 'IL',
      zip: '60611',
      country: 'USA',
      latitude: 41.8796,
      longitude: -87.6237,
    });

    const req = makeAuthReq({
      ...validConfigData,
      venueName: 'Botanic Conservatory',
      venueAddress: '500 Floral Way',
      venueCity: 'Chicago',
      venueState: 'IL',
      venueZip: '60611',
      latitude: 0,
      longitude: 0,
    });

    const res = await PUT(req);
    expect(res.status).toBe(200);
    expect(mockGeocode).toHaveBeenCalledWith([
      'Botanic Conservatory',
      '500 Floral Way',
      'Chicago',
      'IL',
      '60611',
    ]);
    expect(mockPrisma.appConfig.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          latitude: 41.8796,
          longitude: -87.6237,
        }),
      }),
    );
  });

  it('preserves hidden section title and content in admin settings response and saved snapshot while stripping secrets', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const hiddenFeatures = [
      {
        id: 'story',
        type: 'story',
        title: 'Our Story',
        content: 'Visible story',
        visible: true,
      },
      {
        id: 'custom-hidden',
        type: 'custom',
        title: 'Draft Schedule',
        content: 'Unpublished rehearsal notes',
        visible: false,
      },
    ];

    (mockPrisma.snapshotVersion.create as jest.Mock).mockClear();
    (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValueOnce({
      ...updatedConfig,
      id: 'global',
    });
    (mockPrisma.appConfig.update as jest.Mock).mockResolvedValueOnce({
      ...updatedConfig,
      features: hiddenFeatures,
      smtpPass: 'stored-smtp-secret',
    });

    const req = makeAuthReq(validConfigData);
    const res = await PUT(req);
    expect(res.status).toBe(200);

    const json = await res.json();
    expect(json.data.features).toEqual(hiddenFeatures);
    expect(json.data.smtpPass).toBeUndefined();

    const snapshotCall = (mockPrisma.snapshotVersion.create as jest.Mock).mock
      .calls[0][0];
    expect(snapshotCall.data.data.features).toEqual(hiddenFeatures);
    expect(snapshotCall.data.data.smtpPass).toBeUndefined();
  });

  it('re-geocodes when venue address changes with stale non-zero coordinates and preserves existing valid coordinates on geocode miss', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockGeocode = geocodeBestMatch as jest.MockedFunction<
      typeof geocodeBestMatch
    >;
    mockGeocode.mockClear();

    // 1. Address edited with stale coords -> geocode match updates pin
    (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValueOnce({
      ...updatedConfig,
      id: 'global',
      venueName: 'Old Venue',
      venueAddress: '100 Old Rd',
      venueCity: 'Austin',
      venueState: 'TX',
      venueZip: '78701',
      latitude: 30.2672,
      longitude: -97.7431,
    });
    mockGeocode.mockResolvedValueOnce({
      displayName: 'New Venue, 200 New St, Seattle, WA 98101, USA',
      name: 'New Venue',
      streetAddress: '200 New St',
      city: 'Seattle',
      state: 'WA',
      zip: '98101',
      country: 'USA',
      latitude: 47.6062,
      longitude: -122.3321,
    });

    const matchRes = await PUT(
      makeAuthReq({
        ...validConfigData,
        venueName: 'New Venue',
        venueAddress: '200 New St',
        venueCity: 'Seattle',
        venueState: 'WA',
        venueZip: '98101',
        // Stale coords unchanged
        latitude: 30.2672,
        longitude: -97.7431,
      }),
    );
    expect(matchRes.status).toBe(200);
    expect(mockPrisma.appConfig.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          latitude: 47.6062,
          longitude: -122.3321,
        }),
      }),
    );

    // 2. Address edited -> geocode returns null -> preserves existing valid coordinates instead of writing (0, 0)
    (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValueOnce({
      ...updatedConfig,
      id: 'global',
      venueName: 'New Venue',
      venueAddress: '200 New St',
      venueCity: 'Seattle',
      venueState: 'WA',
      venueZip: '98101',
      latitude: 47.6062,
      longitude: -122.3321,
    });
    mockGeocode.mockResolvedValueOnce(null);

    const missRes = await PUT(
      makeAuthReq({
        ...validConfigData,
        venueName: 'Unmapped Barn',
        venueAddress: '999 Mystery Ln',
        venueCity: 'Nowhere',
        venueState: 'MT',
        venueZip: '59001',
        latitude: 47.6062,
        longitude: -122.3321,
      }),
    );
    expect(missRes.status).toBe(200);
    expect(mockPrisma.appConfig.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          latitude: 47.6062,
          longitude: -122.3321,
        }),
      }),
    );
  });

  it('preserves existing valid coordinates without re-geocoding when only venueName changes, and respects explicit manual coordinate overrides', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockGeocode = geocodeBestMatch as jest.MockedFunction<
      typeof geocodeBestMatch
    >;
    mockGeocode.mockClear();

    // 1. Editing only venueName keeps verified coordinates without calling geocodeBestMatch
    (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValueOnce({
      ...updatedConfig,
      id: 'global',
      venueName: 'Golden Gate Conservatory',
      venueAddress: '100 John F Kennedy Dr',
      venueCity: 'San Francisco',
      venueState: 'CA',
      venueZip: '94118',
      latitude: 37.7749,
      longitude: -122.4194,
    });

    const renameRes = await PUT(
      makeAuthReq({
        ...validConfigData,
        venueName: 'The Conservatory at Golden Gate',
        venueAddress: '100 John F Kennedy Dr',
        venueCity: 'San Francisco',
        venueState: 'CA',
        venueZip: '94118',
        latitude: 37.7749,
        longitude: -122.4194,
      }),
    );
    expect(renameRes.status).toBe(200);
    expect(mockGeocode).not.toHaveBeenCalled();
    expect(mockPrisma.appConfig.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          venueName: 'The Conservatory at Golden Gate',
          latitude: 37.7749,
          longitude: -122.4194,
        }),
      }),
    );

    // 2. Explicit manual coordinate override persists without geocoding
    (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValueOnce({
      ...updatedConfig,
      id: 'global',
      venueName: 'The Conservatory at Golden Gate',
      venueAddress: '100 John F Kennedy Dr',
      venueCity: 'San Francisco',
      venueState: 'CA',
      venueZip: '94118',
      latitude: 37.7749,
      longitude: -122.4194,
    });

    const manualRes = await PUT(
      makeAuthReq({
        ...validConfigData,
        venueName: 'The Conservatory at Golden Gate',
        venueAddress: '200 Manual Override Way',
        venueCity: 'San Francisco',
        venueState: 'CA',
        venueZip: '94118',
        latitude: 37.7726,
        longitude: -122.4602,
      }),
    );
    expect(manualRes.status).toBe(200);
    expect(mockGeocode).not.toHaveBeenCalled();
    expect(mockPrisma.appConfig.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          latitude: 37.7726,
          longitude: -122.4602,
        }),
      }),
    );
  });

  it('preserves existing valid coordinates on PUT when venue address is unchanged and geocoding fails', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockGeocode = geocodeBestMatch as jest.MockedFunction<
      typeof geocodeBestMatch
    >;
    mockGeocode.mockClear();

    (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValueOnce({
      ...updatedConfig,
      id: 'global',
      venueName: 'Lakeside Pavilion',
      venueAddress: '100 Lake Dr',
      venueCity: 'Austin',
      venueState: 'TX',
      venueZip: '78701',
      latitude: 30.2672,
      longitude: -97.7431,
    });
    (mockPrisma.appConfig.update as jest.Mock).mockImplementationOnce(
      async ({ data }) => ({
        ...updatedConfig,
        ...data,
      }),
    );
    mockGeocode.mockResolvedValueOnce(null);

    const res = await PUT(
      makeAuthReq({
        ...validConfigData,
        venueName: 'Lakeside Pavilion',
        venueAddress: '100 Lake Dr',
        venueCity: 'Austin',
        venueState: 'TX',
        venueZip: '78701',
        latitude: 0,
        longitude: 0,
      }),
    );

    expect(res.status).toBe(200);
    expect(mockGeocode).toHaveBeenCalledTimes(1);
    expect(mockPrisma.appConfig.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          latitude: 30.2672,
          longitude: -97.7431,
        }),
      }),
    );
  });

  it('auto-refreshes unmodified starter hero and SEO copy on PUT while preserving custom storyText', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockGeocode = geocodeBestMatch as jest.MockedFunction<
      typeof geocodeBestMatch
    >;
    mockGeocode.mockClear();
    const { synthesizeSetupStarterCopy } = await import('@/lib/setupCopy');
    const oldStarter = synthesizeSetupStarterCopy({
      partner1Name: 'Alice',
      partner2Name: 'Bob',
      weddingDate: '2028-06-20T16:00:00.000Z',
      venueName: 'Old Hall',
      venueCity: 'Austin',
      venueState: 'TX',
    });

    (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValueOnce({
      ...updatedConfig,
      id: 'global',
      partner1Name: 'Alice',
      partner2Name: 'Bob',
      brideName: 'Alice',
      groomName: 'Bob',
      weddingDate: new Date('2028-06-20T16:00:00.000Z'),
      venueName: 'Old Hall',
      venueCity: 'Austin',
      venueState: 'TX',
      heroTitle: oldStarter.heroTitle,
      heroSubtitle: oldStarter.heroSubtitle,
      storyText: 'Our custom story written by hand.',
      seoTitle: oldStarter.seoTitle,
      seoDescription: oldStarter.seoDescription,
    });
    mockGeocode.mockResolvedValueOnce(null);

    const req = makeAuthReq({
      ...validConfigData,
      partner1Name: 'Clara',
      partner2Name: 'Bob',
      brideName: 'Clara',
      groomName: 'Bob',
      weddingDate: '2028-06-20T16:00:00.000Z',
      venueName: 'Botanical Hall',
      venueCity: 'Seattle',
      venueState: 'WA',
      heroTitle: oldStarter.heroTitle,
      heroSubtitle: oldStarter.heroSubtitle,
      storyText: 'Our custom story written by hand.',
      seoTitle: oldStarter.seoTitle,
      seoDescription: oldStarter.seoDescription,
    });

    const res = await PUT(req);
    expect(res.status).toBe(200);
    expect(mockPrisma.appConfig.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          heroTitle: 'Clara & Bob',
          heroSubtitle: expect.stringContaining('Botanical Hall in Seattle, WA'),
          storyText: 'Our custom story written by hand.',
          seoTitle: "Clara & Bob's Wedding",
          seoDescription: expect.stringContaining('Botanical Hall in Seattle, WA'),
        }),
      }),
    );
  });

  it('persists validated scene3dConfig on PUT and includes it in the audit snapshot', async () => {
    jest.clearAllMocks();
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValueOnce(updatedConfig);
    const customScene3d = {
      schemaVersion: 1 as const,
      asset: 'interlocked-rings' as const,
      lightingPreset: 'golden-hour-garden' as const,
      backdrop: 'blush-velvet' as const,
      material: { metalness: 0.7, roughness: 0.25, envMapIntensity: 1.4 },
      extrusion: { depth: 1.5, bevelEnabled: true, bevelSegments: 6 },
    };
    (mockPrisma.appConfig.update as jest.Mock).mockResolvedValueOnce({
      ...updatedConfig,
      scene3dConfig: customScene3d,
    });

    const req = makeAuthReq({
      ...validConfigData,
      scene3dConfig: customScene3d,
    });
    const res = await PUT(req);

    expect(res.status).toBe(200);
    expect(mockPrisma.appConfig.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          scene3dConfig: customScene3d,
        }),
      }),
    );
    const snapshotCall = (mockPrisma.snapshotVersion.create as jest.Mock).mock.calls[0][0];
    expect(snapshotCall.data.data.scene3dConfig).toEqual(customScene3d);
  });

  it('migrates incoming legacy --3d-* tokens into canonical scene3dConfig and strips --3d-* from themeTokens on PUT', async () => {
    jest.clearAllMocks();
    mockIsAdminRequest.mockResolvedValue(true);
    const existingScene3d = {
      schemaVersion: 1 as const,
      asset: 'interlocked-rings' as const,
      material: { metalness: 0.7 },
    };
    const expectedMerged = {
      schemaVersion: 1 as const,
      asset: 'interlocked-rings' as const,
      material: { metalness: 0.35 },
    };
    (mockPrisma.appConfig.findUnique as jest.Mock).mockResolvedValueOnce({
      ...updatedConfig,
      scene3dConfig: existingScene3d,
    });
    (mockPrisma.appConfig.update as jest.Mock).mockResolvedValueOnce({
      ...updatedConfig,
      themeTokens: { '--btn-radius': '0.5rem' },
      scene3dConfig: expectedMerged,
    });

    const req = makeAuthReq({
      ...validConfigData,
      themeTokens: { '--btn-radius': '0.5rem', '--3d-metalness': '0.35' },
    });
    const res = await PUT(req);

    expect(res.status).toBe(200);
    expect(mockPrisma.appConfig.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          themeTokens: { '--btn-radius': '0.5rem' },
          scene3dConfig: expectedMerged,
        }),
      }),
    );
  });

  it('returns 400 on PUT when scene3dConfig violates budgets or includes unsafe keys', async () => {
    jest.clearAllMocks();
    mockIsAdminRequest.mockResolvedValue(true);
    for (const badScene3d of [
      { schemaVersion: 1, extrusion: { bevelSegments: 50 } },
      { schemaVersion: 1, material: { metalness: 1.5 } },
      { schemaVersion: 1, meshUrl: 'https://evil.example/custom.glb' },
      { schemaVersion: 1, fragmentShader: 'void main(){}' },
      { schemaVersion: 1, sceneGraph: [{ id: 'node-1' }] },
    ]) {
      const req = makeAuthReq({
        ...validConfigData,
        scene3dConfig: badScene3d,
      });
      const res = await PUT(req);
      expect(res.status).toBe(400);
    }
    expect(mockPrisma.appConfig.update).not.toHaveBeenCalled();
  });

  it('returns 400 on POST when scene3dConfig is invalid and persists valid scene3dConfig when multisite is enabled', async () => {
    jest.clearAllMocks();
    mockIsAdminRequest.mockResolvedValue(true);
    const prevMultisite = process.env.MULTISITE_ENABLED;
    process.env.MULTISITE_ENABLED = 'true';
    try {
      const badReq = new NextRequest('http://localhost/api/admin/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          partner1Name: 'Alice',
          partner2Name: 'Bob',
          scene3dConfig: {
            schemaVersion: 1,
            extrusion: { bevelSegments: 99 },
          },
        }),
      });
      const badRes = await POST(badReq);
      expect(badRes.status).toBe(400);
      expect(mockPrisma.appConfig.create).not.toHaveBeenCalled();

      const validScene3d = {
        schemaVersion: 1 as const,
        asset: 'monogram-medallion' as const,
        backdrop: 'champagne-mist' as const,
        extrusion: { bevelSegments: 4, depth: 1.2 },
      };
      (mockPrisma.appConfig.create as jest.Mock).mockResolvedValueOnce({
        ...updatedConfig,
        id: 'profile-scene3d',
        scene3dConfig: validScene3d,
      });
      const goodReq = new NextRequest('http://localhost/api/admin/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: 'profile-scene3d',
          partner1Name: 'Alice',
          partner2Name: 'Bob',
          scene3dConfig: validScene3d,
        }),
      });
      const goodRes = await POST(goodReq);
      expect(goodRes.status).toBe(200);
      expect(mockPrisma.appConfig.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            scene3dConfig: validScene3d,
          }),
        }),
      );
    } finally {
      if (prevMultisite === undefined) {
        delete process.env.MULTISITE_ENABLED;
      } else {
        process.env.MULTISITE_ENABLED = prevMultisite;
      }
    }
  });
});
