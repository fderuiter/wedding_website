import { stripBasePath } from '@/lib/basePath';

export interface UploadAccessCacheEntry {
  hasApprovedPhotoNode: boolean;
  hasPendingOrUnapprovedPhotoNode: boolean;
  hasMatchingMediaRow?: boolean;
}

interface CacheRecord {
  value: UploadAccessCacheEntry;
  expiresAt: number;
}

const DEFAULT_UPLOAD_ACCESS_CACHE_TTL_MS = 10_000;
const MAX_UPLOAD_ACCESS_CACHE_ENTRIES = 2_000;

const uploadAccessCache = new Map<string, CacheRecord>();

/**
 * Normalizes a candidate asset URL or relative upload path into a canonical
 * `/uploads/...` path (stripping query strings, fragments, origin, and basePath).
 */
export function normalizeCandidateAssetPath(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('data:')) {
    return null;
  }

  let pathname = trimmed;
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      pathname = new URL(trimmed).pathname;
    } catch {
      return null;
    }
  } else {
    pathname = trimmed.split('?')[0].split('#')[0];
  }

  const withLeadingSlash = pathname.startsWith('/') ? pathname : `/${pathname}`;
  const stripped = stripBasePath(withLeadingSlash);
  if (stripped.startsWith('/uploads/')) {
    return stripped;
  }
  const uploadsIdx = stripped.indexOf('/uploads/');
  if (uploadsIdx !== -1 && (trimmed.startsWith('http://') || trimmed.startsWith('https://'))) {
    return stripped.slice(uploadsIdx);
  }
  return stripped;
}

/**
 * Retrieves a non-expired upload access policy entry from the bounded LRU cache.
 */
export function getCachedUploadAccess(
  normalizedUploadUrl: string,
  nowMs: number = Date.now()
): UploadAccessCacheEntry | undefined {
  const record = uploadAccessCache.get(normalizedUploadUrl);
  if (!record) {
    return undefined;
  }
  if (nowMs >= record.expiresAt) {
    uploadAccessCache.delete(normalizedUploadUrl);
    return undefined;
  }
  // Refresh recency for LRU eviction
  uploadAccessCache.delete(normalizedUploadUrl);
  uploadAccessCache.set(normalizedUploadUrl, record);
  return record.value;
}

/**
 * Stores an upload access policy entry in the bounded LRU TTL cache.
 */
export function setCachedUploadAccess(
  normalizedUploadUrl: string,
  value: UploadAccessCacheEntry,
  options?: { ttlMs?: number; nowMs?: number }
): void {
  const nowMs = options?.nowMs ?? Date.now();
  const ttlMs = options?.ttlMs ?? DEFAULT_UPLOAD_ACCESS_CACHE_TTL_MS;

  if (uploadAccessCache.has(normalizedUploadUrl)) {
    uploadAccessCache.delete(normalizedUploadUrl);
  } else {
    while (uploadAccessCache.size >= MAX_UPLOAD_ACCESS_CACHE_ENTRIES) {
      const oldestKey = uploadAccessCache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      uploadAccessCache.delete(oldestKey);
    }
  }

  uploadAccessCache.set(normalizedUploadUrl, {
    value,
    expiresAt: nowMs + ttlMs,
  });
}

/**
 * Evicts cached upload access entries for the given asset URLs.
 */
export function invalidateUploadAccessCacheForUrls(
  urls: Iterable<string | null | undefined>
): void {
  for (const rawUrl of urls) {
    const normalized = normalizeCandidateAssetPath(rawUrl);
    if (normalized) {
      uploadAccessCache.delete(normalized);
    }
  }
}

/**
 * Clears all entries from the in-process upload access cache.
 */
export function clearUploadAccessCache(): void {
  uploadAccessCache.clear();
}

/**
 * Extracts a candidate asset URL from an arbitrary ContentNode `data` JSON object.
 */
export function extractAssetUrlFromNodeData(data: unknown): string | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return null;
  }
  const url = (data as Record<string, unknown>).url;
  return typeof url === 'string' && url.trim().length > 0 ? url : null;
}
