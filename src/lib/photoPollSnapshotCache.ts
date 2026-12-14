import crypto from 'node:crypto';
import type { PhotoCategoryCounts } from '@/utils/photoPagination';

export interface PhotoPollSnapshot {
  activeIds: readonly string[];
  activeIdsHash: string;
  maxUpdatedAtMs: number | null;
  maxUpdatedAtIso: string | null;
  hasMaxUpdatedAt: boolean;
  counts?: Readonly<PhotoCategoryCounts>;
}

interface CacheRecord {
  value: PhotoPollSnapshot;
  expiresAt: number;
}

interface InFlightLoad {
  generation: number;
  promise: Promise<PhotoPollSnapshot>;
}

export const DEFAULT_PHOTO_POLL_SNAPSHOT_TTL_MS = 15_000;
const MAX_PHOTO_POLL_SNAPSHOT_ENTRIES = 64;
const DEFAULT_CACHE_KEY = 'default';

const snapshotCache = new Map<string, CacheRecord>();
const inFlightLoads = new Map<string, InFlightLoad>();
let cacheGeneration = 0;

function computeActiveIdsHash(activeIds: readonly string[]): string {
  const hash = crypto.createHash('sha256');
  for (let i = 0; i < activeIds.length; i += 1) {
    if (i > 0) {
      hash.update('\n');
    }
    hash.update(activeIds[i]);
  }
  return hash.digest('hex').slice(0, 32);
}

function normalizeTimestampMs(value: Date | string | number | null | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const ms =
    value instanceof Date
      ? value.getTime()
      : typeof value === 'number'
        ? value
        : new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Builds an immutable `PhotoPollSnapshot` from active public photo IDs and an optional max `updatedAt` timestamp.
 */
export function buildPhotoPollSnapshot(
  activeIds: readonly string[],
  maxUpdatedAt: Date | string | number | null | undefined,
  options?: { hasMaxUpdatedAt?: boolean; counts?: PhotoCategoryCounts }
): PhotoPollSnapshot {
  const frozenIds = Object.freeze([...activeIds]);
  const maxUpdatedAtMs = normalizeTimestampMs(maxUpdatedAt);
  const maxUpdatedAtIso =
    maxUpdatedAtMs !== null ? new Date(maxUpdatedAtMs).toISOString() : null;
  const hasMaxUpdatedAt =
    options?.hasMaxUpdatedAt !== undefined
      ? options.hasMaxUpdatedAt
      : maxUpdatedAt !== undefined;
  const frozenCounts = options?.counts
    ? Object.freeze({
      curated: Math.max(0, Math.floor(options.counts.curated)),
      guest: Math.max(0, Math.floor(options.counts.guest)),
    })
    : undefined;

  return Object.freeze({
    activeIds: frozenIds,
    activeIdsHash: computeActiveIdsHash(frozenIds),
    maxUpdatedAtMs,
    maxUpdatedAtIso,
    hasMaxUpdatedAt,
    ...(frozenCounts ? { counts: frozenCounts } : {}),
  });
}

function getCachedSnapshot(key: string, nowMs: number): PhotoPollSnapshot | undefined {
  const record = snapshotCache.get(key);
  if (!record) {
    return undefined;
  }
  if (nowMs >= record.expiresAt) {
    snapshotCache.delete(key);
    return undefined;
  }
  // Refresh recency for LRU eviction
  snapshotCache.delete(key);
  snapshotCache.set(key, record);
  return record.value;
}

function setCachedSnapshot(
  key: string,
  value: PhotoPollSnapshot,
  ttlMs: number,
  nowMs: number
): void {
  if (snapshotCache.has(key)) {
    snapshotCache.delete(key);
  } else {
    while (snapshotCache.size >= MAX_PHOTO_POLL_SNAPSHOT_ENTRIES) {
      const oldestKey = snapshotCache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      snapshotCache.delete(oldestKey);
    }
  }

  snapshotCache.set(key, {
    value,
    expiresAt: nowMs + ttlMs,
  });
}

/**
 * Returns a non-expired cached photo poll snapshot or executes `loader` with single-flight
 * promise coalescing so concurrent polls share one database query per TTL window.
 */
export async function getOrLoadPhotoPollSnapshot(
  loader: () => Promise<PhotoPollSnapshot>,
  options?: { key?: string; ttlMs?: number; nowMs?: number }
): Promise<PhotoPollSnapshot> {
  const key = options?.key ?? DEFAULT_CACHE_KEY;
  const nowMs = options?.nowMs ?? Date.now();
  const ttlMs = options?.ttlMs ?? DEFAULT_PHOTO_POLL_SNAPSHOT_TTL_MS;

  const cached = getCachedSnapshot(key, nowMs);
  if (cached) {
    return cached;
  }

  const existingInFlight = inFlightLoads.get(key);
  if (existingInFlight && existingInFlight.generation === cacheGeneration) {
    return existingInFlight.promise;
  }

  const loadGeneration = cacheGeneration;
  let loaderPromise: Promise<PhotoPollSnapshot>;
  try {
    loaderPromise = Promise.resolve(loader());
  } catch (err) {
    loaderPromise = Promise.reject(err);
  }
  const loadPromise = loaderPromise
    .then((snapshot) => {
      if (cacheGeneration === loadGeneration) {
        const writeNowMs = options?.nowMs ?? Date.now();
        setCachedSnapshot(key, snapshot, ttlMs, writeNowMs);
      }
      return snapshot;
    })
    .finally(() => {
      const current = inFlightLoads.get(key);
      if (current && current.promise === loadPromise) {
        inFlightLoads.delete(key);
      }
    });

  inFlightLoads.set(key, {
    generation: loadGeneration,
    promise: loadPromise,
  });

  return loadPromise;
}

/**
 * Invalidates the cached photo poll snapshot(s) and advances the cache generation so any
 * in-flight query started prior to the mutation cannot repopulate stale state.
 */
export function invalidatePhotoPollSnapshotCache(key?: string): void {
  cacheGeneration += 1;
  if (key !== undefined) {
    snapshotCache.delete(key);
    inFlightLoads.delete(key);
    return;
  }
  snapshotCache.clear();
  inFlightLoads.clear();
}
