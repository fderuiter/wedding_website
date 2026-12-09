import type { AppConfigDTO, PublicAppConfigDTO } from '@/features/content';
import { clearRequestAppConfigCache } from './requestContext';

export interface CachedPublicAppConfigProjections {
  publicBase: PublicAppConfigDTO;
  unauthenticatedBase: PublicAppConfigDTO;
}

interface AppConfigCacheRecord {
  config: AppConfigDTO;
  publicBase: PublicAppConfigDTO;
  unauthenticatedBase: PublicAppConfigDTO;
  id: string;
  subdomain: string | null;
  expiresAt: number;
}

export type AppConfigCacheInvalidationTarget =
  | string
  | {
    id?: string | null;
    subdomain?: string | null;
    previousSubdomain?: string | null;
  };

const DEFAULT_APP_CONFIG_CACHE_TTL_MS = 15_000;
const MAX_APP_CONFIG_CACHE_ENTRIES = 128;

const appConfigCache = new Map<string, AppConfigCacheRecord>();
const inFlightAppConfigLoads = new Map<string, Promise<AppConfigDTO>>();
const publicProjectionsByConfig = new WeakMap<object, CachedPublicAppConfigProjections>();

let cacheEpoch = 0;

function normalizeSubdomainKey(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeIdentifier(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Returns the current monotonic invalidation epoch so in-flight loads started
 * before a write invalidation do not repopulate the cache with stale data.
 */
export function getAppConfigCacheEpoch(): number {
  return cacheEpoch;
}

/**
 * Retrieves a non-expired `AppConfigDTO` entry from the bounded LRU TTL cache
 * and refreshes its recency position.
 */
export function getCachedAppConfig(
  cacheKey: string,
  nowMs: number = Date.now(),
): AppConfigDTO | undefined {
  const record = appConfigCache.get(cacheKey);
  if (!record) {
    return undefined;
  }
  if (nowMs >= record.expiresAt) {
    appConfigCache.delete(cacheKey);
    return undefined;
  }
  // Refresh recency for LRU eviction
  appConfigCache.delete(cacheKey);
  appConfigCache.set(cacheKey, record);
  return record.config;
}

/**
 * Stores a validated `AppConfigDTO` alongside its pre-validated public and
 * unauthenticated snapshots in the bounded LRU TTL cache.
 */
export function setCachedAppConfig(
  cacheKey: string,
  entry: {
    config: AppConfigDTO;
    publicBase: PublicAppConfigDTO;
    unauthenticatedBase: PublicAppConfigDTO;
  },
  options?: { ttlMs?: number; nowMs?: number },
): void {
  const nowMs = options?.nowMs ?? Date.now();
  const ttlMs = options?.ttlMs ?? DEFAULT_APP_CONFIG_CACHE_TTL_MS;

  if (appConfigCache.has(cacheKey)) {
    appConfigCache.delete(cacheKey);
  } else {
    while (appConfigCache.size >= MAX_APP_CONFIG_CACHE_ENTRIES) {
      const oldestKey = appConfigCache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      appConfigCache.delete(oldestKey);
    }
  }

  publicProjectionsByConfig.set(entry.config, {
    publicBase: entry.publicBase,
    unauthenticatedBase: entry.unauthenticatedBase,
  });

  appConfigCache.set(cacheKey, {
    config: entry.config,
    publicBase: entry.publicBase,
    unauthenticatedBase: entry.unauthenticatedBase,
    id: normalizeIdentifier(entry.config.id) ?? 'global',
    subdomain: normalizeSubdomainKey(entry.config.subdomain),
    expiresAt: nowMs + ttlMs,
  });
}

/**
 * Returns pre-validated public and unauthenticated base snapshots associated
 * with a cached `AppConfigDTO` object reference, if present.
 */
export function getCachedPublicProjections(
  config: object,
): CachedPublicAppConfigProjections | undefined {
  return publicProjectionsByConfig.get(config);
}

/**
 * Retrieves an in-flight load promise for the given canonical tenant cache key
 * to coalesce concurrent cold misses.
 */
export function getInFlightAppConfigLoad(
  cacheKey: string,
): Promise<AppConfigDTO> | undefined {
  return inFlightAppConfigLoads.get(cacheKey);
}

/**
 * Registers an in-flight load promise for the given canonical tenant cache key.
 */
export function setInFlightAppConfigLoad(
  cacheKey: string,
  pending: Promise<AppConfigDTO>,
): void {
  inFlightAppConfigLoads.set(cacheKey, pending);
}

/**
 * Removes an in-flight load promise if it is still the active entry for `cacheKey`.
 */
export function clearInFlightAppConfigLoad(
  cacheKey: string,
  pending: Promise<AppConfigDTO>,
): void {
  if (inFlightAppConfigLoads.get(cacheKey) === pending) {
    inFlightAppConfigLoads.delete(cacheKey);
  }
}

/**
 * Evicts cached `AppConfig` entries for a specific tenant scope (by profile ID,
 * subdomain, or previous subdomain), or clears the entire cache when called
 * without arguments. Also clears active per-request `AppConfig` promises.
 */
export function invalidateAppConfigCache(
  target?: AppConfigCacheInvalidationTarget,
): void {
  cacheEpoch += 1;
  clearRequestAppConfigCache();

  if (target === undefined) {
    appConfigCache.clear();
    inFlightAppConfigLoads.clear();
    return;
  }

  const candidateKeys = new Set<string>();
  const candidateSubdomains = new Set<string>();
  const addTarget = (raw: string | null | undefined) => {
    const exact = normalizeIdentifier(raw);
    if (!exact) {
      return;
    }
    candidateKeys.add(exact);
    const lower = exact.toLowerCase();
    candidateKeys.add(lower);
    candidateSubdomains.add(lower);
  };

  if (typeof target === 'string') {
    addTarget(target);
  } else {
    addTarget(target.id);
    addTarget(target.subdomain);
    addTarget(target.previousSubdomain);
  }

  if (candidateKeys.size === 0) {
    return;
  }

  for (const key of candidateKeys) {
    appConfigCache.delete(key);
    inFlightAppConfigLoads.delete(key);
  }

  for (const [entryKey, record] of appConfigCache.entries()) {
    const matchesId =
      candidateKeys.has(record.id) || candidateKeys.has(record.id.toLowerCase());
    const matchesSubdomain =
      record.subdomain !== null && candidateSubdomains.has(record.subdomain);
    if (matchesId || matchesSubdomain) {
      appConfigCache.delete(entryKey);
      inFlightAppConfigLoads.delete(entryKey);
    }
  }
}

/**
 * Clears all entries and in-flight loads from the in-process `AppConfig` cache
 * as well as any active per-request `AppConfig` cache.
 */
export function clearAppConfigCache(): void {
  cacheEpoch += 1;
  appConfigCache.clear();
  inFlightAppConfigLoads.clear();
  clearRequestAppConfigCache();
}
