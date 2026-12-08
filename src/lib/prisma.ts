import { AsyncLocalStorage } from 'node:async_hooks';
import { PrismaClient } from '@prisma/client';
import { Pool, type PoolClient } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { env } from '@/env';
import { buildPostgresRuntimeConfig } from '@/lib/postgresPool';

interface GlobalPrismaState {
  prisma?: PrismaClient;
  pgPool?: Pool;
  prismaShutdownRegistered?: boolean;
  prismaShutdownPromise?: Promise<void> | null;
}

/**
 * Global object extended with the Prisma client and PostgreSQL pool so every
 * module graph in a single Node.js process shares one pool and signal hook.
 */
const globalForPrisma = globalThis as unknown as GlobalPrismaState;

const DEFAULT_POSTGRES_QUERY_TIMEOUT_MS = 10_000;

const postgresQueryTimeoutStorage = new AsyncLocalStorage<number>();
const wrappedPgClients = new WeakSet<object>();

/**
 * Executes `fn` within an AsyncLocalStorage scope that overrides node-postgres
 * `query_timeout` on pool and transaction queries without raising the global
 * default `query_timeout` for normal requests.
 */
export function withPostgresQueryTimeout<T>(
  timeoutMs: number,
  fn: () => Promise<T>
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return fn();
  }
  return postgresQueryTimeoutStorage.run(Math.floor(timeoutMs), fn);
}

function applyScopedQueryTimeoutToArgs(
  args: unknown[],
  scopedTimeoutMs: number
): unknown[] {
  if (args.length === 0) {
    return args;
  }
  const [first, ...rest] = args;
  if (typeof first === 'string') {
    if (rest.length > 0 && Array.isArray(rest[0])) {
      return [
        { text: first, values: rest[0], query_timeout: scopedTimeoutMs },
        ...rest.slice(1),
      ];
    }
    return [{ text: first, query_timeout: scopedTimeoutMs }, ...rest];
  }
  if (first && typeof first === 'object') {
    const config = first as Record<string, unknown>;
    if (typeof config.submit === 'function') {
      return args;
    }
    if (config.query_timeout !== undefined) {
      return args;
    }
    return [{ ...config, query_timeout: scopedTimeoutMs }, ...rest];
  }
  return args;
}

function wrapQueryMethod<T extends { query?: (..._args: unknown[]) => unknown }>(
  target: T
): void {
  if (wrappedPgClients.has(target) || typeof target.query !== 'function') {
    return;
  }
  const originalQuery = target.query.bind(target);
  target.query = ((...args: unknown[]) => {
    const scopedTimeoutMs = postgresQueryTimeoutStorage.getStore();
    if (scopedTimeoutMs !== undefined) {
      return originalQuery(
        ...applyScopedQueryTimeoutToArgs(args, scopedTimeoutMs)
      );
    }
    return originalQuery(...args);
  }) as T['query'];
  wrappedPgClients.add(target);
}

function attachScopedQueryTimeout(pool: Pool): Pool {
  const mutablePool = pool as unknown as {
    query?: (..._args: unknown[]) => unknown;
    connect?: (..._args: unknown[]) => unknown;
  };
  wrapQueryMethod(mutablePool);

  if (typeof mutablePool.connect === 'function') {
    const originalConnect = mutablePool.connect.bind(pool);
    mutablePool.connect = ((...args: unknown[]) => {
      const callback =
        args.length > 0 && typeof args[args.length - 1] === 'function'
          ? (args[args.length - 1] as (
            _err: Error | undefined,
            _client: PoolClient | undefined,
            _done: (_release?: unknown) => void
          ) => void)
          : null;

      if (callback) {
        const leadingArgs = args.slice(0, -1);
        return originalConnect(
          ...leadingArgs,
          (
            err: Error | undefined,
            client: PoolClient | undefined,
            done: (_release?: unknown) => void
          ) => {
            if (!err && client) {
              wrapQueryMethod(
                client as unknown as {
                  query?: (..._args: unknown[]) => unknown;
                }
              );
            }
            callback(err, client, done);
          }
        );
      }

      const connectResult = originalConnect(...args);
      if (
        connectResult &&
        typeof (connectResult as Promise<PoolClient>).then === 'function'
      ) {
        return (connectResult as Promise<PoolClient>).then((client) => {
          if (client) {
            wrapQueryMethod(
              client as unknown as {
                query?: (..._args: unknown[]) => unknown;
              }
            );
          }
          return client;
        });
      }
      return connectResult;
    }) as typeof mutablePool.connect;
  }

  return pool;
}

