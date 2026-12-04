'use client';

import { useEffect, useSyncExternalStore } from 'react';

const RSVP_WORKSPACE_DRAFT_PREFIX = 'wedding_rsvp_workspace_draft_';
const GUEST_ADDRESS_DRAFT_PREFIX = 'wedding_guest_address_draft_';

export function getRsvpWorkspaceStorageKey(code: string): string {
  const normalized = (code || 'guest').trim().toUpperCase() || 'GUEST';
  return `${RSVP_WORKSPACE_DRAFT_PREFIX}${normalized}`;
}

export function getGuestAddressStorageKey(code: string): string {
  const normalized = (code || 'guest').trim().toUpperCase() || 'GUEST';
  return `${GUEST_ADDRESS_DRAFT_PREFIX}${normalized}`;
}

export function safeReadSessionJson<T>(key: string): T | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function safeWriteSessionJson<T>(key: string, value: T | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (value === null || value === undefined) {
      window.sessionStorage.removeItem(key);
    } else {
      window.sessionStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // Ignore storage quota or private-browsing SecurityError exceptions
  }
}

/**
 * Clears unsubmitted guest RSVP and address draft keys from sessionStorage.
 * Safely tolerates private-browsing SecurityError exceptions.
 */
export function clearGuestDraftSessionStorage(code?: string): void {
  if (typeof window === 'undefined') return;
  try {
    const storage = window.sessionStorage;
    if (!storage) return;

    if (code && code.trim()) {
      storage.removeItem(getRsvpWorkspaceStorageKey(code));
      storage.removeItem(getGuestAddressStorageKey(code));
    }

    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (
        k &&
        (k.startsWith(RSVP_WORKSPACE_DRAFT_PREFIX) || k.startsWith(GUEST_ADDRESS_DRAFT_PREFIX))
      ) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      storage.removeItem(k);
    }
  } catch {
    // Ignore private-browsing SecurityError or disabled storage errors
  }
}

const dirtySurfaces = new Set<string>();
const dirtyListeners = new Set<() => void>();

function emitDirtyChange() {
  for (const listener of dirtyListeners) {
    listener();
  }
}

export function setGuestSurfaceDirty(surfaceId: string, isDirty: boolean): void {
  const hadSurface = dirtySurfaces.has(surfaceId);
  if (isDirty && !hadSurface) {
    dirtySurfaces.add(surfaceId);
    emitDirtyChange();
  } else if (!isDirty && hadSurface) {
    dirtySurfaces.delete(surfaceId);
    emitDirtyChange();
  }
}

export function clearAllGuestSurfaceDirty(): void {
  if (dirtySurfaces.size === 0) return;
  dirtySurfaces.clear();
  emitDirtyChange();
}

function subscribeGuestDirty(listener: () => void): () => void {
  dirtyListeners.add(listener);
  return () => {
    dirtyListeners.delete(listener);
  };
}

function subscribeGuestDirtyNoop(): () => void {
  return () => {};
}

function getGuestDirtySnapshot(): boolean {
  return dirtySurfaces.size > 0;
}

function getGuestDirtyFalseSnapshot(): boolean {
  return false;
}

function getGuestDirtyServerSnapshot(): boolean {
  return false;
}

export function useIsAnyGuestDraftDirty(enabled = true): boolean {
  return useSyncExternalStore(
    enabled ? subscribeGuestDirty : subscribeGuestDirtyNoop,
    enabled ? getGuestDirtySnapshot : getGuestDirtyFalseSnapshot,
    getGuestDirtyServerSnapshot
  );
}

export function useGuestBeforeUnloadGuard(enabled = true): void {
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      return;
    }

    let attached = false;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };

    const syncListener = () => {
      const shouldAttach = getGuestDirtySnapshot();
      if (shouldAttach && !attached) {
        window.addEventListener('beforeunload', handleBeforeUnload);
        attached = true;
      } else if (!shouldAttach && attached) {
        window.removeEventListener('beforeunload', handleBeforeUnload);
        attached = false;
      }
    };

    syncListener();
    const unsubscribe = subscribeGuestDirty(syncListener);

    return () => {
      unsubscribe();
      if (attached) {
        window.removeEventListener('beforeunload', handleBeforeUnload);
        attached = false;
      }
    };
  }, [enabled]);
}
