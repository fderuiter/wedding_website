import { useSyncExternalStore } from 'react';

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

type StoreListener = () => void;

const subscribers = new Set<StoreListener>();
let activeMatchMedia: Window['matchMedia'] | null = null;
let detachMediaListener: (() => void) | null = null;
let isMediaSubscribed = false;
let hasActiveSnapshot = false;
let currentSnapshot = false;

function getServerReducedMotionSnapshot(): boolean {
  return false;
}

function readReducedMotionMatch(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return Boolean(window.matchMedia(REDUCED_MOTION_QUERY)?.matches);
}

function handleMediaQueryChange(event: MediaQueryListEvent): void {
  currentSnapshot = Boolean(event?.matches);
  hasActiveSnapshot = true;
  subscribers.forEach((listener) => {
    listener();
  });
}

function detachSharedMediaListener(): void {
  if (detachMediaListener) {
    detachMediaListener();
    detachMediaListener = null;
  }
  isMediaSubscribed = false;
  hasActiveSnapshot = false;
  activeMatchMedia = null;
}

function ensureSharedMediaListener(): void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    detachSharedMediaListener();
    return;
  }

  if (isMediaSubscribed && activeMatchMedia === window.matchMedia) {
    return;
  }

  detachSharedMediaListener();

  activeMatchMedia = window.matchMedia;
  const mediaQuery = window.matchMedia(REDUCED_MOTION_QUERY);
  currentSnapshot = Boolean(mediaQuery?.matches);
  hasActiveSnapshot = true;
  isMediaSubscribed = true;

  if (typeof mediaQuery?.addEventListener === 'function') {
    mediaQuery.addEventListener('change', handleMediaQueryChange);
    detachMediaListener = () => {
      mediaQuery.removeEventListener?.('change', handleMediaQueryChange);
    };
  } else if (typeof mediaQuery?.addListener === 'function') {
    mediaQuery.addListener(handleMediaQueryChange);
    detachMediaListener = () => {
      mediaQuery.removeListener?.(handleMediaQueryChange);
    };
  }
}

function subscribeToReducedMotion(onStoreChange: StoreListener): () => void {
  subscribers.add(onStoreChange);
  ensureSharedMediaListener();

  return () => {
    subscribers.delete(onStoreChange);
    if (subscribers.size === 0) {
      detachSharedMediaListener();
    }
  };
}

function getReducedMotionSnapshot(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }

  if (hasActiveSnapshot && activeMatchMedia === window.matchMedia) {
    return currentSnapshot;
  }

  return readReducedMotionMatch();
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeToReducedMotion,
    getReducedMotionSnapshot,
    getServerReducedMotionSnapshot
  );
}
