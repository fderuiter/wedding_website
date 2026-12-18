'use client';

export interface StoredSessionClaimHold {
  confirmToken: string;
  cancelToken: string;
  itemId: string;
  itemName?: string;
  amount?: number;
  unitCount?: number | null;
  createdAt: string;
  expiresAt?: string;
}

const CLAIM_HUB_STORAGE_KEY = 'wedding_registry_claim_hub_tokens_v1';
const CLAIM_HUB_UPDATED_EVENT = 'registry:claim-hub-updated';
const MAX_STORED_CLAIM_TOKENS = 25;
const STORED_CLAIM_HOLD_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days (matches contributor token TTL)

function getAvailableStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    const probeKey = `${CLAIM_HUB_STORAGE_KEY}:__probe__`;
    window.localStorage.setItem(probeKey, '1');
    window.localStorage.removeItem(probeKey);
    return window.localStorage;
  } catch {
    try {
      return window.sessionStorage;
    } catch {
      return null;
    }
  }
}

function getSecondarySessionStorage(primary: Storage): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return primary === window.localStorage ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function notifyClaimHubUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CLAIM_HUB_UPDATED_EVENT));
  }
}

function isValidStoredEntry(entry: unknown): entry is StoredSessionClaimHold {
  if (!entry || typeof entry !== 'object') return false;
  const candidate = entry as Record<string, unknown>;
  return (
    typeof candidate.confirmToken === 'string' &&
    candidate.confirmToken.trim().length > 0 &&
    typeof candidate.cancelToken === 'string' &&
    candidate.cancelToken.trim().length > 0 &&
    typeof candidate.itemId === 'string' &&
    candidate.itemId.trim().length > 0
  );
}

function isStoredEntryExpired(entry: StoredSessionClaimHold, nowMs: number): boolean {
  if (typeof entry.expiresAt === 'string' && entry.expiresAt.trim().length > 0) {
    const expMs = Date.parse(entry.expiresAt);
    if (!Number.isFinite(expMs) || expMs <= nowMs) {
      return true;
    }
    return false;
  }

  if (typeof entry.createdAt === 'string' && entry.createdAt.trim().length > 0) {
    const createdMs = Date.parse(entry.createdAt);
    if (Number.isFinite(createdMs) && createdMs + STORED_CLAIM_HOLD_TTL_MS <= nowMs) {
      return true;
    }
  }

  return false;
}

function extractContributorIdFromCompactToken(token: string): string | null {
  const dotIndex = token.indexOf('.');
  if (dotIndex <= 0) return null;
  const payloadSegment = token.slice(0, dotIndex);
  try {
    const base64 = payloadSegment.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const decoded =
      typeof atob === 'function'
        ? atob(padded)
        : Buffer.from(padded, 'base64').toString('utf8');
    const parsed = JSON.parse(decoded) as Record<string, unknown>;
    if (typeof parsed?.contributorId === 'string' && parsed.contributorId.trim().length > 0) {
      return parsed.contributorId.trim();
    }
  } catch {
    // Non-compact or opaque test tokens simply skip payload matching
  }
  return null;
}

function parseStoredEntries(raw: string | null): {
  entries: StoredSessionClaimHold[];
  hadInvalidOrExpired: boolean;
} {
  if (!raw) return { entries: [], hadInvalidOrExpired: false };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return { entries: [], hadInvalidOrExpired: true };
    }
    const nowMs = Date.now();
    const validEntries: StoredSessionClaimHold[] = [];
    let hadInvalidOrExpired = false;

    for (const item of parsed) {
      if (!isValidStoredEntry(item) || isStoredEntryExpired(item, nowMs)) {
        hadInvalidOrExpired = true;
        continue;
      }
      validEntries.push(item);
    }

    return { entries: validEntries, hadInvalidOrExpired };
  } catch {
    return { entries: [], hadInvalidOrExpired: true };
  }
}

