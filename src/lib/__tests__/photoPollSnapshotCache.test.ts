/** @jest-environment node */

import {
  buildPhotoPollSnapshot,
  DEFAULT_PHOTO_POLL_SNAPSHOT_TTL_MS,
  getOrLoadPhotoPollSnapshot,
  getOrLoadPublicPhotoCounts,
  invalidatePhotoPollSnapshotCache,
} from '../photoPollSnapshotCache';

describe('photoPollSnapshotCache', () => {
  beforeEach(() => {
    invalidatePhotoPollSnapshotCache();
  });

  it('uses a TTL within the 10-15s freshness bound', () => {
    expect(DEFAULT_PHOTO_POLL_SNAPSHOT_TTL_MS).toBeGreaterThanOrEqual(10_000);
    expect(DEFAULT_PHOTO_POLL_SNAPSHOT_TTL_MS).toBeLessThanOrEqual(15_000);
  });

  it('caches snapshots until TTL expires and reloads after expiration', async () => {
    let callCount = 0;
    const loader = jest.fn(async () => {
      callCount += 1;
      return buildPhotoPollSnapshot([`photo-${callCount}`], new Date('2026-06-20T18:00:00.000Z'));
    });

    const first = await getOrLoadPhotoPollSnapshot(loader, { ttlMs: 10_000, nowMs: 1_000 });
    const second = await getOrLoadPhotoPollSnapshot(loader, { ttlMs: 10_000, nowMs: 9_999 });
    expect(first).toBe(second);
    expect(loader).toHaveBeenCalledTimes(1);

    const third = await getOrLoadPhotoPollSnapshot(loader, { ttlMs: 10_000, nowMs: 11_000 });
    expect(third.activeIds).toEqual(['photo-2']);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('coalesces concurrent misses into a single in-flight loader call', async () => {
    let resolveLoader!: (value: ReturnType<typeof buildPhotoPollSnapshot>) => void;
    const loader = jest.fn(
      () =>
        new Promise<ReturnType<typeof buildPhotoPollSnapshot>>((resolve) => {
          resolveLoader = resolve;
        })
    );

    const pending = Array.from({ length: 50 }, () =>
      getOrLoadPhotoPollSnapshot(loader, { ttlMs: 15_000, nowMs: 5_000 })
    );

    expect(loader).toHaveBeenCalledTimes(1);
    const snapshot = buildPhotoPollSnapshot(
      ['p1', 'p2'],
      new Date('2026-06-20T19:00:00.000Z')
    );
    resolveLoader(snapshot);

    const results = await Promise.all(pending);
    for (const res of results) {
      expect(res).toBe(snapshot);
    }
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('prevents an in-flight load started before invalidation from writing stale state into the cache', async () => {
    let resolveStale!: (value: ReturnType<typeof buildPhotoPollSnapshot>) => void;
    const staleLoader = jest.fn(
      () =>
        new Promise<ReturnType<typeof buildPhotoPollSnapshot>>((resolve) => {
          resolveStale = resolve;
        })
    );

    const stalePromise = getOrLoadPhotoPollSnapshot(staleLoader, { ttlMs: 15_000, nowMs: 1_000 });

    // Mutation occurs while staleLoader is still running
    invalidatePhotoPollSnapshotCache();

    const freshSnapshot = buildPhotoPollSnapshot(
      ['p1', 'p2', 'p3'],
      new Date('2026-06-20T19:05:00.000Z')
    );
    const freshLoader = jest.fn(async () => freshSnapshot);

    const freshResult = await getOrLoadPhotoPollSnapshot(freshLoader, {
      ttlMs: 15_000,
      nowMs: 1_100,
    });
    expect(freshResult).toBe(freshSnapshot);

    // Now the stale load resolves after the fresh snapshot is cached
    const staleSnapshot = buildPhotoPollSnapshot(['p1'], new Date('2026-06-20T18:00:00.000Z'));
    resolveStale(staleSnapshot);
    await stalePromise;

    // Subsequent read must still receive the fresh cached snapshot
    const nextLoader = jest.fn(async () =>
      buildPhotoPollSnapshot(['unexpected'], new Date('2026-06-20T20:00:00.000Z'))
    );
    const cachedAfter = await getOrLoadPhotoPollSnapshot(nextLoader, {
      ttlMs: 15_000,
      nowMs: 1_200,
    });
    expect(cachedAfter).toBe(freshSnapshot);
    expect(nextLoader).not.toHaveBeenCalled();
  });

  it('clears in-flight tracking when the loader rejects so subsequent callers can retry', async () => {
    const failingLoader = jest.fn(async () => {
      throw new Error('transient DB error');
    });

    await expect(
      getOrLoadPhotoPollSnapshot(failingLoader, { ttlMs: 15_000, nowMs: 1_000 })
    ).rejects.toThrow('transient DB error');

    const recoverySnapshot = buildPhotoPollSnapshot(['p1'], new Date('2026-06-20T18:00:00.000Z'));
    const recoveryLoader = jest.fn(async () => recoverySnapshot);
    const recovered = await getOrLoadPhotoPollSnapshot(recoveryLoader, {
      ttlMs: 15_000,
      nowMs: 1_100,
    });
    expect(recovered).toBe(recoverySnapshot);
    expect(recoveryLoader).toHaveBeenCalledTimes(1);
  });

  it('computes distinct hashes when activeIds change or reorder', () => {
    const a = buildPhotoPollSnapshot(['p1', 'p2'], null);
    const b = buildPhotoPollSnapshot(['p1', 'p2'], null);
    const c = buildPhotoPollSnapshot(['p2', 'p1'], null);
    const d = buildPhotoPollSnapshot(['p1'], null);

    expect(a.activeIdsHash).toBe(b.activeIdsHash);
    expect(a.activeIdsHash).not.toBe(c.activeIdsHash);
    expect(a.activeIdsHash).not.toBe(d.activeIdsHash);
  });

  describe('getOrLoadPublicPhotoCounts', () => {
    it('caches counts until TTL expires and reloads after expiration', async () => {
      let callCount = 0;
      const loader = jest.fn(async () => {
        callCount += 1;
        return { curated: 10 * callCount, guest: 5 * callCount };
      });

      const first = await getOrLoadPublicPhotoCounts(loader, { ttlMs: 15_000, nowMs: 1_000 });
      const second = await getOrLoadPublicPhotoCounts(loader, { ttlMs: 15_000, nowMs: 15_999 });
      expect(first).toEqual({ curated: 10, guest: 5 });
      expect(Object.isFrozen(first)).toBe(true);
      expect(second).toBe(first);
      expect(loader).toHaveBeenCalledTimes(1);

      const third = await getOrLoadPublicPhotoCounts(loader, { ttlMs: 15_000, nowMs: 16_000 });
      expect(third).toEqual({ curated: 20, guest: 10 });
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it('reads counts directly from a non-expired PhotoPollSnapshot before invoking the count loader', async () => {
      const snapshot = buildPhotoPollSnapshot(
        ['p1', 'p2', 'p3'],
        new Date('2026-06-20T18:00:00.000Z'),
        { counts: { curated: 2, guest: 1 } }
      );
      await getOrLoadPhotoPollSnapshot(async () => snapshot, { ttlMs: 15_000, nowMs: 1_000 });

      const countLoader = jest.fn(async () => ({ curated: 99, guest: 99 }));
      const result = await getOrLoadPublicPhotoCounts(countLoader, { ttlMs: 15_000, nowMs: 5_000 });

      expect(result).toEqual({ curated: 2, guest: 1 });
      expect(countLoader).not.toHaveBeenCalled();

      // After snapshot expires, countLoader is invoked
      const reloaded = await getOrLoadPublicPhotoCounts(countLoader, { ttlMs: 15_000, nowMs: 16_000 });
      expect(reloaded).toEqual({ curated: 99, guest: 99 });
      expect(countLoader).toHaveBeenCalledTimes(1);
    });

    it('invokes count loader when a cached PhotoPollSnapshot does not include counts', async () => {
      const snapshotWithoutCounts = buildPhotoPollSnapshot(
        ['p1'],
        undefined,
        { hasMaxUpdatedAt: false }
      );
      await getOrLoadPhotoPollSnapshot(async () => snapshotWithoutCounts, {
        ttlMs: 15_000,
        nowMs: 1_000,
      });

      const countLoader = jest.fn(async () => ({ curated: 1, guest: 0 }));
      const result = await getOrLoadPublicPhotoCounts(countLoader, { ttlMs: 15_000, nowMs: 2_000 });

      expect(result).toEqual({ curated: 1, guest: 0 });
      expect(countLoader).toHaveBeenCalledTimes(1);
    });

    it('coalesces concurrent cold count misses into a single in-flight loader call', async () => {
      let resolveLoader!: (value: { curated: number; guest: number }) => void;
      const loader = jest.fn(
        () =>
          new Promise<{ curated: number; guest: number }>((resolve) => {
            resolveLoader = resolve;
          })
      );

      const pending = Array.from({ length: 25 }, () =>
        getOrLoadPublicPhotoCounts(loader, { ttlMs: 15_000, nowMs: 5_000 })
      );

      expect(loader).toHaveBeenCalledTimes(1);
      resolveLoader({ curated: 42, guest: 17 });

      const results = await Promise.all(pending);
      for (const res of results) {
        expect(res).toEqual({ curated: 42, guest: 17 });
      }
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('prevents an in-flight count load started before invalidation from writing stale counts', async () => {
      let resolveStale!: (value: { curated: number; guest: number }) => void;
      const staleLoader = jest.fn(
        () =>
          new Promise<{ curated: number; guest: number }>((resolve) => {
            resolveStale = resolve;
          })
      );

      const stalePromise = getOrLoadPublicPhotoCounts(staleLoader, { ttlMs: 15_000, nowMs: 1_000 });

      invalidatePhotoPollSnapshotCache();

      const freshLoader = jest.fn(async () => ({ curated: 5, guest: 4 }));
      const freshResult = await getOrLoadPublicPhotoCounts(freshLoader, {
        ttlMs: 15_000,
        nowMs: 1_100,
      });
      expect(freshResult).toEqual({ curated: 5, guest: 4 });

      resolveStale({ curated: 1, guest: 0 });
      await stalePromise;

      const nextLoader = jest.fn(async () => ({ curated: 999, guest: 999 }));
      const cachedAfter = await getOrLoadPublicPhotoCounts(nextLoader, {
        ttlMs: 15_000,
        nowMs: 1_200,
      });
      expect(cachedAfter).toEqual({ curated: 5, guest: 4 });
      expect(nextLoader).not.toHaveBeenCalled();
    });

    it('never caches failed count queries and clears in-flight tracking immediately for retries', async () => {
      const failingAsyncLoader = jest.fn(async () => {
        throw new Error('transient count DB error');
      });

      await expect(
        getOrLoadPublicPhotoCounts(failingAsyncLoader, { ttlMs: 15_000, nowMs: 1_000 })
      ).rejects.toThrow('transient count DB error');

      const failingSyncLoader = jest.fn(() => {
        throw new Error('sync loader failure');
      });
      await expect(
        getOrLoadPublicPhotoCounts(failingSyncLoader, { ttlMs: 15_000, nowMs: 1_050 })
      ).rejects.toThrow('sync loader failure');

      const recoveryLoader = jest.fn(async () => ({ curated: 7, guest: 3 }));
      const recovered = await getOrLoadPublicPhotoCounts(recoveryLoader, {
        ttlMs: 15_000,
        nowMs: 1_100,
      });
      expect(recovered).toEqual({ curated: 7, guest: 3 });
      expect(recoveryLoader).toHaveBeenCalledTimes(1);
    });

    it('evicts least-recently-used count keys when exceeding capacity', async () => {
      for (let i = 0; i < 65; i += 1) {
        await getOrLoadPublicPhotoCounts(async () => ({ curated: i, guest: 0 }), {
          key: `key-${i}`,
          ttlMs: 15_000,
          nowMs: 1_000,
        });
      }

      // key-0 was evicted because capacity is 64
      const reloadKey0 = jest.fn(async () => ({ curated: 100, guest: 1 }));
      const res0 = await getOrLoadPublicPhotoCounts(reloadKey0, {
        key: 'key-0',
        ttlMs: 15_000,
        nowMs: 1_500,
      });
      expect(res0).toEqual({ curated: 100, guest: 1 });
      expect(reloadKey0).toHaveBeenCalledTimes(1);

      // key-64 is still cached
      const reloadKey64 = jest.fn(async () => ({ curated: 999, guest: 999 }));
      const res64 = await getOrLoadPublicPhotoCounts(reloadKey64, {
        key: 'key-64',
        ttlMs: 15_000,
        nowMs: 1_500,
      });
      expect(res64).toEqual({ curated: 64, guest: 0 });
      expect(reloadKey64).not.toHaveBeenCalled();
    });
  });
});
