/** @jest-environment node */

import {
  buildPhotoPollSnapshot,
  DEFAULT_PHOTO_POLL_SNAPSHOT_TTL_MS,
  getOrLoadPhotoPollSnapshot,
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
});
