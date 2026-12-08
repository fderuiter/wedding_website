/** @jest-environment node */

import {
  clearUploadAccessCache,
  extractAssetUrlFromNodeData,
  getCachedUploadAccess,
  invalidateUploadAccessCacheForUrls,
  normalizeCandidateAssetPath,
  setCachedUploadAccess,
} from '@/lib/uploadAccessCache';

describe('uploadAccessCache', () => {
  beforeEach(() => {
    clearUploadAccessCache();
  });

  it('normalizes candidate upload paths consistently across relative paths, query strings, and full URLs', () => {
    expect(normalizeCandidateAssetPath('/uploads/photos/a.jpg')).toBe('/uploads/photos/a.jpg');
    expect(normalizeCandidateAssetPath('uploads/photos/a.jpg?v=2#hash')).toBe('/uploads/photos/a.jpg');
    expect(
      normalizeCandidateAssetPath('https://wedding.example.com/uploads/photos/a.jpg?download=1')
    ).toBe('/uploads/photos/a.jpg');
    expect(normalizeCandidateAssetPath('data:image/png;base64,abc')).toBeNull();
    expect(normalizeCandidateAssetPath('')).toBeNull();
    expect(normalizeCandidateAssetPath(null)).toBeNull();
  });

  it('extracts asset URLs from ContentNode data objects safely', () => {
    expect(extractAssetUrlFromNodeData({ url: '/uploads/photos/1.jpg' })).toBe(
      '/uploads/photos/1.jpg'
    );
    expect(extractAssetUrlFromNodeData({ url: '   ' })).toBeNull();
    expect(extractAssetUrlFromNodeData(null)).toBeNull();
    expect(extractAssetUrlFromNodeData(['/uploads/photos/1.jpg'])).toBeNull();
  });

  it('returns cached entries within TTL and expires them once TTL elapses', () => {
    const startMs = 1_000_000;
    setCachedUploadAccess(
      '/uploads/photos/ttl.jpg',
      {
        hasApprovedPhotoNode: true,
        hasPendingOrUnapprovedPhotoNode: false,
      },
      { ttlMs: 10_000, nowMs: startMs }
    );

    expect(getCachedUploadAccess('/uploads/photos/ttl.jpg', startMs + 9_999)).toEqual({
      hasApprovedPhotoNode: true,
      hasPendingOrUnapprovedPhotoNode: false,
    });
    expect(getCachedUploadAccess('/uploads/photos/ttl.jpg', startMs + 10_000)).toBeUndefined();
  });

  it('enforces bounded LRU eviction at 2,000 entries', () => {
    const nowMs = 2_000_000;
    for (let i = 0; i < 2_000; i += 1) {
      setCachedUploadAccess(
        `/uploads/photos/item-${i}.jpg`,
        { hasApprovedPhotoNode: true, hasPendingOrUnapprovedPhotoNode: false },
        { nowMs }
      );
    }

    // Touch item-0 so item-1 becomes the least recently used entry
    expect(getCachedUploadAccess('/uploads/photos/item-0.jpg', nowMs)).toBeDefined();

    // Inserting entry 2,001 evicts item-1 while keeping item-0 and item-2000
    setCachedUploadAccess(
      '/uploads/photos/item-2000.jpg',
      { hasApprovedPhotoNode: true, hasPendingOrUnapprovedPhotoNode: false },
      { nowMs }
    );

    expect(getCachedUploadAccess('/uploads/photos/item-0.jpg', nowMs)).toBeDefined();
    expect(getCachedUploadAccess('/uploads/photos/item-1.jpg', nowMs)).toBeUndefined();
    expect(getCachedUploadAccess('/uploads/photos/item-2000.jpg', nowMs)).toBeDefined();
  });

  it('invalidates targeted URLs (including full URLs and storage keys) without clearing unrelated entries', () => {
    setCachedUploadAccess('/uploads/photos/a.jpg', {
      hasApprovedPhotoNode: true,
      hasPendingOrUnapprovedPhotoNode: false,
    });
    setCachedUploadAccess('/uploads/photos/b.jpg', {
      hasApprovedPhotoNode: true,
      hasPendingOrUnapprovedPhotoNode: false,
    });

    invalidateUploadAccessCacheForUrls([
      'https://wedding.example.com/uploads/photos/a.jpg?v=1',
      null,
      undefined,
    ]);

    expect(getCachedUploadAccess('/uploads/photos/a.jpg')).toBeUndefined();
    expect(getCachedUploadAccess('/uploads/photos/b.jpg')).toBeDefined();
  });
});
