/** @jest-environment node */

import { NextRequest } from 'next/server';
import {
  EXTERNAL_REGISTRY_PRESETS,
  EXTERNAL_REGISTRY_PROVIDERS,
  getExternalRegistryPreset,
  isValidExternalRegistryUrl,
  matchPartnerStoreRegistryUrl,
  sanitizeExternalRegistryHref,
} from '@/utils/externalRegistryPresets';
import {
  ExternalRegistryCreateInputSchema,
  ExternalRegistryUpdateInputSchema,
  translateExternalRegistrySnapshot,
} from '../schemas';
import { ExternalRegistryAdminService } from '../external-registry.admin.service';
import { createBatchAuditSnapshots } from '@/lib/audit';
import { GET as storesGET, POST as storesPOST } from '../api/stores';
import { DatabaseBackupSchema, reviveDates } from '@/utils/backupValidation';
import { createDemoStore } from '@/lib/staticDemo/store';
import { createStaticDemoRouter } from '@/lib/staticDemo/router';

const mockTxExternalRegistryCreate = jest.fn();
const mockTxExternalRegistryUpdate = jest.fn();
const mockTxExternalRegistryFindMany = jest.fn();
const mockExternalRegistryFindMany = jest.fn();

jest.mock('@/lib/prisma', () => {
  const mockTx = {
    externalRegistry: {
      create: (...args: unknown[]) => mockTxExternalRegistryCreate(...args),
      update: (...args: unknown[]) => mockTxExternalRegistryUpdate(...args),
      findMany: (...args: unknown[]) => mockTxExternalRegistryFindMany(...args),
    },
  };

  return {
    prisma: {
      externalRegistry: {
        create: jest.fn(),
        update: jest.fn(),
        findMany: (...args: unknown[]) => mockExternalRegistryFindMany(...args),
      },
      $transaction: jest.fn((callback: (_tx: typeof mockTx) => unknown) =>
        callback(mockTx),
      ),
    },
  };
});

jest.mock('@/lib/audit', () => ({
  createAuditSnapshot: jest.fn(),
  createBatchAuditSnapshots: jest.fn(),
}));

const mockIsAdminRequest = jest.fn();
jest.mock('@/core/auth/auth.server', () => ({
  isAdminRequest: (...args: unknown[]) => mockIsAdminRequest(...args),
}));

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({
    modules: { registry: true, groupGifting: true },
  }),
}));

jest.mock('next/cache', () => ({
  revalidatePath: jest.fn(),
  revalidateTag: jest.fn(),
}));

