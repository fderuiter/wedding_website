/** @jest-environment node */

import { GET as getVersions } from '../versions/route';
import { POST as restoreVersion } from '../versions/[id]/restore/route';
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { toPublicAppConfig } from '@/lib/config';
import { isAdminRequest } from '@/core/auth/auth.server';

// Mock dependency modules
jest.mock('@/lib/prisma', () => ({
  prisma: {
    snapshotVersion: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      count: jest.fn(),
    },
    appConfig: {
      upsert: jest.fn(),
    },
    contentNode: {
      upsert: jest.fn(),
    },
    weddingPartyMember: {
      upsert: jest.fn(),
    },
    attraction: {
      upsert: jest.fn(),
    },
    registryItem: {
      upsert: jest.fn(),
      findUnique: jest.fn(),
    },
    contributor: {
      upsert: jest.fn(),
    },
    media: {
      upsert: jest.fn(),
      findUnique: jest.fn(),
    },
    invitationCode: {
      upsert: jest.fn(),
      update: jest.fn(),
      findUnique: jest.fn(),
    },
    householdMember: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
      upsert: jest.fn(),
      create: jest.fn(),
    },
    seatingTable: {
      upsert: jest.fn(),
      findUnique: jest.fn(),
    },
    subEvent: {
      upsert: jest.fn(),
      findUnique: jest.fn(),
    },
    subEventAccess: {
      upsert: jest.fn(),
    },
    subEventRsvp: {
      upsert: jest.fn(),
    },
    broadcastMessage: {
      upsert: jest.fn(),
      findUnique: jest.fn(),
    },
    broadcastRecipient: {
      upsert: jest.fn(),
    },
  },
}));

jest.mock('@/lib/config', () => {
  const actual = jest.requireActual('@/lib/config');
  return {
    ...actual,
    toPublicAppConfig: jest.fn((config) => ({ ...config, sanitized: true })),
  };
});

jest.mock('@/core/auth/auth.server', () => ({
  isAdminRequest: jest.fn(),
}));

const mockPrisma = prisma as jest.Mocked<typeof prisma>;
const mockToPublicAppConfig = toPublicAppConfig as jest.MockedFunction<
  typeof toPublicAppConfig
>;
const mockIsAdminRequest = isAdminRequest as jest.MockedFunction<
  typeof isAdminRequest
>;

describe('GET /api/admin/versions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns 401 when unauthenticated', async () => {
    mockIsAdminRequest.mockResolvedValue(false);
    const req = new NextRequest('http://localhost/api/admin/versions', {
      method: 'GET',
    });
    const res = await getVersions(req, {});

    expect(res.status).toBe(401);
  });

  it('returns versions and sanitizes AppConfig versions', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockVersions = [
      {
        id: 'v1',
        entityType: 'AppConfig',
        entityId: 'global',
        data: {
          partner1Name: 'Alice',
          partner2Name: 'Bob',
          brideName: 'Alice',
          groomName: 'Bob',
        },
        createdAt: new Date(),
      },
      {
        id: 'v2',
        entityType: 'ContentNode',
        entityId: 'node-1',
        data: { text: 'Hello' },
        createdAt: new Date(),
      },
    ];
    (mockPrisma.snapshotVersion.count as jest.Mock).mockResolvedValue(2);
    (mockPrisma.snapshotVersion.findMany as jest.Mock).mockResolvedValue(
      mockVersions,
    );

    const req = new NextRequest(
      'http://localhost/api/admin/versions?entityType=AppConfig&entityId=global',
      { method: 'GET' },
    );
    const res = await getVersions(req, {});

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.items[0].data.sanitized).toBe(true);
    expect(json.data.items[1].data).toEqual({ text: 'Hello' });

    expect(mockPrisma.snapshotVersion.findMany).toHaveBeenCalledWith({
      where: { entityType: 'AppConfig', entityId: 'global' },
      orderBy: { createdAt: 'desc' },
      take: 50,
      skip: 0,
    });
  });

  it('strips messaging secrets from AppConfig snapshots via real toPublicAppConfig', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const actualConfig = jest.requireActual('@/lib/config');
    mockToPublicAppConfig.mockImplementationOnce((cfg: any) =>
      actualConfig.toPublicAppConfig(cfg),
    );

    (mockPrisma.snapshotVersion.count as jest.Mock).mockResolvedValue(1);
    (mockPrisma.snapshotVersion.findMany as jest.Mock).mockResolvedValue([
      {
        id: 'v-secrets',
        entityType: 'AppConfig',
        entityId: 'global',
        data: {
          id: 'global',
          partner1Name: 'Casey',
          partner2Name: 'Jordan',
          weddingDate: '2026-06-20T16:00:00.000Z',
          smtpHost: 'smtp.example.invalid',
          smtpUser: 'mailer@example.invalid',
          smtpPass: 'secret-smtp-pass',
          resendApiKey: 're_secret',
          sendgridApiKey: 'SG.secret',
          twilioAccountSid: 'AC_SECRET_SID',
          twilioAuthToken: 'twilio-secret-token',
        },
        createdAt: new Date(),
      },
    ]);

    const req = new NextRequest(
      'http://localhost/api/admin/versions?entityType=AppConfig&entityId=global',
      { method: 'GET' },
    );
    const res = await getVersions(req, {});

    expect(res.status).toBe(200);
    const json = await res.json();
    const itemData = json.data.items[0].data;
    expect(itemData.partner1Name).toBe('Casey');
    expect(new Date(itemData.weddingDate).toISOString()).toBe(
      '2026-06-20T16:00:00.000Z',
    );
    expect(itemData.smtpHost).toBeUndefined();
    expect(itemData.smtpUser).toBeUndefined();
    expect(itemData.smtpPass).toBeUndefined();
    expect(itemData.resendApiKey).toBeUndefined();
    expect(itemData.sendgridApiKey).toBeUndefined();
    expect(itemData.twilioAccountSid).toBeUndefined();
    expect(itemData.twilioAuthToken).toBeUndefined();
  });

  it('preserves hidden section title and content on AppConfig version snapshots while stripping secrets', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const actualConfig = jest.requireActual('@/lib/config');
    mockToPublicAppConfig.mockImplementationOnce((cfg: any) => actualConfig.toPublicAppConfig(cfg));

    const hiddenFeatures = [
      {
        id: 'story',
        type: 'story',
        title: 'Visible Story',
        content: 'Visible content',
        visible: true,
      },
      {
        id: 'custom-draft',
        type: 'custom',
        title: 'Hidden Draft Heading',
        content: 'Hidden draft body copy',
        visible: false,
      },
    ];

    (mockPrisma.snapshotVersion.count as jest.Mock).mockResolvedValue(1);
    (mockPrisma.snapshotVersion.findMany as jest.Mock).mockResolvedValue([
      {
        id: 'v-hidden-features',
        entityType: 'AppConfig',
        entityId: 'global',
        data: {
          id: 'global',
          partner1Name: 'Casey',
          partner2Name: 'Jordan',
          weddingDate: '2026-06-20T16:00:00.000Z',
          baseUrl: 'https://wedding.example',
          venueName: 'Venue',
          venueAddress: '123 Main',
          venueCity: 'Austin',
          venueState: 'TX',
          venueZip: '78701',
          latitude: 30.2672,
          longitude: -97.7431,
          storyText: 'Story',
          venueDescription: 'Venue desc',
          travelAdvice: 'Travel',
          heroTitle: 'Hero',
          heroSubtitle: 'Sub',
          seoTitle: 'SEO',
          seoDescription: 'SEO desc',
          seoKeywords: 'wedding',
          faviconUrl: '/assets/favicon.png',
          ogImageUrl: '/images/placeholder.png',
          smtpPass: 'secret-smtp-pass',
          features: hiddenFeatures,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        createdAt: new Date(),
      },
    ]);

    const req = new NextRequest('http://localhost/api/admin/versions?entityType=AppConfig&entityId=global', { method: 'GET' });
    const res = await getVersions(req, {});

    expect(res.status).toBe(200);
    const json = await res.json();
    const itemData = json.data.items[0].data;
    expect(itemData.smtpPass).toBeUndefined();
    expect(itemData.features).toEqual(hiddenFeatures);
  });

  it('masks contributor email addresses and personal identifiers when includeData=true is requested', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockVersions = [
      {
        id: 'v-contrib',
        entityType: 'Contributor',
        entityId: 'c1',
        data: {
          name: 'John Doe',
          email: 'john.doe@example.com',
          phone: '555-0100',
          ssn: '123-45-6789',
          amount: 50,
        },
        createdAt: new Date(),
      },
      {
        id: 'v-reg',
        entityType: 'RegistryItem',
        entityId: 'r1',
        data: {
          name: 'Mixer',
          contributors: [
            {
              name: 'Jane Smith',
              email: 'jane.smith@example.com',
              phoneNumber: '555-0199',
              amount: 100,
            },
          ],
        },
        createdAt: new Date(),
      },
    ];
    (mockPrisma.snapshotVersion.count as jest.Mock).mockResolvedValue(2);
    (mockPrisma.snapshotVersion.findMany as jest.Mock).mockResolvedValue(
      mockVersions,
    );

    const req = new NextRequest(
      'http://localhost/api/admin/versions?includeData=true',
      { method: 'GET' },
    );
    const res = await getVersions(req, {});

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);

    const contribData = json.data.items[0].data;
    expect(contribData.email).not.toBe('john.doe@example.com');
    expect(contribData.email).toContain('***');
    expect(contribData.phone).toBe('[REDACTED]');
    expect(contribData.ssn).toBe('[REDACTED]');

    const regData = json.data.items[1].data;
    expect(regData.contributors[0].email).not.toBe('jane.smith@example.com');
    expect(regData.contributors[0].email).toContain('***');
    expect(regData.contributors[0].phoneNumber).toBe('[REDACTED]');
  });

  it('omits full entity blobs and returns deletion summary payloads on unfiltered timeline requests', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const createdAt = new Date('2026-06-15T10:30:00.000Z');
    (mockPrisma.snapshotVersion.count as jest.Mock).mockResolvedValue(2);
    (mockPrisma.snapshotVersion.findMany as jest.Mock).mockResolvedValue([
      {
        id: 'v-updated',
        entityType: 'AppConfig',
        entityId: 'global',
        author: 'Admin',
        createdAt,
        data: {
          partner1Name: 'Casey',
          smtpPass: 'secret-smtp-pass',
          storyText: 'Large story payload '.repeat(100),
        },
      },
      {
        id: 'v-deleted',
        entityType: 'ContentNode',
        entityId: 'node-deleted',
        author: 'Admin',
        createdAt,
        data: {
          deleted: true,
          previous: {
            title: 'Old FAQ',
            answer: 'Old answer payload '.repeat(100),
          },
        },
      },
    ]);

    const req = new NextRequest(
      'http://localhost/api/admin/versions?page=1&limit=50',
      { method: 'GET' },
    );
    const res = await getVersions(req, {});

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(mockToPublicAppConfig).not.toHaveBeenCalled();
    expect(json.data.items).toEqual([
      {
        id: 'v-updated',
        entityType: 'AppConfig',
        entityId: 'global',
        author: 'Admin',
        createdAt,
        data: {},
        restorable: true,
        summaryLabel: null,
      },
      {
        id: 'v-deleted',
        entityType: 'ContentNode',
        entityId: 'node-deleted',
        author: 'Admin',
        createdAt,
        data: { deleted: true },
        restorable: true,
        summaryLabel: 'Old FAQ',
      },
    ]);
  });

  it('allows omitting full snapshot payloads via includeData=false even when entityId is provided', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.snapshotVersion.count as jest.Mock).mockResolvedValue(1);
    (mockPrisma.snapshotVersion.findMany as jest.Mock).mockResolvedValue([
      {
        id: 'v-entity-summary',
        entityType: 'AppConfig',
        entityId: 'global',
        author: 'Admin',
        createdAt: new Date('2026-06-15T10:30:00.000Z'),
        data: {
          partner1Name: 'Casey',
          smtpPass: 'secret-smtp-pass',
        },
      },
    ]);

    const req = new NextRequest(
      'http://localhost/api/admin/versions?entityType=AppConfig&entityId=global&includeData=false',
      { method: 'GET' },
    );
    const res = await getVersions(req, {});

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(mockToPublicAppConfig).not.toHaveBeenCalled();
    expect(json.data.items[0].data).toEqual({});
  });

  it('projects metadata and deletion status via $queryRaw without calling findMany when $queryRaw is available', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockQueryRaw = jest.fn().mockResolvedValue([
      {
        id: 'v-sql-1',
        entityType: 'RegistryItem',
        entityId: 'reg-1',
        author: 'Admin',
        createdAt: '2026-06-18T14:00:00.000Z',
        isDeleted: false,
      },
      {
        id: 'v-sql-2',
        entityType: 'InvitationCode',
        entityId: 'inv-2',
        author: 'Admin',
        createdAt: new Date('2026-06-18T13:00:00.000Z'),
        isDeleted: true,
      },
    ]);
    (mockPrisma as unknown as { $queryRaw?: jest.Mock }).$queryRaw = mockQueryRaw;
    (mockPrisma.snapshotVersion.count as jest.Mock).mockResolvedValue(2);

    try {
      const req = new NextRequest(
        'http://localhost/api/admin/versions?page=1&limit=50',
        { method: 'GET' },
      );
      const res = await getVersions(req, {});
      expect(res.status).toBe(200);
      const json = await res.json();

      expect(mockQueryRaw).toHaveBeenCalledTimes(1);
      expect(mockPrisma.snapshotVersion.findMany).not.toHaveBeenCalled();
      expect(mockToPublicAppConfig).not.toHaveBeenCalled();
      expect(json.data.items).toEqual([
        {
          id: 'v-sql-1',
          entityType: 'RegistryItem',
          entityId: 'reg-1',
          author: 'Admin',
          createdAt: new Date('2026-06-18T14:00:00.000Z'),
          data: {},
          restorable: true,
          summaryLabel: null,
        },
        {
          id: 'v-sql-2',
          entityType: 'InvitationCode',
          entityId: 'inv-2',
          author: 'Admin',
          createdAt: new Date('2026-06-18T13:00:00.000Z'),
          data: { deleted: true },
          restorable: true,
          summaryLabel: null,
        },
      ]);
    } finally {
      delete (mockPrisma as unknown as { $queryRaw?: jest.Mock }).$queryRaw;
    }
  });

  it('defaults to limit 50 and page 1 with take 50 and skip 0', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.snapshotVersion.count as jest.Mock).mockResolvedValue(120);
    (mockPrisma.snapshotVersion.findMany as jest.Mock).mockResolvedValue([]);

    const req = new NextRequest('http://localhost/api/admin/versions', {
      method: 'GET',
    });
    const res = await getVersions(req, {});

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.pagination).toEqual({
      total: 120,
      totalCount: 120,
      page: 1,
      currentPage: 1,
      limit: 50,
      pageSize: 50,
      totalPages: 3,
      isPaginated: true,
    });

    expect(mockPrisma.snapshotVersion.findMany).toHaveBeenCalledWith({
      where: {},
      orderBy: { createdAt: 'desc' },
      take: 50,
      skip: 0,
    });
  });

  it('clamps limit to 100 when limit=200 is specified', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.snapshotVersion.count as jest.Mock).mockResolvedValue(150);
    (mockPrisma.snapshotVersion.findMany as jest.Mock).mockResolvedValue([]);

    const req = new NextRequest(
      'http://localhost/api/admin/versions?limit=200',
      { method: 'GET' },
    );
    const res = await getVersions(req, {});

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.pagination.limit).toBe(100);

    expect(mockPrisma.snapshotVersion.findMany).toHaveBeenCalledWith({
      where: {},
      orderBy: { createdAt: 'desc' },
      take: 100,
      skip: 0,
    });
  });

  it('computes correct skip and take for custom page and limit', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.snapshotVersion.count as jest.Mock).mockResolvedValue(60);
    (mockPrisma.snapshotVersion.findMany as jest.Mock).mockResolvedValue([]);

    const req = new NextRequest(
      'http://localhost/api/admin/versions?page=2&limit=20',
      { method: 'GET' },
    );
    const res = await getVersions(req, {});

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.pagination).toEqual({
      total: 60,
      totalCount: 60,
      page: 2,
      currentPage: 2,
      limit: 20,
      pageSize: 20,
      totalPages: 3,
      isPaginated: true,
    });

    expect(mockPrisma.snapshotVersion.findMany).toHaveBeenCalledWith({
      where: {},
      orderBy: { createdAt: 'desc' },
      take: 20,
      skip: 20,
    });
  });
});

