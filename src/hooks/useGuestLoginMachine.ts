'use client';

import { useReducer, useState, useEffect, useRef, useCallback, type SubmitEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { getSafeCallbackUrl } from '@/utils/safeCallbackUrl';
import { notifyGuestSessionChanged } from '@/utils/guestSessionEvents';
import { withBasePath } from '@/lib/basePath';

type GuestLoginMachineStatus =
  | 'idle'
  | 'logging_in'
  | 'authenticated';

export interface GuestLoginMachineState {
  status: GuestLoginMachineStatus;
  passcode: string;
  showPasscode: boolean;
  error: string;
  showHelp: boolean;
}

type GuestLoginMachineAction =
  | { type: 'LOGIN_START' }
  | { type: 'LOGIN_SUCCESS' }
  | { type: 'LOGIN_FAILURE'; error: string }
  | { type: 'SET_PASSCODE'; passcode: string }
  | { type: 'SET_SHOW_PASSCODE'; show: boolean }
  | { type: 'SET_SHOW_HELP'; show: boolean };

const initialGuestLoginMachineState: GuestLoginMachineState = {
  status: 'idle',
  passcode: '',
  showPasscode: false,
  error: '',
  showHelp: false,
};

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const errorObj = err as { name?: string };
  return errorObj.name === 'AbortError';
}

function stripCodeFromCallbackUrl(url: string): string {
  const hashIdx = url.indexOf('#');
  const hash = hashIdx !== -1 ? url.slice(hashIdx) : '';
  const withoutHash = hashIdx !== -1 ? url.slice(0, hashIdx) : url;
  const queryIdx = withoutHash.indexOf('?');
  if (queryIdx === -1) {
    return url;
  }

  const pathname = withoutHash.slice(0, queryIdx);
  const params = new URLSearchParams(withoutHash.slice(queryIdx + 1));
  if (!params.has('code')) {
    return url;
  }

  params.delete('code');
  const nextQuery = params.toString();
  return `${pathname}${nextQuery ? `?${nextQuery}` : ''}${hash}`;
}

