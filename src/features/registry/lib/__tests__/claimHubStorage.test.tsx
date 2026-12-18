import {
  readStoredSessionClaimHolds,
  reconcileStoredSessionClaimHolds,
  recordStoredSessionClaimHold,
  removeStoredSessionClaimHoldByToken,
  removeStoredSessionClaimHoldsByTokens,
  subscribeClaimHubStorage,
} from '../claimHubStorage';

const STORAGE_KEY = 'wedding_registry_claim_hub_tokens_v1';

function makeCompactToken(contributorId: string, action: 'confirm' | 'cancel' = 'confirm'): string {
  const payload = Buffer.from(
    JSON.stringify({
      contributorId,
      action,
      iat: Date.now(),
      exp: Date.now() + 86_400_000,
    }),
    'utf8'
  )
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  return `${payload}.fake-signature`;
}

describe('claimHubStorage', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    jest.restoreAllMocks();
  });

  it('persists holds in origin-scoped localStorage so they survive across tabs', () => {
    recordStoredSessionClaimHold({
      confirmToken: 'tok-confirm-1',
      cancelToken: 'tok-cancel-1',
      itemId: 'item-1',
      itemName: 'Stand Mixer',
      amount: 350,
    });

    expect(window.localStorage.getItem(STORAGE_KEY)).toContain('tok-confirm-1');
    const holds = readStoredSessionClaimHolds();
    expect(holds).toHaveLength(1);
    expect(holds[0]).toMatchObject({
      confirmToken: 'tok-confirm-1',
      cancelToken: 'tok-cancel-1',
      itemId: 'item-1',
      itemName: 'Stand Mixer',
      amount: 350,
    });
    expect(holds[0].expiresAt).toBeDefined();
  });

  it('falls back to sessionStorage when localStorage throws', () => {
    const localSetSpy = jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(function (this: Storage, key: string, value: string) {
        if (this === window.localStorage) {
          throw new DOMException('QuotaExceededError');
        }
        return Object.getPrototypeOf(window.sessionStorage).setItem.call(this, key, value);
      });

    // Replace setItem directly on localStorage instance to simulate blocked localStorage
    localSetSpy.mockRestore();
    const originalLocalStorage = window.localStorage;
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('localStorage disabled');
      },
    });

    try {
      recordStoredSessionClaimHold({
        confirmToken: 'tok-session-confirm',
        cancelToken: 'tok-session-cancel',
        itemId: 'item-session',
      });

      expect(window.sessionStorage.getItem(STORAGE_KEY)).toContain('tok-session-confirm');
      expect(readStoredSessionClaimHolds()).toHaveLength(1);
    } finally {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: originalLocalStorage,
      });
    }
  });

  it('migrates legacy sessionStorage holds into localStorage on read', () => {
    window.sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([
        {
          confirmToken: 'tok-legacy-confirm',
          cancelToken: 'tok-legacy-cancel',
          itemId: 'item-legacy',
          createdAt: new Date().toISOString(),
        },
      ])
    );

    const holds = readStoredSessionClaimHolds();
    expect(holds).toHaveLength(1);
    expect(holds[0].confirmToken).toBe('tok-legacy-confirm');
    expect(window.localStorage.getItem(STORAGE_KEY)).toContain('tok-legacy-confirm');
    expect(window.sessionStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('automatically prunes expired holds on read', () => {
    const expiredDate = new Date(Date.now() - 60_000).toISOString();
    const validDate = new Date(Date.now() + 86_400_000).toISOString();
    const oldCreatedAt = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();

    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([
        {
          confirmToken: 'tok-expired-by-expiresAt',
          cancelToken: 'tok-cancel-expired-1',
          itemId: 'item-expired-1',
          createdAt: new Date().toISOString(),
          expiresAt: expiredDate,
        },
        {
          confirmToken: 'tok-expired-by-age',
          cancelToken: 'tok-cancel-expired-2',
          itemId: 'item-expired-2',
          createdAt: oldCreatedAt,
        },
        {
          confirmToken: 'tok-valid',
          cancelToken: 'tok-cancel-valid',
          itemId: 'item-valid',
          createdAt: new Date().toISOString(),
          expiresAt: validDate,
        },
      ])
    );

    const holds = readStoredSessionClaimHolds();
    expect(holds).toHaveLength(1);
    expect(holds[0].confirmToken).toBe('tok-valid');
    expect(window.localStorage.getItem(STORAGE_KEY)).not.toContain('tok-expired');
  });

  it('removes holds by exact token, rotated compact token contributorId, or batch token list', () => {
    const initialToken = makeCompactToken('contrib-42', 'confirm');
    const rotatedToken = makeCompactToken('contrib-42', 'confirm');

    recordStoredSessionClaimHold({
      confirmToken: initialToken,
      cancelToken: makeCompactToken('contrib-42', 'cancel'),
      itemId: 'item-42',
    });
    recordStoredSessionClaimHold({
      confirmToken: 'tok-stale-a',
      cancelToken: 'tok-cancel-a',
      itemId: 'item-a',
    });
    recordStoredSessionClaimHold({
      confirmToken: 'tok-stale-b',
      cancelToken: 'tok-cancel-b',
      itemId: 'item-b',
    });

    // Remove rotated token via contributorId matching
    removeStoredSessionClaimHoldByToken(rotatedToken, { contributorId: 'contrib-42' });
    expect(readStoredSessionClaimHolds().map((h) => h.itemId)).toEqual(['item-b', 'item-a']);

    // Batch prune invalid/expired tokens
    removeStoredSessionClaimHoldsByTokens(['tok-stale-a', 'tok-stale-b']);
    expect(readStoredSessionClaimHolds()).toHaveLength(0);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('notifies subscribers on both same-tab updates and cross-tab storage events', () => {
    const allEventsListener = jest.fn();
    const crossTabOnlyListener = jest.fn();

    const unsubAll = subscribeClaimHubStorage(allEventsListener);
    const unsubCrossTab = subscribeClaimHubStorage(crossTabOnlyListener, { crossTabOnly: true });

    recordStoredSessionClaimHold({
      confirmToken: 'tok-sync-1',
      cancelToken: 'tok-sync-cancel-1',
      itemId: 'item-sync-1',
    });

    expect(allEventsListener).toHaveBeenCalledTimes(1);
    expect(crossTabOnlyListener).toHaveBeenCalledTimes(0);

    // Unrelated storage key should not trigger listeners
    window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated_key' }));
    expect(allEventsListener).toHaveBeenCalledTimes(1);
    expect(crossTabOnlyListener).toHaveBeenCalledTimes(0);

    // Matching storage key from another tab triggers both listeners
    window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY }));
    expect(allEventsListener).toHaveBeenCalledTimes(2);
    expect(crossTabOnlyListener).toHaveBeenCalledTimes(1);

    unsubAll();
    unsubCrossTab();

    window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY }));
    expect(allEventsListener).toHaveBeenCalledTimes(2);
    expect(crossTabOnlyListener).toHaveBeenCalledTimes(1);
  });

  it('reconciles queried tokens per-token, pruning CONFIRMED, CANCELLED, and missing holds while keeping RESERVED and unqueried holds', () => {
    const activeToken = makeCompactToken('contrib-active', 'confirm');
    const rotatedActiveToken = makeCompactToken('contrib-active', 'confirm');
    const confirmedToken = 'tok-confirmed-1';
    const cancelledToken = 'tok-cancelled-1';
    const missingToken = 'tok-missing-1';
    const unqueriedToken = 'tok-unqueried-1';

    recordStoredSessionClaimHold({
      confirmToken: activeToken,
      cancelToken: makeCompactToken('contrib-active', 'cancel'),
      itemId: 'item-active',
    });
    recordStoredSessionClaimHold({
      confirmToken: confirmedToken,
      cancelToken: 'tok-confirmed-cancel',
      itemId: 'item-confirmed',
    });
    recordStoredSessionClaimHold({
      confirmToken: cancelledToken,
      cancelToken: 'tok-cancelled-cancel',
      itemId: 'item-cancelled',
    });
    recordStoredSessionClaimHold({
      confirmToken: missingToken,
      cancelToken: 'tok-missing-cancel',
      itemId: 'item-missing',
    });
    recordStoredSessionClaimHold({
      confirmToken: unqueriedToken,
      cancelToken: 'tok-unqueried-cancel',
      itemId: 'item-unqueried',
    });

    const listener = jest.fn();
    const unsub = subscribeClaimHubStorage(listener);

    reconcileStoredSessionClaimHolds(
      [activeToken, confirmedToken, cancelledToken, missingToken],
      [
        {
          contributorId: 'contrib-active',
          status: 'RESERVED',
          confirmToken: rotatedActiveToken,
          cancelToken: makeCompactToken('contrib-active', 'cancel'),
        },
        {
          contributorId: 'contrib-confirmed',
          status: 'CONFIRMED',
          confirmToken: confirmedToken,
          cancelToken: 'tok-confirmed-cancel',
        },
        {
          contributorId: 'contrib-cancelled',
          status: 'CANCELLED',
          confirmToken: cancelledToken,
          cancelToken: 'tok-cancelled-cancel',
        },
      ]
    );

    expect(readStoredSessionClaimHolds().map((h) => h.itemId)).toEqual([
      'item-unqueried',
      'item-active',
    ]);
    expect(listener).toHaveBeenCalledTimes(1);

    // Calling reconcile again with no changes does not notify again
    reconcileStoredSessionClaimHolds([activeToken], [
      {
        contributorId: 'contrib-active',
        status: 'RESERVED',
        confirmToken: rotatedActiveToken,
      },
    ]);
    expect(listener).toHaveBeenCalledTimes(1);

    unsub();
  });

  it('ignores incomplete holds missing confirmToken, cancelToken, or itemId', () => {
    recordStoredSessionClaimHold({
      confirmToken: '   ',
      cancelToken: 'tok-cancel',
      itemId: 'item-1',
    });
    recordStoredSessionClaimHold({
      confirmToken: 'tok-confirm',
      cancelToken: '',
      itemId: 'item-1',
    });
    recordStoredSessionClaimHold({
      confirmToken: 'tok-confirm',
      cancelToken: 'tok-cancel',
      itemId: '   ',
    });

    expect(readStoredSessionClaimHolds()).toEqual([]);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('handles completely blocked storage gracefully without throwing', () => {
    const originalLocalStorage = window.localStorage;
    const originalSessionStorage = window.sessionStorage;

    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('localStorage blocked');
      },
    });
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get: () => {
        throw new Error('sessionStorage blocked');
      },
    });

    try {
      expect(() =>
        recordStoredSessionClaimHold({
          confirmToken: 'tok-blocked-confirm',
          cancelToken: 'tok-blocked-cancel',
          itemId: 'item-blocked',
        })
      ).not.toThrow();
      expect(readStoredSessionClaimHolds()).toEqual([]);
      expect(() =>
        reconcileStoredSessionClaimHolds(['tok-blocked-confirm'], [
          {
            contributorId: 'contrib-blocked',
            status: 'RESERVED',
            confirmToken: 'tok-blocked-confirm',
            cancelToken: 'tok-blocked-cancel',
          },
        ])
      ).not.toThrow();
    } finally {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: originalLocalStorage,
      });
      Object.defineProperty(window, 'sessionStorage', {
        configurable: true,
        value: originalSessionStorage,
      });
    }
  });
});