describe('POST /api/admin/versions/[id]/restore', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns 401 when unauthenticated', async () => {
    mockIsAdminRequest.mockResolvedValue(false);
    const req = new NextRequest(
      'http://localhost/api/admin/versions/v123/restore',
      { method: 'POST' },
    );
    const res = await restoreVersion(req, {
      params: Promise.resolve({ id: 'v123' }),
    });

    expect(res.status).toBe(401);
  });

  it('returns 404 when version is not found', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValue(
      null,
    );

    const req = new NextRequest(
      'http://localhost/api/admin/versions/v123/restore',
      { method: 'POST' },
    );
    const res = await restoreVersion(req, {
      params: Promise.resolve({ id: 'v123' }),
    });

    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error).toBe('Version not found');
  });

  it('restores AppConfig and creates a rollback snapshot', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockAppConfigSnapshot = {
      partner1Name: 'Alice',
      partner2Name: 'Bob',
      brideName: 'Alice',
      groomName: 'Bob',
      weddingDate: '2026-06-20T00:00:00.000Z',
      baseUrl: 'https://wedding.example.com',
      venueName: 'The Castle',
      latitude: 45.0,
      longitude: -93.0,
      storyText: 'Once upon a time',
      features: ['rsvp'],
    };

    const mockVersion = {
      id: 'v-app-config',
      entityType: 'AppConfig',
      entityId: 'global',
      data: mockAppConfigSnapshot,
    };

    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValue(
      mockVersion,
    );
    (mockPrisma.appConfig.upsert as jest.Mock).mockResolvedValue({});
    (mockPrisma.snapshotVersion.create as jest.Mock).mockResolvedValue({});

    const req = new NextRequest(
      'http://localhost/api/admin/versions/v-app-config/restore',
      { method: 'POST' },
    );
    const res = await restoreVersion(req, {
      params: Promise.resolve({ id: 'v-app-config' }),
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.restoredTo).toBe('v-app-config');

    expect(mockPrisma.appConfig.upsert).toHaveBeenCalledWith({
      where: { id: 'global' },
      update: expect.objectContaining({
        partner1Name: 'Alice',
        partner2Name: 'Bob',
        brideName: 'Alice',
        groomName: 'Bob',
        latitude: 45.0,
        longitude: -93.0,
      }),
      create: expect.objectContaining({
        id: 'global',
        partner1Name: 'Alice',
        partner2Name: 'Bob',
        brideName: 'Alice',
        groomName: 'Bob',
      }),
    });

    expect(mockPrisma.snapshotVersion.create).toHaveBeenCalledWith({
      data: {
        entityType: 'AppConfig',
        entityId: 'global',
        data: mockAppConfigSnapshot,
        author: 'Admin (Rollback)',
      },
    });
  });

  it('preserves AppConfig modules alongside showCountdown and showAddToCalendar during snapshot restore', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockAppConfigSnapshot = {
      partner1Name: 'Alice',
      partner2Name: 'Bob',
      weddingDate: '2026-06-20T00:00:00.000Z',
      baseUrl: 'https://wedding.example.com',
      venueName: 'The Castle',
      showCountdown: false,
      showAddToCalendar: true,
      modules: {
        registry: false,
        groupGifting: true,
        guestPasscode: false,
        weather: false,
        weddingParty: true,
        attractions: false,
        gallery: false,
        countdown: false,
        addToCalendar: true,
        interactive3D: false,
      },
    };

    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'v-app-modules',
      entityType: 'AppConfig',
      entityId: 'global',
      data: mockAppConfigSnapshot,
    });
    (mockPrisma.appConfig.upsert as jest.Mock).mockResolvedValueOnce({});
    (mockPrisma.snapshotVersion.create as jest.Mock).mockResolvedValueOnce({});

    const req = new NextRequest(
      'http://localhost/api/admin/versions/v-app-modules/restore',
      { method: 'POST' },
    );
    const res = await restoreVersion(req, {
      params: Promise.resolve({ id: 'v-app-modules' }),
    });
    expect(res.status).toBe(200);

    const expectedModules = {
      registry: false,
      groupGifting: false,
      weather: false,
      weddingParty: true,
      attractions: false,
      gallery: false,
      countdown: false,
      addToCalendar: true,
      interactive3D: false,
    };

    expect(mockPrisma.appConfig.upsert).toHaveBeenCalledWith({
      where: { id: 'global' },
      update: expect.objectContaining({
        modules: expectedModules,
        showCountdown: false,
        showAddToCalendar: true,
      }),
      create: expect.objectContaining({
        id: 'global',
        modules: expectedModules,
        showCountdown: false,
        showAddToCalendar: true,
      }),
    });
  });

  it('restores ContentNode successfully', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockContentSnapshot = {
      type: 'text-block',
      tags: ['hero'],
      data: { body: 'Hello world' },
    };

    const mockVersion = {
      id: 'v-content',
      entityType: 'ContentNode',
      entityId: 'hero-block',
      data: mockContentSnapshot,
    };

    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValue(
      mockVersion,
    );
    (mockPrisma.contentNode.upsert as jest.Mock).mockResolvedValue({});

    const req = new NextRequest(
      'http://localhost/api/admin/versions/v-content/restore',
      { method: 'POST' },
    );
    const res = await restoreVersion(req, {
      params: Promise.resolve({ id: 'v-content' }),
    });

    expect(res.status).toBe(200);
    expect(mockPrisma.contentNode.upsert).toHaveBeenCalledWith({
      where: { id: 'hero-block' },
      update: mockContentSnapshot,
      create: { id: 'hero-block', ...mockContentSnapshot },
    });
  });

  it('restores WeddingPartyMember successfully', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockMemberSnapshot = {
      name: 'Best Man',
      role: 'Groomsman',
      bio: 'Best friend',
      photoId: 'photo-1',
      link: 'https://link.com',
      order: 1,
    };

    const mockVersion = {
      id: 'v-member',
      entityType: 'WeddingPartyMember',
      entityId: 'member-1',
      data: mockMemberSnapshot,
    };

    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValue(
      mockVersion,
    );
    (mockPrisma.weddingPartyMember.upsert as jest.Mock).mockResolvedValue({});

    const req = new NextRequest(
      'http://localhost/api/admin/versions/v-member/restore',
      { method: 'POST' },
    );
    const res = await restoreVersion(req, {
      params: Promise.resolve({ id: 'v-member' }),
    });

    expect(res.status).toBe(200);
    expect(mockPrisma.weddingPartyMember.upsert).toHaveBeenCalledWith({
      where: { id: 'member-1' },
      update: mockMemberSnapshot,
      create: { id: 'member-1', ...mockMemberSnapshot },
    });
  });

  it('restores Attraction successfully', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockAttractionSnapshot = {
      name: 'Grand Canyon',
      description: 'Big hole',
      imageId: 'img-123',
      category: 'Sightseeing',
      website: 'https://nps.gov',
      directions: 'Go west',
      latitude: 36.0544,
      longitude: -112.1401,
      isVisible: true,
    };

    const mockVersion = {
      id: 'v-attr',
      entityType: 'Attraction',
      entityId: 'attr-1',
      data: mockAttractionSnapshot,
    };

    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValue(
      mockVersion,
    );
    (mockPrisma.attraction.upsert as jest.Mock).mockResolvedValue({});

    const req = new NextRequest(
      'http://localhost/api/admin/versions/v-attr/restore',
      { method: 'POST' },
    );
    const res = await restoreVersion(req, {
      params: Promise.resolve({ id: 'v-attr' }),
    });

    expect(res.status).toBe(200);
    expect(mockPrisma.attraction.upsert).toHaveBeenCalledWith({
      where: { id: 'attr-1' },
      update: mockAttractionSnapshot,
      create: { id: 'attr-1', ...mockAttractionSnapshot },
    });
  });

  it('restores RegistryItem successfully', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockRegistrySnapshot = {
      itemType: 'PHYSICAL',
      paymentHandleType: null,
      paymentHandle: null,
      name: 'Kitchen Mixer',
      description: 'For baking',
      category: 'Home',
      price: 299.99,
      imageId: 'mixer-img',
      vendorUrl: 'https://vendor.com/mixer',
      quantity: 1,
      isGroupGift: true,
      isMostWanted: false,
      displayOrder: 0,
      purchased: false,
      purchaserName: 'Bob',
      amountContributed: 50.0,
    };

    const mockVersion = {
      id: 'v-reg',
      entityType: 'RegistryItem',
      entityId: 'reg-mixer',
      data: mockRegistrySnapshot,
    };

    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValue(
      mockVersion,
    );
    (mockPrisma.registryItem.upsert as jest.Mock).mockResolvedValue({});

    const req = new NextRequest(
      'http://localhost/api/admin/versions/v-reg/restore',
      { method: 'POST' },
    );
    const res = await restoreVersion(req, {
      params: Promise.resolve({ id: 'v-reg' }),
    });

    expect(res.status).toBe(200);
    expect(mockPrisma.registryItem.upsert).toHaveBeenCalledWith({
      where: { id: 'reg-mixer' },
      update: mockRegistrySnapshot,
      create: { id: 'reg-mixer', ...mockRegistrySnapshot },
    });
  });

  it('restores legacy RegistryItem successfully resolving fallbacks', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockLegacyRegistrySnapshot = {
      legacy_name: 'Legacy Mixer',
      title: 'Old Title',
      itemName: 'Old Name',
      legacy_description: 'Legacy details',
      details: 'Old Details',
      legacy_category: 'Legacy Group',
      group: 'Old Group',
      legacy_price: 199.99,
      cost: 150,
      priceAmount: 160,
      legacy_imageId: 'legacy-img',
      mediaId: 'old-media',
      legacy_vendorUrl: 'https://legacy-vendor.com',
      legacy_quantity: 2,
      qty: 3,
      itemCount: 4,
      legacy_isGroupGift: true,
      purchased: true,
      purchaserName: 'Alice',
      amountContributed: 40.0,
    };

    const mockVersion = {
      id: 'v-legacy-reg',
      entityType: 'RegistryItem',
      entityId: 'reg-legacy-mixer',
      data: mockLegacyRegistrySnapshot,
    };

    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValue(
      mockVersion,
    );
    (mockPrisma.registryItem.upsert as jest.Mock).mockResolvedValue({});

    const req = new NextRequest(
      'http://localhost/api/admin/versions/v-legacy-reg/restore',
      { method: 'POST' },
    );
    const res = await restoreVersion(req, {
      params: Promise.resolve({ id: 'v-legacy-reg' }),
    });

    expect(res.status).toBe(200);
    const expectedTranslatedData = {
      itemType: 'PHYSICAL',
      paymentHandleType: null,
      paymentHandle: null,
      name: 'Legacy Mixer',
      description: 'Legacy details',
      category: 'Legacy Group',
      price: 199.99,
      imageId: 'legacy-img',
      vendorUrl: 'https://legacy-vendor.com',
      quantity: 2,
      isGroupGift: true,
      isMostWanted: false,
      displayOrder: 0,
      purchased: true,
      purchaserName: 'Alice',
      amountContributed: 40.0,
    };
    expect(mockPrisma.registryItem.upsert).toHaveBeenCalledWith({
      where: { id: 'reg-legacy-mixer' },
      update: expectedTranslatedData,
      create: { id: 'reg-legacy-mixer', ...expectedTranslatedData },
    });
  });

  it('restores registry items with alternative older custom fields', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockOlderSnapshot = {
      title: 'Old Title',
      details: 'Old Details',
      group: 'Old Group',
      cost: 150,
      mediaId: 'old-media',
      qty: 3,
    };

    const mockVersion = {
      id: 'v-older-reg',
      entityType: 'RegistryItem',
      entityId: 'reg-older-mixer',
      data: mockOlderSnapshot,
    };

    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValue(
      mockVersion,
    );
    (mockPrisma.registryItem.upsert as jest.Mock).mockResolvedValue({});

    const req = new NextRequest(
      'http://localhost/api/admin/versions/v-older-reg/restore',
      { method: 'POST' },
    );
    const res = await restoreVersion(req, {
      params: Promise.resolve({ id: 'v-older-reg' }),
    });

    expect(res.status).toBe(200);
    const expectedTranslatedData = {
      itemType: 'PHYSICAL',
      paymentHandleType: null,
      paymentHandle: null,
      name: 'Old Title',
      description: 'Old Details',
      category: 'Old Group',
      price: 150,
      imageId: 'old-media',
      vendorUrl: null,
      quantity: 3,
      isGroupGift: false,
      isMostWanted: false,
      displayOrder: 0,
      purchased: false,
      purchaserName: undefined,
      amountContributed: 0,
    };
    expect(mockPrisma.registryItem.upsert).toHaveBeenCalledWith({
      where: { id: 'reg-older-mixer' },
      update: expectedTranslatedData,
      create: { id: 'reg-older-mixer', ...expectedTranslatedData },
    });
  });

  it('restores Contributor successfully', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockContributorSnapshot = {
      name: 'Charlie Brown',
      email: 'charlie@brown.com',
      isPlusOne: false,
      amount: 100.0,
      date: '2026-06-15T12:00:00.000Z',
      registryItemId: 'reg-mixer',
    };

    const mockVersion = {
      id: 'v-contrib',
      entityType: 'Contributor',
      entityId: 'contrib-1',
      data: mockContributorSnapshot,
    };

    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValue(
      mockVersion,
    );
    (mockPrisma.contributor.upsert as jest.Mock).mockResolvedValue({});

    const req = new NextRequest(
      'http://localhost/api/admin/versions/v-contrib/restore',
      { method: 'POST' },
    );
    const res = await restoreVersion(req, {
      params: Promise.resolve({ id: 'v-contrib' }),
    });

    expect(res.status).toBe(200);
    expect(mockPrisma.contributor.upsert).toHaveBeenCalledWith({
      where: { id: 'contrib-1' },
      update: expect.objectContaining({
        name: 'Charlie Brown',
        amount: 100.0,
      }),
      create: expect.objectContaining({
        id: 'contrib-1',
        name: 'Charlie Brown',
      }),
    });
  });

  it('restores Media successfully', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockMediaSnapshot = {
      url: 'https://images.com/sunset.jpg',
      altText: 'A beautiful sunset',
      isDecorative: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    };

    const mockVersion = {
      id: 'v-media',
      entityType: 'Media',
      entityId: 'media-sunset',
      data: mockMediaSnapshot,
    };

    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValue(
      mockVersion,
    );
    (mockPrisma.media.upsert as jest.Mock).mockResolvedValue({});

    const req = new NextRequest(
      'http://localhost/api/admin/versions/v-media/restore',
      { method: 'POST' },
    );
    const res = await restoreVersion(req, {
      params: Promise.resolve({ id: 'v-media' }),
    });

    expect(res.status).toBe(200);
    expect(mockPrisma.media.upsert).toHaveBeenCalledWith({
      where: { id: 'media-sunset' },
      update: {
        url: 'https://images.com/sunset.jpg',
        altText: 'A beautiful sunset',
        isDecorative: false,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-02T00:00:00.000Z'),
      },
      create: {
        id: 'media-sunset',
        url: 'https://images.com/sunset.jpg',
        altText: 'A beautiful sunset',
        isDecorative: false,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-02T00:00:00.000Z'),
      },
    });
  });

  it('throws 400 bad request for unsupported entity type', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockVersion = {
      id: 'v-unsupported',
      entityType: 'UnsupportedType',
      entityId: 'unsupported-id',
      data: {},
    };

    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValue(
      mockVersion,
    );

    const req = new NextRequest(
      'http://localhost/api/admin/versions/v-unsupported/restore',
      { method: 'POST' },
    );
    const res = await restoreVersion(req, {
      params: Promise.resolve({ id: 'v-unsupported' }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error).toBe('Unsupported entity type');
  });

  it('preserves brand media, layout tokens, and non-secret delivery settings without overwriting omitted secrets on AppConfig rollback', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const fullAppConfigSnapshot = {
      partner1Name: 'Alex',
      partner2Name: 'Taylor',
      contactEmail: 'couple@example.com',
      brandMonogram: 'A&T',
      brandLogoUrl: '/images/logo.svg',
      brandLogoAlt: 'Couple Logo',
      heroImageUrl: '/images/hero.jpg',
      heroImageAlt: 'Sunset portrait',
      brandWatermarkUrl: '/images/watermark.svg',
      brandWatermarkAlt: 'Watermark',
      badgeGraphicUrl: '/images/badge.svg',
      badgeGraphicAlt: 'Crest',
      layoutContainerMaxWidth: '72rem',
      layoutGridGap: '2rem',
      layoutCardPadding: '2.5rem',
      layoutBorderRadius: '0.75rem',
      emailProvider: 'smtp',
      smtpHost: 'smtp.example.com',
      smtpPort: 587,
      smtpUser: 'mailer',
      smtpPass: '',
      twilioAccountSid: 'AC_RESTORED',
      twilioAuthToken: '',
    };

    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValue({
      id: 'v-app-full',
      entityType: 'AppConfig',
      entityId: 'global',
      data: fullAppConfigSnapshot,
    });
    (mockPrisma.appConfig.upsert as jest.Mock).mockResolvedValue({});

    const req = new NextRequest(
      'http://localhost/api/admin/versions/v-app-full/restore',
      { method: 'POST' },
    );
    const res = await restoreVersion(req, {
      params: Promise.resolve({ id: 'v-app-full' }),
    });

    expect(res.status).toBe(200);
    const upsertArg = (mockPrisma.appConfig.upsert as jest.Mock).mock
      .calls[0][0];
    expect(upsertArg.update).toMatchObject({
      contactEmail: 'couple@example.com',
      brandMonogram: 'A&T',
      brandLogoUrl: '/images/logo.svg',
      brandLogoAlt: 'Couple Logo',
      heroImageUrl: '/images/hero.jpg',
      heroImageAlt: 'Sunset portrait',
      brandWatermarkUrl: '/images/watermark.svg',
      brandWatermarkAlt: 'Watermark',
      badgeGraphicUrl: '/images/badge.svg',
      badgeGraphicAlt: 'Crest',
      layoutContainerMaxWidth: '72rem',
      layoutGridGap: '2rem',
      layoutCardPadding: '2.5rem',
      layoutBorderRadius: '0.75rem',
      emailProvider: 'smtp',
      smtpHost: 'smtp.example.com',
      twilioAccountSid: 'AC_RESTORED',
    });
    expect(upsertArg.update.smtpPass).toBeUndefined();
    expect(upsertArg.update.twilioAuthToken).toBeUndefined();
  });

  it('restores all 15 previously omitted AppConfig columns, preserves omitted keys as undefined on update, and strips secrets from rollback audit snapshots', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const completeSnapshot = {
      partner1Name: 'Riley',
      partner2Name: 'Morgan',
      rsvpOpen: false,
      rsvpDeadlineDate: '2026-09-01',
      rsvpGracePeriodHours: 72,
      rsvpClosedMessage:
        '<img src=x onerror=alert(1)><b>RSVPs are now closed</b>',
      shippingRecipientName: 'Riley & Morgan',
      shippingAddressLine1: '500 Lake Shore Dr',
      shippingAddressLine2: 'Suite 1200',
      shippingCity: 'Chicago',
      shippingState: 'IL',
      shippingZip: '60611',
      shippingCountry: 'United States',
      shippingPhone: '312-555-0142',
      shippingDeliveryNotes: 'Deliver to front desk',
      defaultPaymentHandleType: 'PayPal',
      defaultPaymentHandle: 'riley-morgan',
      smtpPass: '',
      resendApiKey: '   ',
      twilioAuthToken: 'legacy-leaked-secret',
    };

    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'v-app-15cols',
      entityType: 'AppConfig',
      entityId: 'global',
      data: completeSnapshot,
    });
    (mockPrisma.appConfig.upsert as jest.Mock).mockResolvedValueOnce({});
    (mockPrisma.snapshotVersion.create as jest.Mock).mockResolvedValueOnce({});

    const res = await restoreVersion(
      new NextRequest(
        'http://localhost/api/admin/versions/v-app-15cols/restore',
        {
          method: 'POST',
        },
      ),
      { params: Promise.resolve({ id: 'v-app-15cols' }) },
    );
    expect(res.status).toBe(200);

    const upsertArg = (mockPrisma.appConfig.upsert as jest.Mock).mock
      .calls[0][0];
    expect(upsertArg.update).toMatchObject({
      rsvpOpen: false,
      rsvpDeadlineDate: '2026-09-01',
      rsvpGracePeriodHours: 72,
      rsvpClosedMessage: 'RSVPs are now closed',
      shippingRecipientName: 'Riley & Morgan',
      shippingAddressLine1: '500 Lake Shore Dr',
      shippingAddressLine2: 'Suite 1200',
      shippingCity: 'Chicago',
      shippingState: 'IL',
      shippingZip: '60611',
      shippingCountry: 'United States',
      shippingPhone: '312-555-0142',
      shippingDeliveryNotes: 'Deliver to front desk',
      defaultPaymentHandleType: 'PayPal',
      defaultPaymentHandle: 'riley-morgan',
      twilioAuthToken: 'legacy-leaked-secret',
    });
    expect(upsertArg.update.smtpPass).toBeUndefined();
    expect(upsertArg.update.resendApiKey).toBeUndefined();
    expect(upsertArg.update.smtpHost).toBeUndefined();
    expect(upsertArg.update.venueName).toBeUndefined();

    const auditSnapCall = (mockPrisma.snapshotVersion.create as jest.Mock).mock
      .calls[0][0];
    expect(auditSnapCall.data.author).toBe('Admin (Rollback)');
    expect(auditSnapCall.data.data.smtpPass).toBeUndefined();
    expect(auditSnapCall.data.data.resendApiKey).toBeUndefined();
    expect(auditSnapCall.data.data.twilioAuthToken).toBeUndefined();
  });

  it('preserves hotel block details on Attraction and thank-you metadata on Contributor rollback', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.media.findUnique as jest.Mock).mockResolvedValue({
      id: 'img-hotel',
    });
    (mockPrisma.invitationCode.findUnique as jest.Mock).mockResolvedValue({
      id: 'inv-guest-1',
    });
    (mockPrisma.registryItem.findUnique as jest.Mock).mockResolvedValue({
      id: 'reg-1',
    });
    (mockPrisma.attraction.upsert as jest.Mock).mockResolvedValue({});
    (mockPrisma.contributor.upsert as jest.Mock).mockResolvedValue({});

    const hotelSnapshot = {
      name: 'Harbor Hotel',
      description: 'Room block venue',
      imageId: 'img-hotel',
      category: 'Hotel',
      website: 'https://harbor.example.com',
      directions: 'Downtown waterfront',
      latitude: 41.88,
      longitude: -87.62,
      isVisible: true,
      promoCode: 'WED2026',
      bookingUrl: 'https://harbor.example.com/book',
      roomRate: '$189/night',
      cutoffDate: '2026-08-01',
      shuttleInfo: 'Shuttle departs at 4:15 PM',
      isSample: false,
    };

    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'v-hotel',
      entityType: 'Attraction',
      entityId: 'attr-hotel',
      data: hotelSnapshot,
    });

    const attrRes = await restoreVersion(
      new NextRequest('http://localhost/api/admin/versions/v-hotel/restore', {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: 'v-hotel' }) },
    );
    expect(attrRes.status).toBe(200);
    expect(mockPrisma.attraction.upsert).toHaveBeenCalledWith({
      where: { id: 'attr-hotel' },
      update: hotelSnapshot,
      create: { id: 'attr-hotel', ...hotelSnapshot },
    });

    const contributorSnapshot = {
      name: 'Jordan Lee',
      email: 'jordan@example.com',
      isPlusOne: false,
      amount: 150,
      coverFee: true,
      feeAmount: 4.5,
      message: 'Congratulations!',
      date: '2026-06-15T12:00:00.000Z',
      thankYouStatus: 'Sent',
      thankYouSentAt: '2026-06-20T15:00:00.000Z',
      thankYouNote: 'Thank you for your generous gift!',
      stripePaymentIntentId: 'pi_test_123',
      stripeChargeId: 'ch_test_123',
      transactionTimestamp: '2026-06-15T12:00:05.000Z',
      confirmationEmailSentAt: '2026-06-15T12:01:00.000Z',
      alertEmailSentAt: '2026-06-15T12:01:30.000Z',
      retailerOrderNumber: 'ORD-98765',
      carrier: 'UPS',
      trackingNumber: '1Z999AA10123456784',
      registryItemId: 'reg-1',
      invitationCodeId: 'inv-guest-1',
      registryItem: { id: 'reg-1', name: 'Espresso Machine' },
      invitationCode: { id: 'inv-guest-1', code: 'GUEST1' },
    };

    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'v-contrib-full',
      entityType: 'Contributor',
      entityId: 'contrib-full',
      data: contributorSnapshot,
    });

    const contribRes = await restoreVersion(
      new NextRequest(
        'http://localhost/api/admin/versions/v-contrib-full/restore',
        { method: 'POST' },
      ),
      { params: Promise.resolve({ id: 'v-contrib-full' }) },
    );
    expect(contribRes.status).toBe(200);
    const contribUpsertArg = (mockPrisma.contributor.upsert as jest.Mock).mock
      .calls[0][0];
    expect(contribUpsertArg).toEqual({
      where: { id: 'contrib-full' },
      update: expect.objectContaining({
        coverFee: true,
        feeAmount: 4.5,
        message: 'Congratulations!',
        thankYouStatus: 'Sent',
        thankYouSentAt: new Date('2026-06-20T15:00:00.000Z'),
        thankYouNote: 'Thank you for your generous gift!',
        stripePaymentIntentId: 'pi_test_123',
        stripeChargeId: 'ch_test_123',
        transactionTimestamp: new Date('2026-06-15T12:00:05.000Z'),
        confirmationEmailSentAt: new Date('2026-06-15T12:01:00.000Z'),
        alertEmailSentAt: new Date('2026-06-15T12:01:30.000Z'),
        retailerOrderNumber: 'ORD-98765',
        carrier: 'UPS',
        trackingNumber: '1Z999AA10123456784',
        registryItemId: 'reg-1',
        invitationCodeId: 'inv-guest-1',
      }),
      create: expect.objectContaining({
        id: 'contrib-full',
        confirmationEmailSentAt: new Date('2026-06-15T12:01:00.000Z'),
        alertEmailSentAt: new Date('2026-06-15T12:01:30.000Z'),
        retailerOrderNumber: 'ORD-98765',
        carrier: 'UPS',
        trackingNumber: '1Z999AA10123456784',
        registryItemId: 'reg-1',
        invitationCodeId: 'inv-guest-1',
      }),
    });
    expect(contribUpsertArg.update.registryItem).toBeUndefined();
    expect(contribUpsertArg.update.invitationCode).toBeUndefined();
  });

  it('restores InvitationCode, SeatingTable, SubEvent, SubEventAccess, SubEventRsvp, BroadcastMessage, and BroadcastRecipient versions', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.seatingTable.findUnique as jest.Mock).mockResolvedValue({
      id: 'table-1',
    });
    (mockPrisma.invitationCode.findUnique as jest.Mock).mockResolvedValue({
      id: 'inv-1',
    });
    (mockPrisma.invitationCode.upsert as jest.Mock).mockResolvedValue({});
    (mockPrisma.seatingTable.upsert as jest.Mock).mockResolvedValue({});
    (mockPrisma.subEvent.upsert as jest.Mock).mockResolvedValue({});
    (mockPrisma.subEventAccess.upsert as jest.Mock).mockResolvedValue({});
    (mockPrisma.subEventRsvp.upsert as jest.Mock).mockResolvedValue({});
    (mockPrisma.broadcastMessage.upsert as jest.Mock).mockResolvedValue({});
    (mockPrisma.broadcastRecipient.upsert as jest.Mock).mockResolvedValue({});

    const cases = [
      {
        id: 'v-table',
        entityType: 'SeatingTable',
        entityId: 'table-1',
        data: {
          name: 'Head Table',
          shape: 'rectangle',
          capacity: 10,
          x: 50,
          y: 60,
        },
      },
      {
        id: 'v-invite',
        entityType: 'InvitationCode',
        entityId: 'inv-1',
        data: {
          code: 'GUEST01',
          guestName: 'Sam Rivera',
          email: 'sam@example.com',
          dietaryNotes: 'Vegetarian',
          plusOneAllocations: 1,
          partyTags: ['vip'],
          tableId: 'table-1',
          seatNumber: 3,
        },
      },
      {
        id: 'v-subevent',
        entityType: 'SubEvent',
        entityId: 'se-1',
        data: {
          title: 'Welcome Reception',
          description: 'Drinks on the terrace',
          startTime: '2026-09-18T18:00:00.000Z',
          locationName: 'Rooftop',
          isPrivate: true,
        },
      },
      {
        id: 'v-access',
        entityType: 'SubEventAccess',
        entityId: 'sea-1',
        data: { subEventId: 'se-1', invitationCodeId: 'inv-1' },
      },
      {
        id: 'v-rsvp',
        entityType: 'SubEventRsvp',
        entityId: 'rsvp-1',
        data: {
          subEventId: 'se-1',
          invitationCodeId: 'inv-1',
          status: 'attending',
          plusOneCount: 1,
        },
      },
      {
        id: 'v-bcast',
        entityType: 'BroadcastMessage',
        entityId: 'bm-1',
        data: {
          channel: 'EMAIL',
          subject: 'Reminder',
          body: 'Doors open at 6 PM',
          status: 'SENT',
        },
      },
      {
        id: 'v-recip',
        entityType: 'BroadcastRecipient',
        entityId: 'br-1',
        data: {
          broadcastId: 'bm-1',
          invitationCodeId: 'inv-1',
          guestName: 'Sam Rivera',
          destination: 'sam@example.com',
          status: 'SENT',
        },
      },
    ];

    for (const versionCase of cases) {
      (
        mockPrisma.snapshotVersion.findUnique as jest.Mock
      ).mockResolvedValueOnce(versionCase);
      const res = await restoreVersion(
        new NextRequest(
          `http://localhost/api/admin/versions/${versionCase.id}/restore`,
          { method: 'POST' },
        ),
        { params: Promise.resolve({ id: versionCase.id }) },
      );
      expect(res.status).toBe(200);
    }

    expect(mockPrisma.seatingTable.upsert).toHaveBeenCalledTimes(1);
    expect(mockPrisma.invitationCode.upsert).toHaveBeenCalledTimes(1);
    expect(mockPrisma.subEvent.upsert).toHaveBeenCalledTimes(1);
    expect(mockPrisma.subEventAccess.upsert).toHaveBeenCalledTimes(1);
    expect(mockPrisma.subEventRsvp.upsert).toHaveBeenCalledTimes(1);
    expect(mockPrisma.broadcastMessage.upsert).toHaveBeenCalledTimes(1);
    expect(mockPrisma.broadcastRecipient.upsert).toHaveBeenCalledTimes(1);
  });

  it('restores Contributor postal address and thankYouEmailSentAt fields from snapshots', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.registryItem.findUnique as jest.Mock).mockResolvedValueOnce({ id: 'item-1' });
    (mockPrisma.invitationCode.findUnique as jest.Mock).mockResolvedValueOnce({ id: 'inv-1' });
    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'v-contrib-addr',
      entityType: 'Contributor',
      entityId: 'contrib-addr-1',
      data: {
        name: 'Restored Donor',
        email: 'donor@example.com',
        addressLine1: '500 Market St',
        addressLine2: 'Suite 200',
        city: 'San Francisco',
        state: 'CA',
        zipCode: '94105',
        country: 'USA',
        amount: 200,
        status: 'CONFIRMED',
        thankYouStatus: 'Sent',
        thankYouSentAt: '2026-06-22T12:00:00.000Z',
        thankYouEmailSentAt: '2026-06-22T12:05:00.000Z',
        thankYouNote: 'Thank you so much!',
        date: '2026-06-20T12:00:00.000Z',
        registryItemId: 'item-1',
        invitationCodeId: 'inv-1',
      },
    });

    const res = await restoreVersion(
      new NextRequest('http://localhost/api/admin/versions/v-contrib-addr/restore', {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: 'v-contrib-addr' }) }
    );

    expect(res.status).toBe(200);
    expect(mockPrisma.contributor.upsert).toHaveBeenCalledWith({
      where: { id: 'contrib-addr-1' },
      update: expect.objectContaining({
        addressLine1: '500 Market St',
        addressLine2: 'Suite 200',
        city: 'San Francisco',
        state: 'CA',
        zipCode: '94105',
        country: 'USA',
        thankYouEmailSentAt: new Date('2026-06-22T12:05:00.000Z'),
        invitationCodeId: 'inv-1',
      }),
      create: expect.objectContaining({
        id: 'contrib-addr-1',
        addressLine1: '500 Market St',
        city: 'San Francisco',
        thankYouEmailSentAt: new Date('2026-06-22T12:05:00.000Z'),
      }),
    });
  });

  it('rejects unsafe URLs, invalid theme/layout tokens, and malformed AppConfig fields during version restore', async () => {
    mockIsAdminRequest.mockResolvedValue(true);

    const invalidCases = [
      {
        id: 'v-bad-app-baseurl',
        entityType: 'AppConfig',
        entityId: 'global',
        data: {
          partner1Name: 'Alice',
          partner2Name: 'Bob',
          baseUrl: 'javascript:alert(1)',
        },
      },
      {
        id: 'v-bad-app-tokens',
        entityType: 'AppConfig',
        entityId: 'global',
        data: {
          partner1Name: 'Alice',
          partner2Name: 'Bob',
          themeTokens: { '--card-bg': 'url(https://evil.example/bg.png)' },
        },
      },
      {
        id: 'v-bad-app-preset',
        entityType: 'AppConfig',
        entityId: 'global',
        data: {
          partner1Name: 'Alice',
          partner2Name: 'Bob',
          themePreset: 'nonexistent-preset',
        },
      },
      {
        id: 'v-bad-app-layout',
        entityType: 'AppConfig',
        entityId: 'global',
        data: {
          partner1Name: 'Alice',
          partner2Name: 'Bob',
          layoutContainerMaxWidth: '100px; color: red',
        },
      },
      {
        id: 'v-bad-member-link',
        entityType: 'WeddingPartyMember',
        entityId: 'member-bad',
        data: {
          name: 'Best Man',
          role: 'Groomsman',
          bio: 'Bio',
          link: 'javascript:alert(1)',
        },
      },
      {
        id: 'v-bad-attr-website',
        entityType: 'Attraction',
        entityId: 'attr-bad',
        data: {
          name: 'Hotel',
          description: 'Desc',
          category: 'Hotel',
          website: 'javascript:alert(1)',
          directions: 'North',
          latitude: 40,
          longitude: -74,
        },
      },
      {
        id: 'v-bad-attr-booking',
        entityType: 'Attraction',
        entityId: 'attr-bad-book',
        data: {
          name: 'Hotel',
          description: 'Desc',
          category: 'Hotel',
          website: 'https://hotel.example.com',
          bookingUrl: '//evil.example.com/phish',
          directions: 'North',
          latitude: 40,
          longitude: -74,
        },
      },
      {
        id: 'v-bad-reg-vendor',
        entityType: 'RegistryItem',
        entityId: 'reg-bad',
        data: {
          name: 'Toaster',
          description: '2-slice',
          category: 'Kitchen',
          price: 50,
          imageId: 'img-1',
          quantity: 1,
          vendorUrl: 'javascript:alert(1)',
        },
      },
      {
        id: 'v-bad-reg-legacy-vendor',
        entityType: 'RegistryItem',
        entityId: 'reg-bad-legacy',
        data: {
          legacy_name: 'Legacy Toaster',
          legacy_description: '2-slice',
          legacy_category: 'Kitchen',
          legacy_price: 50,
          legacy_imageId: 'img-1',
          legacy_quantity: 1,
          legacy_vendorUrl: 'data:text/html,<script>alert(1)</script>',
        },
      },
    ];

    for (const invalidCase of invalidCases) {
      (
        mockPrisma.snapshotVersion.findUnique as jest.Mock
      ).mockResolvedValueOnce(invalidCase);
      const res = await restoreVersion(
        new NextRequest(
          `http://localhost/api/admin/versions/${invalidCase.id}/restore`,
          { method: 'POST' },
        ),
        { params: Promise.resolve({ id: invalidCase.id }) },
      );
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.success).toBe(false);
    }

    expect(mockPrisma.appConfig.upsert).not.toHaveBeenCalled();
    expect(mockPrisma.weddingPartyMember.upsert).not.toHaveBeenCalled();
    expect(mockPrisma.attraction.upsert).not.toHaveBeenCalled();
    expect(mockPrisma.registryItem.upsert).not.toHaveBeenCalled();
  });

  it('maps AppConfig feature deltas on GET /api/admin/versions?includeData=true and marks merge_duplicates non-restorable with PII-masked summaryLabel', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const createdAt = new Date('2026-06-25T10:00:00.000Z');
    (mockPrisma.snapshotVersion.count as jest.Mock).mockResolvedValue(3);
    (mockPrisma.snapshotVersion.findMany as jest.Mock).mockResolvedValue([
      {
        id: 'v-feature-delta',
        entityType: 'AppConfig',
        entityId: 'global',
        author: 'Admin',
        createdAt,
        data: {
          previous: [{ id: 'registry', enabled: true }],
          current: [{ id: 'registry', enabled: false }, { id: 'photos', enabled: true }],
        },
      },
      {
        id: 'v-merge-dup',
        entityType: 'InvitationCode',
        entityId: 'merge_duplicates',
        author: 'Admin',
        createdAt,
        data: {},
      },
      {
        id: 'v-pii-label',
        entityType: 'BroadcastRecipient',
        entityId: 'rec-1',
        author: 'Admin',
        createdAt,
        data: {
          guestName: 'Contact alice@example.com (555-123-4567)',
        },
      },
    ]);

    const req = new NextRequest(
      'http://localhost/api/admin/versions?entityType=AppConfig&includeData=true',
      { method: 'GET' }
    );
    const res = await getVersions(req, {});
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.data.items[0].data).toEqual({
      features: [{ id: 'registry', enabled: false }, { id: 'photos', enabled: true }],
    });
    expect(json.data.items[0].restorable).toBe(true);
    expect(json.data.items[1].restorable).toBe(false);
    expect(json.data.items[1].summaryLabel).toBe('Merge Duplicate Guests');
    expect(json.data.items[2].summaryLabel).toBe('Contact a***e@example.com ([REDACTED])');
  });

  it('restores legacy ContentNode:Photo snapshots and writes normalized ContentNode rollback snapshot', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValue({
      id: 'v-photo-legacy',
      entityType: 'ContentNode:Photo',
      entityId: 'photo-node-1',
      data: {
        type: 'Photo',
        order: 3,
        isVisible: true,
        data: { url: '/uploads/photo.jpg', title: 'First Dance' },
      },
    });
    (mockPrisma.contentNode.upsert as jest.Mock).mockResolvedValue({
      id: 'photo-node-1',
      type: 'Photo',
      order: 3,
      isVisible: true,
      data: { url: '/uploads/photo.jpg', title: 'First Dance' },
    });

    const res = await restoreVersion(
      new NextRequest('http://localhost/api/admin/versions/v-photo-legacy/restore', {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: 'v-photo-legacy' }) }
    );

    expect(res.status).toBe(200);
    expect(mockPrisma.contentNode.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'photo-node-1' },
      })
    );
    expect(mockPrisma.snapshotVersion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          entityType: 'ContentNode',
          entityId: 'photo-node-1',
        }),
      })
    );
  });

  it('rejects merge_duplicates batch summary restore with HTTP 400', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValue({
      id: 'v-merge-dup',
      entityType: 'InvitationCode',
      entityId: 'merge_duplicates',
      data: { mergedCount: 2 },
    });

    const res = await restoreVersion(
      new NextRequest('http://localhost/api/admin/versions/v-merge-dup/restore', {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: 'v-merge-dup' }) }
    );

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(mockPrisma.invitationCode.upsert).not.toHaveBeenCalled();
  });

  it('preserves SubEvent.attireRules during SubEvent restore', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValue({
      id: 'v-subevent-attire',
      entityType: 'SubEvent',
      entityId: 'sub-1',
      data: {
        title: 'Welcome Dinner',
        description: 'Evening reception',
        attireRules: 'Garden-friendly footwear recommended',
        isPrivate: false,
      },
    });
    (mockPrisma.subEvent.upsert as jest.Mock).mockResolvedValue({
      id: 'sub-1',
      title: 'Welcome Dinner',
      attireRules: 'Garden-friendly footwear recommended',
    });

    const res = await restoreVersion(
      new NextRequest('http://localhost/api/admin/versions/v-subevent-attire/restore', {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: 'v-subevent-attire' }) }
    );

    expect(res.status).toBe(200);
    expect(mockPrisma.subEvent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          attireRules: 'Garden-friendly footwear recommended',
        }),
        create: expect.objectContaining({
          attireRules: 'Garden-friendly footwear recommended',
        }),
      })
    );
  });

  it('restores seating batch deltas (assignBatch, clearTable, undo, repackSeats) and syncs HouseholdMember.seatNumber', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.seatingTable.findUnique as jest.Mock).mockResolvedValue({ id: 'table-1' });
    (mockPrisma.invitationCode.update as jest.Mock).mockResolvedValue({
      id: 'inv-seat-1',
      tableId: 'table-1',
      seatNumber: 4,
    });
    (mockPrisma.householdMember.findMany as jest.Mock).mockResolvedValue([
      { id: 'hm-seat-1', seatNumber: 1 },
      { id: 'hm-seat-2', seatNumber: 2 },
    ]);
    (mockPrisma.householdMember as unknown as { update?: jest.Mock }).update = jest
      .fn()
      .mockResolvedValue({ id: 'hm-seat-1' });

    for (const action of ['assignBatch', 'clearTable', 'undo', 'repackSeats']) {
      (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce({
        id: `v-seat-${action}`,
        entityType: 'InvitationCode',
        entityId: 'inv-seat-1',
        data: {
          action,
          tableId: 'table-1',
          seatNumber: 4,
          plusOneSeatNumbers: [5],
        },
      });

      const res = await restoreVersion(
        new NextRequest(`http://localhost/api/admin/versions/v-seat-${action}/restore`, {
          method: 'POST',
        }),
        { params: Promise.resolve({ id: `v-seat-${action}` }) }
      );

      expect(res.status).toBe(200);
    }

    const hmUpdate = (mockPrisma.householdMember as unknown as { update: jest.Mock }).update;
    expect(hmUpdate).toHaveBeenCalledWith({
      where: { id: 'hm-seat-1' },
      data: { seatNumber: 4 },
    });
    expect(hmUpdate).toHaveBeenCalledWith({
      where: { id: 'hm-seat-2' },
      data: { seatNumber: 5 },
    });
  });

  it('recreates cascade-deleted HouseholdMember rows and syncs seatNumber on InvitationCode restore', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.seatingTable.findUnique as jest.Mock).mockResolvedValue({ id: 'table-2' });
    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValue({
      id: 'v-inv-deleted',
      entityType: 'InvitationCode',
      entityId: 'inv-restored-1',
      data: {
        deleted: true,
        previous: {
          id: 'inv-restored-1',
          code: 'SMITH42',
          guestName: 'Alice Smith',
          householdName: 'Smith Family',
          tableId: 'table-2',
          seatNumber: 3,
          plusOneSeatNumbers: [4],
          members: [
            {
              id: 'hm-1',
              fullName: 'Alice Smith',
              role: 'PRIMARY',
              displayOrder: 0,
              seatNumber: 3,
            },
            {
              id: 'hm-2',
              fullName: 'Bob Smith',
              role: 'PLUS_ONE',
              displayOrder: 1,
              seatNumber: 4,
            },
          ],
        },
      },
    });
    (mockPrisma.invitationCode.upsert as jest.Mock).mockResolvedValue({
      id: 'inv-restored-1',
      code: 'SMITH42',
      tableId: 'table-2',
      seatNumber: 3,
    });
    (mockPrisma.householdMember.findMany as jest.Mock).mockResolvedValue([]);
    (mockPrisma.householdMember.upsert as jest.Mock).mockResolvedValue({ id: 'hm-1' });

    const res = await restoreVersion(
      new NextRequest('http://localhost/api/admin/versions/v-inv-deleted/restore', {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: 'v-inv-deleted' }) }
    );

    expect(res.status).toBe(200);
    expect(mockPrisma.householdMember.upsert).toHaveBeenCalledTimes(2);
    expect(mockPrisma.householdMember.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'hm-1' },
        create: expect.objectContaining({
          id: 'hm-1',
          invitationCodeId: 'inv-restored-1',
          fullName: 'Alice Smith',
          seatNumber: 3,
        }),
      })
    );
    expect(mockPrisma.householdMember.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'hm-2' },
        create: expect.objectContaining({
          id: 'hm-2',
          invitationCodeId: 'inv-restored-1',
          fullName: 'Bob Smith',
          seatNumber: 4,
        }),
      })
    );
  });

  it('rejects AppConfig snapshot restore with HTTP 400 when scene3dConfig is out of bounds or unsafe', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    for (const badScene3d of [
      { schemaVersion: 1, extrusion: { bevelSegments: 42 } },
      { schemaVersion: 1, material: { metalness: 2 } },
      { schemaVersion: 1, meshUrl: 'https://evil.example/model.glb' },
      { schemaVersion: 1, vertexShader: 'void main(){}' },
      { schemaVersion: 1, sceneGraph: [{ type: 'Mesh' }] },
      '{invalid-json',
    ]) {
      (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'v-bad-scene3d',
        entityType: 'AppConfig',
        entityId: 'global',
        data: {
          partner1Name: 'Alice',
          partner2Name: 'Bob',
          scene3dConfig: badScene3d,
        },
      });

      const res = await restoreVersion(
        new NextRequest('http://localhost/api/admin/versions/v-bad-scene3d/restore', {
          method: 'POST',
        }),
        { params: Promise.resolve({ id: 'v-bad-scene3d' }) },
      );

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toMatch(/scene3dConfig/i);
    }
    expect(mockPrisma.appConfig.upsert).not.toHaveBeenCalled();
  });

  it('restores valid AppConfig snapshot scene3dConfig payloads and migrates legacy aliases and --3d-* tokens', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const legacyScene3d = {
      schemaVersion: 1 as const,
      asset: 'heart' as const,
      lightingPreset: 'studio' as const,
      material: { metalness: 0.9, roughness: 0.2 },
      extrusion: { bevelSegments: 5, depth: 1.3 },
    };
    const expectedCanonical = {
      schemaVersion: 1 as const,
      asset: 'extruded-heart' as const,
      lightingPreset: 'candlelight-studio' as const,
      backdrop: 'blush-velvet' as const,
      material: { metalness: 0.9, roughness: 0.2 },
      extrusion: { bevelSegments: 5, depth: 1.3 },
    };
    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'v-good-scene3d',
      entityType: 'AppConfig',
      entityId: 'global',
      data: {
        partner1Name: 'Alice',
        partner2Name: 'Bob',
        themeTokens: {
          '--btn-radius': '0.5rem',
          '--3d-scene-backdrop': 'blush-velvet',
        },
        scene3dConfig: legacyScene3d,
      },
    });
    (mockPrisma.appConfig.upsert as jest.Mock).mockResolvedValueOnce({
      id: 'global',
      scene3dConfig: expectedCanonical,
    });

    const res = await restoreVersion(
      new NextRequest('http://localhost/api/admin/versions/v-good-scene3d/restore', {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: 'v-good-scene3d' }) },
    );

    expect(res.status).toBe(200);
    expect(mockPrisma.appConfig.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'global' },
        update: expect.objectContaining({
          themeTokens: { '--btn-radius': '0.5rem' },
          scene3dConfig: expectedCanonical,
        }),
        create: expect.objectContaining({
          themeTokens: { '--btn-radius': '0.5rem' },
          scene3dConfig: expectedCanonical,
        }),
      }),
    );
  });

  it('projects only id in resolveForeignKeyId across entity restores', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.media.findUnique as jest.Mock).mockResolvedValue({ id: 'media-1' });
    (mockPrisma.invitationCode.findUnique as jest.Mock).mockResolvedValue({ id: 'inv-1' });
    (mockPrisma.registryItem.findUnique as jest.Mock).mockResolvedValue({ id: 'reg-1' });
    (mockPrisma.seatingTable.findUnique as jest.Mock).mockResolvedValue({ id: 'table-1' });
    (mockPrisma.weddingPartyMember.upsert as jest.Mock).mockResolvedValue({});
    (mockPrisma.attraction.upsert as jest.Mock).mockResolvedValue({});
    (mockPrisma.contributor.upsert as jest.Mock).mockResolvedValue({});
    (mockPrisma.invitationCode.upsert as jest.Mock).mockResolvedValue({});
    (mockPrisma.broadcastRecipient.upsert as jest.Mock).mockResolvedValue({});
    (mockPrisma.householdMember.findMany as jest.Mock).mockResolvedValue([]);

    const cases = [
      {
        id: 'v-fk-wpm',
        entityType: 'WeddingPartyMember',
        entityId: 'wpm-1',
        data: { name: 'Best Man', role: 'Groomsman', bio: 'Bio', photoId: 'media-1' },
      },
      {
        id: 'v-fk-attr',
        entityType: 'Attraction',
        entityId: 'attr-1',
        data: {
          name: 'Park',
          description: 'Green',
          imageId: 'media-2',
          category: 'Parks',
          website: 'https://example.com',
          directions: 'North',
          latitude: 40,
          longitude: -74,
        },
      },
      {
        id: 'v-fk-contrib',
        entityType: 'Contributor',
        entityId: 'c-1',
        data: {
          name: 'Donor',
          email: 'donor@example.com',
          amount: 50,
          date: '2026-06-20T00:00:00.000Z',
          invitationCodeId: 'inv-1',
          registryItemId: 'reg-1',
        },
      },
      {
        id: 'v-fk-inv',
        entityType: 'InvitationCode',
        entityId: 'inv-fk-1',
        data: {
          code: 'FKCODE',
          guestName: 'Alex Guest',
          tableId: 'table-1',
        },
      },
      {
        id: 'v-fk-recip',
        entityType: 'BroadcastRecipient',
        entityId: 'br-fk-1',
        data: {
          broadcastId: 'bm-1',
          invitationCodeId: 'inv-2',
          destination: 'guest@example.com',
        },
      },
    ];

    for (const versionCase of cases) {
      (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce(
        versionCase,
      );
      const res = await restoreVersion(
        new NextRequest(
          `http://localhost/api/admin/versions/${versionCase.id}/restore`,
          { method: 'POST' },
        ),
        { params: Promise.resolve({ id: versionCase.id }) },
      );
      expect(res.status).toBe(200);
    }

    expect(mockPrisma.media.findUnique).toHaveBeenCalledWith({
      where: { id: 'media-1' },
      select: { id: true },
    });
    expect(mockPrisma.media.findUnique).toHaveBeenCalledWith({
      where: { id: 'media-2' },
      select: { id: true },
    });
    expect(mockPrisma.invitationCode.findUnique).toHaveBeenCalledWith({
      where: { id: 'inv-1' },
      select: { id: true },
    });
    expect(mockPrisma.registryItem.findUnique).toHaveBeenCalledWith({
      where: { id: 'reg-1' },
      select: { id: true },
    });
    expect(mockPrisma.seatingTable.findUnique).toHaveBeenCalledWith({
      where: { id: 'table-1' },
      select: { id: true },
    });
    expect(mockPrisma.invitationCode.findUnique).toHaveBeenCalledWith({
      where: { id: 'inv-2' },
      select: { id: true },
    });
  });

  it('resolves Contributor invitationCode and registryItem foreign keys concurrently via Promise.all', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'v-contrib-concurrent',
      entityType: 'Contributor',
      entityId: 'contrib-concurrent',
      data: {
        name: 'Parallel Donor',
        email: 'parallel@example.com',
        amount: 75,
        date: '2026-06-20T00:00:00.000Z',
        invitationCodeId: 'inv-parallel',
        registryItemId: 'reg-parallel',
      },
    });
    (mockPrisma.contributor.upsert as jest.Mock).mockResolvedValueOnce({});

    let resolveInv!: (value: { id: string } | null) => void;
    let resolveReg!: (value: { id: string } | null) => void;
    let markInvCalled!: () => void;
    let markRegCalled!: () => void;
    const invCalled = new Promise<void>((resolve) => {
      markInvCalled = resolve;
    });
    const regCalled = new Promise<void>((resolve) => {
      markRegCalled = resolve;
    });
    let invResolved = false;
    let regCalledBeforeInvResolved = false;

    (mockPrisma.invitationCode.findUnique as jest.Mock).mockImplementationOnce(
      () => {
        markInvCalled();
        return new Promise<{ id: string } | null>((resolve) => {
          resolveInv = (value) => {
            invResolved = true;
            resolve(value);
          };
        });
      },
    );
    (mockPrisma.registryItem.findUnique as jest.Mock).mockImplementationOnce(
      () => {
        regCalledBeforeInvResolved = !invResolved;
        markRegCalled();
        return new Promise<{ id: string } | null>((resolve) => {
          resolveReg = resolve;
        });
      },
    );

    const restorePromise = restoreVersion(
      new NextRequest(
        'http://localhost/api/admin/versions/v-contrib-concurrent/restore',
        { method: 'POST' },
      ),
      { params: Promise.resolve({ id: 'v-contrib-concurrent' }) },
    );

    await Promise.all([invCalled, regCalled]);

    expect(mockPrisma.invitationCode.findUnique).toHaveBeenCalledWith({
      where: { id: 'inv-parallel' },
      select: { id: true },
    });
    expect(mockPrisma.registryItem.findUnique).toHaveBeenCalledWith({
      where: { id: 'reg-parallel' },
      select: { id: true },
    });
    expect(regCalledBeforeInvResolved).toBe(true);

    resolveInv({ id: 'inv-parallel' });
    resolveReg(null);

    const res = await restorePromise;
    expect(res.status).toBe(200);
    expect(mockPrisma.contributor.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'contrib-concurrent' },
        update: expect.objectContaining({
          invitationCodeId: 'inv-parallel',
          registryItemId: null,
        }),
      }),
    );
  });

  it('uses createMany for derived HouseholdMember rows when available and projects findMany reads', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockCreateMany = jest.fn().mockResolvedValue({ count: 2 });
    const hmMock = mockPrisma.householdMember as unknown as {
      createMany?: jest.Mock;
    };
    hmMock.createMany = mockCreateMany;

    try {
      (mockPrisma.seatingTable.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'table-derived',
      });
      (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'v-inv-derived',
        entityType: 'InvitationCode',
        entityId: 'inv-derived',
        data: {
          code: 'DERIVED1',
          guestName: 'Alex Morgan',
          email: 'alex@example.com',
          plusOneAllocations: 1,
          plusOneFirstName: 'Sam',
          plusOneLastName: 'Morgan',
          tableId: 'table-derived',
          seatNumber: 1,
          plusOneSeatNumbers: [2],
        },
      });
      (mockPrisma.invitationCode.upsert as jest.Mock).mockResolvedValueOnce({});
      (mockPrisma.householdMember.findMany as jest.Mock).mockResolvedValueOnce([]);

      const res = await restoreVersion(
        new NextRequest(
          'http://localhost/api/admin/versions/v-inv-derived/restore',
          { method: 'POST' },
        ),
        { params: Promise.resolve({ id: 'v-inv-derived' }) },
      );

      expect(res.status).toBe(200);
      expect(mockPrisma.householdMember.findMany).toHaveBeenCalledWith({
        where: { invitationCodeId: 'inv-derived' },
        orderBy: { displayOrder: 'asc' },
        select: { id: true, seatNumber: true },
      });
      expect(mockCreateMany).toHaveBeenCalledTimes(1);
      expect(mockCreateMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            invitationCodeId: 'inv-derived',
            fullName: 'Alex Morgan',
            displayOrder: 0,
            seatNumber: 1,
          }),
          expect.objectContaining({
            invitationCodeId: 'inv-derived',
            fullName: 'Sam Morgan',
            displayOrder: 1,
            seatNumber: 2,
          }),
        ],
      });
      expect(mockPrisma.householdMember.create).not.toHaveBeenCalled();
    } finally {
      delete hmMock.createMany;
    }
  });

  it('batches multi-member restores in a single prisma.$transaction preserving duplicate member ID order', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockTransaction = jest.fn(async (ops: Array<Promise<unknown>>) =>
      Promise.all(ops),
    );
    const prismaWithTx = mockPrisma as unknown as {
      $transaction?: jest.Mock;
    };
    prismaWithTx.$transaction = mockTransaction;

    try {
      (mockPrisma.seatingTable.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'table-batch',
      });
      (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'v-inv-batch-tx',
        entityType: 'InvitationCode',
        entityId: 'inv-batch-tx',
        data: {
          code: 'BATCHTX',
          guestName: 'Alice Smith',
          tableId: 'table-batch',
          seatNumber: 1,
          plusOneSeatNumbers: [2, 3],
          members: [
            { id: 'hm-dup', fullName: 'Alice Initial', seatNumber: 1 },
            { id: 'hm-2', fullName: 'Bob Smith', seatNumber: 2 },
            { id: 'hm-dup', fullName: 'Alice Final', seatNumber: 3 },
          ],
        },
      });
      (mockPrisma.invitationCode.upsert as jest.Mock).mockResolvedValueOnce({});
      (mockPrisma.householdMember.findMany as jest.Mock).mockResolvedValueOnce([]);
      (mockPrisma.householdMember.upsert as jest.Mock).mockImplementation(
        async (args) => args,
      );

      const res = await restoreVersion(
        new NextRequest(
          'http://localhost/api/admin/versions/v-inv-batch-tx/restore',
          { method: 'POST' },
        ),
        { params: Promise.resolve({ id: 'v-inv-batch-tx' }) },
      );

      expect(res.status).toBe(200);
      expect(mockTransaction).toHaveBeenCalledTimes(1);
      const txOps = mockTransaction.mock.calls[0][0];
      expect(txOps).toHaveLength(3);
      expect(mockPrisma.householdMember.upsert).toHaveBeenCalledTimes(3);
      expect(
        (mockPrisma.householdMember.upsert as jest.Mock).mock.calls[0][0],
      ).toMatchObject({
        where: { id: 'hm-dup' },
        update: expect.objectContaining({ fullName: 'Alice Initial', seatNumber: 1 }),
      });
      expect(
        (mockPrisma.householdMember.upsert as jest.Mock).mock.calls[2][0],
      ).toMatchObject({
        where: { id: 'hm-dup' },
        update: expect.objectContaining({ fullName: 'Alice Final', seatNumber: 3 }),
      });
    } finally {
      delete prismaWithTx.$transaction;
    }
  });

  it('executes single household member write directly without prisma.$transaction overhead', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockTransaction = jest.fn(async (ops: Array<Promise<unknown>>) =>
      Promise.all(ops),
    );
    const prismaWithTx = mockPrisma as unknown as {
      $transaction?: jest.Mock;
    };
    prismaWithTx.$transaction = mockTransaction;

    try {
      (mockPrisma.seatingTable.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'table-single',
      });
      (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'v-inv-single',
        entityType: 'InvitationCode',
        entityId: 'inv-single',
        data: {
          code: 'SINGLE1',
          guestName: 'Solo Guest',
          tableId: 'table-single',
          seatNumber: 7,
          members: [{ id: 'hm-solo', fullName: 'Solo Guest', seatNumber: 7 }],
        },
      });
      (mockPrisma.invitationCode.upsert as jest.Mock).mockResolvedValueOnce({});
      (mockPrisma.householdMember.findMany as jest.Mock).mockResolvedValueOnce([]);
      (mockPrisma.householdMember.upsert as jest.Mock).mockResolvedValueOnce({
        id: 'hm-solo',
      });

      const res = await restoreVersion(
        new NextRequest(
          'http://localhost/api/admin/versions/v-inv-single/restore',
          { method: 'POST' },
        ),
        { params: Promise.resolve({ id: 'v-inv-single' }) },
      );

      expect(res.status).toBe(200);
      expect(mockPrisma.householdMember.upsert).toHaveBeenCalledTimes(1);
      expect(mockTransaction).not.toHaveBeenCalled();
    } finally {
      delete prismaWithTx.$transaction;
    }
  });

  it('preserves index alignment for existingMembers and seatSequence when snapshot members contain invalid entries', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockUpdate = jest.fn().mockResolvedValue({});
    const mockTransaction = jest.fn(async (ops: Array<Promise<unknown>>) =>
      Promise.all(ops),
    );
    const prismaWithTx = mockPrisma as unknown as {
      $transaction?: jest.Mock;
    };
    const hmMock = mockPrisma.householdMember as unknown as {
      update?: jest.Mock;
    };
    const prevUpdate = hmMock.update;
    prismaWithTx.$transaction = mockTransaction;
    hmMock.update = mockUpdate;

    try {
      (mockPrisma.seatingTable.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'table-align',
      });
      (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'v-inv-align',
        entityType: 'InvitationCode',
        entityId: 'inv-align',
        data: {
          code: 'ALIGN1',
          guestName: 'Primary Guest',
          tableId: 'table-align',
          seatNumber: 10,
          plusOneSeatNumbers: [11, 12],
          members: [
            null,
            { fullName: 'Second Member' },
            'invalid-entry',
          ],
        },
      });
      (mockPrisma.invitationCode.upsert as jest.Mock).mockResolvedValueOnce({});
      (mockPrisma.householdMember.findMany as jest.Mock).mockResolvedValueOnce([
        { id: 'existing-0', seatNumber: 1 },
        { id: 'existing-1', seatNumber: 2 },
      ]);

      const res = await restoreVersion(
        new NextRequest(
          'http://localhost/api/admin/versions/v-inv-align/restore',
          { method: 'POST' },
        ),
        { params: Promise.resolve({ id: 'v-inv-align' }) },
      );

      expect(res.status).toBe(200);
      expect(mockUpdate).toHaveBeenCalledTimes(1);
      expect(mockUpdate).toHaveBeenCalledWith({
        where: { id: 'existing-1' },
        data: expect.objectContaining({
          fullName: 'Second Member',
          displayOrder: 1,
          seatNumber: 11,
        }),
      });
      expect(mockTransaction).not.toHaveBeenCalled();
    } finally {
      delete prismaWithTx.$transaction;
      if (prevUpdate) {
        hmMock.update = prevUpdate;
      } else {
        delete hmMock.update;
      }
    }
  });

  it('skips household member seat writes when seatNumber values are unchanged and projects findMany on seat deltas', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    const mockUpdate = jest.fn().mockResolvedValue({});
    const mockTransaction = jest.fn(async (ops: Array<Promise<unknown>>) =>
      Promise.all(ops),
    );
    const prismaWithTx = mockPrisma as unknown as {
      $transaction?: jest.Mock;
    };
    const hmMock = mockPrisma.householdMember as unknown as {
      update?: jest.Mock;
    };
    const prevUpdate = hmMock.update;
    prismaWithTx.$transaction = mockTransaction;
    hmMock.update = mockUpdate;

    try {
      (mockPrisma.seatingTable.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'table-same',
      });
      (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'v-seat-noop',
        entityType: 'InvitationCode',
        entityId: 'inv-seat-noop',
        data: {
          action: 'assignSeat',
          tableId: 'table-same',
          seatNumber: 4,
          plusOneSeatNumbers: [5],
        },
      });
      (mockPrisma.invitationCode.update as jest.Mock).mockResolvedValueOnce({});
      (mockPrisma.householdMember.findMany as jest.Mock).mockResolvedValueOnce([
        { id: 'hm-same-1', seatNumber: 4 },
        { id: 'hm-same-2', seatNumber: 5 },
      ]);

      const res = await restoreVersion(
        new NextRequest(
          'http://localhost/api/admin/versions/v-seat-noop/restore',
          { method: 'POST' },
        ),
        { params: Promise.resolve({ id: 'v-seat-noop' }) },
      );

      expect(res.status).toBe(200);
      expect(mockPrisma.householdMember.findMany).toHaveBeenCalledWith({
        where: { invitationCodeId: 'inv-seat-noop' },
        orderBy: { displayOrder: 'asc' },
        select: { id: true, seatNumber: true },
      });
      expect(mockUpdate).not.toHaveBeenCalled();
      expect(mockTransaction).not.toHaveBeenCalled();
    } finally {
      delete prismaWithTx.$transaction;
      if (prevUpdate) {
        hmMock.update = prevUpdate;
      } else {
        delete hmMock.update;
      }
    }
  });

  it('falls back to batched householdMember.create via Promise.all when createMany and $transaction are absent', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    (mockPrisma.seatingTable.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'table-fallback',
    });
    (mockPrisma.snapshotVersion.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'v-inv-fallback',
      entityType: 'InvitationCode',
      entityId: 'inv-fallback',
      data: {
        code: 'FALLBACK1',
        guestName: 'Jordan Taylor',
        plusOneAllocations: 1,
        plusOneFirstName: 'Casey',
        plusOneLastName: 'Taylor',
        tableId: 'table-fallback',
        seatNumber: 8,
        plusOneSeatNumbers: [9],
      },
    });
    (mockPrisma.invitationCode.upsert as jest.Mock).mockResolvedValueOnce({});
    (mockPrisma.householdMember.findMany as jest.Mock).mockResolvedValueOnce([]);
    (mockPrisma.householdMember.create as jest.Mock).mockResolvedValue({});

    const res = await restoreVersion(
      new NextRequest(
        'http://localhost/api/admin/versions/v-inv-fallback/restore',
        { method: 'POST' },
      ),
      { params: Promise.resolve({ id: 'v-inv-fallback' }) },
    );

    expect(res.status).toBe(200);
    expect(mockPrisma.householdMember.create).toHaveBeenCalledTimes(2);
    expect(mockPrisma.householdMember.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        invitationCodeId: 'inv-fallback',
        fullName: 'Jordan Taylor',
        displayOrder: 0,
        seatNumber: 8,
      }),
    });
    expect(mockPrisma.householdMember.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        invitationCodeId: 'inv-fallback',
        fullName: 'Casey Taylor',
        displayOrder: 1,
        seatNumber: 9,
      }),
    });
  });
});
