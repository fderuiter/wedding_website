/**
 * @jest-environment node
 */

import type { PrismaClient } from '@prisma/client';
import type { Pool } from 'pg';

interface GlobalPrismaTestState {
  prisma?: PrismaClient;
  pgPool?: Pool;
  prismaShutdownRegistered?: boolean;
  prismaShutdownPromise?: Promise<void> | null;
}

const loadPrisma = async (): Promise<PrismaClient> => {
  let prisma!: PrismaClient;
  await jest.isolateModulesAsync(async () => {
    const mod = await import('../prisma');
    prisma = mod.prisma;
  });
  return prisma;
};

describe('prisma singleton behavior', () => {
  const originalEnv = process.env.NODE_ENV;
  const originalExit = process.exit;
  const globalForPrisma = globalThis as unknown as GlobalPrismaTestState;

  const resetGlobalPrismaState = async () => {
    if (globalForPrisma.prisma && typeof globalForPrisma.prisma.$disconnect === 'function') {
      try {
        await globalForPrisma.prisma.$disconnect();
      } catch {
        // Ignore teardown errors on mocked or uninitialized clients
      }
    }
    if (globalForPrisma.pgPool && typeof globalForPrisma.pgPool.end === 'function') {
      const poolState = globalForPrisma.pgPool as Pool & { ending?: boolean; ended?: boolean };
      if (!poolState.ending && !poolState.ended) {
        try {
          await globalForPrisma.pgPool.end();
        } catch {
          // Ignore teardown errors on mocked or uninitialized pools
        }
      }
    }
    delete globalForPrisma.prisma;
    delete globalForPrisma.pgPool;
    delete globalForPrisma.prismaShutdownRegistered;
    delete globalForPrisma.prismaShutdownPromise;
  };

  beforeEach(async () => {
    jest.spyOn(process, 'once').mockReturnValue(process);
    await resetGlobalPrismaState();
  });

  afterEach(async () => {
    process.exit = originalExit;
    (process.env as Record<string, string | undefined>).NODE_ENV = originalEnv;
    await resetGlobalPrismaState();
    jest.restoreAllMocks();
  });

  test('reuses the prisma client and pgPool in development', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';

    const prisma1 = await loadPrisma();
    const pool1 = globalForPrisma.pgPool;
    const prisma2 = await loadPrisma();
    const pool2 = globalForPrisma.pgPool;

    expect(prisma1).toBe(prisma2);
    expect(globalForPrisma.prisma).toBe(prisma1);
    expect(pool1).toBeDefined();
    expect(pool1).toBe(pool2);
  });

  test('reuses the prisma client and pgPool across isolated imports in production', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';

    const prisma1 = await loadPrisma();
    const pool1 = globalForPrisma.pgPool;
    const prisma2 = await loadPrisma();
    const pool2 = globalForPrisma.pgPool;

    expect(prisma1).toBe(prisma2);
    expect(globalForPrisma.prisma).toBe(prisma1);
    expect(pool1).toBeDefined();
    expect(pool1).toBe(pool2);
  });

  test('reuses the prisma client and pgPool in test mode', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'test';

    const prisma1 = await loadPrisma();
    const pool1 = globalForPrisma.pgPool;
    const prisma2 = await loadPrisma();
    const pool2 = globalForPrisma.pgPool;

    expect(prisma1).toBe(prisma2);
    expect(globalForPrisma.prisma).toBe(prisma1);
    expect(pool1).toBeDefined();
    expect(pool1).toBe(pool2);
  });

  test('redacts raw connection strings from console output during initialization', async () => {
    const consoleSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

    await loadPrisma();

    expect(consoleSpy).toHaveBeenCalled();
    const logCalls = consoleSpy.mock.calls;
    for (const call of logCalls) {
      const callString = JSON.stringify(call);
      expect(callString).not.toContain('connectionString');
      expect(callString).not.toContain('secretpassword');
      expect(callString).not.toContain('wedding123');
    }

    consoleSpy.mockRestore();
  });

  test('configures Pool defaults (max=5, connectionTimeoutMillis=10000, query_timeout=10000) and passes { schema } to PrismaPg while honoring URI overrides', async () => {
    const originalDbUrl = process.env.DATABASE_URL;
    const poolCalls: unknown[] = [];
    const adapterCalls: unknown[] = [];

    try {
      await jest.isolateModulesAsync(async () => {
        process.env.DATABASE_URL = 'postgresql://wedding:wedding123@localhost:5432/wedding_test';
        jest.doMock('pg', () => ({
          Pool: jest.fn().mockImplementation((cfg: unknown) => {
            poolCalls.push(cfg);
            return { end: jest.fn().mockResolvedValue(undefined) };
          }),
        }));
        jest.doMock('@prisma/adapter-pg', () => ({
          PrismaPg: jest.fn().mockImplementation((_pool: unknown, opts: unknown) => {
            adapterCalls.push(opts);
            return {};
          }),
        }));
        jest.doMock('@prisma/client', () => ({
          PrismaClient: jest.fn().mockImplementation(() => ({
            $disconnect: jest.fn().mockResolvedValue(undefined),
          })),
        }));

        await import('../prisma');
      });

      expect(poolCalls[0]).toMatchObject({
        host: 'localhost',
        port: 5432,
        database: 'wedding_test',
        max: 5,
        connectionTimeoutMillis: 10000,
        query_timeout: 10000,
        allowExitOnIdle: true,
        ssl: false,
      });
      expect(adapterCalls[0]).toEqual({ schema: 'public' });

      delete globalForPrisma.pgPool;
      delete globalForPrisma.prisma;

      await jest.isolateModulesAsync(async () => {
        (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
        process.env.DATABASE_URL =
          'postgresql://wedding:wedding123@/wedding_db?host=/cloudsql/proj:us-central1:db&schema=tenant_ceremony&connection_limit=3&connect_timeout=14&socket_timeout=9';
        jest.doMock('pg', () => ({
          Pool: jest.fn().mockImplementation((cfg: unknown) => {
            poolCalls.push(cfg);
            return { end: jest.fn().mockResolvedValue(undefined) };
          }),
        }));
        jest.doMock('@prisma/adapter-pg', () => ({
          PrismaPg: jest.fn().mockImplementation((_pool: unknown, opts: unknown) => {
            adapterCalls.push(opts);
            return {};
          }),
        }));
        jest.doMock('@prisma/client', () => ({
          PrismaClient: jest.fn().mockImplementation(() => ({
            $disconnect: jest.fn().mockResolvedValue(undefined),
          })),
        }));

        await import('../prisma');
      });

      expect(poolCalls[1]).toMatchObject({
        host: '/cloudsql/proj:us-central1:db',
        database: 'wedding_db',
        max: 3,
        connectionTimeoutMillis: 14000,
        query_timeout: 9000,
      });
      expect(poolCalls[1]).not.toHaveProperty('allowExitOnIdle');
      expect(adapterCalls[1]).toEqual({ schema: 'tenant_ceremony' });
    } finally {
      if (originalDbUrl === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = originalDbUrl;
      }
      delete globalForPrisma.pgPool;
      jest.dontMock('pg');
      jest.dontMock('@prisma/adapter-pg');
      jest.dontMock('@prisma/client');
    }
  });

  test('generates strictly monotonic RFC 9562 UUIDv7 identifiers and clamped timestamps across same-ms and backward clock jitter', async () => {
    const { generateMonotonicSnapshotId, generateMonotonicSnapshotIdentity } = await import(
      '../prisma'
    );
    const fixedMs = 1_796_166_000_000;
    const ids = Array.from({ length: 50 }, () => generateMonotonicSnapshotId(fixedMs));

    for (let i = 0; i < ids.length; i++) {
      expect(ids[i]).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
      );
      if (i > 0) {
        expect(ids[i]! > ids[i - 1]!).toBe(true);
      }
    }

    const beforeJitter = generateMonotonicSnapshotIdentity(fixedMs + 10);
    const duringBackwardJitter = generateMonotonicSnapshotIdentity(fixedMs + 9);
    expect(duringBackwardJitter.createdAt.getTime()).toBeGreaterThanOrEqual(
      beforeJitter.createdAt.getTime()
    );
    expect(duringBackwardJitter.id > beforeJitter.id).toBe(true);
  });
});