function writeEntries(storage: Storage, entries: StoredSessionClaimHold[]): void {
  try {
    if (entries.length === 0) {
      storage.removeItem(CLAIM_HUB_STORAGE_KEY);
    } else {
      storage.setItem(CLAIM_HUB_STORAGE_KEY, JSON.stringify(entries));
    }
  } catch {
    // Ignore storage quota/access errors
  }
}

export function readStoredSessionClaimHolds(): StoredSessionClaimHold[] {
  const storage = getAvailableStorage();
  if (!storage) return [];

  try {
    const rawPrimary = storage.getItem(CLAIM_HUB_STORAGE_KEY);
    const primaryResult = parseStoredEntries(rawPrimary);

    if (primaryResult.hadInvalidOrExpired) {
      writeEntries(storage, primaryResult.entries);
    }

    if (primaryResult.entries.length > 0) {
      return primaryResult.entries;
    }

    // One-time migration from legacy sessionStorage if localStorage is empty
    const legacySession = getSecondarySessionStorage(storage);
    if (legacySession) {
      const rawLegacy = legacySession.getItem(CLAIM_HUB_STORAGE_KEY);
      if (rawLegacy) {
        const legacyResult = parseStoredEntries(rawLegacy);
        legacySession.removeItem(CLAIM_HUB_STORAGE_KEY);
        if (legacyResult.entries.length > 0) {
          writeEntries(storage, legacyResult.entries);
          return legacyResult.entries;
        }
      }
    }

    return [];
  } catch {
    return [];
  }
}

export function recordStoredSessionClaimHold(hold: {
  confirmToken: string;
  cancelToken: string;
  itemId: string;
  itemName?: string;
  amount?: number;
  unitCount?: number | null;
  expiresAt?: string;
}): void {
  const storage = getAvailableStorage();
  if (!storage) return;
  const confirmToken = hold.confirmToken?.trim();
  const cancelToken = hold.cancelToken?.trim();
  const itemId = hold.itemId?.trim();
  if (!confirmToken || !cancelToken || !itemId) return;

  try {
    const nowMs = Date.now();
    const existing = readStoredSessionClaimHolds().filter(
      (entry) => entry.confirmToken !== confirmToken && entry.cancelToken !== cancelToken
    );
    const expiresAt =
      typeof hold.expiresAt === 'string' && hold.expiresAt.trim().length > 0
        ? hold.expiresAt.trim()
        : new Date(nowMs + STORED_CLAIM_HOLD_TTL_MS).toISOString();

    const next: StoredSessionClaimHold[] = [
      {
        confirmToken,
        cancelToken,
        itemId,
        ...(hold.itemName ? { itemName: hold.itemName } : {}),
        ...(typeof hold.amount === 'number' ? { amount: hold.amount } : {}),
        ...(typeof hold.unitCount === 'number' && Number.isInteger(hold.unitCount) && hold.unitCount > 0
          ? { unitCount: hold.unitCount }
          : {}),
        createdAt: new Date(nowMs).toISOString(),
        expiresAt,
      },
      ...existing,
    ].slice(0, MAX_STORED_CLAIM_TOKENS);
    writeEntries(storage, next);
    notifyClaimHubUpdated();
  } catch {
    // Ignore storage quota/access errors
  }
}

export function removeStoredSessionClaimHoldByToken(
  token: string,
  options?: { contributorId?: string }
): void {
  const storage = getAvailableStorage();
  if (!storage || (!token && !options?.contributorId)) return;

  try {
    const targetContributorId =
      options?.contributorId?.trim() ||
      (token ? extractContributorIdFromCompactToken(token) : null);
    const existing = readStoredSessionClaimHolds();
    const filtered = existing.filter((entry) => {
      if (token && (entry.confirmToken === token || entry.cancelToken === token)) {
        return false;
      }
      if (targetContributorId) {
        const entryContributorId = extractContributorIdFromCompactToken(entry.confirmToken);
        if (entryContributorId === targetContributorId) {
          return false;
        }
      }
      return true;
    });
    if (filtered.length !== existing.length) {
      writeEntries(storage, filtered);
      const legacySession = getSecondarySessionStorage(storage);
      legacySession?.removeItem(CLAIM_HUB_STORAGE_KEY);
      notifyClaimHubUpdated();
    }
  } catch {
    // Ignore storage errors
  }
}

