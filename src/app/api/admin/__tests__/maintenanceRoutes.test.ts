/** @jest-environment node */

import { GET } from '../maintenance/export/route';
import { POST } from '../maintenance/import/route';
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { isAdminRequest } from '@/core/auth/auth.server';
import { pruneSnapshotsBulk } from '@/lib/audit';
import { DEFAULT_MODULE_CONFIG } from '@/lib/modules';

jest.mock('next/server', () => {
  class MockNextResponse {
    static json = jest.fn((body, init) => {
      const responseCookies = new Map();
      const headers = new Headers();
      if (init?.headers) {
        Object.entries(init.headers).forEach(([k, v]) =>
          headers.set(k, v as string),
        );
      }
      const cookies = {
        set: jest.fn((key, value, options) => {
          responseCookies.set(key, { name: key, value });
          let cookieString = `${key}=${value}; Path=/`;
          if (options?.expires)
            cookieString += `; Expires=${options.expires.toUTCString()}`;
          if (options?.maxAge === 0) cookieString += '; Max-Age=0';
          headers.set('set-cookie', cookieString);
        }),
        get: jest.fn((key) => responseCookies.get(key)),
        delete: jest.fn((key) => responseCookies.delete(key)),
      };
      return {
        status: init?.status || 200,
        headers: headers,
        json: () => Promise.resolve(body),
        cookies: cookies,
      };
    });

    status: number;
    headers: Headers;
    bodyContent: string;

    constructor(body: string, init?: any) {
      this.bodyContent = body;
      this.status = init?.status || 200;
      this.headers = new Headers();
      if (init?.headers) {
        Object.entries(init.headers).forEach(([k, v]) => {
          this.headers.set(k, v as string);
        });
      }
    }

    async json() {
      if (typeof this.bodyContent === 'string') {
        return JSON.parse(this.bodyContent);
      }
      if (
        this.bodyContent &&
        typeof (this.bodyContent as any).getReader === 'function'
      ) {
        const reader = (this.bodyContent as any).getReader();
        const decoder = new TextDecoder();
        let result = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          result += decoder.decode(value, { stream: true });
        }
        result += decoder.decode();
        return JSON.parse(result);
      }
      return this.bodyContent;
    }
  }

  const MockNextRequest = jest.fn((input, init) => {
    const requestCookies = new Map();
    if (init?.headers?.cookie) {
      init.headers.cookie.split(';').forEach((c: string) => {
        const [key, value] = c.trim().split('=');
        requestCookies.set(key, { name: key, value });
      });
    }
    return {
      ...init,
      url: input,
      headers: {
        get: (key: string) => {
          if (!init?.headers) return null;
          const lower = key.toLowerCase();
          for (const [k, v] of Object.entries(init.headers)) {
            if (k.toLowerCase() === lower) return String(v);
          }
          return null;
        },
      },
      cookies: {
        get: jest.fn((key) => requestCookies.get(key)),
        set: jest.fn(),
      },
      json: () =>
        Promise.resolve(init && init.body ? JSON.parse(init.body) : {}),
    };
  });

  return {
    NextResponse: MockNextResponse,
    NextRequest: MockNextRequest,
  };
});

jest.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: jest.fn(),
    appConfig: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    contentNode: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    media: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    seatingTable: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    invitationCode: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    householdMember: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    weddingPartyMember: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    attraction: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    registryItem: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    externalRegistry: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    contributor: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    subEvent: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    subEventAccess: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    subEventRsvp: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    subEventMemberRsvp: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    broadcastMessage: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    broadcastRecipient: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    snapshotVersion: {
      findMany: jest.fn(),
      createMany: jest.fn(),
      deleteMany: jest.fn(),
    },
  },
}));

jest.mock('@/core/auth/auth.server', () => ({
  isAdminRequest: jest.fn(),
}));

jest.mock('@/lib/audit', () => ({
  createAuditSnapshot: jest.fn().mockResolvedValue(undefined),
  pruneSnapshotsBulk: jest.fn().mockResolvedValue(undefined),
}));

const mockPrisma = prisma as any;
const mockIsAdminRequest = isAdminRequest as jest.MockedFunction<
  typeof isAdminRequest
>;
const mockPruneSnapshotsBulk = pruneSnapshotsBulk as jest.MockedFunction<
  typeof pruneSnapshotsBulk
>;