describe('External Store Registry Validation, Service, API & Backup Contracts', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsAdminRequest.mockResolvedValue(true);
  });

  describe('URL scheme validation & retailer presets', () => {
    it('defines presets for Amazon, Target, Crate & Barrel, Williams Sonoma, and Custom Store', () => {
      expect(EXTERNAL_REGISTRY_PROVIDERS).toEqual([
        'amazon',
        'target',
        'crate_and_barrel',
        'williams_sonoma',
        'custom',
      ]);
      expect(EXTERNAL_REGISTRY_PRESETS.map((p) => p.label)).toEqual([
        'Amazon',
        'Target',
        'Crate & Barrel',
        'Williams Sonoma',
        'Custom Store',
      ]);
      expect(getExternalRegistryPreset('crate_and_barrel').defaultTitle).toBe(
        'Crate & Barrel Registry',
      );
      expect(getExternalRegistryPreset('unknown-provider').id).toBe('custom');
    });

    it('accepts valid https: and http: retailer registry URLs (Amazon, Target, Costco, custom)', () => {
      const validUrls = [
        'https://www.amazon.com/wedding/share/alex-and-jordan',
        'https://www.target.com/gift-registry/gift/alex-and-jordan',
        'https://www.costco.com/wedding-registry?id=12345',
        'https://www.crateandbarrel.com/gift-registry/alex-jordan/r654321',
        'https://www.williams-sonoma.com/registry/alex-jordan',
        'http://registry.local-pottery.example/couple',
      ];

      for (const url of validUrls) {
        expect(isValidExternalRegistryUrl(url)).toBe(true);
        expect(sanitizeExternalRegistryHref(url)).toBe(url);
      }
    });

    it('normalizes bare retailer domains to https:// while rejecting hostnames without a dot', () => {
      expect(sanitizeExternalRegistryHref('www.amazon.com/wedding/share/couple')).toBe(
        'https://www.amazon.com/wedding/share/couple',
      );
      expect(sanitizeExternalRegistryHref('target.com/gift-registry/gift/couple')).toBe(
        'https://target.com/gift-registry/gift/couple',
      );
      const parsed = ExternalRegistryCreateInputSchema.safeParse({
        name: 'Amazon Wedding Registry',
        provider: 'amazon',
        url: 'www.amazon.com/wedding/share/couple',
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.url).toBe('https://www.amazon.com/wedding/share/couple');
      }
    });

    it('detects partner store registry share URLs via matchPartnerStoreRegistryUrl and ignores individual products', () => {
      expect(matchPartnerStoreRegistryUrl('www.amazon.com/wedding/share/couple')).toMatchObject({
        provider: 'amazon',
        defaultTitle: 'Amazon Wedding Registry',
        normalizedUrl: 'https://www.amazon.com/wedding/share/couple',
      });
      expect(
        matchPartnerStoreRegistryUrl('https://www.target.com/gift-registry/gift/couple'),
      ).toMatchObject({
        provider: 'target',
        defaultTitle: 'Target Registry',
      });
      expect(
        matchPartnerStoreRegistryUrl('https://www.crateandbarrel.com/gift-registry/couple/r123'),
      ).toMatchObject({
        provider: 'crate_and_barrel',
      });
      expect(matchPartnerStoreRegistryUrl('https://www.amazon.com/dp/B00005IFEF')).toBeNull();
      expect(
        matchPartnerStoreRegistryUrl('https://www.target.com/p/stand-mixer/-/A-12345678'),
      ).toBeNull();
    });

    it('strictly rejects javascript:, data:, vbscript:, mailto:, protocol-relative, relative, and dotless-host URLs', () => {
      const unsafeUrls = [
        '',
        '   ',
        'javascript:alert(document.cookie)',
        'JAVASCRIPT:alert(1)',
        '  javascript:void(0)',
        'data:text/html,<script>alert(1)</script>',
        'vbscript:msgbox(1)',
        'mailto:couple@example.com',
        'file:///etc/passwd',
        '//evil.example.com/phish',
        '/registry/local-path',
        'localhost/wedding/registry',
        'https://localhost/registry',
        'intranet/share/couple',
        'https://example.com/bad\0null',
      ];

      for (const unsafe of unsafeUrls) {
        expect(isValidExternalRegistryUrl(unsafe)).toBe(false);
        expect(sanitizeExternalRegistryHref(unsafe)).toBeNull();
        expect(
          ExternalRegistryCreateInputSchema.safeParse({
            name: 'Unsafe Store',
            provider: 'custom',
            url: unsafe,
          }).success,
        ).toBe(false);
      }
    });

    it('normalizes historical snapshots safely via translateExternalRegistrySnapshot', () => {
      const normalized = translateExternalRegistrySnapshot({
        id: 'store-snap-1',
        name: 'Target Registry',
        provider: 'target',
        url: 'https://www.target.com/gift-registry/gift/couple',
        note: 'Everyday items',
      });
      expect(normalized).toMatchObject({
        name: 'Target Registry',
        provider: 'target',
        url: 'https://www.target.com/gift-registry/gift/couple',
        note: 'Everyday items',
        displayOrder: 0,
        isVisible: true,
        isSample: false,
      });

      const fallback = translateExternalRegistrySnapshot({
        name: 'Bad Snapshot',
        url: 'javascript:alert(1)',
      });
      expect(fallback).toBeNull();
    });
  });

  describe('ExternalRegistryAdminService', () => {
    it('creates store registries with auto-incremented displayOrder and updates/reorders without scraping', async () => {
      const service = new ExternalRegistryAdminService();
      mockTxExternalRegistryFindMany.mockResolvedValue([
        { id: 'existing-max', displayOrder: 2 },
      ]);
      mockTxExternalRegistryCreate.mockImplementation(
        async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'ext-1',
          createdAt: new Date('2026-06-01T00:00:00.000Z'),
          updatedAt: new Date('2026-06-01T00:00:00.000Z'),
          isSample: false,
          ...data,
        }),
      );

      const created = await service.create({
        name: 'Target Registry',
        provider: 'target',
        url: 'https://www.target.com/gift-registry/gift/alex-jordan',
        note: 'Everyday essentials',
      });

      expect(created.displayOrder).toBe(3);
      expect(created.isVisible).toBe(true);
      expect(created.provider).toBe('target');

      await expect(
        service.create({
          name: 'XSS Attempt',
          provider: 'custom',
          url: 'javascript:alert(1)',
        }),
      ).rejects.toThrow(/Validation Error/);

      expect(
        ExternalRegistryUpdateInputSchema.safeParse({
          isVisible: false,
          note: null,
        }).success,
      ).toBe(true);
    });

    it('reorders external registries via BaseService.reorder with validation and batch audit snapshots', async () => {
      const service = new ExternalRegistryAdminService();
      mockTxExternalRegistryFindMany.mockResolvedValue([
        { id: 'ext-1' },
        { id: 'ext-2' },
      ]);
      mockTxExternalRegistryUpdate.mockImplementation(
        async (args: { where: { id: string }; data: { displayOrder: number } }) => ({
          id: args.where.id,
          name: `Store ${args.where.id}`,
          displayOrder: args.data.displayOrder,
        }),
      );

      await service.reorder(['ext-2', 'ext-1'], 'Coordinator');

      expect(mockTxExternalRegistryFindMany).toHaveBeenCalledWith({
        where: { id: { in: ['ext-2', 'ext-1'] } },
        select: { id: true },
      });
      expect(mockTxExternalRegistryUpdate).toHaveBeenNthCalledWith(1, {
        where: { id: 'ext-2' },
        data: { displayOrder: 0 },
      });
      expect(mockTxExternalRegistryUpdate).toHaveBeenNthCalledWith(2, {
        where: { id: 'ext-1' },
        data: { displayOrder: 1 },
      });
      expect(createBatchAuditSnapshots).toHaveBeenCalledWith(
        'ExternalRegistry',
        [
          { id: 'ext-2', name: 'Store ext-2', displayOrder: 0 },
          { id: 'ext-1', name: 'Store ext-1', displayOrder: 1 },
        ],
        'Coordinator',
        expect.any(Object),
      );

      await expect(service.reorder([], 'Admin')).rejects.toThrow(
        'Ordered IDs array cannot be empty',
      );
      await expect(service.reorder(['ext-1', 'ext-1'], 'Admin')).rejects.toThrow(
        'Duplicate external registry IDs are not allowed',
      );

      mockTxExternalRegistryFindMany.mockResolvedValueOnce([{ id: 'ext-1' }]);
      await expect(service.reorder(['ext-1', 'missing-ext'], 'Admin')).rejects.toThrow(
        'Invalid external registry ID(s): missing-ext',
      );
    });
  });

  describe('/api/registry/stores route handler (zero scraping)', () => {
    it('returns visible external registries ordered by displayOrder on GET', async () => {
      mockExternalRegistryFindMany.mockResolvedValue([
        {
          id: 'store-1',
          name: 'Amazon Wedding Registry',
          provider: 'amazon',
          url: 'https://www.amazon.com/wedding/share/couple',
          note: 'Home essentials',
          displayOrder: 0,
          isVisible: true,
          isSample: false,
          createdAt: new Date('2026-05-01T00:00:00.000Z'),
          updatedAt: new Date('2026-05-01T00:00:00.000Z'),
        },
      ]);

      const req = new NextRequest('http://localhost:3000/api/registry/stores', {
        method: 'GET',
      });
      const res = await storesGET(req);
      expect(res.status).toBe(200);
      const body = await res.json();
      const payload = body.data ?? body;
      expect(payload.stores).toHaveLength(1);
      expect(payload.stores[0].name).toBe('Amazon Wedding Registry');
      expect(mockExternalRegistryFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { isVisible: true, isSample: false },
        }),
      );

      // Non-admin requesting includeSample=true is still filtered to isSample: false
      mockIsAdminRequest.mockResolvedValueOnce(false);
      const nonAdminSampleReq = new NextRequest(
        'http://localhost:3000/api/registry/stores?includeSample=true',
        { method: 'GET' },
      );
      await storesGET(nonAdminSampleReq);
      expect(mockExternalRegistryFindMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: { isVisible: true, isSample: false },
        }),
      );

      // Admin requesting includeSample=true includes sample rows
      mockIsAdminRequest.mockResolvedValueOnce(true);
      const adminSampleReq = new NextRequest(
        'http://localhost:3000/api/registry/stores?includeSample=true',
        { method: 'GET' },
      );
      await storesGET(adminSampleReq);
      expect(mockExternalRegistryFindMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: { isVisible: true },
        }),
      );
    });

    it('creates Target and Costco registry links directly on POST without invoking any scraper and rejects unsafe schemes', async () => {
      const fetchSpy = jest.spyOn(globalThis, 'fetch');
      mockExternalRegistryFindMany.mockResolvedValue([
        { id: 'store-0', displayOrder: 0 },
      ]);
      mockTxExternalRegistryFindMany.mockResolvedValue([
        { id: 'store-0', displayOrder: 0 },
      ]);
      mockTxExternalRegistryCreate.mockImplementation(
        async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'store-costco',
          createdAt: new Date('2026-05-01T00:00:00.000Z'),
          updatedAt: new Date('2026-05-01T00:00:00.000Z'),
          isSample: false,
          ...data,
        }),
      );

      const postReq = new NextRequest('http://localhost:3000/api/registry/stores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Costco Registry',
          provider: 'custom',
          url: 'https://www.costco.com/wedding-registry/couple',
          note: 'Appliances & luggage',
        }),
      });
      const postRes = await storesPOST(postReq);
      expect(postRes.status).toBe(201);
      expect(fetchSpy).not.toHaveBeenCalled();

      const badReq = new NextRequest('http://localhost:3000/api/registry/stores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Bad URL',
          provider: 'custom',
          url: 'data:text/html,<script>alert(1)</script>',
        }),
      });
      const badRes = await storesPOST(badReq);
      expect(badRes.status).toBe(400);

      fetchSpy.mockRestore();
    });
  });

  describe('Backup validation & static demo export/import round-trip', () => {
    it('preserves linked store registries and displayOrder across JSON backup export/import and accepts legacy archives without externalRegistry', async () => {
      const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
      const router = createStaticDemoRouter({ store, mode: 'browser' });

      // Add a store registry and reorder stores
      const createRes = await router('http://localhost:3000/api/registry/stores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Williams Sonoma Registry',
          provider: 'williams_sonoma',
          url: 'https://www.williams-sonoma.com/registry/couple',
          note: 'Cookware & entertaining',
          isVisible: true,
        }),
      });
      expect(createRes?.status).toBe(201);
      const createdJson = await createRes!.json();
      const createdPayload = createdJson.data ?? createdJson;
      const createdStore = createdPayload.store ?? createdPayload;

      const currentIds = store.getSnapshot().externalRegistry.map((s) => s.id);
      const reversedIds = [...currentIds].reverse();

      const reorderRes = await router(
        'http://localhost:3000/api/admin/external-registries',
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'reorder', orderedIds: reversedIds }),
        },
      );
      expect(reorderRes?.status).toBe(200);

      // Export full site backup
      const exportRes = await router(
        'http://localhost:3000/api/admin/maintenance/export',
      );
      expect(exportRes?.status).toBe(200);
      const exportedRaw = await exportRes!.json();
      const exportedBackup = exportedRaw.data ?? exportedRaw;

      const parsedExport = DatabaseBackupSchema.safeParse(
        reviveDates(structuredClone(exportedBackup)),
      );
      expect(parsedExport.success).toBe(true);
      expect(exportedBackup.externalRegistry[0].id).toBe(createdStore.id);
      expect(exportedBackup.externalRegistry[0].displayOrder).toBe(0);

      // Wipe stores then re-import backup and confirm order + fields survive
      store.mutate((draft) => {
        draft.externalRegistry = [];
      });
      expect(store.getSnapshot().externalRegistry).toHaveLength(0);

      const importRes = await router(
        'http://localhost:3000/api/admin/maintenance/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(exportedBackup),
        },
      );
      expect(importRes?.status).toBe(200);

      const restoredStores = store.getSnapshot().externalRegistry;
      expect(restoredStores.map((s) => s.id)).toEqual(reversedIds);
      expect(restoredStores[0].name).toBe('Williams Sonoma Registry');

      // Legacy v2.0 archive omitting externalRegistry still validates cleanly
      const legacyPayload = structuredClone(exportedBackup) as Record<
        string,
        unknown
      >;
      delete legacyPayload.externalRegistry;
      const parsedLegacy = DatabaseBackupSchema.safeParse(
        reviveDates(legacyPayload),
      );
      expect(parsedLegacy.success).toBe(true);
    });
  });
});