export function removeStoredSessionClaimHoldsByTokens(tokens: string[]): void {
  const storage = getAvailableStorage();
  if (!storage || tokens.length === 0) return;

  const tokenSet = new Set(tokens.map((t) => t.trim()).filter(Boolean));
  if (tokenSet.size === 0) return;

  try {
    const existing = readStoredSessionClaimHolds();
    const filtered = existing.filter(
      (entry) => !tokenSet.has(entry.confirmToken) && !tokenSet.has(entry.cancelToken)
    );
    if (filtered.length !== existing.length) {
      writeEntries(storage, filtered);
      const legacySession = getSecondarySessionStorage(storage);
      legacySession?.removeItem(CLAIM_HUB_STORAGE_KEY);
      notifyClaimHubUpdated();
    }
  } catch {
    // Ignore storage errors
  }
}

export interface ClaimHubReconciliationHold {
  contributorId?: string;
  status?: string;
  confirmToken?: string;
  cancelToken?: string;
}

export function reconcileStoredSessionClaimHolds(
  queriedTokens: string[],
  serverHolds: ClaimHubReconciliationHold[]
): void {
  const storage = getAvailableStorage();
  if (!storage || queriedTokens.length === 0) return;

  const queriedTokenSet = new Set(queriedTokens.map((t) => t.trim()).filter(Boolean));
  if (queriedTokenSet.size === 0) return;

  const activeTokenSet = new Set<string>();
  const activeContributorIds = new Set<string>();

  for (const hold of serverHolds) {
    if ((hold.status ?? '').toUpperCase() !== 'RESERVED') {
      continue;
    }
    const confirmToken = hold.confirmToken?.trim();
    const cancelToken = hold.cancelToken?.trim();
    const contributorId = hold.contributorId?.trim();
    if (confirmToken) activeTokenSet.add(confirmToken);
    if (cancelToken) activeTokenSet.add(cancelToken);
    if (contributorId) activeContributorIds.add(contributorId);
    if (confirmToken) {
      const parsedId = extractContributorIdFromCompactToken(confirmToken);
      if (parsedId) activeContributorIds.add(parsedId);
    }
  }

  try {
    const existing = readStoredSessionClaimHolds();
    const filtered = existing.filter((entry) => {
      const wasQueried =
        queriedTokenSet.has(entry.confirmToken) ||
        queriedTokenSet.has(entry.cancelToken);
      if (!wasQueried) {
        return true;
      }
      if (
        activeTokenSet.has(entry.confirmToken) ||
        activeTokenSet.has(entry.cancelToken)
      ) {
        return true;
      }
      const entryContributorId = extractContributorIdFromCompactToken(entry.confirmToken);
      if (entryContributorId && activeContributorIds.has(entryContributorId)) {
        return true;
      }
      return false;
    });

    if (filtered.length !== existing.length) {
      writeEntries(storage, filtered);
      const legacySession = getSecondarySessionStorage(storage);
      legacySession?.removeItem(CLAIM_HUB_STORAGE_KEY);
      notifyClaimHubUpdated();
    }
  } catch {
    // Ignore storage errors
  }
}

export function subscribeClaimHubStorage(
  listener: () => void,
  options?: { crossTabOnly?: boolean }
): () => void {
  if (typeof window === 'undefined') {
    return () => undefined;
  }

  const handleStorageEvent = (event: StorageEvent) => {
    if (event.key === null || event.key === CLAIM_HUB_STORAGE_KEY) {
      listener();
    }
  };

  window.addEventListener('storage', handleStorageEvent);
  if (!options?.crossTabOnly) {
    window.addEventListener(CLAIM_HUB_UPDATED_EVENT, listener);
  }

  return () => {
    window.removeEventListener('storage', handleStorageEvent);
    if (!options?.crossTabOnly) {
      window.removeEventListener(CLAIM_HUB_UPDATED_EVENT, listener);
    }
  };
}