describe('Maintenance API Routes Integration Tests', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsAdminRequest.mockResolvedValue(true); // Default to admin authorized
  });

  describe('GET /api/admin/maintenance/export', () => {
    test('requires admin authorization', async () => {
      mockIsAdminRequest.mockResolvedValue(false);
      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/export',
      );
      const res = await GET(req);

      expect(res.status).toBe(401);
    });

    test('returns 200 with JSON file attachment containing all 15 models in schemaVersion 2.0', async () => {
      const mockAppConfig = [{ id: 'global', brideName: 'Alice' }];
      const mockContentNode = [
        { id: 'cn1', type: 'FAQ', tags: ['FAQ'], data: { q: 'When?' } },
      ];
      const mockMedia = [
        { id: 'm1', url: 'https://example.com/photo.jpg', isDecorative: false },
      ];
      const mockSeatingTable = [{ id: 'st1', name: 'Table 1', capacity: 8 }];
      const mockInvitationCode = [
        { id: 'ic1', code: 'INV001', guestName: 'Sam', tableId: 'st1' },
      ];
      const mockWeddingParty = [{ id: 'wp1', name: 'Bob' }];
      const mockAttraction = [{ id: 'att1', name: 'Beach' }];
      const mockRegistry = [{ id: 'ri1', name: 'Kitchenware' }];
      const mockExternalRegistry = [
        {
          id: 'er1',
          name: 'Amazon Wedding Registry',
          provider: 'amazon',
          url: 'https://www.amazon.com/wedding/share/couple',
          displayOrder: 0,
          isVisible: true,
        },
      ];
      const mockContributor = [
        { id: 'c1', name: 'John', invitationCodeId: 'ic1' },
      ];
      const mockSubEvent = [{ id: 'se1', title: 'Ceremony' }];
      const mockSubEventAccess = [
        { id: 'sea1', subEventId: 'se1', invitationCodeId: 'ic1' },
      ];
      const mockSubEventRsvp = [
        {
          id: 'rsvp1',
          subEventId: 'se1',
          invitationCodeId: 'ic1',
          status: 'attending',
        },
      ];
      const mockHouseholdMember = [
        {
          id: 'hm1',
          invitationCodeId: 'ic1',
          fullName: 'Sam',
          role: 'PRIMARY',
          displayOrder: 0,
        },
      ];
      const mockSubEventMemberRsvp = [
        {
          id: 'semr1',
          subEventRsvpId: 'rsvp1',
          householdMemberId: 'hm1',
          status: 'attending',
        },
      ];
      const mockBroadcastMessage = [
        { id: 'bm1', channel: 'EMAIL', body: 'Hello guests' },
      ];
      const mockBroadcastRecipient = [
        {
          id: 'br1',
          broadcastId: 'bm1',
          guestName: 'Sam',
          destination: 'sam@example.com',
        },
      ];
      const mockSnapshot = [
        { id: 'sv1', entityType: 'Media', entityId: 'm1', data: {} },
      ];

      mockPrisma.appConfig.findMany.mockResolvedValue(mockAppConfig as any);
      mockPrisma.contentNode.findMany.mockResolvedValue(mockContentNode as any);
      mockPrisma.media.findMany.mockResolvedValue(mockMedia as any);
      mockPrisma.seatingTable.findMany.mockResolvedValue(
        mockSeatingTable as any,
      );
      mockPrisma.invitationCode.findMany.mockResolvedValue(
        mockInvitationCode as any,
      );
      mockPrisma.householdMember.findMany.mockResolvedValue(
        mockHouseholdMember as any,
      );
      mockPrisma.weddingPartyMember.findMany.mockResolvedValue(
        mockWeddingParty as any,
      );
      mockPrisma.attraction.findMany.mockResolvedValue(mockAttraction as any);
      mockPrisma.registryItem.findMany.mockResolvedValue(mockRegistry as any);
      mockPrisma.externalRegistry.findMany.mockResolvedValue(
        mockExternalRegistry,
      );
      mockPrisma.contributor.findMany.mockResolvedValue(mockContributor as any);
      mockPrisma.subEvent.findMany.mockResolvedValue(mockSubEvent as any);
      mockPrisma.subEventAccess.findMany.mockResolvedValue(
        mockSubEventAccess as any,
      );
      mockPrisma.subEventRsvp.findMany.mockResolvedValue(
        mockSubEventRsvp as any,
      );
      mockPrisma.subEventMemberRsvp.findMany.mockResolvedValue(
        mockSubEventMemberRsvp as any,
      );
      mockPrisma.broadcastMessage.findMany.mockResolvedValue(
        mockBroadcastMessage as any,
      );
      mockPrisma.broadcastRecipient.findMany.mockResolvedValue(
        mockBroadcastRecipient as any,
      );
      mockPrisma.snapshotVersion.findMany.mockResolvedValue(
        mockSnapshot as any,
      );

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/export',
      );
      const res = await GET(req);

      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toBe('application/json');
      expect(res.headers.get('Content-Disposition')).toContain(
        'attachment; filename="wedding-backup-',
      );

      const data = await res.json();
      expect(data).toEqual({
        version: '2.0',
        schemaVersion: '2.0',
        exportedAt: expect.any(String),
        appConfig: mockAppConfig,
        contentNode: mockContentNode,
        media: mockMedia,
        seatingTable: mockSeatingTable,
        invitationCode: mockInvitationCode,
        householdMember: mockHouseholdMember,
        weddingPartyMember: mockWeddingParty,
        attraction: mockAttraction,
        registryItem: mockRegistry,
        externalRegistry: mockExternalRegistry,
        contributor: mockContributor,
        subEvent: mockSubEvent,
        subEventAccess: mockSubEventAccess,
        subEventRsvp: mockSubEventRsvp,
        subEventMemberRsvp: mockSubEventMemberRsvp,
        broadcastMessage: mockBroadcastMessage,
        broadcastRecipient: mockBroadcastRecipient,
        snapshotVersion: mockSnapshot,
      });
    });

    test('fetches records sequentially using cursor pagination across multiple chunks', async () => {
      const chunk1 = Array.from({ length: 500 }, (_, i) => ({
        id: `ri_${i + 1}`,
        name: `Item ${i + 1}`,
      }));
      const chunk2 = Array.from({ length: 50 }, (_, i) => ({
        id: `ri_${i + 501}`,
        name: `Item ${i + 501}`,
      }));

      mockPrisma.appConfig.findMany.mockResolvedValue([]);
      mockPrisma.contentNode.findMany.mockResolvedValue([]);
      mockPrisma.media.findMany.mockResolvedValue([]);
      mockPrisma.seatingTable.findMany.mockResolvedValue([]);
      mockPrisma.invitationCode.findMany.mockResolvedValue([]);
      mockPrisma.householdMember.findMany.mockResolvedValue([]);
      mockPrisma.subEventMemberRsvp.findMany.mockResolvedValue([]);
      mockPrisma.weddingPartyMember.findMany.mockResolvedValue([]);
      mockPrisma.attraction.findMany.mockResolvedValue([]);
      mockPrisma.registryItem.findMany
        .mockResolvedValueOnce(chunk1 as any)
        .mockResolvedValueOnce(chunk2 as any);
      mockPrisma.externalRegistry.findMany.mockResolvedValue([]);
      mockPrisma.contributor.findMany.mockResolvedValue([]);
      mockPrisma.subEvent.findMany.mockResolvedValue([]);
      mockPrisma.subEventAccess.findMany.mockResolvedValue([]);
      mockPrisma.subEventRsvp.findMany.mockResolvedValue([]);
      mockPrisma.broadcastMessage.findMany.mockResolvedValue([]);
      mockPrisma.broadcastRecipient.findMany.mockResolvedValue([]);
      mockPrisma.snapshotVersion.findMany.mockResolvedValue([]);

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/export',
      );
      const res = await GET(req);

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.registryItem).toHaveLength(550);
      expect(data.registryItem[0].id).toBe('ri_1');
      expect(data.registryItem[549].id).toBe('ri_550');

      expect(mockPrisma.registryItem.findMany).toHaveBeenNthCalledWith(1, {
        take: 500,
        orderBy: { id: 'asc' },
      });
      expect(mockPrisma.registryItem.findMany).toHaveBeenNthCalledWith(2, {
        take: 500,
        orderBy: { id: 'asc' },
        cursor: { id: 'ri_500' },
        skip: 1,
      });
    });

    test('redacts raw provider secrets and strips virtual DTO keys while retaining non-secret delivery settings', async () => {
      mockPrisma.appConfig.findMany.mockResolvedValue([
        {
          id: 'global',
          brideName: 'Alice',
          adminPassword: 'SuperSecretPassword',
          databaseUrl: 'postgres://secret:password@localhost/db',
          multisiteEnabled: true,
          typographyScale: { heading: '2rem' },
          modules: { rsvp: true },
          emailProvider: 'smtp',
          smtpHost: 'smtp.example.invalid',
          smtpPort: 587,
          smtpUser: 'mailer@example.invalid',
          smtpFrom: 'noreply@example.invalid',
          smtpSecure: true,
          smtpPass: 'smtp-secret-pass',
          resendApiKey: 're_secret',
          resendFrom: 'updates@example.invalid',
          sendgridApiKey: 'SG.secret',
          sendgridFrom: 'hello@example.invalid',
          smsProvider: 'twilio',
          twilioAccountSid: 'AC_PUBLIC_SID',
          twilioFromNumber: '+15551234567',
          twilioAuthToken: 'twilio-secret-token',
          broadcastBatchSize: 40,
          broadcastBatchDelayMs: 750,
        },
      ] as any);
      mockPrisma.contentNode.findMany.mockResolvedValue([]);
      mockPrisma.media.findMany.mockResolvedValue([]);
      mockPrisma.seatingTable.findMany.mockResolvedValue([]);
      mockPrisma.invitationCode.findMany.mockResolvedValue([]);
      mockPrisma.householdMember.findMany.mockResolvedValue([]);
      mockPrisma.subEventMemberRsvp.findMany.mockResolvedValue([]);
      mockPrisma.weddingPartyMember.findMany.mockResolvedValue([]);
      mockPrisma.attraction.findMany.mockResolvedValue([]);
      mockPrisma.registryItem.findMany.mockResolvedValue([]);
      mockPrisma.contributor.findMany.mockResolvedValue([]);
      mockPrisma.subEvent.findMany.mockResolvedValue([]);
      mockPrisma.subEventAccess.findMany.mockResolvedValue([]);
      mockPrisma.subEventRsvp.findMany.mockResolvedValue([]);
      mockPrisma.broadcastMessage.findMany.mockResolvedValue([]);
      mockPrisma.broadcastRecipient.findMany.mockResolvedValue([]);
      mockPrisma.snapshotVersion.findMany.mockResolvedValue([
        {
          id: 'sv-config',
          entityType: 'AppConfig',
          entityId: 'global',
          data: {
            id: 'global',
            brideName: 'Alice',
            multisiteEnabled: true,
            smtpHost: 'smtp.historical.invalid',
            smtpPass: 'historical-smtp-secret',
            twilioAccountSid: 'AC_HISTORICAL_SID',
            twilioAuthToken: 'historical-twilio-secret',
          },
        },
      ] as any);

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/export',
      );
      const res = await GET(req);

      const data = await res.json();
      expect(data.appConfig[0].brideName).toBe('Alice');
      expect(data.appConfig[0].emailProvider).toBe('smtp');
      expect(data.appConfig[0].smtpHost).toBe('smtp.example.invalid');
      expect(data.appConfig[0].smtpUser).toBe('mailer@example.invalid');
      expect(data.appConfig[0].twilioAccountSid).toBe('AC_PUBLIC_SID');
      expect(data.appConfig[0].twilioFromNumber).toBe('+15551234567');
      expect(data.appConfig[0].broadcastBatchSize).toBe(40);
      expect(data.appConfig[0].broadcastBatchDelayMs).toBe(750);
      expect(data.appConfig[0].multisiteEnabled).toBeUndefined();
      expect(data.appConfig[0].typographyScale).toBeUndefined();
      expect(data.appConfig[0].modules).toEqual(DEFAULT_MODULE_CONFIG);
      expect(data.appConfig[0].adminPassword).toBeUndefined();
      expect(data.appConfig[0].databaseUrl).toBeUndefined();
      expect(data.appConfig[0].smtpPass).toBeUndefined();
      expect(data.appConfig[0].resendApiKey).toBeUndefined();
      expect(data.appConfig[0].sendgridApiKey).toBeUndefined();
      expect(data.appConfig[0].twilioAuthToken).toBeUndefined();
      expect(data.snapshotVersion[0].data.brideName).toBe('Alice');
      expect(data.snapshotVersion[0].data.smtpHost).toBe(
        'smtp.historical.invalid',
      );
      expect(data.snapshotVersion[0].data.twilioAccountSid).toBe(
        'AC_HISTORICAL_SID',
      );
      expect(data.snapshotVersion[0].data.multisiteEnabled).toBeUndefined();
      expect(data.snapshotVersion[0].data.smtpPass).toBeUndefined();
      expect(data.snapshotVersion[0].data.twilioAuthToken).toBeUndefined();
    });

    test('fetches models on demand via pull() without eagerly draining all tables', async () => {
      mockPrisma.appConfig.findMany.mockResolvedValue([{ id: 'global', brideName: 'Alice' }]);
      mockPrisma.contentNode.findMany.mockResolvedValue([]);
      mockPrisma.media.findMany.mockResolvedValue([]);
      mockPrisma.seatingTable.findMany.mockResolvedValue([]);
      mockPrisma.invitationCode.findMany.mockResolvedValue([]);
      mockPrisma.householdMember.findMany.mockResolvedValue([]);
      mockPrisma.subEventMemberRsvp.findMany.mockResolvedValue([]);
      mockPrisma.weddingPartyMember.findMany.mockResolvedValue([]);
      mockPrisma.attraction.findMany.mockResolvedValue([]);
      mockPrisma.registryItem.findMany.mockResolvedValue([]);
      mockPrisma.externalRegistry.findMany.mockResolvedValue([]);
      mockPrisma.contributor.findMany.mockResolvedValue([]);
      mockPrisma.subEvent.findMany.mockResolvedValue([]);
      mockPrisma.subEventAccess.findMany.mockResolvedValue([]);
      mockPrisma.subEventRsvp.findMany.mockResolvedValue([]);
      mockPrisma.broadcastMessage.findMany.mockResolvedValue([]);
      mockPrisma.broadcastRecipient.findMany.mockResolvedValue([]);
      mockPrisma.snapshotVersion.findMany.mockResolvedValue([]);

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/export',
      );
      const res = await GET(req);
      const stream = (res as unknown as { bodyContent: ReadableStream<Uint8Array> })
        .bodyContent;
      const reader = stream.getReader();
      const decoder = new TextDecoder();

      // Before any read(), only the header chunk is buffered; no DB queries have run.
      expect(mockPrisma.appConfig.findMany).not.toHaveBeenCalled();
      expect(mockPrisma.contentNode.findMany).not.toHaveBeenCalled();
      expect(mockPrisma.snapshotVersion.findMany).not.toHaveBeenCalled();

      // Reading the header triggers the next pull which opens "appConfig":[ without querying yet.
      const firstChunk = await reader.read();
      expect(firstChunk.done).toBe(false);
      expect(decoder.decode(firstChunk.value)).toContain('"version":"2.0"');
      expect(mockPrisma.appConfig.findMany).not.toHaveBeenCalled();

      // Reading the model opener triggers the pull for appConfig rows only.
      const secondChunk = await reader.read();
      expect(secondChunk.done).toBe(false);
      expect(decoder.decode(secondChunk.value)).toBe(',"appConfig":[');

      const thirdChunk = await reader.read();
      expect(thirdChunk.done).toBe(false);
      expect(decoder.decode(thirdChunk.value)).toContain('"brideName":"Alice"');
      expect(mockPrisma.appConfig.findMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.contentNode.findMany).not.toHaveBeenCalled();
      expect(mockPrisma.snapshotVersion.findMany).not.toHaveBeenCalled();

      await reader.cancel();
    });

    test('stops querying subsequent models when stream reader is cancelled', async () => {
      mockPrisma.appConfig.findMany.mockResolvedValue([{ id: 'global', brideName: 'Alice' }]);
      mockPrisma.contentNode.findMany.mockResolvedValue([]);
      mockPrisma.media.findMany.mockResolvedValue([]);
      mockPrisma.seatingTable.findMany.mockResolvedValue([]);
      mockPrisma.invitationCode.findMany.mockResolvedValue([]);
      mockPrisma.householdMember.findMany.mockResolvedValue([]);
      mockPrisma.subEventMemberRsvp.findMany.mockResolvedValue([]);
      mockPrisma.weddingPartyMember.findMany.mockResolvedValue([]);
      mockPrisma.attraction.findMany.mockResolvedValue([]);
      mockPrisma.registryItem.findMany.mockResolvedValue([]);
      mockPrisma.externalRegistry.findMany.mockResolvedValue([]);
      mockPrisma.contributor.findMany.mockResolvedValue([]);
      mockPrisma.subEvent.findMany.mockResolvedValue([]);
      mockPrisma.subEventAccess.findMany.mockResolvedValue([]);
      mockPrisma.subEventRsvp.findMany.mockResolvedValue([]);
      mockPrisma.broadcastMessage.findMany.mockResolvedValue([]);
      mockPrisma.broadcastRecipient.findMany.mockResolvedValue([]);
      mockPrisma.snapshotVersion.findMany.mockResolvedValue([]);

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/export',
      );
      const res = await GET(req);
      const stream = (res as unknown as { bodyContent: ReadableStream<Uint8Array> })
        .bodyContent;
      const reader = stream.getReader();

      // Read header and cancel immediately before any model query runs.
      await reader.read();
      await reader.cancel('Client disconnected');

      expect(mockPrisma.appConfig.findMany).not.toHaveBeenCalled();
      expect(mockPrisma.contentNode.findMany).not.toHaveBeenCalled();
      expect(mockPrisma.registryItem.findMany).not.toHaveBeenCalled();
      expect(mockPrisma.snapshotVersion.findMany).not.toHaveBeenCalled();
    });

    test('handles exact 500-row chunk multiples and stops on missing or repeated cursor id', async () => {
      const exactPage = Array.from({ length: 500 }, (_, i) => ({
        id: `ri_${i + 1}`,
        name: `Item ${i + 1}`,
      }));
      const missingIdPage = Array.from({ length: 500 }, (_, i) =>
        i === 499 ? { name: 'No Id Row' } : { id: `att_${i + 1}`, name: `Spot ${i + 1}` },
      );

      mockPrisma.appConfig.findMany.mockResolvedValue([]);
      mockPrisma.contentNode.findMany.mockResolvedValue([]);
      mockPrisma.media.findMany.mockResolvedValue([]);
      mockPrisma.seatingTable.findMany.mockResolvedValue([]);
      mockPrisma.invitationCode.findMany.mockResolvedValue([]);
      mockPrisma.householdMember.findMany.mockResolvedValue([]);
      mockPrisma.subEventMemberRsvp.findMany.mockResolvedValue([]);
      mockPrisma.weddingPartyMember.findMany.mockResolvedValue([]);
      mockPrisma.attraction.findMany.mockResolvedValueOnce(missingIdPage);
      mockPrisma.registryItem.findMany
        .mockResolvedValueOnce(exactPage)
        .mockResolvedValueOnce([]);
      mockPrisma.externalRegistry.findMany.mockResolvedValue([]);
      mockPrisma.contributor.findMany.mockResolvedValue([]);
      mockPrisma.subEvent.findMany.mockResolvedValue([]);
      mockPrisma.subEventAccess.findMany.mockResolvedValue([]);
      mockPrisma.subEventRsvp.findMany.mockResolvedValue([]);
      mockPrisma.broadcastMessage.findMany.mockResolvedValue([]);
      mockPrisma.broadcastRecipient.findMany.mockResolvedValue([]);
      mockPrisma.snapshotVersion.findMany.mockResolvedValue([]);

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/export',
      );
      const res = await GET(req);

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.registryItem).toHaveLength(500);
      expect(data.registryItem[499].id).toBe('ri_500');
      expect(mockPrisma.registryItem.findMany).toHaveBeenCalledTimes(2);
      expect(data.attraction).toHaveLength(500);
      expect(mockPrisma.attraction.findMany).toHaveBeenCalledTimes(1);
    });

    test('propagates database errors to the stream consumer via controller.error', async () => {
      mockPrisma.appConfig.findMany.mockResolvedValue([]);
      mockPrisma.contentNode.findMany.mockRejectedValue(
        new Error('Database connection lost'),
      );
      mockPrisma.snapshotVersion.findMany.mockResolvedValue([]);

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/export',
      );
      const res = await GET(req);

      await expect(res.json()).rejects.toThrow('Database connection lost');
      expect(mockPrisma.snapshotVersion.findMany).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/admin/maintenance/import', () => {
    test('requires admin authorization', async () => {
      mockIsAdminRequest.mockResolvedValue(false);
      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        },
      );
      const res = await POST(req);

      expect(res.status).toBe(401);
    });

    test('rejects import if required structures (appConfig, registryItem) are missing', async () => {
      const invalidBackup = {
        weddingPartyMember: [{ id: 'wp1', name: 'Only Wedding Party' }],
      };

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(invalidBackup),
        },
      );
      const res = await POST(req);

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.success).toBe(false);
      // Wait, let's verify if the error is "Invalid backup file structure" or "Validation Error" (Zod validation is run before structural checks).
      // Since ImportBackupSchema has optional arrays, validation passes, and then the structural check throws 'Invalid backup file structure'.
      expect(body.error).toBe('Invalid backup file structure');
    });

    test('executes transaction to clear old records and bulk inserts backup successfully', async () => {
      const validBackup = {
        appConfig: [
          {
            id: 'global',
            brideName: 'Alice',
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        contentNode: [
          {
            id: 'cn1',
            type: 'FAQ',
            tags: ['FAQ'],
            data: {
              question: 'What is the dress code?',
              answer: 'Semi-formal',
            },
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        media: [
          {
            id: 'm1',
            url: 'https://example.com/photo.jpg',
            isDecorative: false,
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        weddingPartyMember: [
          {
            id: 'wp1',
            name: 'Bob',
            role: 'Best Man',
            bio: 'Best Man Bio',
            photoId: 'photo-id',
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        attraction: [
          {
            id: 'att1',
            name: 'Coaster',
            description: 'Coaster Description',
            category: 'Fun',
            website: 'https://coaster.com',
            directions: 'Ride instructions',
            latitude: 41.8781,
            longitude: -87.6298,
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        registryItem: [
          {
            id: 'ri1',
            name: 'Plates',
            description: 'Ceramic Plates',
            category: 'Kitchen',
            price: 50,
            imageId: 'image-id',
            quantity: 2,
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        contributor: [
          {
            id: 'c1',
            name: 'John',
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
      };

      // Mock database transaction client (omits $executeRaw to exercise delegate fallback)
      const mockTx = {
        contributor: { deleteMany: jest.fn(), createMany: jest.fn() },
        registryItem: { deleteMany: jest.fn(), createMany: jest.fn() },
        attraction: { deleteMany: jest.fn(), createMany: jest.fn() },
        weddingPartyMember: { deleteMany: jest.fn(), createMany: jest.fn() },
        media: { deleteMany: jest.fn(), createMany: jest.fn() },
        contentNode: { deleteMany: jest.fn(), createMany: jest.fn() },
        appConfig: { deleteMany: jest.fn(), createMany: jest.fn() },
        snapshotVersion: { deleteMany: jest.fn(), createMany: jest.fn() },
      };

      mockPrisma.$transaction.mockImplementation(
        async (callback: (tx: typeof mockTx) => unknown) => {
          return callback(mockTx);
        },
      );

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(validBackup),
        },
      );
      const res = await POST(req);

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual({ success: true });

      // Verify that deleteMany was called for all 7 tables in the correct order or transaction scope
      expect(mockTx.contributor.deleteMany).toHaveBeenCalled();
      expect(mockTx.registryItem.deleteMany).toHaveBeenCalled();
      expect(mockTx.attraction.deleteMany).toHaveBeenCalled();
      expect(mockTx.weddingPartyMember.deleteMany).toHaveBeenCalled();
      expect(mockTx.media.deleteMany).toHaveBeenCalled();
      expect(mockTx.contentNode.deleteMany).toHaveBeenCalled();
      expect(mockTx.appConfig.deleteMany).toHaveBeenCalled();

      // Verify that createMany was called with correctly revived Date objects
      expect(mockTx.appConfig.createMany).toHaveBeenCalledWith({
        data: [
          {
            id: 'global',
            brideName: 'Alice',
            createdAt: new Date('2026-06-20T00:00:00.000Z'),
            updatedAt: new Date('2026-06-20T00:00:00.000Z'),
          },
        ],
      });
      expect(mockTx.contentNode.createMany).toHaveBeenCalledWith({
        data: [
          {
            id: 'cn1',
            type: 'FAQ',
            tags: ['FAQ'],
            data: {
              question: 'What is the dress code?',
              answer: 'Semi-formal',
            },
            createdAt: new Date('2026-06-20T00:00:00.000Z'),
            updatedAt: new Date('2026-06-20T00:00:00.000Z'),
          },
        ],
      });
      expect(mockTx.media.createMany).toHaveBeenCalledWith({
        data: [
          {
            id: 'm1',
            url: 'https://example.com/photo.jpg',
            isDecorative: false,
            createdAt: new Date('2026-06-20T00:00:00.000Z'),
            updatedAt: new Date('2026-06-20T00:00:00.000Z'),
          },
        ],
      });
      expect(mockTx.weddingPartyMember.createMany).toHaveBeenCalledWith({
        data: [
          {
            id: 'wp1',
            name: 'Bob',
            role: 'Best Man',
            bio: 'Best Man Bio',
            photoId: 'photo-id',
            createdAt: new Date('2026-06-20T00:00:00.000Z'),
            updatedAt: new Date('2026-06-20T00:00:00.000Z'),
          },
        ],
      });
      expect(mockTx.attraction.createMany).toHaveBeenCalledWith({
        data: [
          {
            id: 'att1',
            name: 'Coaster',
            description: 'Coaster Description',
            category: 'Fun',
            website: 'https://coaster.com',
            directions: 'Ride instructions',
            latitude: 41.8781,
            longitude: -87.6298,
            createdAt: new Date('2026-06-20T00:00:00.000Z'),
            updatedAt: new Date('2026-06-20T00:00:00.000Z'),
          },
        ],
      });
      expect(mockTx.registryItem.createMany).toHaveBeenCalledWith({
        data: [
          {
            id: 'ri1',
            name: 'Plates',
            description: 'Ceramic Plates',
            category: 'Kitchen',
            price: 50,
            imageId: 'image-id',
            quantity: 2,
            createdAt: new Date('2026-06-20T00:00:00.000Z'),
            updatedAt: new Date('2026-06-20T00:00:00.000Z'),
          },
        ],
      });
      expect(mockTx.contributor.createMany).toHaveBeenCalledWith({
        data: [
          {
            id: 'c1',
            name: 'John',
            createdAt: new Date('2026-06-20T00:00:00.000Z'),
            updatedAt: new Date('2026-06-20T00:00:00.000Z'),
          },
        ],
      });

      // Assert transaction options configure 30s timeout and 5s maxWait
      expect(mockPrisma.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        { timeout: 30_000, maxWait: 5_000 },
      );

      // Assert pre-existing snapshots are cleared and uncovered entities get in-transaction Admin/BulkImport snapshots
      expect(mockTx.snapshotVersion.deleteMany).toHaveBeenCalledTimes(1);
      expect(mockTx.snapshotVersion.createMany).toHaveBeenCalledWith({
        skipDuplicates: true,
        data: [
          expect.objectContaining({
            entityType: 'AppConfig',
            entityId: 'global',
            data: {
              id: 'global',
              brideName: 'Alice',
              createdAt: '2026-06-20T00:00:00.000Z',
              updatedAt: '2026-06-20T00:00:00.000Z',
            },
            author: 'Admin/BulkImport',
          }),
          expect.objectContaining({
            entityType: 'ContentNode',
            entityId: 'cn1',
            data: {
              id: 'cn1',
              type: 'FAQ',
              tags: ['FAQ'],
              data: {
                question: 'What is the dress code?',
                answer: 'Semi-formal',
              },
              createdAt: '2026-06-20T00:00:00.000Z',
              updatedAt: '2026-06-20T00:00:00.000Z',
            },
            author: 'Admin/BulkImport',
          }),
          expect.objectContaining({
            entityType: 'WeddingPartyMember',
            entityId: 'wp1',
            data: {
              id: 'wp1',
              name: 'Bob',
              role: 'Best Man',
              bio: 'Best Man Bio',
              photoId: 'photo-id',
              createdAt: '2026-06-20T00:00:00.000Z',
              updatedAt: '2026-06-20T00:00:00.000Z',
            },
            author: 'Admin/BulkImport',
          }),
          expect.objectContaining({
            entityType: 'Attraction',
            entityId: 'att1',
            data: {
              id: 'att1',
              name: 'Coaster',
              description: 'Coaster Description',
              category: 'Fun',
              website: 'https://coaster.com',
              directions: 'Ride instructions',
              latitude: 41.8781,
              longitude: -87.6298,
              createdAt: '2026-06-20T00:00:00.000Z',
              updatedAt: '2026-06-20T00:00:00.000Z',
            },
            author: 'Admin/BulkImport',
          }),
          expect.objectContaining({
            entityType: 'RegistryItem',
            entityId: 'ri1',
            data: {
              id: 'ri1',
              name: 'Plates',
              description: 'Ceramic Plates',
              category: 'Kitchen',
              price: 50,
              imageId: 'image-id',
              quantity: 2,
              createdAt: '2026-06-20T00:00:00.000Z',
              updatedAt: '2026-06-20T00:00:00.000Z',
            },
            author: 'Admin/BulkImport',
          }),
        ],
      });

      // No post-commit snapshot inserts and no pruning when counts are within HISTORY_VERSION_LIMIT
      expect(mockPrisma.snapshotVersion.createMany).not.toHaveBeenCalled();
      expect(mockPruneSnapshotsBulk).not.toHaveBeenCalled();
    });

    test('re-throws transaction execution errors and handles rollbacks', async () => {
      const validBackup = {
        appConfig: [
          {
            id: 'global',
            brideName: 'Alice',
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        registryItem: [
          {
            id: 'ri1',
            name: 'Plates',
            description: 'Ceramic Plates',
            category: 'Kitchen',
            price: 50,
            imageId: 'image-id',
            quantity: 2,
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
      };

      mockPrisma.$transaction.mockRejectedValue(
        new Error('Transaction Failed'),
      );

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(validBackup),
        },
      );
      const res = await POST(req);

      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toBe('Transaction Failed');
    });

    test('returns 400 when importing a Photo ContentNode with parent or percent-encoded traversal URL', async () => {
      for (const badUrl of [
        '/../canary-outside-public.txt',
        '/%2e%2e/canary-outside-public.txt',
      ]) {
        const backupWithBadPhoto = {
          appConfig: [
            {
              id: 'global',
              brideName: 'Alice',
              createdAt: '2026-06-20T00:00:00.000Z',
              updatedAt: '2026-06-20T00:00:00.000Z',
            },
          ],
          contentNode: [
            {
              id: 'photo-bad',
              type: 'Photo',
              tags: ['gallery'],
              data: { url: badUrl, status: 'PENDING', isVisible: false },
              createdAt: '2026-06-20T00:00:00.000Z',
              updatedAt: '2026-06-20T00:00:00.000Z',
            },
          ],
          registryItem: [],
        };

        const req = new NextRequest(
          'http://localhost/api/admin/maintenance/import',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(backupWithBadPhoto),
          },
        );
        const res = await POST(req);
        expect(res.status).toBe(400);
      }
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    test('rolls back transaction and returns 500 when in-transaction snapshot insertion fails', async () => {
      const validBackup = {
        appConfig: [
          {
            id: 'global',
            brideName: 'Alice',
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        registryItem: [
          {
            id: 'ri1',
            name: 'Plates',
            description: 'Ceramic Plates',
            category: 'Kitchen',
            price: 50,
            imageId: 'image-id',
            quantity: 2,
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
      };

      const mockTx = {
        contributor: { deleteMany: jest.fn(), createMany: jest.fn() },
        registryItem: { deleteMany: jest.fn(), createMany: jest.fn() },
        attraction: { deleteMany: jest.fn(), createMany: jest.fn() },
        weddingPartyMember: { deleteMany: jest.fn(), createMany: jest.fn() },
        media: { deleteMany: jest.fn(), createMany: jest.fn() },
        contentNode: { deleteMany: jest.fn(), createMany: jest.fn() },
        appConfig: { deleteMany: jest.fn(), createMany: jest.fn() },
        snapshotVersion: {
          deleteMany: jest.fn(),
          createMany: jest.fn().mockRejectedValueOnce(new Error('Audit Failed')),
        },
      };

      mockPrisma.$transaction.mockImplementation(
        async (callback: (tx: typeof mockTx) => unknown) => {
          return callback(mockTx);
        },
      );

      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => {});

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(validBackup),
        },
      );
      const res = await POST(req);

      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toBe('Audit Failed');
      expect(mockPruneSnapshotsBulk).not.toHaveBeenCalled();
      consoleErrorSpy.mockRestore();
    });

    test('strips unknown fields via DatabaseBackupSchema and exercises all reviveDates branches', async () => {
      const backupWithAllTypes = {
        appConfig: [
          {
            id: 'global',
            brideName: 'Alice',
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
            multisiteEnabled: true,
            nullField: null,
            undefinedField: undefined,
            numberField: 42,
            booleanField: true,
            arrayField: [
              '2026-06-20T00:00:00.000Z',
              { nestedDate: '2026-06-20T00:00:00.000Z' },
            ],
          },
        ],
        contentNode: [
          {
            id: 'cn-dates',
            type: 'Timeline',
            tags: ['schedule'],
            data: {
              nullField: null,
              numberField: 42,
              booleanField: true,
              items: [
                '2026-06-20T00:00:00.000Z',
                { nestedDate: '2026-06-20T00:00:00.000Z' },
              ],
            },
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        registryItem: [
          {
            id: 'ri1',
            name: 'Plates',
            description: 'Ceramic Plates',
            category: 'Kitchen',
            price: 50,
            imageId: 'image-id',
            quantity: 2,
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
      };

      const mockTx = {
        contributor: { deleteMany: jest.fn(), createMany: jest.fn() },
        registryItem: { deleteMany: jest.fn(), createMany: jest.fn() },
        attraction: { deleteMany: jest.fn(), createMany: jest.fn() },
        weddingPartyMember: { deleteMany: jest.fn(), createMany: jest.fn() },
        media: { deleteMany: jest.fn(), createMany: jest.fn() },
        contentNode: { deleteMany: jest.fn(), createMany: jest.fn() },
        appConfig: { deleteMany: jest.fn(), createMany: jest.fn() },
      };

      mockPrisma.$transaction.mockImplementation(
        async (callback: (tx: typeof mockTx) => unknown) => {
          return callback(mockTx);
        },
      );

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(backupWithAllTypes),
        },
      );
      const res = await POST(req);

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual({ success: true });

      expect(mockTx.appConfig.createMany).toHaveBeenCalledWith({
        data: [
          {
            id: 'global',
            brideName: 'Alice',
            createdAt: new Date('2026-06-20T00:00:00.000Z'),
            updatedAt: new Date('2026-06-20T00:00:00.000Z'),
          },
        ],
      });
    });

    test('imports legacy 1.0 backup by stripping virtual fields, preserving live provider secrets, and clearing orphaned invitationCodeId links', async () => {
      const legacyBackup = {
        version: '1.0',
        schemaVersion: '1.0',
        appConfig: [
          {
            id: 'global',
            partner1Name: 'Alex',
            partner2Name: 'Taylor',
            multisiteEnabled: false,
            typographyScale: { display: '3rem' },
            spacingScale: { section: '4rem' },
            borderTreatment: { radius: '1rem' },
            brandDimensions: { logoWidth: '120px' },
            modules: { registry: true },
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        registryItem: [
          {
            id: 'ri1',
            name: 'Honeymoon Fund',
            description: 'Flights and hotel',
            category: 'Travel',
            price: 500,
            imageId: 'm1',
            quantity: 1,
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        contributor: [
          {
            id: 'c-orphan',
            name: 'Guest Contributor',
            amount: 100,
            registryItemId: 'ri1',
            invitationCodeId: 'missing-invitation-id',
            thankYouStatus: 'Sent',
            thankYouNote: 'Thank you so much!',
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
      };

      const callOrder: string[] = [];
      const makeTrackedModel = (name: string) => ({
        deleteMany: jest.fn(async () => {
          callOrder.push(`delete:${name}`);
        }),
        createMany: jest.fn(async () => {
          callOrder.push(`create:${name}`);
        }),
      });

      const mockTx = {
        broadcastRecipient: makeTrackedModel('broadcastRecipient'),
        broadcastMessage: makeTrackedModel('broadcastMessage'),
        subEventRsvp: makeTrackedModel('subEventRsvp'),
        subEventAccess: makeTrackedModel('subEventAccess'),
        subEvent: makeTrackedModel('subEvent'),
        contributor: makeTrackedModel('contributor'),
        registryItem: makeTrackedModel('registryItem'),
        invitationCode: makeTrackedModel('invitationCode'),
        seatingTable: makeTrackedModel('seatingTable'),
        attraction: makeTrackedModel('attraction'),
        weddingPartyMember: makeTrackedModel('weddingPartyMember'),
        media: makeTrackedModel('media'),
        contentNode: makeTrackedModel('contentNode'),
        appConfig: {
          ...makeTrackedModel('appConfig'),
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'global',
              smtpPass: 'existing-smtp-pass',
              resendApiKey: 'existing-resend-key',
              sendgridApiKey: '',
              twilioAuthToken: 'existing-twilio-token',
            },
          ]),
        },
      };

      mockPrisma.$transaction.mockImplementation(
        async (callback: (tx: typeof mockTx) => unknown) => {
          return callback(mockTx);
        },
      );

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(legacyBackup),
        },
      );
      const res = await POST(req);

      expect(res.status).toBe(200);
      expect(mockTx.appConfig.createMany).toHaveBeenCalledWith({
        data: [
          {
            id: 'global',
            partner1Name: 'Alex',
            partner2Name: 'Taylor',
            modules: DEFAULT_MODULE_CONFIG,
            showCountdown: true,
            showAddToCalendar: true,
            smtpPass: 'existing-smtp-pass',
            resendApiKey: 'existing-resend-key',
            twilioAuthToken: 'existing-twilio-token',
            createdAt: new Date('2026-06-20T00:00:00.000Z'),
            updatedAt: new Date('2026-06-20T00:00:00.000Z'),
          },
        ],
      });
      expect(mockTx.contributor.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            id: 'c-orphan',
            registryItemId: 'ri1',
            invitationCodeId: null,
            thankYouStatus: 'Sent',
            thankYouNote: 'Thank you so much!',
          }),
        ],
      });
      expect(callOrder.slice(0, 14)).toEqual([
        'delete:broadcastRecipient',
        'delete:broadcastMessage',
        'delete:subEventRsvp',
        'delete:subEventAccess',
        'delete:subEvent',
        'delete:contributor',
        'delete:registryItem',
        'delete:invitationCode',
        'delete:seatingTable',
        'delete:attraction',
        'delete:weddingPartyMember',
        'delete:media',
        'delete:contentNode',
        'delete:appConfig',
      ]);
    });

    test('supports empty appConfig and registryItem arrays', async () => {
      const emptyBackup = {
        appConfig: [],
        registryItem: [],
      };

      const mockTx = {
        contributor: { deleteMany: jest.fn(), createMany: jest.fn() },
        registryItem: { deleteMany: jest.fn(), createMany: jest.fn() },
        attraction: { deleteMany: jest.fn(), createMany: jest.fn() },
        weddingPartyMember: { deleteMany: jest.fn(), createMany: jest.fn() },
        media: { deleteMany: jest.fn(), createMany: jest.fn() },
        contentNode: { deleteMany: jest.fn(), createMany: jest.fn() },
        appConfig: { deleteMany: jest.fn(), createMany: jest.fn() },
      };

      mockPrisma.$transaction.mockImplementation(
        async (callback: (tx: typeof mockTx) => unknown) => {
          return callback(mockTx);
        },
      );

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(emptyBackup),
        },
      );
      const res = await POST(req);

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual({ success: true });

      expect(mockTx.appConfig.createMany).not.toHaveBeenCalled();
      expect(mockTx.registryItem.createMany).not.toHaveBeenCalled();
    });

    test('rejects backup with out-of-range numeric fields', async () => {
      const invalidBackup = {
        appConfig: [
          {
            id: 'global',
            brideName: 'Alice',
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        registryItem: [
          {
            id: 'ri1',
            name: 'Plates',
            description: 'Ceramic Plates',
            category: 'Kitchen',
            price: -5.0, // Invalid: negative price
            imageId: 'image-id',
            quantity: 2,
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
      };

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(invalidBackup),
        },
      );
      const res = await POST(req);

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toContain('Validation Error');
      expect(body.error).toContain('registryItem.0.price');
    });

    test('rejects backup with malformed email addresses', async () => {
      const invalidBackup = {
        appConfig: [
          {
            id: 'global',
            brideName: 'Alice',
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        registryItem: [],
        contributor: [
          {
            id: 'c1',
            name: 'John',
            email: 'not-an-email', // Invalid email format
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
      };

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(invalidBackup),
        },
      );
      const res = await POST(req);

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toContain('Validation Error');
      expect(body.error).toContain('contributor.0.email');
    });

    test('rejects backup with missing database-required columns', async () => {
      const invalidBackup = {
        appConfig: [
          {
            id: 'global',
            brideName: 'Alice',
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        registryItem: [],
        weddingPartyMember: [
          {
            id: 'wp1',
            // Missing required 'name' field
            role: 'Best Man',
            bio: 'Bio text',
            photoId: 'photo-id',
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
      };

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(invalidBackup),
        },
      );
      const res = await POST(req);

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toContain('Validation Error');
      expect(body.error).toContain('weddingPartyMember.0.name');
    });

    test('rejection of invalid imports leaves the existing system database untouched', async () => {
      const invalidBackup = {
        appConfig: [
          {
            id: 'global',
            brideName: 'Alice',
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        registryItem: [
          {
            id: 'ri1',
            name: 'Plates',
            description: 'Ceramic Plates',
            category: 'Kitchen',
            price: 50,
            imageId: 'image-id',
            quantity: -10, // Invalid: negative quantity
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
      };

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(invalidBackup),
        },
      );
      const res = await POST(req);

      expect(res.status).toBe(400);

      // Verify transaction was never initialized
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    test('rejects backup containing unsafe externalRegistry URL scheme', async () => {
      const invalidBackup = {
        appConfig: [
          {
            id: 'global',
            brideName: 'Alice',
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        registryItem: [],
        externalRegistry: [
          {
            id: 'er-bad',
            name: 'Unsafe Store',
            provider: 'custom',
            url: 'javascript:alert(1)',
            displayOrder: 0,
            isVisible: true,
          },
        ],
      };

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(invalidBackup),
        },
      );
      const res = await POST(req);

      expect(res.status).toBe(400);
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    test('executes batched $executeRaw restore with SET LOCAL statement_timeout, custom schema qualification, deduplicated sanitized snapshots, and conditional pruning', async () => {
      const originalDbUrl = process.env.DATABASE_URL;
      process.env.DATABASE_URL =
        'postgresql://wedding:wedding123@localhost:5432/wedding_test?schema=tenant_ceremony&sslmode=disable';

      try {
        const coveredAppSnapshots = Array.from({ length: 51 }, (_, idx) => ({
          id: `snap-app-${idx}`,
          entityType: 'AppConfig',
          entityId: 'global',
          data: { id: 'global', partner1Name: `Alex v${idx}` },
          author: 'Admin',
          createdAt: new Date(Date.UTC(2026, 5, 1, 0, 0, idx)).toISOString(),
        }));

        const backupPayload = {
          version: '2.0',
          schemaVersion: '2.0',
          appConfig: [
            {
              id: 'global',
              partner1Name: 'Alex',
              partner2Name: 'Taylor',
              createdAt: '2026-06-20T00:00:00.000Z',
              updatedAt: '2026-06-20T00:00:00.000Z',
            },
          ],
          media: [
            {
              id: 'm1',
              url: '/images/hero.jpg',
              createdAt: '2026-06-20T00:00:00.000Z',
              updatedAt: '2026-06-20T00:00:00.000Z',
            },
          ],
          seatingTable: [
            {
              id: 't1',
              name: 'Table 1',
              createdAt: '2026-06-20T00:00:00.000Z',
              updatedAt: '2026-06-20T00:00:00.000Z',
            },
          ],
          invitationCode: [
            {
              id: 'inv1',
              code: 'CODE1',
              guestName: 'Guest One',
              tableId: 't1',
              extraFields: {
                shuttleNeeded: true,
                rsvpDraft: { step: 2, partial: true },
              },
              createdAt: '2026-06-20T00:00:00.000Z',
              updatedAt: '2026-06-20T00:00:00.000Z',
            },
          ],
          weddingPartyMember: [
            {
              id: 'wp1',
              name: 'Morgan',
              role: 'Best Person',
              bio: 'Bio',
              side: 'BRIDE',
              photoId: 'm1',
              createdAt: '2026-06-20T00:00:00.000Z',
              updatedAt: '2026-06-20T00:00:00.000Z',
            },
          ],
          registryItem: [
            {
              id: 'ri1',
              name: 'Plates',
              description: 'Ceramic Plates',
              category: 'Kitchen',
              price: 50,
              imageId: 'm1',
              quantity: 2,
              createdAt: '2026-06-20T00:00:00.000Z',
              updatedAt: '2026-06-20T00:00:00.000Z',
            },
          ],
          subEvent: [
            {
              id: 'se1',
              title: 'Dinner',
              createdAt: '2026-06-20T00:00:00.000Z',
              updatedAt: '2026-06-20T00:00:00.000Z',
            },
          ],
          subEventRsvp: [
            {
              id: 'rsvp1',
              subEventId: 'se1',
              invitationCodeId: 'inv1',
              status: 'attending',
            },
          ],
          snapshotVersion: coveredAppSnapshots,
        };

        const executedSqlCalls: Array<{ sql: string; values: unknown[] }> = [];
        const mockTx = {
          $executeRaw: jest.fn(async (query: { sql?: string; strings?: string[]; values?: unknown[] }) => {
            const sqlText =
              typeof query?.sql === 'string'
                ? query.sql
                : Array.isArray(query?.strings)
                  ? query.strings.join('?')
                  : String(query);
            executedSqlCalls.push({ sql: sqlText, values: query?.values ?? [] });
            return 1;
          }),
          appConfig: {
            findMany: jest.fn().mockResolvedValue([
              { id: 'global', smtpPass: 'live-smtp-secret' },
            ]),
          },
        };

        mockPrisma.$transaction.mockImplementation(
          async (callback: (tx: typeof mockTx) => unknown) => callback(mockTx),
        );

        const req = new NextRequest(
          'http://localhost/api/admin/maintenance/import',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(backupPayload),
          },
        );
        const res = await POST(req);
        expect(res.status).toBe(200);

        // Total transactional round-trips: 1 SET LOCAL + 1 appConfig.findMany + 1 TRUNCATE + 4 tier inserts = 7 (<= 8)
        expect(mockTx.appConfig.findMany).toHaveBeenCalledTimes(1);
        expect(executedSqlCalls).toHaveLength(6);

        // 1. SET LOCAL statement_timeout
        expect(executedSqlCalls[0].sql).toContain("SET LOCAL statement_timeout = '30000ms'");

        // 2. Single schema-qualified TRUNCATE TABLE without CASCADE and without AuthLockout
        expect(executedSqlCalls[1].sql).toContain('TRUNCATE TABLE ');
        expect(executedSqlCalls[1].sql).toContain('"tenant_ceremony"."SnapshotVersion"');
        expect(executedSqlCalls[1].sql).not.toMatch(/\bCASCADE\b/i);
        expect(executedSqlCalls[1].sql).not.toContain('AuthLockout');

        // 3. Tier 1 includes SnapshotVersion with 51 restored AppConfig snapshots + uncovered fallback snapshots (no duplicate AppConfig snapshot, no rsvpDraft)
        const tier1Call = executedSqlCalls[2];
        expect(tier1Call.sql).toContain('"tenant_ceremony"."SnapshotVersion"');
        const snapshotParamJson = tier1Call.values[tier1Call.values.length - 1] as string;
        const insertedSnapshots = JSON.parse(snapshotParamJson) as Array<{
          entityType: string;
          entityId: string;
          author: string;
          data: Record<string, unknown>;
        }>;
        // AppConfig was covered -> zero Admin/BulkImport snapshots for AppConfig
        expect(
          insertedSnapshots.filter(
            (s) => s.entityType === 'AppConfig' && s.author === 'Admin/BulkImport',
          ),
        ).toHaveLength(0);
        // Uncovered InvitationCode gets 1 sanitized Admin/BulkImport snapshot with rsvpDraft stripped
        const invFallbackSnaps = insertedSnapshots.filter(
          (s) => s.entityType === 'InvitationCode',
        );
        expect(invFallbackSnaps).toHaveLength(1);
        expect(invFallbackSnaps[0].author).toBe('Admin/BulkImport');
        expect(
          (invFallbackSnaps[0].data.extraFields as Record<string, unknown>).rsvpDraft,
        ).toBeUndefined();
        expect(
          (invFallbackSnaps[0].data.extraFields as Record<string, unknown>).shuttleNeeded,
        ).toBe(true);

        // 4. Tier 2 qualifies WeddingPartySide enum with custom schema
        expect(executedSqlCalls[3].sql).toContain('"tenant_ceremony"."WeddingPartySide"');

        // 5. pruneSnapshotsBulk is called ONLY for AppConfig (51 > 50), not for entities with 1 snapshot
        expect(mockPruneSnapshotsBulk).toHaveBeenCalledTimes(1);
        expect(mockPruneSnapshotsBulk).toHaveBeenCalledWith([
          { entityType: 'AppConfig', entityId: 'global' },
        ]);
      } finally {
        if (originalDbUrl === undefined) {
          delete process.env.DATABASE_URL;
        } else {
          process.env.DATABASE_URL = originalDbUrl;
        }
      }
    });

    test('preserves valid HouseholdMember.tableId, clears orphaned tableId/seatNumber, and backfills legacy members lacking tableId', async () => {
      const backupPayload = {
        appConfig: [
          {
            id: 'global',
            brideName: 'Alice',
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        registryItem: [],
        seatingTable: [
          {
            id: 'tbl-main',
            name: 'Main Table',
            shape: 'round',
            capacity: 8,
            x: 100,
            y: 100,
            width: 120,
            height: 120,
            rotation: 0,
            isSample: false,
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
          {
            id: 'tbl-kids',
            name: 'Kids Table',
            shape: 'round',
            capacity: 6,
            x: 260,
            y: 100,
            width: 100,
            height: 100,
            rotation: 0,
            isSample: false,
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        invitationCode: [
          {
            id: 'inv-split',
            code: 'SPLIT1',
            guestName: 'Elena Rivera',
            used: true,
            tableId: 'tbl-main',
            seatNumber: 1,
            plusOneSeatNumbers: [],
            plusOneAllocations: 2,
            isSample: false,
            partyTags: [],
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
          {
            id: 'inv-orphan',
            code: 'ORPH1',
            guestName: 'Orphan Guest',
            used: true,
            tableId: 'tbl-missing',
            seatNumber: 4,
            plusOneSeatNumbers: [],
            plusOneAllocations: 0,
            isSample: false,
            partyTags: [],
            createdAt: '2026-06-20T00:00:00.000Z',
            updatedAt: '2026-06-20T00:00:00.000Z',
          },
        ],
        householdMember: [
          {
            id: 'm-elena',
            invitationCodeId: 'inv-split',
            fullName: 'Elena Rivera',
            role: 'PRIMARY',
            displayOrder: 0,
            tags: [],
            // Legacy archive omitting tableId -> should backfill from parent inv-split (tbl-main)
            seatNumber: 1,
          },
          {
            id: 'm-lucas',
            invitationCodeId: 'inv-split',
            fullName: 'Lucas Rivera',
            role: 'CHILD',
            displayOrder: 1,
            tags: [],
            // Explicit split-household tableId -> should preserve tbl-kids + seat 2
            tableId: 'tbl-kids',
            seatNumber: 2,
          },
          {
            id: 'm-bad-table',
            invitationCodeId: 'inv-split',
            fullName: 'Mateo Rivera',
            role: 'PARTNER',
            displayOrder: 2,
            tags: [],
            // Orphaned explicit tableId -> should clear both tableId and seatNumber
            tableId: 'tbl-nonexistent',
            seatNumber: 5,
          },
          {
            id: 'm-orphan-parent',
            invitationCodeId: 'inv-orphan',
            fullName: 'Orphan Guest',
            role: 'PRIMARY',
            displayOrder: 0,
            tags: [],
            // Legacy member whose parent invitation had an orphaned table -> clear both
            seatNumber: 4,
          },
        ],
      };

      const householdMemberCreateMany = jest.fn().mockResolvedValue({ count: 4 });
      const mockTx = {
        appConfig: { findMany: jest.fn().mockResolvedValue([]), deleteMany: jest.fn(), createMany: jest.fn() },
        seatingTable: { deleteMany: jest.fn(), createMany: jest.fn() },
        invitationCode: { deleteMany: jest.fn(), createMany: jest.fn() },
        householdMember: { deleteMany: jest.fn(), createMany: householdMemberCreateMany },
        snapshotVersion: { deleteMany: jest.fn(), createMany: jest.fn() },
        contributor: { deleteMany: jest.fn(), createMany: jest.fn() },
        registryItem: { deleteMany: jest.fn(), createMany: jest.fn() },
        attraction: { deleteMany: jest.fn(), createMany: jest.fn() },
        weddingPartyMember: { deleteMany: jest.fn(), createMany: jest.fn() },
        media: { deleteMany: jest.fn(), createMany: jest.fn() },
        contentNode: { deleteMany: jest.fn(), createMany: jest.fn() },
        subEvent: { deleteMany: jest.fn(), createMany: jest.fn() },
        subEventRsvp: { deleteMany: jest.fn(), createMany: jest.fn() },
        householdMemberSubEventRsvp: { deleteMany: jest.fn(), createMany: jest.fn() },
        subEventInvitationRule: { deleteMany: jest.fn(), createMany: jest.fn() },
        registryItemNote: { deleteMany: jest.fn(), createMany: jest.fn() },
        rsvpAuditLog: { deleteMany: jest.fn(), createMany: jest.fn() },
        broadcastLog: { deleteMany: jest.fn(), createMany: jest.fn() },
        guestUploadToken: { deleteMany: jest.fn(), createMany: jest.fn() },
      };

      mockPrisma.$transaction.mockImplementation(
        async (callback: (tx: typeof mockTx) => unknown) => callback(mockTx),
      );

      const req = new NextRequest(
        'http://localhost/api/admin/maintenance/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(backupPayload),
        },
      );
      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(householdMemberCreateMany).toHaveBeenCalledTimes(1);

      const inserted = householdMemberCreateMany.mock.calls[0][0].data as Array<{
        id: string;
        tableId: string | null;
        seatNumber: number | null;
      }>;
      expect(inserted.map((m) => ({ id: m.id, tableId: m.tableId, seatNumber: m.seatNumber }))).toEqual([
        { id: 'm-elena', tableId: 'tbl-main', seatNumber: 1 },
        { id: 'm-lucas', tableId: 'tbl-kids', seatNumber: 2 },
        { id: 'm-bad-table', tableId: null, seatNumber: null },
        { id: 'm-orphan-parent', tableId: null, seatNumber: null },
      ]);
    });

    it('accepts backup payloads above 256 KiB up to 25 MiB and rejects payloads above 25 MiB with HTTP 413', async () => {
      mockIsAdminRequest.mockResolvedValue(true);

      // Payload > 256 KiB (exceeds default limit) should pass body size check and reach validation (400), not 413
      const largeBackupPayload = JSON.stringify({
        appConfig: [],
        registryItem: [],
        notes: 'x'.repeat(300 * 1024),
      });
      const withinOverrideReq = new NextRequest(
        'http://localhost/api/admin/maintenance/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: largeBackupPayload,
        },
      );
      const withinOverrideRes = await POST(withinOverrideReq);
      expect(withinOverrideRes.status).not.toBe(413);
      mockPrisma.$transaction.mockClear();

      // Payload > 25 MiB must be rejected with HTTP 413 before touching Prisma
      const oversizedReq = new NextRequest(
        'http://localhost/api/admin/maintenance/import',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': String(25 * 1024 * 1024 + 1),
          },
          body: JSON.stringify({ appConfig: [], registryItem: [] }),
        },
      );
      const oversizedRes = await POST(oversizedReq);
      expect(oversizedRes.status).toBe(413);
      expect(await oversizedRes.json()).toEqual({
        success: false,
        error: 'Request body too large',
      });
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });
  });
});
