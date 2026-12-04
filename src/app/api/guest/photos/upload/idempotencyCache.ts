import crypto from 'node:crypto';
import type { NextRequest } from 'next/server';
import type { GuestPhotoUploadResponseItem } from './types';

const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
const MAX_IDEMPOTENCY_ENTRIES = 2000;

interface IdempotencyCacheEntry {
  expiresAt: number;
  promise: Promise<GuestPhotoUploadResponseItem>;
}

const guestUploadIdempotencyCache = new Map<string, IdempotencyCacheEntry>();

export function pruneIdempotencyCache(now: number): void {
  for (const [key, entry] of guestUploadIdempotencyCache.entries()) {
    if (entry.expiresAt <= now) {
      guestUploadIdempotencyCache.delete(key);
    }
  }
  while (guestUploadIdempotencyCache.size > MAX_IDEMPOTENCY_ENTRIES) {
    const oldestKey = guestUploadIdempotencyCache.keys().next().value;
    if (oldestKey === undefined) break;
    guestUploadIdempotencyCache.delete(oldestKey);
  }
}

export function resolveIdempotencyScope(req: NextRequest): string {
  const rawCookie = req.headers?.get?.('cookie') || '';
  if (!rawCookie) {
    return 'anon';
  }
  return crypto.createHash('sha256').update(rawCookie).digest('hex').slice(0, 24);
}

export function getActiveIdempotencyPromise(
  scopedCacheKey: string,
  now: number = Date.now()
): Promise<GuestPhotoUploadResponseItem> | null {
  const existing = guestUploadIdempotencyCache.get(scopedCacheKey);
  if (existing && existing.expiresAt > now) {
    return existing.promise;
  }
  return null;
}

export function registerIdempotencyDeferred(scopedCacheKey: string): {
  resolve: (_item: GuestPhotoUploadResponseItem) => void;
  reject: (_err: unknown) => void;
} {
  let resolveDeferred!: (_item: GuestPhotoUploadResponseItem) => void;
  let rejectDeferred!: (_err: unknown) => void;
  const deferredPromise = new Promise<GuestPhotoUploadResponseItem>((resolve, reject) => {
    resolveDeferred = resolve;
    rejectDeferred = reject;
  });
  deferredPromise.catch(() => {});

  guestUploadIdempotencyCache.set(scopedCacheKey, {
    expiresAt: Date.now() + IDEMPOTENCY_TTL_MS,
    promise: deferredPromise,
  });

  return {
    resolve: resolveDeferred,
    reject: rejectDeferred,
  };
}

export function deleteIdempotencyEntry(scopedCacheKey: string): void {
  guestUploadIdempotencyCache.delete(scopedCacheKey);
}