let lastSnapshotUuidMs = 0;
let lastSnapshotUuidSeq = 0;

function generateMonotonicSnapshotIdentity(): { id: string; createdAt: Date } {
  const rand = new Uint8Array(8);
  globalThis.crypto.getRandomValues(rand);

  const nowMs = Date.now();
  if (nowMs > lastSnapshotUuidMs) {
    lastSnapshotUuidMs = nowMs;
    lastSnapshotUuidSeq = 0;
  } else {
    lastSnapshotUuidSeq += 1;
    if (lastSnapshotUuidSeq > 0x0fff) {
      lastSnapshotUuidMs += 1;
      lastSnapshotUuidSeq = 0;
    }
  }

  const tsHex = lastSnapshotUuidMs.toString(16).padStart(12, '0');
  const verSeqHex = (0x7000 | (lastSnapshotUuidSeq & 0x0fff)).toString(16).padStart(4, '0');
  rand[0] = (rand[0] & 0x3f) | 0x80;
  let randHex = '';
  for (let i = 0; i < rand.length; i++) {
    randHex += rand[i].toString(16).padStart(2, '0');
  }

  return {
    id: `${tsHex.slice(0, 8)}-${tsHex.slice(8, 12)}-${verSeqHex}-${randHex.slice(0, 4)}-${randHex.slice(4, 16)}`,
    createdAt: new Date(lastSnapshotUuidMs),
  };
}

function withMonotonicSnapshotDefaults<T extends Record<string, unknown>>(item: T): T {
  if (item.id !== undefined && item.createdAt !== undefined) {
    return item;
  }
  const generated = generateMonotonicSnapshotIdentity();
  return {
    ...item,
    ...(item.id === undefined ? { id: generated.id } : {}),
    ...(item.createdAt === undefined ? { createdAt: generated.createdAt } : {}),
  };
}

function attachMonotonicSnapshotIds(baseClient: PrismaClient): PrismaClient {
  if (typeof (baseClient as { $extends?: unknown }).$extends !== 'function') {
    return baseClient;
  }

  return baseClient.$extends({
    query: {
      snapshotVersion: {
        create({ args, query }) {
          if (args.data && typeof args.data === 'object') {
            args.data = withMonotonicSnapshotDefaults(
              args.data as Record<string, unknown>
            ) as typeof args.data;
          }
          return query(args);
        },
        createMany({ args, query }) {
          if (Array.isArray(args.data)) {
            args.data = args.data.map((item) =>
              item && typeof item === 'object'
                ? (withMonotonicSnapshotDefaults(item as Record<string, unknown>) as typeof item)
                : item
            );
          } else if (args.data && typeof args.data === 'object') {
            args.data = withMonotonicSnapshotDefaults(
              args.data as Record<string, unknown>
            ) as typeof args.data;
          }
          return query(args);
        },
      },
    },
  }) as unknown as PrismaClient;
}

const createPrismaRuntime = (): { prisma: PrismaClient; pool: Pool } => {
  console.log('DEBUG [createPrismaClient]: Initializing PostgreSQL database client');
  const { poolConfig, adapterOptions } = buildPostgresRuntimeConfig(env.DATABASE_URL);
  const resolvedPoolConfig = {
    ...poolConfig,
    query_timeout: poolConfig.query_timeout ?? DEFAULT_POSTGRES_QUERY_TIMEOUT_MS,
  };
  const pool = attachScopedQueryTimeout(
    new Pool(
      env.NODE_ENV === 'test' ? { ...resolvedPoolConfig, allowExitOnIdle: true } : resolvedPoolConfig
    )
  );
  const adapter = new PrismaPg(pool, adapterOptions);
  const client = attachMonotonicSnapshotIds(new PrismaClient({ adapter }));
  return { prisma: client, pool };
};

