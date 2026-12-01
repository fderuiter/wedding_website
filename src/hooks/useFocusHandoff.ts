'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export type FocusHandoffTarget =
  | HTMLElement
  | string
  | null
  | undefined
  | (() => HTMLElement | string | null | undefined);

export interface FocusHandoffOptions {
  /** Prevent scrolling the viewport when focusing the target element (defaults to false). */
  preventScroll?: boolean;
  /** Optional fallback target focused if the primary target does not mount before timeoutMs. */
  fallback?: FocusHandoffTarget;
  /** Maximum time in milliseconds to wait for an asynchronously mounted target (defaults to 400). */
  timeoutMs?: number;
}

interface PendingFocusHandoff {
  target: FocusHandoffTarget;
  options?: FocusHandoffOptions;
  deadline: number;
}

const NATIVELY_FOCUSABLE_TAGS = new Set(['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'SUMMARY']);

function isElementAvailableForFocus(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) {
    return false;
  }
  if ((el as HTMLButtonElement | HTMLInputElement).disabled) {
    return false;
  }
  if (el.getAttribute('aria-disabled') === 'true') {
    return false;
  }
  if (el.closest('[inert], [aria-hidden="true"], [hidden]')) {
    return false;
  }
  return true;
}

function resolveTargetElement(target: FocusHandoffTarget): HTMLElement | null {
  if (typeof document === 'undefined' || !target) {
    return null;
  }

  const candidate = typeof target === 'function' ? target() : target;
  if (!candidate) {
    return null;
  }

  const element =
    typeof candidate === 'string' ? document.querySelector<HTMLElement>(candidate) : candidate;

  return isElementAvailableForFocus(element) ? element : null;
}

function ensureProgrammaticallyFocusable(el: HTMLElement): void {
  if (el.hasAttribute('tabindex') || el.isContentEditable) {
    return;
  }
  if (NATIVELY_FOCUSABLE_TAGS.has(el.tagName)) {
    return;
  }
  if (el.tagName === 'A' && el.hasAttribute('href')) {
    return;
  }
  el.setAttribute('tabindex', '-1');
}

function applyFocus(el: HTMLElement, preventScroll = false): boolean {
  ensureProgrammaticallyFocusable(el);
  el.focus({ preventScroll });
  return typeof document !== 'undefined' && document.activeElement === el;
}

/**
 * Schedules deterministic post-render focus transfers when active controls unmount or
 * views transition (WCAG 2.4.3 Focus Order & 2.4.7 Focus Visible).
 *
 * Resolves synchronously inside `useLayoutEffect` during React's commit phase—before
 * modal `MutationObserver` microtasks or browser paint—and falls back to observing
 * DOM mutations briefly when targets mount asynchronously across sibling components.
 */
export function useFocusHandoff() {
  const pendingRef = useRef<PendingFocusHandoff | null>(null);
  const committedFocusRef = useRef<{ el: HTMLElement; preventScroll: boolean } | null>(null);
  const cleanupAsyncRef = useRef<(() => void) | null>(null);
  const [, setAttemptTick] = useState(0);

  const clearAsyncListeners = useCallback(() => {
    if (cleanupAsyncRef.current) {
      cleanupAsyncRef.current();
      cleanupAsyncRef.current = null;
    }
  }, []);

  const cancelFocusHandoff = useCallback(() => {
    pendingRef.current = null;
    committedFocusRef.current = null;
    clearAsyncListeners();
  }, [clearAsyncListeners]);

  const tryResolvePending = useCallback(
    (allowFallback: boolean, recordCommitted = false): boolean => {
      const pending = pendingRef.current;
      if (!pending) {
        return true;
      }

      const preventScroll = pending.options?.preventScroll ?? false;
      const primaryEl = resolveTargetElement(pending.target);
      if (primaryEl && applyFocus(primaryEl, preventScroll)) {
        pendingRef.current = null;
        if (recordCommitted) {
          committedFocusRef.current = { el: primaryEl, preventScroll };
        }
        clearAsyncListeners();
        return true;
      }

      if (allowFallback && pending.options?.fallback) {
        const fallbackEl = resolveTargetElement(pending.options.fallback);
        if (fallbackEl && applyFocus(fallbackEl, preventScroll)) {
          pendingRef.current = null;
          if (recordCommitted) {
            committedFocusRef.current = { el: fallbackEl, preventScroll };
          }
          clearAsyncListeners();
          return true;
        }
      }

      return false;
    },
    [clearAsyncListeners]
  );

  const requestFocusHandoff = useCallback(
    (target: FocusHandoffTarget, options?: FocusHandoffOptions) => {
      clearAsyncListeners();
      committedFocusRef.current = null;
      const timeoutMs = options?.timeoutMs ?? 400;
      pendingRef.current = {
        target,
        options,
        deadline: Date.now() + timeoutMs,
      };
      setAttemptTick((tick) => tick + 1);
    },
    [clearAsyncListeners]
  );

  // Synchronously resolve during React commit before MutationObserver microtasks run.
  useLayoutEffect(() => {
    if (!pendingRef.current) {
      return;
    }
    const hasFallbackOnlyImmediate = pendingRef.current.deadline <= Date.now();
    tryResolvePending(hasFallbackOnlyImmediate, true);
  });

  // Re-assert if a closing child Overlay passive cleanup overwrote focus, or watch DOM mutations for async targets.
  useEffect(() => {
    if (committedFocusRef.current) {
      const { el, preventScroll } = committedFocusRef.current;
      committedFocusRef.current = null;
      if (isElementAvailableForFocus(el) && document.activeElement !== el) {
        applyFocus(el, preventScroll);
      }
    }

    const pending = pendingRef.current;
    if (!pending || typeof document === 'undefined' || !document.body) {
      return;
    }

    if (tryResolvePending(false)) {
      return;
    }

    clearAsyncListeners();
    const remainingMs = Math.max(0, pending.deadline - Date.now());

    const observer = new MutationObserver(() => {
      tryResolvePending(false);
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'aria-disabled', 'hidden', 'aria-hidden'],
    });

    const timeoutId = window.setTimeout(() => {
      if (!tryResolvePending(true)) {
        pendingRef.current = null;
        clearAsyncListeners();
      }
    }, remainingMs);

    cleanupAsyncRef.current = () => {
      observer.disconnect();
      window.clearTimeout(timeoutId);
    };

    return () => {
      clearAsyncListeners();
    };
  });

  useEffect(() => {
    return () => {
      pendingRef.current = null;
      clearAsyncListeners();
    };
  }, [clearAsyncListeners]);

  return {
    requestFocusHandoff,
    cancelFocusHandoff,
  };
}
