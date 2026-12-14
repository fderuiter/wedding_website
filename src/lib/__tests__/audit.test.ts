/**
 * @jest-environment node
 */

import { reviveDates } from '@/app/api/admin/maintenance/import/route';
import {
  createAuditSnapshot,
  createBatchAuditSnapshots,
  generateMonotonicSnapshotMetadata,
  pruneSnapshotsBulk,
} from '@/lib/audit';
import { executeInTransaction } from '@/lib/transaction';
import { prisma } from '@/lib/prisma';

jest.mock('@/lib/prisma', () => ({
  prisma: {
    $executeRaw: jest.fn(),
    snapshotVersion: {
      create: jest.fn(),
      createMany: jest.fn(),
      findMany: jest.fn(),
      deleteMany: jest.fn(),
    },
  },
}));

const mockPrisma = prisma as any;

async function flushDeferredPruning(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('High-Throughput Safe Backup Import & Audit Pruning Utilities', () => {
  const originalLimit = process.env.HISTORY_VERSION_LIMIT;
  let defaultExecuteRawMock: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    if (originalLimit === undefined) {
      delete process.env.HISTORY_VERSION_LIMIT;
    } else {
      process.env.HISTORY_VERSION_LIMIT = originalLimit;
    }
    defaultExecuteRawMock = jest.fn().mockResolvedValue(0);
    mockPrisma.$executeRaw = defaultExecuteRawMock;
    delete mockPrisma.$transaction;
    mockPrisma.snapshotVersion.create.mockResolvedValue({ id: 'snap-default' });
    mockPrisma.snapshotVersion.findMany.mockResolvedValue([]);
    mockPrisma.snapshotVersion.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.snapshotVersion.createMany.mockResolvedValue({ count: 0 });
  });

  afterAll(() => {
    if (originalLimit === undefined) {
      delete process.env.HISTORY_VERSION_LIMIT;
    } else {
      process.env.HISTORY_VERSION_LIMIT = originalLimit;
    }
  });

  describe('reviveDates - Iterative deep-traversal', () => {
    it('revives dates in shallow objects', () => {
      const obj = {
        name: 'test',
        createdAt: '2026-08-03T10:00:00.000Z',
      };
      const revived = reviveDates(obj);
      expect(revived.createdAt).toBeInstanceOf(Date);
      expect(revived.createdAt.toISOString()).toBe('2026-08-03T10:00:00.000Z');
    });

    it('successfully processes an extremely deeply nested object (100 levels) without blowing the call stack', () => {
      const levels = 100;
      let root: any = { createdAt: '2026-08-03T10:00:00.000Z' };
      for (let i = 0; i < levels; i++) {
        root = { child: root };
      }

      let revived: any;
      expect(() => {
        revived = reviveDates(root);
      }).not.toThrow();

      let current = revived;
      for (let i = 0; i < levels; i++) {
        current = current.child;
      }
      expect(current.createdAt).toBeInstanceOf(Date);
      expect(current.createdAt.toISOString()).toBe('2026-08-03T10:00:00.000Z');
    });
  });

  describe('pruneSnapshotsBulk - PostgreSQL Window DELETE & Mock Fallback', () => {
    it('executes a single parameterized DELETE ... USING window query via $executeRaw with UNNEST and ROW_NUMBER()', async () => {
      process.env.HISTORY_VERSION_LIMIT = '25';
      mockPrisma.$executeRaw.mockResolvedValueOnce(12);

      await pruneSnapshotsBulk([
        { entityType: 'appconfig', entityId: 'global' },
        { entityType: 'RegistryItem', entityId: 'ri1' },
        { entityType: 'AppConfig', entityId: 'global' }, // duplicate should be deduplicated
      ]);

      expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(1);
      expect(mockPrisma.snapshotVersion.findMany).not.toHaveBeenCalled();
      expect(mockPrisma.snapshotVersion.deleteMany).not.toHaveBeenCalled();

      const sqlArg = mockPrisma.$executeRaw.mock.calls[0][0];
      const normalizedSql = sqlArg.strings.join('?').replace(/\s+/g, ' ').trim();

      expect(normalizedSql).toContain('DELETE FROM "public"."SnapshotVersion"');
      expect(normalizedSql).toContain('JOIN "public"."SnapshotVersion" AS s');
      expect(normalizedSql).toContain('USING');
      expect(normalizedSql).toContain('UNNEST');
      expect(normalizedSql).toContain(
        'ROW_NUMBER() OVER ( PARTITION BY "entityType", "entityId" ORDER BY "createdAt" DESC, "id" DESC )'
      );
      expect(sqlArg.values).toEqual([['AppConfig', 'RegistryItem'], ['global', 'ri1'], 25]);
    });

    it('returns early without querying when entities array is empty', async () => {
      await pruneSnapshotsBulk([]);
      expect(mockPrisma.$executeRaw).not.toHaveBeenCalled();
      expect(mockPrisma.snapshotVersion.findMany).not.toHaveBeenCalled();
    });

    it('falls back to mocked findMany and deleteMany when prisma.$executeRaw is omitted', async () => {
      delete mockPrisma.$executeRaw;

      const entities = [
        { entityType: 'AppConfig', entityId: 'global' },
        { entityType: 'RegistryItem', entityId: 'ri1' },
      ];

      const mockSnapshots: any[] = [];
      for (let i = 0; i < 52; i++) {
        mockSnapshots.push({
          id: `app-config-id-${i}`,
          entityType: 'AppConfig',
          entityId: 'global',
        });
      }
      for (let i = 0; i < 51; i++) {
        mockSnapshots.push({
          id: `registry-item-id-${i}`,
          entityType: 'RegistryItem',
          entityId: 'ri1',
        });
      }

      mockPrisma.snapshotVersion.findMany.mockResolvedValue(mockSnapshots);
      mockPrisma.snapshotVersion.deleteMany.mockResolvedValue({ count: 3 });

      await pruneSnapshotsBulk(entities);

      expect(mockPrisma.snapshotVersion.findMany).toHaveBeenCalledWith({
        where: {
          OR: [
            { entityType: 'AppConfig', entityId: 'global' },
            { entityType: 'RegistryItem', entityId: 'ri1' },
          ],
        },
        orderBy: [
          { entityType: 'asc' },
          { entityId: 'asc' },
          { createdAt: 'desc' },
          { id: 'desc' },
        ],
        select: { id: true, entityType: true, entityId: true },
      });

      expect(mockPrisma.snapshotVersion.deleteMany).toHaveBeenCalledTimes(1);
      const deleteArgs = mockPrisma.snapshotVersion.deleteMany.mock.calls[0][0];
      expect(deleteArgs.where.id.in).toEqual([
        'app-config-id-50',
        'app-config-id-51',
        'registry-item-id-50',
      ]);
    });

    it('does not trigger deleteMany in fallback mode if no snapshots exceed the retention limit', async () => {
      delete mockPrisma.$executeRaw;

      mockPrisma.snapshotVersion.findMany.mockResolvedValue([
        { id: '1', entityType: 'AppConfig', entityId: 'global' },
        { id: '2', entityType: 'AppConfig', entityId: 'global' },
      ]);

      await pruneSnapshotsBulk([{ entityType: 'AppConfig', entityId: 'global' }]);

      expect(mockPrisma.snapshotVersion.findMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.snapshotVersion.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('createAuditSnapshot - Deferred Single-Entity Pruning & txClient Isolation', () => {
    it('resolves without awaiting pruning and triggers deferred single-entity window pruning on prisma', async () => {
      let resolvePrune!: (_count: number) => void;
      mockPrisma.$executeRaw.mockImplementationOnce(
        () =>
          new Promise<number>((resolve) => {
            resolvePrune = resolve;
          })
      );
      mockPrisma.snapshotVersion.create.mockResolvedValue({ id: 'snap-1' });

      await createAuditSnapshot('registryitem', 'item-123', { name: 'Gift' }, 'Admin');

      expect(mockPrisma.snapshotVersion.create).toHaveBeenCalledWith({
        data: {
          entityType: 'RegistryItem',
          entityId: 'item-123',
          data: { name: 'Gift' },
          author: 'Admin',
        },
      });

      await flushDeferredPruning();

      expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(1);
      const sqlArg = mockPrisma.$executeRaw.mock.calls[0][0];
      expect(sqlArg.values).toEqual([['RegistryItem'], ['item-123'], 50]);

      resolvePrune(1);
      await flushDeferredPruning();
    });

    it('isolates standalone uncommitted txClient without running premature pruning on prisma or txClient', async () => {
      const mockTx = {
        $executeRaw: jest.fn(),
        snapshotVersion: {
          create: jest.fn().mockResolvedValue({ id: 'snap-tx' }),
          findMany: jest.fn(),
          deleteMany: jest.fn(),
        },
      };

      await createAuditSnapshot('RegistryItem', 'item-456', { name: 'Gift Tx' }, 'User', mockTx);
      await flushDeferredPruning();

      expect(mockTx.snapshotVersion.create).toHaveBeenCalledWith({
        data: {
          entityType: 'RegistryItem',
          entityId: 'item-456',
          data: { name: 'Gift Tx' },
          author: 'User',
        },
      });
      expect(mockTx.$executeRaw).not.toHaveBeenCalled();
      expect(mockPrisma.snapshotVersion.create).not.toHaveBeenCalled();
      expect(mockPrisma.$executeRaw).not.toHaveBeenCalled();
    });

    it('defers pruning through executeInTransaction until txClient commits on prisma and skips pruning on rollback', async () => {
      const mockTx = {
        $executeRaw: jest.fn(),
        snapshotVersion: {
          create: jest.fn().mockResolvedValue({ id: 'snap-tx-commit' }),
          createMany: jest.fn().mockResolvedValue({ count: 2 }),
        },
      };

      mockPrisma.$transaction = jest.fn(async (cb: any) => cb(mockTx));

      const txResult = await executeInTransaction(mockPrisma, async (tx) => {
        await createAuditSnapshot('RegistryItem', 'item-1', { name: 'One' }, 'Admin', tx);
        await createBatchAuditSnapshots(
          'Contributor',
          [{ id: 'c-1', name: 'Alice' }],
          'Admin',
          tx
        );

        // Pruning must NOT execute while transaction is still uncommitted
        expect(mockPrisma.$executeRaw).not.toHaveBeenCalled();
        expect(mockTx.$executeRaw).not.toHaveBeenCalled();
        return 'committed';
      });

      expect(txResult).toBe('committed');
      expect(mockTx.$executeRaw).not.toHaveBeenCalled();

      await flushDeferredPruning();

      // Coalesced post-commit pruning runs once on root prisma client
      expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(1);
      const sqlArg = mockPrisma.$executeRaw.mock.calls[0][0];
      expect(sqlArg.values).toEqual([
        ['RegistryItem', 'Contributor'],
        ['item-1', 'c-1'],
        50,
      ]);

      // Verify rollback discards queued post-commit pruning
      jest.clearAllMocks();
      await expect(
        executeInTransaction(mockPrisma, async (tx) => {
          await createAuditSnapshot('RegistryItem', 'item-rb', { name: 'Rollback' }, 'Admin', tx);
          throw new Error('Simulated transaction failure');
        })
      ).rejects.toThrow('Simulated transaction failure');

      await flushDeferredPruning();
      expect(mockPrisma.$executeRaw).not.toHaveBeenCalled();
    });
  });

  describe('createBatchAuditSnapshots - Transactional Batch Audit Snapshots', () => {
    it('returns early when records array is empty or undefined', async () => {
      await createBatchAuditSnapshots('Contributor', []);
      expect(mockPrisma.snapshotVersion.createMany).not.toHaveBeenCalled();

      await createBatchAuditSnapshots('Contributor', null as any);
      expect(mockPrisma.snapshotVersion.createMany).not.toHaveBeenCalled();

      await flushDeferredPruning();
      expect(mockPrisma.$executeRaw).not.toHaveBeenCalled();
    });

    it('creates snapshots in bulk using createMany, normalizes entityType, and schedules window pruning', async () => {
      mockPrisma.snapshotVersion.createMany.mockResolvedValue({ count: 2 });

      const records = [
        { id: 'c1', name: 'Alice', thankYouStatus: 'Sent' },
        { id: 'c2', name: 'Bob', thankYouStatus: 'Sent' },
      ];

      await createBatchAuditSnapshots('contributor', records, 'Admin');

      expect(mockPrisma.snapshotVersion.createMany).toHaveBeenCalledWith({
        data: [
          {
            entityType: 'Contributor',
            entityId: 'c1',
            data: records[0],
            author: 'Admin',
          },
          {
            entityType: 'Contributor',
            entityId: 'c2',
            data: records[1],
            author: 'Admin',
          },
        ],
      });

      await flushDeferredPruning();
      expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(1);
      expect(mockPrisma.$executeRaw.mock.calls[0][0].values).toEqual([
        ['Contributor', 'Contributor'],
        ['c1', 'c2'],
        50,
      ]);
    });

    it('uses custom txClient when passed without touching prisma prematurely', async () => {
      const customTxClient = {
        snapshotVersion: {
          createMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
      };

      const records = [{ id: 'c1', name: 'Alice' }];

      await createBatchAuditSnapshots('Contributor', records, 'System', customTxClient);
      await flushDeferredPruning();

      expect(customTxClient.snapshotVersion.createMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.snapshotVersion.createMany).not.toHaveBeenCalled();
      expect(mockPrisma.$executeRaw).not.toHaveBeenCalled();
    });

    it('skips deferred snapshot pruning when skipPrune is true while preserving bulk snapshot creation', async () => {
      const mockTx = {
        $executeRaw: jest.fn(),
        snapshotVersion: {
          createMany: jest.fn().mockResolvedValue({ count: 2 }),
        },
      };
      mockPrisma.$transaction = jest.fn(async (cb: any) => cb(mockTx));

      await createBatchAuditSnapshots(
        'Media',
        [
          { id: 'm1', url: '/uploads/photos/1.jpg' },
          { id: 'm2', url: '/uploads/photos/2.jpg' },
        ],
        'Guest',
        undefined,
        { skipPrune: true }
      );

      await executeInTransaction(mockPrisma, async (tx) => {
        await createBatchAuditSnapshots(
          'ContentNode',
          [
            { id: 'n1', type: 'Photo' },
            { id: 'n2', type: 'Photo' },
          ],
          'Guest',
          tx,
          { skipPrune: true }
        );
      });

      await flushDeferredPruning();

      expect(mockPrisma.snapshotVersion.createMany).toHaveBeenCalledTimes(1);
      expect(mockTx.snapshotVersion.createMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.$executeRaw).not.toHaveBeenCalled();
      expect(mockTx.$executeRaw).not.toHaveBeenCalled();
    });

    it('mints strictly monotonic RFC 9562 UUIDv7 IDs across 5,000 same-millisecond snapshots and passes them to non-mock Prisma delegates', async () => {
      const fixedNow = 1_796_250_000_123;
      const uuidV7Regex =
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
      const dateNowSpy = jest.spyOn(Date, 'now').mockReturnValue(fixedNow);

      try {
        await jest.isolateModulesAsync(async () => {
          const isolatedAudit = await import('@/lib/audit');
          const batchPayloads: any[] = [];
          const createdPayloads: any[] = [];
          const createdManyPayloads: any[] = [];
          const realDelegateClient = {
            snapshotVersion: {
              async create(args: any) {
                createdPayloads.push(args.data);
                return args.data;
              },
              async createMany(args: any) {
                if (args.data.length === 5_000) {
                  batchPayloads.push(...args.data);
                } else {
                  createdManyPayloads.push(...args.data);
                }
                return { count: args.data.length };
              },
            },
          };

          const records = Array.from({ length: 5_000 }, (_, i) => ({
            id: `item-${i}`,
            step: i,
          }));

          await isolatedAudit.createBatchAuditSnapshots(
            'RegistryItem',
            records,
            'Admin',
            realDelegateClient,
            { skipPrune: true }
          );

          expect(batchPayloads).toHaveLength(5_000);
          for (let i = 0; i < batchPayloads.length; i++) {
            const id: string = batchPayloads[i].id;
            expect(id).toMatch(uuidV7Regex);
            if (i > 0) {
              expect(id > batchPayloads[i - 1].id).toBe(true);
            }
          }

          await isolatedAudit.createAuditSnapshot(
            'RegistryItem',
            'item-v7',
            { step: 1 },
            'Admin',
            realDelegateClient,
            { skipPrune: true }
          );
          await isolatedAudit.createBatchAuditSnapshots(
            'RegistryItem',
            [
              { id: 'item-v7', step: 2 },
              { id: 'item-v7', step: 3 },
            ],
            'Admin',
            realDelegateClient,
            { skipPrune: true }
          );

          expect(createdPayloads).toHaveLength(1);
          expect(createdPayloads[0].id).toMatch(uuidV7Regex);
          expect(createdPayloads[0].createdAt).toBeInstanceOf(Date);
          expect(createdManyPayloads).toHaveLength(2);
          expect(createdManyPayloads[0].id > createdPayloads[0].id).toBe(true);
          expect(createdManyPayloads[1].id > createdManyPayloads[0].id).toBe(true);
          expect(createdManyPayloads[0].createdAt.getTime()).toBeGreaterThanOrEqual(
            createdPayloads[0].createdAt.getTime()
          );
          expect(createdManyPayloads[1].createdAt.getTime()).toBeGreaterThanOrEqual(
            createdManyPayloads[0].createdAt.getTime()
          );

          // Even if wall clock steps backwards by 10ms, createdAt and id remain strictly non-decreasing
          dateNowSpy.mockReturnValue(fixedNow + 50_000);
          await isolatedAudit.createAuditSnapshot(
            'RegistryItem',
            'item-clock',
            { step: 'forward' },
            'Admin',
            realDelegateClient,
            { skipPrune: true }
          );
          dateNowSpy.mockReturnValue(fixedNow + 49_990);
          await isolatedAudit.createAuditSnapshot(
            'RegistryItem',
            'item-clock',
            { step: 'backward' },
            'Admin',
            realDelegateClient,
            { skipPrune: true }
          );

          const forward = createdPayloads[1];
          const backward = createdPayloads[2];
          expect(backward.createdAt.getTime()).toBeGreaterThanOrEqual(forward.createdAt.getTime());
          expect(backward.id > forward.id).toBe(true);
        });
      } finally {
        dateNowSpy.mockRestore();
      }
    });

    it('assigns a consistent batch createdAt timestamp even if Date.now() ticks mid-batch while keeping UUIDv7 IDs strictly monotonic', async () => {
      let currentMs = 1_796_250_100_000;
      const dateNowSpy = jest.spyOn(Date, 'now').mockImplementation(() => {
        currentMs += 1;
        return currentMs;
      });

      try {
        await jest.isolateModulesAsync(async () => {
          const isolatedAudit = await import('@/lib/audit');
          const batchPayloads: any[] = [];
          const realDelegateClient = {
            snapshotVersion: {
              async createMany(args: any) {
                batchPayloads.push(...args.data);
                return { count: args.data.length };
              },
            },
          };

          await isolatedAudit.createBatchAuditSnapshots(
            'InvitationCode',
            [
              { id: 'inv-2', code: 'PAR002' },
              { id: 'inv-1', code: 'PAR001' },
              { id: 'inv-3', code: 'PAR003' },
            ],
            'ParityAuthor',
            realDelegateClient,
            { skipPrune: true }
          );

          expect(batchPayloads).toHaveLength(3);
          const firstTs = batchPayloads[0].createdAt.getTime();
          expect(batchPayloads[1].createdAt.getTime()).toBe(firstTs);
          expect(batchPayloads[2].createdAt.getTime()).toBe(firstTs);
          expect(batchPayloads[1].id > batchPayloads[0].id).toBe(true);
          expect(batchPayloads[2].id > batchPayloads[1].id).toBe(true);
        });
      } finally {
        dateNowSpy.mockRestore();
      }
    });
  });

  describe('generateMonotonicSnapshotMetadata', () => {
    it('exports a helper that generates strictly monotonic RFC 9562 UUIDv7 IDs and timestamps', () => {
      const uuidV7Regex =
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
      const baseMs = 1_800_000_000_000;

      const first = generateMonotonicSnapshotMetadata(baseMs);
      const sameMs = generateMonotonicSnapshotMetadata(baseMs);
      const backwardsClock = generateMonotonicSnapshotMetadata(baseMs - 500);

      expect(first.id).toMatch(uuidV7Regex);
      expect(sameMs.id).toMatch(uuidV7Regex);
      expect(backwardsClock.id).toMatch(uuidV7Regex);

      expect(first.createdAt).toBeInstanceOf(Date);
      expect(sameMs.createdAt).toBeInstanceOf(Date);
      expect(backwardsClock.createdAt).toBeInstanceOf(Date);

      expect(sameMs.id > first.id).toBe(true);
      expect(backwardsClock.id > sameMs.id).toBe(true);
      expect(sameMs.createdAt.getTime()).toBeGreaterThanOrEqual(first.createdAt.getTime());
      expect(backwardsClock.createdAt.getTime()).toBeGreaterThanOrEqual(sameMs.createdAt.getTime());
    });
  });
});
