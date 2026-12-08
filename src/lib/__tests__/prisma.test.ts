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

  test('scopes higher query_timeout via withPostgresQueryTimeout on pool and checked-out clients while keeping defaults elsewhere', async () => {
    const poolQueryCalls: unknown[][] = [];
    const clientQueryCalls: unknown[][] = [];
    const mockClient = {
      query: jest.fn((...args: unknown[]) => {
        clientQueryCalls.push(args);
        return Promise.resolve({ rows: [] });
      }),
      release: jest.fn(),
    };

    try {
      let withTimeout!: <T>(_timeoutMs: number, _fn: () => Promise<T>) => Promise<T>;
      let poolRef!: {
        query: (..._args: unknown[]) => Promise<unknown>;
        connect: (..._args: unknown[]) => unknown;
      };

      await jest.isolateModulesAsync(async () => {
        jest.doMock('pg', () => ({
          Pool: jest.fn().mockImplementation(() => ({
            query: jest.fn((...args: unknown[]) => {
              poolQueryCalls.push(args);
              return Promise.resolve({ rows: [] });
            }),
            connect: jest.fn((...args: unknown[]) => {
              const cb = args[args.length - 1];
              if (typeof cb === 'function') {
                cb(undefined, mockClient, jest.fn());
                return undefined;
              }
              return Promise.resolve(mockClient);
            }),
            end: jest.fn().mockResolvedValue(undefined),
          })),
        }));
        jest.doMock('@prisma/adapter-pg', () => ({
          PrismaPg: jest.fn().mockImplementation(() => ({})),
        }));
        jest.doMock('@prisma/client', () => ({
          PrismaClient: jest.fn().mockImplementation(() => ({
            $disconnect: jest.fn().mockResolvedValue(undefined),
          })),
        }));

        const mod = await import('../prisma');
        withTimeout = mod.withPostgresQueryTimeout;
        poolRef = mod.getPgPool() as unknown as typeof poolRef;
      });

      // Outside scope: queries pass through untouched (preserving default 10,000 ms pool timeout)
      await poolRef.query({ text: 'SELECT 1' });
      expect(poolQueryCalls[0]).toEqual([{ text: 'SELECT 1' }]);

      // Inside scope: pool.query and promise-based pool.connect() client.query receive scoped query_timeout
      await withTimeout(30_000, async () => {
        await poolRef.query({ text: 'SELECT 2' });
        await poolRef.query('SELECT $1', [42]);
        const checkedOut = (await poolRef.connect()) as typeof mockClient;
        await checkedOut.query({ text: 'INSERT INTO t VALUES ($1)', values: ['x'] });
      });

      expect(poolQueryCalls[1]).toEqual([{ text: 'SELECT 2', query_timeout: 30_000 }]);
      expect(poolQueryCalls[2]).toEqual([{ text: 'SELECT $1', values: [42], query_timeout: 30_000 }]);
      expect(clientQueryCalls[0]).toEqual([
        { text: 'INSERT INTO t VALUES ($1)', values: ['x'], query_timeout: 30_000 },
      ]);

      // Callback-based pool.connect() also wraps client.query
      await withTimeout(25_000, async () => {
        await new Promise<void>((resolve, reject) => {
          poolRef.connect((err: Error | undefined, client: typeof mockClient | undefined) => {
            if (err || !client) {
              reject(err ?? new Error('missing client'));
              return;
            }
            void client.query({ text: 'SELECT 3' }).then(() => resolve(), reject);
          });
        });
      });

      expect(clientQueryCalls[1]).toEqual([{ text: 'SELECT 3', query_timeout: 25_000 }]);

      // After scope exits: default behavior is restored
      await mockClient.query({ text: 'SELECT 4' });
      expect(clientQueryCalls[2]).toEqual([{ text: 'SELECT 4' }]);
    } finally {
      delete globalForPrisma.pgPool;
      delete globalForPrisma.prisma;
      jest.dontMock('pg');
      jest.dontMock('@prisma/adapter-pg');
      jest.dontMock('@prisma/client');
    }
  });
});
