import { useCallback, useRef, useSyncExternalStore } from 'react';

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function getServerReducedMotionSnapshot(): boolean {
  return false;
}

function readReducedMotionMatch(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return Boolean(window.matchMedia(REDUCED_MOTION_QUERY)?.matches);
}

export function useReducedMotion(): boolean {
  const overrideRef = useRef<boolean | null>(null);

  const subscribe = useCallback((onStoreChange: () => void) => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return () => {};
    }

    const mediaQuery = window.matchMedia(REDUCED_MOTION_QUERY);
    if (!mediaQuery?.addEventListener) {
      return () => {};
    }

    const handleChange = (event: MediaQueryListEvent) => {
      overrideRef.current = Boolean(event.matches);
      onStoreChange();
    };

    mediaQuery.addEventListener('change', handleChange);

    return () => {
      overrideRef.current = null;
      mediaQuery.removeEventListener?.('change', handleChange);
    };
  }, []);

  const getSnapshot = useCallback(() => {
    if (overrideRef.current !== null) {
      return overrideRef.current;
    }
    return readReducedMotionMatch();
  }, []);

  return useSyncExternalStore(subscribe, getSnapshot, getServerReducedMotionSnapshot);
}
