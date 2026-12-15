'use client';

import { useCallback, useSyncExternalStore } from 'react';

/**
 * Hydration-safe media query hook backed by `window.matchMedia`.
 * Returns `defaultValue` during SSR and initial hydration, then subscribes
 * to client viewport changes without triggering hydration mismatches.
 */
export function useMediaQuery(query: string, defaultValue = false): boolean {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
        return () => {};
      }

      const mediaQuery = window.matchMedia(query);
      if (!mediaQuery) {
        return () => {};
      }

      if (typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', onStoreChange);
        return () => {
          mediaQuery.removeEventListener?.('change', onStoreChange);
        };
      }

      if (typeof mediaQuery.addListener === 'function') {
        mediaQuery.addListener(onStoreChange);
        return () => {
          mediaQuery.removeListener?.(onStoreChange);
        };
      }

      return () => {};
    },
    [query]
  );

  const getSnapshot = useCallback(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return defaultValue;
    }
    return Boolean(window.matchMedia(query)?.matches);
  }, [query, defaultValue]);

  const getServerSnapshot = useCallback(() => defaultValue, [defaultValue]);

  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