const existingPrisma = globalForPrisma.prisma;
const existingPool = globalForPrisma.pgPool;
const runtime =
  existingPrisma && existingPool
    ? { prisma: existingPrisma, pool: existingPool }
    : createPrismaRuntime();

/**
 * Singleton instance of the PrismaClient shared across all module graphs
 * (SSR, API route handlers, hot-reload, and tests) in the current process.
 * @type {PrismaClient}
 */
export const prisma: PrismaClient = runtime.prisma;
const pool: Pool = runtime.pool;

globalForPrisma.prisma = prisma;
globalForPrisma.pgPool = pool;

/**
 * Returns the singleton PostgreSQL connection pool backing PrismaClient so
 * low-volume runtime helpers (such as cross-instance auth lockouts) can execute
 * parameterized queries without allocating extra pools or vendor caches.
 */
export function getPgPool(): Pool | undefined {
  return globalForPrisma.pgPool ?? pool;
}

/**
 * Gracefully disconnects Prisma and drains the underlying pg.Pool so active
 * sockets transmit PostgreSQL Terminate (0x58) frames before closing.
 */
async function shutdownPrisma(): Promise<void> {
  if (globalForPrisma.prismaShutdownPromise) {
    return globalForPrisma.prismaShutdownPromise;
  }

  const activePrisma = globalForPrisma.prisma ?? prisma;
  const activePool = globalForPrisma.pgPool ?? pool;

  const runShutdown = (async () => {
    try {
      await activePrisma.$disconnect();
    } catch (error) {
      console.error('Error disconnecting Prisma client during shutdown:', error);
    }

    try {
      const poolState = activePool as Pool & { ending?: boolean; ended?: boolean };
      if (typeof activePool.end === 'function' && !poolState.ending && !poolState.ended) {
        await activePool.end();
      }
    } catch (error) {
      console.error('Error draining PostgreSQL connection pool during shutdown:', error);
    }
  })();

  globalForPrisma.prismaShutdownPromise = runShutdown;
  return runShutdown;
}

function registerPrismaShutdownHooks(): void {
  if (globalForPrisma.prismaShutdownRegistered || typeof process === 'undefined' || typeof process.once !== 'function') {
    return;
  }
  globalForPrisma.prismaShutdownRegistered = true;

  const originalExit = process.exit.bind(process);
  let exitIntercepted = false;

  const interceptProcessExitUntilDrained = () => {
    if (exitIntercepted || env.NODE_ENV === 'test') {
      return;
    }
    exitIntercepted = true;

    let exitDrainStarted = false;
    process.exit = ((code?: number) => {
      if (exitDrainStarted) {
        return undefined as never;
      }
      exitDrainStarted = true;

      const safetyTimer = setTimeout(() => {
        originalExit(code);
      }, 5000);
      safetyTimer.unref?.();

      void shutdownPrisma().finally(() => {
        clearTimeout(safetyTimer);
        originalExit(code);
      });
      return undefined as never;
    }) as typeof process.exit;
  };

  const handleTerminationSignal = (signal: 'SIGTERM' | 'SIGINT') => {
    const hasFrameworkSignalListener = process.listenerCount(signal) > 0;

    if (env.NODE_ENV === 'test') {
      void shutdownPrisma();
      return;
    }

    interceptProcessExitUntilDrained();

    if (hasFrameworkSignalListener) {
      // Framework signal listener (e.g. Next.js standalone start-server.js) closes HTTP
      // listeners and finishes active requests before invoking process.exit(), which
      // interceptProcessExitUntilDrained() defers until shutdownPrisma() drains the pool.
      return;
    }

    const safetyTimer = setTimeout(() => {
      originalExit(signal === 'SIGINT' ? 130 : 143);
    }, 5000);
    safetyTimer.unref?.();

    void shutdownPrisma().finally(() => {
      clearTimeout(safetyTimer);
      originalExit(signal === 'SIGINT' ? 130 : 143);
    });
  };

  process.once('SIGTERM', () => handleTerminationSignal('SIGTERM'));
  process.once('SIGINT', () => handleTerminationSignal('SIGINT'));
}

registerPrismaShutdownHooks();