function stripCodeFromBrowserHistory(): void {
  if (typeof window === 'undefined' || typeof window.history?.replaceState !== 'function') {
    return;
  }
  const params = new URLSearchParams(window.location.search);
  if (!params.has('code')) {
    return;
  }
  params.delete('code');
  const nextQuery = params.toString();
  const cleanUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash || ''}`;
  window.history.replaceState(window.history.state, '', cleanUrl);
}

function extractInitialCodeFromParams(
  searchParams: Pick<URLSearchParams, 'get'> | null | undefined,
  explicitCallbackUrl?: string | null
): string | null {
  const directCode = searchParams?.get('code');
  if (typeof directCode === 'string') {
    const trimmed = directCode.trim();
    if (trimmed && !trimmed.startsWith('/')) {
      return trimmed;
    }
  }

  const rawCallback =
    explicitCallbackUrl !== undefined
      ? explicitCallbackUrl
      : searchParams?.get('callbackUrl');
  if (typeof rawCallback === 'string' && rawCallback.includes('?')) {
    const queryPart = rawCallback.slice(rawCallback.indexOf('?') + 1).split('#')[0];
    const embeddedCode = new URLSearchParams(queryPart).get('code')?.trim();
    if (embeddedCode && !embeddedCode.startsWith('/')) {
      return embeddedCode;
    }
  }

  if (typeof window !== 'undefined' && window.location?.search) {
    const winCode = new URLSearchParams(window.location.search).get('code')?.trim();
    if (winCode && !winCode.startsWith('/')) {
      return winCode;
    }
  }

  return null;
}

function toPlainLoginErrorMessage(rawError: unknown, status: number): string {
  const trimmed = typeof rawError === 'string' ? rawError.trim() : '';
  if (status >= 500 || /^internal server error$/i.test(trimmed)) {
    return 'Something went wrong while signing you in. Please try again in a moment.';
  }
  if (!trimmed || /^unauthorized$/i.test(trimmed)) {
    return 'Incorrect passcode or invitation code. Please check your invitation and try again.';
  }
  return trimmed;
}

function guestLoginMachineReducer(
  state: GuestLoginMachineState,
  action: GuestLoginMachineAction
): GuestLoginMachineState {
  switch (action.type) {
    case 'LOGIN_START':
      return {
        ...state,
        status: 'logging_in',
        error: '',
      };

    case 'LOGIN_SUCCESS':
      return {
        ...state,
        status: 'authenticated',
        error: '',
      };

    case 'LOGIN_FAILURE':
      return {
        ...state,
        status: 'idle',
        error: action.error,
      };

    case 'SET_PASSCODE':
      return {
        ...state,
        passcode: action.passcode,
      };

    case 'SET_SHOW_PASSCODE':
      return {
        ...state,
        showPasscode: action.show,
      };

    case 'SET_SHOW_HELP':
      return {
        ...state,
        showHelp: action.show,
      };

    default:
      return state;
  }
}

export interface UseGuestLoginMachineOptions {
  callbackUrl?: string | null;
  onNavigate?: (_url: string) => void;
  initialState?: Partial<GuestLoginMachineState>;
}

export function useGuestLoginMachine(options?: UseGuestLoginMachineOptions) {
  const router = useRouter();
  const searchParams = useSearchParams();

  const optionsRef = useRef(options);

  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  const initialUrlCode =
    options?.initialState?.passcode === undefined
      ? extractInitialCodeFromParams(searchParams, options?.callbackUrl)
      : null;

  const [state, rawDispatch] = useReducer(guestLoginMachineReducer, {
    ...initialGuestLoginMachineState,
    ...(initialUrlCode ? { passcode: initialUrlCode } : {}),
    ...options?.initialState,
  });

  const stateRef = useRef(state);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const dispatch = useCallback((action: GuestLoginMachineAction) => {
    stateRef.current = guestLoginMachineReducer(stateRef.current, action);
    rawDispatch(action);
  }, []);

  const loginAbortControllerRef = useRef<AbortController | null>(null);
  const autoSubmittedCodeRef = useRef<string | null>(null);
  const passcodeInputRef = useRef<HTMLInputElement | null>(null);
  const [failureCount, setFailureCount] = useState(0);

  const cancelInFlightLogin = useCallback(() => {
    if (loginAbortControllerRef.current) {
      loginAbortControllerRef.current.abort();
      loginAbortControllerRef.current = null;
    }
  }, []);

  const navigateToDestination = useCallback((url: string) => {
    if (optionsRef.current?.onNavigate) {
      optionsRef.current.onNavigate(url);
    } else {
      router.refresh?.();
      router.push(url);
    }
  }, [router]);

  const getTargetCallbackUrl = useCallback((): string => {
    const rawCallbackUrl =
      optionsRef.current?.callbackUrl !== undefined
        ? optionsRef.current.callbackUrl
        : (searchParams?.get('callbackUrl') ?? null);
    return getSafeCallbackUrl(stripCodeFromCallbackUrl(getSafeCallbackUrl(rawCallbackUrl)));
  }, [searchParams]);

  const submitPasscode = useCallback(
    async (passcodeValue: string) => {
      cancelInFlightLogin();

      const controller = new AbortController();
      loginAbortControllerRef.current = controller;

      dispatch({ type: 'LOGIN_START' });

      try {
        const res = await fetch(withBasePath('/api/guest/login'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passcode: passcodeValue }),
          signal: controller.signal,
        });

        const data = await res.json().catch(() => ({}));

        if (controller.signal.aborted) {
          return;
        }

        if (!res.ok) {
          dispatch({
            type: 'LOGIN_FAILURE',
            error: toPlainLoginErrorMessage(data.error, res.status),
          });
          setFailureCount((count) => count + 1);
        } else {
          stripCodeFromBrowserHistory();
          dispatch({ type: 'LOGIN_SUCCESS' });
          notifyGuestSessionChanged();
          navigateToDestination(getTargetCallbackUrl());
        }
      } catch (err: unknown) {
        if (isAbortError(err) || controller.signal.aborted) {
          return;
        }
        dispatch({
          type: 'LOGIN_FAILURE',
          error: 'A connection error occurred. Please try again.',
        });
        setFailureCount((count) => count + 1);
      } finally {
        if (loginAbortControllerRef.current === controller) {
          loginAbortControllerRef.current = null;
        }
      }
    },
    [cancelInFlightLogin, dispatch, navigateToDestination, getTargetCallbackUrl]
  );

  const handleLogin = useCallback(
    async (e?: SubmitEvent<HTMLFormElement>) => {
      if (e) e.preventDefault();
      await submitPasscode(stateRef.current.passcode);
    },
    [submitPasscode]
  );

  useEffect(() => {
    if (optionsRef.current?.initialState?.passcode !== undefined) {
      return;
    }

    const urlCode = extractInitialCodeFromParams(
      searchParams,
      optionsRef.current?.callbackUrl
    );
    if (!urlCode || autoSubmittedCodeRef.current === urlCode) {
      return;
    }

    autoSubmittedCodeRef.current = urlCode;
    if (stateRef.current.passcode !== urlCode) {
      dispatch({ type: 'SET_PASSCODE', passcode: urlCode });
    }
    void submitPasscode(urlCode);
  }, [searchParams, dispatch, submitPasscode]);

  const setPasscode = useCallback((passcode: string) => {
    dispatch({ type: 'SET_PASSCODE', passcode });
  }, [dispatch]);

  const setShowPasscode = useCallback((show: boolean | ((_prev: boolean) => boolean)) => {
    if (typeof show === 'function') {
      dispatch({ type: 'SET_SHOW_PASSCODE', show: show(stateRef.current.showPasscode) });
    } else {
      dispatch({ type: 'SET_SHOW_PASSCODE', show });
    }
  }, [dispatch]);

  const setShowHelp = useCallback((show: boolean) => {
    dispatch({ type: 'SET_SHOW_HELP', show });
  }, [dispatch]);

  useEffect(() => {
    if (failureCount === 0 || state.status !== 'idle' || state.showHelp) {
      return;
    }
    const target =
      passcodeInputRef.current ??
      (typeof document !== 'undefined'
        ? (document.getElementById('passcode') as HTMLInputElement | null)
        : null);
    target?.focus();
  }, [failureCount, state.status, state.showHelp]);

  useEffect(() => {
    return () => {
      if (loginAbortControllerRef.current) {
        autoSubmittedCodeRef.current = null;
      }
      cancelInFlightLogin();
    };
  }, [cancelInFlightLogin]);

  const loading = state.status === 'logging_in';
  const isLoginDisabled = loading;

  return {
    handleLogin,
    setPasscode,
    setShowPasscode,
    setShowHelp,
    passcodeInputRef,
    isLoginDisabled,
    passcode: state.passcode,
    showPasscode: state.showPasscode,
    error: state.error,
    loading,
    showHelp: state.showHelp,
  };
}
