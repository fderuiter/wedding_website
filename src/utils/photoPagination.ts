/**
 * Shared photo gallery cursor pagination constants and helpers.
 * Kept stateless and dependency-free (no Zod or Node-only imports) so API routes,
 * Server Components, repositories, and client components share a single source of truth
 * without cross-layer bundle leakage.
 */

export const PHOTOS_INITIAL_PAGE_LIMIT = 24;
export const PHOTOS_MAX_PAGE_LIMIT = 100;
export const SLIDESHOW_INITIAL_PHOTO_LIMIT = 40;

export type PhotoCategoryFilter = 'curated' | 'guest';

export interface PhotoCategoryCounts {
  curated: number;
  guest: number;
}

export interface DecodedPhotoCursor {
  createdAt: Date;
  id: string;
}

function toBase64Url(input: string): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(input, 'utf8').toString('base64url');
  }
  const base64 = btoa(input);
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(input: string): string | null {
  try {
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(input, 'base64url').toString('utf8');
    }
    const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
    const padLength = (4 - (normalized.length % 4)) % 4;
    return atob(normalized + '='.repeat(padLength));
  } catch {
    return null;
  }
}

/**
 * Encodes a stable descending keyset cursor `(createdAt, id)` for a photo node.
 */
export function encodePhotoCursor(photo: {
  id?: string | null;
  createdAt?: Date | string | null;
}): string | null {
  const id = typeof photo.id === 'string' ? photo.id.trim() : '';
  if (!id || !photo.createdAt) {
    return null;
  }
  const date = photo.createdAt instanceof Date ? photo.createdAt : new Date(photo.createdAt);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return toBase64Url(JSON.stringify({ c: date.toISOString(), i: id }));
}

/**
 * Decodes and validates a keyset cursor produced by `encodePhotoCursor`.
 * Returns `null` for malformed, empty, or invalid cursors.
 */
export function decodePhotoCursor(rawCursor?: string | null): DecodedPhotoCursor | null {
  if (!rawCursor || typeof rawCursor !== 'string') {
    return null;
  }
  const trimmed = rawCursor.trim();
  if (!trimmed || trimmed.length > 512) {
    return null;
  }
  const decoded = fromBase64Url(trimmed);
  if (!decoded) {
    return null;
  }
  try {
    const parsed = JSON.parse(decoded) as { c?: unknown; i?: unknown };
    if (typeof parsed?.c !== 'string' || typeof parsed?.i !== 'string') {
      return null;
    }
    const id = parsed.i.trim();
    if (!id) {
      return null;
    }
    const createdAt = new Date(parsed.c);
    if (Number.isNaN(createdAt.getTime())) {
      return null;
    }
    return { createdAt, id };
  } catch {
    return null;
  }
}
