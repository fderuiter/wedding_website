'use client';

import { useReducer, useEffect, useRef, useCallback, useMemo, type SubmitEvent } from 'react';
import { focusFirstInvalidControl } from '@/components/ui/forms';
import { useToast } from '@/components/ui/ToastProvider';
import { apiClient, ApiError } from '@/lib/apiClient';
import { withBasePath } from '@/lib/basePath';
import {
  clearAllGuestSurfaceDirty,
  clearGuestDraftSessionStorage,
  getGuestAddressStorageKey,
  safeReadSessionJson,
  safeWriteSessionJson,
  setGuestSurfaceDirty,
  useGuestBeforeUnloadGuard,
} from '@/utils/guestDraftSync';
import {
  notifyGuestSessionChanged,
  subscribeGuestSessionChanged,
} from '@/utils/guestSessionEvents';
import type {
  GuestScheduleBootstrapSnapshot,
  GuestWorkspaceBootstrapSnapshot,
  HomepageScheduleSessionSnapshot,
} from '@/types/guestBootstrap';
import type { RsvpDraftData } from '@/utils/rsvpPrompts';

type GuestPortalStatus = 'idle' | 'validating' | 'authenticated' | 'saving' | 'error';
export type GuestSessionType = 'invitation' | 'passcode' | 'none';

export interface AddressFormData {
  addressLine1: string;
  addressLine2: string;
  city: string;
  state: string;
  zipCode: string;
  country: string;
}

export interface GuestHouseholdMemberItem {
  id: string;
  fullName: string;
  firstName: string;
  lastName: string;
  role: 'PRIMARY' | 'PARTNER' | 'CHILD' | 'PLUS_ONE';
  email: string | null;
  phone: string | null;
  dietaryNotes: string | null;
  tags: string[];
  displayOrder: number;
  seatNumber: number | null;
}

export interface GuestPartyRosterMemberInput {
  id: string;
  fullName: string;
  email?: string | null;
  phone?: string | null;
  dietaryNotes?: string | null;
}

interface GuestAddressPortalState {
  status: GuestPortalStatus;
  sessionActive: boolean;
  sessionType: GuestSessionType;
  hasPasscodeSession: boolean;
  isInitialLoading: boolean;
  code: string;
  guestName: string;
  householdName: string;
  members: GuestHouseholdMemberItem[];
  rsvpDraft: RsvpDraftData | null;
  schedule: GuestScheduleBootstrapSnapshot | null;
  form: AddressFormData;
  baseline: AddressFormData;
  fieldErrors: Partial<Record<keyof AddressFormData, string>>;
  error: string | null;
  rosterError: string | null;
  codeGuidance: string | null;
}

type GuestAddressPortalAction =
  | { type: 'INIT_START' }
  | {
    type: 'INIT_UNAUTHENTICATED';
    sessionType?: GuestSessionType;
    hasPasscodeSession?: boolean;
  }
  | { type: 'VALIDATE_START'; code?: string }
  | {
    type: 'VALIDATE_SUCCESS';
    guestName: string;
    code: string;
    householdName?: string | null;
    members?: GuestHouseholdMemberItem[];
    rsvpDraft?: RsvpDraftData | null;
    schedule?: GuestScheduleBootstrapSnapshot | null;
    draftAddress?: Partial<AddressFormData> | null;
    address?: Partial<AddressFormData>;
    hasPasscodeSession?: boolean;
  }
  | { type: 'VALIDATE_SHARED_PASSCODE'; guidance: string }
  | { type: 'VALIDATE_FAILURE'; error: string; isAuthError: boolean }
  | {
    type: 'SWITCH_HOUSEHOLD';
    sessionType: GuestSessionType;
    hasPasscodeSession: boolean;
  }
  | { type: 'SAVE_START' }
  | { type: 'SAVE_ROSTER_START' }
  | {
    type: 'SAVE_SUCCESS';
    address: AddressFormData;
    guestName?: string;
    householdName?: string | null;
    members?: GuestHouseholdMemberItem[];
  }
  | {
    type: 'SAVE_ROSTER_SUCCESS';
    guestName?: string;
    householdName?: string | null;
    members: GuestHouseholdMemberItem[];
  }
  | {
    type: 'SAVE_FAILURE';
    error: string;
    isAuthError: boolean;
    fieldErrors?: Partial<Record<keyof AddressFormData, string>>;
  }
  | { type: 'SAVE_ROSTER_FAILURE'; error: string; isAuthError: boolean }
  | { type: 'CLEAR_ROSTER_ERROR' }
  | { type: 'SET_FIELD'; field: keyof AddressFormData; value: string }
  | { type: 'SET_CODE'; code: string }
  | { type: 'CLEAR_AUTH_ERROR' };

const initialAddressData: AddressFormData = {
  addressLine1: '',
  addressLine2: '',
  city: '',
  state: '',
  zipCode: '',
  country: '',
};

const initialGuestPortalState: GuestAddressPortalState = {
  status: 'validating',
  sessionActive: false,
  sessionType: 'none',
  hasPasscodeSession: false,
  isInitialLoading: true,
  code: '',
  guestName: '',
  householdName: '',
  members: [],
  rsvpDraft: null,
  schedule: null,
  form: { ...initialAddressData },
  baseline: { ...initialAddressData },
  fieldErrors: {},
  error: null,
  rosterError: null,
  codeGuidance: null,
};

const ADDRESS_FORM_FIELDS: ReadonlyArray<keyof AddressFormData> = [
  'addressLine1',
  'addressLine2',
  'city',
  'state',
  'zipCode',
  'country',
];

function extractAddressFieldErrors(
  details: unknown
): Partial<Record<keyof AddressFormData, string>> {
  if (!details || typeof details !== 'object' || Array.isArray(details)) {
    return {};
  }
  const record = details as Record<string, unknown>;
  const mapped: Partial<Record<keyof AddressFormData, string>> = {};
  for (const field of ADDRESS_FORM_FIELDS) {
    const raw = record[field];
    if (typeof raw === 'string' && raw.trim()) {
      mapped[field] = raw.trim();
    } else if (Array.isArray(raw) && typeof raw[0] === 'string' && raw[0].trim()) {
      mapped[field] = raw[0].trim();
    } else if (raw && typeof raw === 'object') {
      const errs = (raw as { _errors?: unknown })._errors;
      if (Array.isArray(errs) && typeof errs[0] === 'string' && errs[0].trim()) {
        mapped[field] = errs[0].trim();
      }
    }
  }
  return mapped;
}

function isAddressFormDirty(form: AddressFormData, baseline: AddressFormData): boolean {
  return (
    form.addressLine1 !== baseline.addressLine1 ||
    form.addressLine2 !== baseline.addressLine2 ||
    form.city !== baseline.city ||
    form.state !== baseline.state ||
    form.zipCode !== baseline.zipCode ||
    form.country !== baseline.country
  );
}

function isAuthError(status?: number): boolean {
  return status === 401 || status === 403;
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const errorObj = err as { name?: string };
  return errorObj.name === 'AbortError';
}

function guestAddressPortalReducer(
  state: GuestAddressPortalState,
  action: GuestAddressPortalAction
): GuestAddressPortalState {
  switch (action.type) {
    case 'INIT_START':
      return {
        ...state,
        status: 'validating',
        isInitialLoading: true,
        error: null,
        rosterError: null,
        codeGuidance: null,
      };

    case 'INIT_UNAUTHENTICATED': {
      const nextSessionType =
        action.sessionType ?? (action.hasPasscodeSession ? 'passcode' : 'none');
      return {
        ...state,
        status: 'idle',
        sessionActive: false,
        sessionType: nextSessionType,
        hasPasscodeSession: action.hasPasscodeSession ?? nextSessionType === 'passcode',
        isInitialLoading: false,
        ...(state.sessionActive
          ? {
            code: '',
            guestName: '',
            householdName: '',
            members: [],
            rsvpDraft: null,
            schedule: null,
            form: { ...initialAddressData },
            baseline: { ...initialAddressData },
          }
          : {
            schedule: null,
          }),
        error: null,
        rosterError: null,
        codeGuidance: null,
      };
    }

    case 'VALIDATE_START':
      return {
        ...state,
        status: 'validating',
        code: action.code !== undefined ? action.code : state.code,
        error: null,
        rosterError: null,
        codeGuidance: null,
      };

    case 'VALIDATE_SUCCESS': {
      const nextBaseline: AddressFormData = {
        addressLine1: action.address?.addressLine1 || '',
        addressLine2: action.address?.addressLine2 || '',
        city: action.address?.city || '',
        state: action.address?.state || '',
        zipCode: action.address?.zipCode || '',
        country: action.address?.country || '',
      };
      const nextForm: AddressFormData = action.draftAddress
        ? {
          addressLine1: action.draftAddress.addressLine1 ?? nextBaseline.addressLine1,
          addressLine2: action.draftAddress.addressLine2 ?? nextBaseline.addressLine2,
          city: action.draftAddress.city ?? nextBaseline.city,
          state: action.draftAddress.state ?? nextBaseline.state,
          zipCode: action.draftAddress.zipCode ?? nextBaseline.zipCode,
          country: action.draftAddress.country ?? nextBaseline.country,
        }
        : { ...nextBaseline };
      return {
        ...state,
        status: 'authenticated',
        sessionActive: true,
        sessionType: 'invitation',
        hasPasscodeSession: action.hasPasscodeSession ?? state.hasPasscodeSession,
        isInitialLoading: false,
        guestName: action.guestName,
        code: action.code,
        householdName: action.householdName ?? '',
        members: Array.isArray(action.members) ? action.members : [],
        rsvpDraft: action.rsvpDraft ?? null,
        schedule: action.schedule !== undefined ? action.schedule : state.schedule,
        form: nextForm,
        baseline: nextBaseline,
        fieldErrors: {},
        error: null,
        rosterError: null,
        codeGuidance: null,
      };
    }

    case 'VALIDATE_SHARED_PASSCODE':
      return {
        ...state,
        status: 'idle',
        sessionActive: false,
        sessionType: state.hasPasscodeSession ? 'passcode' : 'none',
        isInitialLoading: false,
        error: null,
        codeGuidance: action.guidance,
      };

    case 'VALIDATE_FAILURE': {
      if (action.isAuthError) {
        return {
          ...state,
          status: 'idle',
          sessionActive: false,
          sessionType: state.hasPasscodeSession ? 'passcode' : 'none',
          isInitialLoading: false,
          error: action.error,
          codeGuidance: null,
        };
      }
      return {
        ...state,
        status: 'error',
        isInitialLoading: false,
        error: action.error,
        codeGuidance: null,
      };
    }

    case 'SWITCH_HOUSEHOLD':
      return {
        ...state,
        status: 'idle',
        sessionActive: false,
        sessionType: action.sessionType,
        hasPasscodeSession: action.hasPasscodeSession,
        isInitialLoading: false,
        code: '',
        guestName: '',
        householdName: '',
        members: [],
        rsvpDraft: null,
        schedule: null,
        form: { ...initialAddressData },
        baseline: { ...initialAddressData },
        fieldErrors: {},
        error: null,
        rosterError: null,
        codeGuidance: null,
      };

    case 'SAVE_START':
      return {
        ...state,
        status: 'saving',
        fieldErrors: {},
        error: null,
      };

    case 'SAVE_ROSTER_START':
      return {
        ...state,
        rosterError: null,
      };

    case 'SAVE_SUCCESS':
      return {
        ...state,
        status: 'authenticated',
        guestName: action.guestName ?? state.guestName,
        householdName:
          action.householdName !== undefined ? (action.householdName ?? '') : state.householdName,
        members: Array.isArray(action.members) ? action.members : state.members,
        baseline: { ...action.address },
        form: { ...action.address },
        fieldErrors: {},
        error: null,
      };

    case 'SAVE_ROSTER_SUCCESS':
      return {
        ...state,
        guestName: action.guestName ?? state.guestName,
        householdName:
          action.householdName !== undefined ? (action.householdName ?? '') : state.householdName,
        members: action.members,
        rosterError: null,
      };

    case 'SAVE_FAILURE': {
      if (action.isAuthError) {
        return {
          ...state,
          status: 'idle',
          sessionActive: false,
          sessionType: state.hasPasscodeSession ? 'passcode' : 'none',
          schedule: null,
          fieldErrors: {},
          error: action.error,
          rosterError: null,
        };
      }
      // Preserve sessionActive and form inputs on transient network / 5xx errors
      return {
        ...state,
        status: 'error',
        fieldErrors: action.fieldErrors ?? {},
        error: action.error,
      };
    }

    case 'SAVE_ROSTER_FAILURE': {
      if (action.isAuthError) {
        return {
          ...state,
          status: 'idle',
          sessionActive: false,
          sessionType: state.hasPasscodeSession ? 'passcode' : 'none',
          schedule: null,
          error: action.error,
          rosterError: null,
        };
      }
      // Keep roster errors isolated from Mailing Address error state
      return {
        ...state,
        rosterError: action.error,
      };
    }

    case 'CLEAR_ROSTER_ERROR':
      return {
        ...state,
        rosterError: null,
      };

    case 'SET_FIELD': {
      let nextFieldErrors = state.fieldErrors;
      if (state.fieldErrors[action.field]) {
        nextFieldErrors = { ...state.fieldErrors };
        delete nextFieldErrors[action.field];
      }
      return {
        ...state,
        form: {
          ...state.form,
          [action.field]: action.value,
        },
        fieldErrors: nextFieldErrors,
        error: null,
        status: state.status === 'error' && state.sessionActive ? 'authenticated' : state.status,
      };
    }

    case 'SET_CODE':
      return {
        ...state,
        code: action.code,
        error: null,
        codeGuidance: null,
      };

    case 'CLEAR_AUTH_ERROR':
      return {
        ...state,
        status: state.sessionActive ? 'authenticated' : 'idle',
        error: null,
        codeGuidance: null,
      };

    default:
      return state;
  }
}

export interface UseGuestAddressPortalOptions {
  preloadedSession?: HomepageScheduleSessionSnapshot | null;
  enableAddressForm?: boolean;
  onAddressSaveSuccess?: () => void;
  onAddressSaveFailure?: () => void;
}

interface GuestAddressApiResponse {
  guestName?: string;
  code?: string;
  householdName?: string | null;
  members?: GuestHouseholdMemberItem[];
  rsvpDraft?: RsvpDraftData | null;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  country?: string;
}

interface PersistedAddressDraft {
  updatedAt: string;
  address: AddressFormData;
}

function resolveHydratedAddressDraft(
  code: string,
  serverDraft?: RsvpDraftData | null
): { draftAddress: Partial<AddressFormData> | null; fromServer: boolean } {
  const localDraft = code ? safeReadSessionJson<PersistedAddressDraft>(getGuestAddressStorageKey(code)) : null;
  const serverAddr = serverDraft?.address ?? null;
  if (localDraft?.address && serverAddr) {
    const localTs = Date.parse(localDraft.updatedAt || '') || 0;
    const serverTs = Date.parse(serverDraft?.updatedAt || '') || 0;
    return localTs >= serverTs
      ? { draftAddress: localDraft.address, fromServer: false }
      : { draftAddress: serverAddr, fromServer: true };
  }
  if (localDraft?.address) {
    return { draftAddress: localDraft.address, fromServer: false };
  }
  if (serverAddr) {
    return { draftAddress: serverAddr, fromServer: true };
  }
  return { draftAddress: null, fromServer: false };
}

function buildInitialGuestPortalState(
  options?: UseGuestAddressPortalOptions
): GuestAddressPortalState {
  if (options?.preloadedSession) {
    const preloaded = options.preloadedSession;
    const hasPasscodeSession = Boolean(preloaded.hasPasscodeSession);
    if (preloaded.isGuest) {
      const code = preloaded.invitationCode || '';
      const addressEnabled = options.enableAddressForm !== false;
      const baseline: AddressFormData = {
        addressLine1: preloaded.address?.addressLine1 ?? initialAddressData.addressLine1,
        addressLine2: preloaded.address?.addressLine2 ?? initialAddressData.addressLine2,
        city: preloaded.address?.city ?? initialAddressData.city,
        state: preloaded.address?.state ?? initialAddressData.state,
        zipCode: preloaded.address?.zipCode ?? initialAddressData.zipCode,
        country: preloaded.address?.country ?? initialAddressData.country,
      };
      const serverDraftAddr = addressEnabled ? (preloaded.rsvpDraft?.address ?? null) : null;
      const form: AddressFormData = serverDraftAddr
        ? {
          addressLine1: serverDraftAddr.addressLine1 ?? baseline.addressLine1,
          addressLine2: serverDraftAddr.addressLine2 ?? baseline.addressLine2,
          city: serverDraftAddr.city ?? baseline.city,
          state: serverDraftAddr.state ?? baseline.state,
          zipCode: serverDraftAddr.zipCode ?? baseline.zipCode,
          country: serverDraftAddr.country ?? baseline.country,
        }
        : { ...baseline };
      return {
        ...initialGuestPortalState,
        status: 'authenticated',
        sessionActive: true,
        sessionType: 'invitation',
        hasPasscodeSession,
        isInitialLoading: false,
        code,
        guestName: preloaded.guestName || '',
        householdName: preloaded.householdName ?? '',
        members: Array.isArray(preloaded.members) ? preloaded.members : [],
        rsvpDraft: preloaded.rsvpDraft ?? null,
        schedule: preloaded.schedule ?? null,
        form,
        baseline,
      };
    }

    return {
      ...initialGuestPortalState,
      status: 'idle',
      sessionActive: false,
      sessionType: hasPasscodeSession ? 'passcode' : 'none',
      hasPasscodeSession,
      isInitialLoading: false,
      code: '',
    };
  }

  return {
    ...initialGuestPortalState,
    code: '',
  };
}

export function useGuestAddressPortal(options?: UseGuestAddressPortalOptions) {
  const toast = useToast();
  const toastRef = useRef(toast);
  const optionsRef = useRef(options);

  useEffect(() => {
    toastRef.current = toast;
  }, [toast]);

  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  const addToast = useCallback((message: string, type: 'success' | 'error' | 'info') => {
    toastRef.current.addToast(message, type);
  }, []);

  const [state, rawDispatch] = useReducer(
    guestAddressPortalReducer,
    options,
    buildInitialGuestPortalState
  );

  const stateRef = useRef(state);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const dispatch = useCallback((action: GuestAddressPortalAction) => {
    stateRef.current = guestAddressPortalReducer(stateRef.current, action);
    rawDispatch(action);
  }, []);

  const validationAbortControllerRef = useRef<AbortController | null>(null);
  const activeValidationCodeRef = useRef<string | null>(null);
  const locallyValidatedSessionRef = useRef(false);
  const isSavingRef = useRef(false);
  const pendingCodeFocusRef = useRef(false);
  const isInternalSessionEmitRef = useRef(false);
  const addressSessionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const addressServerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasInitSyncedAddressRef = useRef(false);
  const lastSyncedAddressJsonRef = useRef<string>('');

  useEffect(() => {
    if (hasInitSyncedAddressRef.current) return;
    hasInitSyncedAddressRef.current = true;
    const preloaded = options?.preloadedSession;
    if (
      options?.enableAddressForm !== false &&
      preloaded?.isGuest &&
      stateRef.current.sessionActive
    ) {
      const code = preloaded.invitationCode || '';
      const resolvedHydration = resolveHydratedAddressDraft(code, preloaded.rsvpDraft);
      if (!resolvedHydration.fromServer && resolvedHydration.draftAddress) {
        const draft = resolvedHydration.draftAddress;
        const fields: (keyof AddressFormData)[] = [
          'addressLine1',
          'addressLine2',
          'city',
          'state',
          'zipCode',
          'country',
        ];
        for (const field of fields) {
          const nextValue = draft[field];
          if (typeof nextValue === 'string' && nextValue !== stateRef.current.form[field]) {
            dispatch({ type: 'SET_FIELD', field, value: nextValue });
          }
        }
      } else if (
        resolvedHydration.fromServer &&
        isAddressFormDirty(stateRef.current.form, stateRef.current.baseline)
      ) {
        lastSyncedAddressJsonRef.current = JSON.stringify(stateRef.current.form);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cancelPendingAddressDraftTimers = useCallback(() => {
    if (addressSessionTimerRef.current !== null) {
      clearTimeout(addressSessionTimerRef.current);
      addressSessionTimerRef.current = null;
    }
    if (addressServerTimerRef.current !== null) {
      clearTimeout(addressServerTimerRef.current);
      addressServerTimerRef.current = null;
    }
  }, []);

  const focusCodeInputNow = useCallback((): boolean => {
    if (typeof document === 'undefined') return false;
    const codeInput = document.getElementById('guest-invitation-code');
    if (codeInput instanceof HTMLElement) {
      codeInput.focus();
      return true;
    }
    return Boolean(focusFirstInvalidControl(document));
  }, []);

  const requestCodeInputFocus = useCallback(() => {
    pendingCodeFocusRef.current = true;
    if (focusCodeInputNow()) {
      pendingCodeFocusRef.current = false;
    }
  }, [focusCodeInputNow]);

  useEffect(() => {
    if (!pendingCodeFocusRef.current) return;
    if (focusCodeInputNow()) {
      pendingCodeFocusRef.current = false;
    }
  }, [focusCodeInputNow, state]);

  const emitSessionChanged = useCallback(() => {
    isInternalSessionEmitRef.current = true;
    try {
      notifyGuestSessionChanged();
    } finally {
      isInternalSessionEmitRef.current = false;
    }
  }, []);

  const cancelInFlightValidation = useCallback(() => {
    if (validationAbortControllerRef.current) {
      validationAbortControllerRef.current.abort();
      validationAbortControllerRef.current = null;
    }
    activeValidationCodeRef.current = null;
  }, []);

  const fetchAddressData = useCallback(
    async (signal: AbortSignal): Promise<{ success: boolean; data?: GuestAddressApiResponse; isAuth?: boolean; error?: string }> => {
      try {
        const res = await fetch(withBasePath('/api/guest/address'), { signal });
        if (signal.aborted) return { success: false };

        if (isAuthError(res.status)) {
          return { success: false, isAuth: true };
        }

        const data = await res.json().catch(() => null);
        if (res.ok && data?.success && data?.data) {
          return { success: true, data: data.data };
        }

        return {
          success: false,
          isAuth: isAuthError(res.status),
          error: data?.error,
        };
      } catch (err: unknown) {
        if (isAbortError(err) || signal.aborted) {
          return { success: false };
        }
        return { success: false, isAuth: false, error: err instanceof Error ? err.message : 'Network error' };
      }
    },
    []
  );

  const inspectSessionAndHydrate = useCallback(
    async (
      signal: AbortSignal
    ): Promise<
      | {
        kind: 'authenticated';
        guestName: string;
        code: string;
        householdName?: string | null;
        members?: GuestHouseholdMemberItem[];
        rsvpDraft?: RsvpDraftData | null;
        schedule?: GuestScheduleBootstrapSnapshot | null;
        address: Partial<AddressFormData>;
        hasPasscodeSession: boolean;
      }
      | { kind: 'unauthenticated'; sessionType: GuestSessionType; hasPasscodeSession: boolean }
      | { kind: 'error'; error: string }
      | { kind: 'aborted' }
    > => {
      try {
        const res = await fetch(withBasePath('/api/guest/session?bootstrap=1'), { signal });
        if (signal.aborted) return { kind: 'aborted' };

        if (isAuthError(res.status)) {
          return { kind: 'unauthenticated', sessionType: 'none', hasPasscodeSession: false };
        }

        const json = await res.json().catch(() => null);
        if (signal.aborted) return { kind: 'aborted' };

        if (!res.ok || (json && json.success === false)) {
          return {
            kind: 'error',
            error: json?.error || 'Failed to connect to guest portal.',
          };
        }

        const payload = json?.data ?? json;
        if (payload && typeof payload === 'object' && 'status' in payload) {
          const hasPasscodeSession = Boolean(
            payload.hasPasscodeSession || payload.status === 'passcode'
          );
          if (payload.status === 'invitation') {
            const bootstrap =
              payload.bootstrap && typeof payload.bootstrap === 'object'
                ? (payload.bootstrap as GuestWorkspaceBootstrapSnapshot)
                : undefined;

            if (bootstrap) {
              return {
                kind: 'authenticated',
                guestName: payload.guestName || '',
                code: payload.invitationCode || payload.code || '',
                householdName: bootstrap.householdName ?? null,
                members: Array.isArray(bootstrap.members) ? bootstrap.members : [],
                rsvpDraft: bootstrap.rsvpDraft ?? null,
                schedule: bootstrap.schedule ?? null,
                address: bootstrap.address ?? initialAddressData,
                hasPasscodeSession,
              };
            }

            const addrResult = await fetchAddressData(signal);
            if (signal.aborted) return { kind: 'aborted' };
            if (addrResult.success && addrResult.data) {
              return {
                kind: 'authenticated',
                guestName: addrResult.data.guestName || payload.guestName || '',
                code: addrResult.data.code || payload.invitationCode || payload.code || '',
                householdName: addrResult.data.householdName ?? null,
                members: addrResult.data.members,
                rsvpDraft: addrResult.data.rsvpDraft ?? null,
                schedule: null,
                address: addrResult.data,
                hasPasscodeSession,
              };
            }
            if (addrResult.isAuth) {
              return {
                kind: 'unauthenticated',
                sessionType: hasPasscodeSession ? 'passcode' : 'none',
                hasPasscodeSession,
              };
            }
            return {
              kind: 'error',
              error: addrResult.error || 'Failed to connect to guest portal.',
            };
          }

          return {
            kind: 'unauthenticated',
            sessionType: payload.status === 'passcode' ? 'passcode' : 'none',
            hasPasscodeSession,
          };
        }

        // Backward-compatible fallback when positional unit test mocks return address payload directly
        if (
          payload &&
          typeof payload === 'object' &&
          ('addressLine1' in payload || 'guestName' in payload || 'code' in payload)
        ) {
          return {
            kind: 'authenticated',
            guestName: payload.guestName || '',
            code: payload.code || '',
            householdName: payload.householdName ?? null,
            members: Array.isArray(payload.members) ? payload.members : undefined,
            rsvpDraft: payload.rsvpDraft ?? null,
            schedule: null,
            address: payload as Partial<AddressFormData>,
            hasPasscodeSession: false,
          };
        }

        return { kind: 'unauthenticated', sessionType: 'none', hasPasscodeSession: false };
      } catch (err: unknown) {
        if (isAbortError(err) || signal.aborted) {
          return { kind: 'aborted' };
        }
        return {
          kind: 'error',
          error: err instanceof Error ? err.message : 'Network error',
        };
      }
    },
    [fetchAddressData]
  );

  const checkInitialSession = useCallback(
    async (signal: AbortSignal, { background = false }: { background?: boolean } = {}) => {
      if (!background) {
        dispatch({ type: 'INIT_START' });
      }
      const result = await inspectSessionAndHydrate(signal);
      if (result.kind === 'aborted' || signal.aborted) return;

      if (result.kind === 'authenticated') {
        const resolvedHydration = resolveHydratedAddressDraft(result.code, result.rsvpDraft);
        if (resolvedHydration.fromServer && resolvedHydration.draftAddress) {
          lastSyncedAddressJsonRef.current = JSON.stringify({
            addressLine1: resolvedHydration.draftAddress.addressLine1 ?? result.address.addressLine1 ?? '',
            addressLine2: resolvedHydration.draftAddress.addressLine2 ?? result.address.addressLine2 ?? '',
            city: resolvedHydration.draftAddress.city ?? result.address.city ?? '',
            state: resolvedHydration.draftAddress.state ?? result.address.state ?? '',
            zipCode: resolvedHydration.draftAddress.zipCode ?? result.address.zipCode ?? '',
            country: resolvedHydration.draftAddress.country ?? result.address.country ?? '',
          });
        }
        dispatch({
          type: 'VALIDATE_SUCCESS',
          guestName: result.guestName,
          code: result.code,
          householdName: result.householdName,
          members: result.members,
          rsvpDraft: result.rsvpDraft ?? null,
          schedule: result.schedule ?? null,
          draftAddress: resolvedHydration.draftAddress,
          address: result.address,
          hasPasscodeSession: result.hasPasscodeSession,
        });
      } else if (result.kind === 'unauthenticated') {
        dispatch({
          type: 'INIT_UNAUTHENTICATED',
          sessionType: result.sessionType,
          hasPasscodeSession: result.hasPasscodeSession,
        });
      } else {
        dispatch({
          type: 'VALIDATE_FAILURE',
          error: result.error,
          isAuthError: false,
        });
      }
    },
    [dispatch, inspectSessionAndHydrate]
  );

  const validateCode = useCallback(
    async (rawCode: string, signal: AbortSignal, isAutoMount = false) => {
      const trimmedCode = rawCode.trim().toUpperCase();
      if (!trimmedCode) {
        dispatch({
          type: 'VALIDATE_FAILURE',
          error: 'Please enter your invitation code.',
          isAuthError: true,
        });
        if (!isAutoMount) {
          requestCodeInputFocus();
        }
        return;
      }

      if (!isAutoMount) {
        activeValidationCodeRef.current = trimmedCode;
      }
      dispatch({ type: 'VALIDATE_START', code: trimmedCode });

      try {
        const data = await apiClient.post<{
          valid?: boolean;
          success?: boolean;
          reason?: string;
          guestName?: string | null;
          code?: string;
          error?: string;
          bootstrap?: GuestWorkspaceBootstrapSnapshot;
          data?: {
            valid?: boolean;
            reason?: string;
            guestName?: string | null;
            code?: string;
            error?: string;
            bootstrap?: GuestWorkspaceBootstrapSnapshot;
          };
        }>('/api/registry/validate-code?bootstrap=1', { code: trimmedCode }, { signal });
        if (signal.aborted) return;

        const payload = data?.data ?? data;
        if (payload?.valid === false && payload?.reason === 'shared_passcode') {
          const guidanceMsg =
            payload.error ||
            'That is the shared website passcode. Please enter the personal household invitation code printed on your invitation.';
          dispatch({ type: 'VALIDATE_SHARED_PASSCODE', guidance: guidanceMsg });
          addToast(guidanceMsg, 'info');
          return;
        }

        const isExplicitInvalid = payload?.valid === false;
        const isOk = !isExplicitInvalid && Boolean(data?.success || payload?.valid);

        if (!isOk) {
          const errMsg =
            payload?.error ||
            data?.error ||
            'Invalid or expired invitation code.';

          if (isAutoMount) {
            const fallback = await inspectSessionAndHydrate(signal);
            if (fallback.kind === 'aborted' || signal.aborted) return;
            if (fallback.kind === 'authenticated') {
              dispatch({
                type: 'VALIDATE_SUCCESS',
                guestName: fallback.guestName,
                code: fallback.code,
                householdName: fallback.householdName,
                members: fallback.members,
                rsvpDraft: fallback.rsvpDraft ?? null,
                schedule: fallback.schedule ?? null,
                address: fallback.address,
                hasPasscodeSession: fallback.hasPasscodeSession,
              });
              return;
            }
          }

          dispatch({
            type: 'VALIDATE_FAILURE',
            error: errMsg,
            isAuthError: true,
          });
          if (!isAutoMount) {
            requestCodeInputFocus();
          }
          return;
        }

        // Validate code succeeded — strip ?code= from URL
        if (typeof window !== 'undefined' && typeof window.history?.replaceState === 'function') {
          const params = new URLSearchParams(window.location.search);
          if (params.has('code')) {
            params.delete('code');
            const nextQuery = params.toString();
            const cleanUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash || ''}`;
            window.history.replaceState(window.history.state, '', cleanUrl);
          }
        }

        const bootstrap =
          payload?.bootstrap && typeof payload.bootstrap === 'object'
            ? payload.bootstrap
            : data?.bootstrap && typeof data.bootstrap === 'object'
              ? data.bootstrap
              : undefined;

        if (bootstrap) {
          const resolvedCode = payload?.code || data?.code || trimmedCode;
          const guest = payload?.guestName || data?.guestName || '';
          const resolvedHydration = resolveHydratedAddressDraft(
            resolvedCode,
            bootstrap.rsvpDraft
          );
          if (resolvedHydration.fromServer && resolvedHydration.draftAddress) {
            lastSyncedAddressJsonRef.current = JSON.stringify({
              addressLine1:
                resolvedHydration.draftAddress.addressLine1 ??
                bootstrap.address.addressLine1 ??
                '',
              addressLine2:
                resolvedHydration.draftAddress.addressLine2 ??
                bootstrap.address.addressLine2 ??
                '',
              city: resolvedHydration.draftAddress.city ?? bootstrap.address.city ?? '',
              state: resolvedHydration.draftAddress.state ?? bootstrap.address.state ?? '',
              zipCode:
                resolvedHydration.draftAddress.zipCode ?? bootstrap.address.zipCode ?? '',
              country:
                resolvedHydration.draftAddress.country ?? bootstrap.address.country ?? '',
            });
          }
          locallyValidatedSessionRef.current = true;
          dispatch({
            type: 'VALIDATE_SUCCESS',
            guestName: guest,
            code: resolvedCode,
            householdName: bootstrap.householdName ?? null,
            members: Array.isArray(bootstrap.members) ? bootstrap.members : [],
            rsvpDraft: bootstrap.rsvpDraft ?? null,
            schedule: bootstrap.schedule ?? null,
            draftAddress: resolvedHydration.draftAddress,
            address: bootstrap.address ?? initialAddressData,
          });
          emitSessionChanged();
          addToast(`Welcome ${guest}!`, 'success');
          return;
        }

        const addrResult = await fetchAddressData(signal);
        if (signal.aborted) return;

        const guest = addrResult.data?.guestName || payload?.guestName || data?.guestName || '';
        if (addrResult.success && addrResult.data) {
          const resolvedCode = addrResult.data.code || trimmedCode;
          const resolvedHydration = resolveHydratedAddressDraft(
            resolvedCode,
            addrResult.data.rsvpDraft
          );
          if (resolvedHydration.fromServer && resolvedHydration.draftAddress) {
            lastSyncedAddressJsonRef.current = JSON.stringify({
              addressLine1: resolvedHydration.draftAddress.addressLine1 ?? addrResult.data.addressLine1 ?? '',
              addressLine2: resolvedHydration.draftAddress.addressLine2 ?? addrResult.data.addressLine2 ?? '',
              city: resolvedHydration.draftAddress.city ?? addrResult.data.city ?? '',
              state: resolvedHydration.draftAddress.state ?? addrResult.data.state ?? '',
              zipCode: resolvedHydration.draftAddress.zipCode ?? addrResult.data.zipCode ?? '',
              country: resolvedHydration.draftAddress.country ?? addrResult.data.country ?? '',
            });
          }
          locallyValidatedSessionRef.current = true;
          dispatch({
            type: 'VALIDATE_SUCCESS',
            guestName: addrResult.data.guestName || guest,
            code: resolvedCode,
            householdName: addrResult.data.householdName ?? null,
            members: addrResult.data.members,
            rsvpDraft: addrResult.data.rsvpDraft ?? null,
            schedule: null,
            draftAddress: resolvedHydration.draftAddress,
            address: addrResult.data,
          });
        } else {
          const resolvedHydration = resolveHydratedAddressDraft(trimmedCode, null);
          locallyValidatedSessionRef.current = true;
          dispatch({
            type: 'VALIDATE_SUCCESS',
            guestName: guest,
            code: trimmedCode,
            schedule: null,
            draftAddress: resolvedHydration.draftAddress,
            address: initialAddressData,
          });
        }

        emitSessionChanged();
        addToast(`Welcome ${guest}!`, 'success');
      } catch (err: unknown) {
        if (isAbortError(err) || signal.aborted) return;

        let isAuth = false;
        let errorMsg = err instanceof Error ? err.message : 'Error validating code.';

        if (err instanceof ApiError) {
          isAuth =
            isAuthError(err.statusCode) || err.statusCode === 404 || err.statusCode === 400;
          const payloadError =
            err.data && typeof err.data === 'object' && 'error' in err.data && typeof (err.data as { error?: unknown }).error === 'string'
              ? (err.data as { error: string }).error
              : '';
          const hasSpecificMessage =
            Boolean(payloadError) ||
            (Boolean(err.message) && err.message !== 'API Error' && err.message !== 'Error');
          errorMsg =
            payloadError ||
            (hasSpecificMessage
              ? err.message
              : isAuth
                ? 'Invalid or expired invitation code.'
                : 'Failed to connect to guest portal. Please try again.');
        }

        if (isAutoMount) {
          const fallback = await inspectSessionAndHydrate(signal);
          if (fallback.kind === 'aborted' || signal.aborted) return;
          if (fallback.kind === 'authenticated') {
            dispatch({
              type: 'VALIDATE_SUCCESS',
              guestName: fallback.guestName,
              code: fallback.code,
              householdName: fallback.householdName,
              members: fallback.members,
              rsvpDraft: fallback.rsvpDraft ?? null,
              schedule: fallback.schedule ?? null,
              address: fallback.address,
              hasPasscodeSession: fallback.hasPasscodeSession,
            });
            return;
          }
        }

        dispatch({
          type: 'VALIDATE_FAILURE',
          error: errorMsg,
          isAuthError: isAuth,
        });
        if (!isAutoMount && isAuth) {
          requestCodeInputFocus();
        }
      } finally {
        if (!signal.aborted && !isAutoMount) {
          activeValidationCodeRef.current = null;
        }
      }
    },
    [
      addToast,
      dispatch,
      emitSessionChanged,
      fetchAddressData,
      inspectSessionAndHydrate,
      requestCodeInputFocus,
    ]
  );

  const prevPreloadedSessionRef = useRef(options?.preloadedSession);

  // Mount effect to check session or auto-validate URL code
  useEffect(() => {
    let urlCode: string | null = null;
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      urlCode = params.get('code');
    }

    if (!urlCode?.trim() && optionsRef.current?.preloadedSession) {
      return;
    }

    cancelInFlightValidation();
    const controller = new AbortController();
    validationAbortControllerRef.current = controller;

    if (urlCode && urlCode.trim()) {
      const autoCode = urlCode.trim().toUpperCase();
      dispatch({ type: 'SET_CODE', code: autoCode });
      validateCode(autoCode, controller.signal, true);
    } else {
      checkInitialSession(controller.signal);
    }

    return () => {
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Synchronize with shared homepage schedule state when InteractiveTimeline resolves or refreshes
  useEffect(() => {
    const nextPreloaded = options?.preloadedSession;
    if (prevPreloadedSessionRef.current === nextPreloaded) {
      return;
    }
    prevPreloadedSessionRef.current = nextPreloaded;
    if (!nextPreloaded) {
      return;
    }

    if (activeValidationCodeRef.current === null) {
      cancelInFlightValidation();
    }

    if (nextPreloaded.isGuest) {
      const nextCode = nextPreloaded.invitationCode || stateRef.current.code || '';
      if (locallyValidatedSessionRef.current && (!nextCode || nextCode === stateRef.current.code)) {
        locallyValidatedSessionRef.current = false;
      }
      if (stateRef.current.code && nextCode && stateRef.current.code !== nextCode) {
        locallyValidatedSessionRef.current = false;
        cancelPendingAddressDraftTimers();
        clearGuestDraftSessionStorage(stateRef.current.code);
        clearAllGuestSurfaceDirty();
        lastSyncedAddressJsonRef.current = '';
      }
      const addressEnabled = optionsRef.current?.enableAddressForm !== false;
      const resolvedHydration = addressEnabled
        ? resolveHydratedAddressDraft(nextCode, nextPreloaded.rsvpDraft)
        : { draftAddress: null, fromServer: false };
      const nextBaseline: AddressFormData = nextPreloaded.address
        ? {
          addressLine1: nextPreloaded.address.addressLine1 ?? initialAddressData.addressLine1,
          addressLine2: nextPreloaded.address.addressLine2 ?? initialAddressData.addressLine2,
          city: nextPreloaded.address.city ?? initialAddressData.city,
          state: nextPreloaded.address.state ?? initialAddressData.state,
          zipCode: nextPreloaded.address.zipCode ?? initialAddressData.zipCode,
          country: nextPreloaded.address.country ?? initialAddressData.country,
        }
        : stateRef.current.sessionActive
          ? stateRef.current.baseline
          : initialAddressData;
      if (resolvedHydration.fromServer && resolvedHydration.draftAddress) {
        lastSyncedAddressJsonRef.current = JSON.stringify({
          addressLine1: resolvedHydration.draftAddress.addressLine1 ?? nextBaseline.addressLine1 ?? '',
          addressLine2: resolvedHydration.draftAddress.addressLine2 ?? nextBaseline.addressLine2 ?? '',
          city: resolvedHydration.draftAddress.city ?? nextBaseline.city ?? '',
          state: resolvedHydration.draftAddress.state ?? nextBaseline.state ?? '',
          zipCode: resolvedHydration.draftAddress.zipCode ?? nextBaseline.zipCode ?? '',
          country: resolvedHydration.draftAddress.country ?? nextBaseline.country ?? '',
        });
      }
      dispatch({
        type: 'VALIDATE_SUCCESS',
        guestName: nextPreloaded.guestName || '',
        code: nextCode,
        householdName: nextPreloaded.householdName ?? null,
        members: Array.isArray(nextPreloaded.members) ? nextPreloaded.members : [],
        rsvpDraft: nextPreloaded.rsvpDraft ?? null,
        schedule: nextPreloaded.schedule ?? null,
        draftAddress: resolvedHydration.draftAddress,
        address: nextBaseline,
        hasPasscodeSession: Boolean(nextPreloaded.hasPasscodeSession),
      });
    } else {
      if (locallyValidatedSessionRef.current) {
        return;
      }
      if (stateRef.current.sessionActive) {
        cancelPendingAddressDraftTimers();
        clearGuestDraftSessionStorage(stateRef.current.code);
        clearAllGuestSurfaceDirty();
        lastSyncedAddressJsonRef.current = '';
      }
      const nextHasPasscode = Boolean(nextPreloaded.hasPasscodeSession);
      dispatch({
        type: 'INIT_UNAUTHENTICATED',
        sessionType: nextHasPasscode ? 'passcode' : 'none',
        hasPasscodeSession: nextHasPasscode,
      });
    }
  }, [cancelInFlightValidation, cancelPendingAddressDraftTimers, dispatch, options?.preloadedSession]);

  const handleValidateCode = useCallback(
    async (e?: SubmitEvent<HTMLFormElement>, explicitCode?: string) => {
      if (e?.preventDefault) {
        e.preventDefault();
      }

      if (stateRef.current.status === 'saving' || isSavingRef.current) {
        return;
      }

      const currentCode =
        explicitCode !== undefined ? explicitCode : stateRef.current.code;
      const normalizedCode = currentCode.trim().toUpperCase();
      if (
        stateRef.current.status === 'validating' &&
        !stateRef.current.isInitialLoading &&
        activeValidationCodeRef.current !== null &&
        normalizedCode === activeValidationCodeRef.current
      ) {
        return;
      }

      if (!normalizedCode) {
        dispatch({
          type: 'VALIDATE_FAILURE',
          error: 'Please enter your invitation code.',
          isAuthError: true,
        });
        requestCodeInputFocus();
        return;
      }

      cancelInFlightValidation();
      const controller = new AbortController();
      validationAbortControllerRef.current = controller;

      await validateCode(currentCode, controller.signal, false);
    },
    [cancelInFlightValidation, dispatch, requestCodeInputFocus, validateCode]
  );

  const handleLookupByName = useCallback(
    async (
      rawFullName: string,
      rawVerifier?: string
    ): Promise<{
      ok: boolean;
      requiresVerifier?: boolean;
      message?: string;
      error?: string;
    }> => {
      const trimmedName = rawFullName.trim();
      const trimmedVerifier = rawVerifier?.trim() || '';

      if (!trimmedName) {
        return {
          ok: false,
          error: 'Please enter your full first and last name as shown on your invitation.',
        };
      }

      cancelInFlightValidation();
      const controller = new AbortController();
      validationAbortControllerRef.current = controller;
      const { signal } = controller;

      dispatch({ type: 'VALIDATE_START' });

      try {
        const data = await apiClient.post<{
          success?: boolean;
          valid?: boolean;
          status?: string;
          requiresVerifier?: boolean;
          message?: string;
          guestName?: string | null;
          code?: string;
          error?: string;
          bootstrap?: GuestWorkspaceBootstrapSnapshot;
          data?: {
            success?: boolean;
            valid?: boolean;
            status?: string;
            requiresVerifier?: boolean;
            message?: string;
            guestName?: string | null;
            code?: string;
            error?: string;
            bootstrap?: GuestWorkspaceBootstrapSnapshot;
          };
        }>(
          '/api/guest/name-lookup?bootstrap=1',
          {
            fullName: trimmedName,
            ...(trimmedVerifier ? { verifier: trimmedVerifier } : {}),
          },
          { signal }
        );
        if (signal.aborted) return { ok: false };

        const payload = data?.data ?? data;
        if (payload?.requiresVerifier || payload?.status === 'disambiguation_required') {
          dispatch({ type: 'CLEAR_AUTH_ERROR' });
          return {
            ok: false,
            requiresVerifier: true,
            message:
              payload.message ||
              'Multiple households match that name. Please enter a partner name, email address, or postal code to confirm your household.',
          };
        }

        const isOk = Boolean(data?.success || payload?.valid || payload?.status === 'authenticated');
        if (!isOk) {
          dispatch({ type: 'CLEAR_AUTH_ERROR' });
          return {
            ok: false,
            error:
              payload?.error ||
              data?.error ||
              'We could not find a matching household. Please check the spelling of your first and last name, or enter your personal invitation code.',
          };
        }

        const resolvedCode = payload?.code || data?.code || '';
        const guest = payload?.guestName || data?.guestName || '';
        const bootstrap =
          payload?.bootstrap && typeof payload.bootstrap === 'object'
            ? payload.bootstrap
            : data?.bootstrap && typeof data.bootstrap === 'object'
              ? data.bootstrap
              : undefined;

        if (bootstrap) {
          const resolvedHydration = resolveHydratedAddressDraft(
            resolvedCode,
            bootstrap.rsvpDraft
          );
          if (resolvedHydration.fromServer && resolvedHydration.draftAddress) {
            lastSyncedAddressJsonRef.current = JSON.stringify({
              addressLine1:
                resolvedHydration.draftAddress.addressLine1 ??
                bootstrap.address.addressLine1 ??
                '',
              addressLine2:
                resolvedHydration.draftAddress.addressLine2 ??
                bootstrap.address.addressLine2 ??
                '',
              city: resolvedHydration.draftAddress.city ?? bootstrap.address.city ?? '',
              state: resolvedHydration.draftAddress.state ?? bootstrap.address.state ?? '',
              zipCode:
                resolvedHydration.draftAddress.zipCode ?? bootstrap.address.zipCode ?? '',
              country:
                resolvedHydration.draftAddress.country ?? bootstrap.address.country ?? '',
            });
          }
          locallyValidatedSessionRef.current = true;
          dispatch({
            type: 'VALIDATE_SUCCESS',
            guestName: guest,
            code: resolvedCode,
            householdName: bootstrap.householdName ?? null,
            members: Array.isArray(bootstrap.members) ? bootstrap.members : [],
            rsvpDraft: bootstrap.rsvpDraft ?? null,
            schedule: bootstrap.schedule ?? null,
            draftAddress: resolvedHydration.draftAddress,
            address: bootstrap.address ?? initialAddressData,
          });
          emitSessionChanged();
          addToast(`Welcome ${guest}!`, 'success');
          return { ok: true };
        }

        const addrResult = await fetchAddressData(signal);
        if (signal.aborted) return { ok: false };

        if (addrResult.success && addrResult.data) {
          const finalCode = addrResult.data.code || resolvedCode;
          const resolvedHydration = resolveHydratedAddressDraft(
            finalCode,
            addrResult.data.rsvpDraft
          );
          locallyValidatedSessionRef.current = true;
          dispatch({
            type: 'VALIDATE_SUCCESS',
            guestName: addrResult.data.guestName || guest,
            code: finalCode,
            householdName: addrResult.data.householdName ?? null,
            members: addrResult.data.members,
            rsvpDraft: addrResult.data.rsvpDraft ?? null,
            schedule: null,
            draftAddress: resolvedHydration.draftAddress,
            address: addrResult.data,
          });
        } else {
          locallyValidatedSessionRef.current = true;
          dispatch({
            type: 'VALIDATE_SUCCESS',
            guestName: guest,
            code: resolvedCode,
            schedule: null,
            address: initialAddressData,
          });
        }

        emitSessionChanged();
        addToast(`Welcome ${guest}!`, 'success');
        return { ok: true };
      } catch (err: unknown) {
        if (isAbortError(err) || signal.aborted) return { ok: false };

        let errorMsg =
          err instanceof Error
            ? err.message
            : 'We could not find a matching household. Please try again.';

        if (err instanceof ApiError) {
          const payloadError =
            err.data &&
            typeof err.data === 'object' &&
            'error' in err.data &&
            typeof (err.data as { error?: unknown }).error === 'string'
              ? (err.data as { error: string }).error
              : '';
          const hasSpecificMessage =
            Boolean(payloadError) ||
            (Boolean(err.message) && err.message !== 'API Error' && err.message !== 'Error');
          errorMsg =
            payloadError ||
            (hasSpecificMessage
              ? err.message
              : 'We could not find a matching household. Please check the spelling of your first and last name, or enter your personal invitation code.');
        }

        dispatch({ type: 'CLEAR_AUTH_ERROR' });
        return { ok: false, error: errorMsg };
      }
    },
    [addToast, cancelInFlightValidation, dispatch, emitSessionChanged, fetchAddressData]
  );

  const clearAuthError = useCallback(() => {
    dispatch({ type: 'CLEAR_AUTH_ERROR' });
  }, [dispatch]);

  const handleSaveAddress = useCallback(
    async (e?: SubmitEvent<HTMLFormElement>) => {
      if (e?.preventDefault) {
        e.preventDefault();
      }

      if (
        isSavingRef.current ||
        stateRef.current.status === 'saving' ||
        stateRef.current.status === 'validating'
      ) {
        return;
      }

      isSavingRef.current = true;
      dispatch({ type: 'SAVE_START' });

      try {
        const res = await fetch(withBasePath('/api/guest/address'), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(stateRef.current.form),
        });

        if (isAuthError(res.status)) {
          dispatch({
            type: 'SAVE_FAILURE',
            error: 'Session expired. Please enter your invitation code.',
            isAuthError: true,
          });
          addToast('Session expired. Please enter your invitation code.', 'error');
          requestCodeInputFocus();
          return;
        }

        const data = await res.json().catch(() => null);

        if (!res.ok || !data?.success) {
          const errMsg = data?.error || (res.status >= 500 ? 'Server error occurred while saving address.' : 'Failed to update address.');
          const fieldErrors = extractAddressFieldErrors(data?.details ?? data?.fieldErrors);
          optionsRef.current?.onAddressSaveFailure?.();
          dispatch({
            type: 'SAVE_FAILURE',
            error: errMsg,
            isAuthError: false,
            fieldErrors,
          });
          addToast(errMsg, 'error');
          return;
        }

        const updatedAddress: AddressFormData = {
          addressLine1: data.data?.addressLine1 ?? stateRef.current.form.addressLine1,
          addressLine2: data.data?.addressLine2 ?? stateRef.current.form.addressLine2,
          city: data.data?.city ?? stateRef.current.form.city,
          state: data.data?.state ?? stateRef.current.form.state,
          zipCode: data.data?.zipCode ?? stateRef.current.form.zipCode,
          country: data.data?.country ?? stateRef.current.form.country,
        };

        cancelPendingAddressDraftTimers();
        safeWriteSessionJson(getGuestAddressStorageKey(stateRef.current.code), null);
        lastSyncedAddressJsonRef.current = '';

        optionsRef.current?.onAddressSaveSuccess?.();
        dispatch({
          type: 'SAVE_SUCCESS',
          address: updatedAddress,
          guestName: data.data?.guestName,
          householdName: data.data?.householdName,
          members: data.data?.members,
        });

        addToast('Your mailing address has been updated successfully!', 'success');
      } catch (err: unknown) {
        if (isAbortError(err)) return;

        const errorMsg = err instanceof Error ? err.message : 'An error occurred while saving address.';
        optionsRef.current?.onAddressSaveFailure?.();
        dispatch({
          type: 'SAVE_FAILURE',
          error: errorMsg,
          isAuthError: false,
          fieldErrors: {},
        });
        addToast(errorMsg, 'error');
      } finally {
        isSavingRef.current = false;
      }
    },
    [addToast, cancelPendingAddressDraftTimers, dispatch, requestCodeInputFocus]
  );

  const handleSaveRoster = useCallback(
    async (membersPayload: GuestPartyRosterMemberInput[]): Promise<boolean> => {
      if (
        isSavingRef.current ||
        stateRef.current.status === 'saving' ||
        stateRef.current.status === 'validating'
      ) {
        return false;
      }

      isSavingRef.current = true;
      dispatch({ type: 'SAVE_ROSTER_START' });

      try {
        const res = await fetch(withBasePath('/api/guest/address'), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ members: membersPayload }),
        });

        if (isAuthError(res.status)) {
          dispatch({
            type: 'SAVE_ROSTER_FAILURE',
            error: 'Session expired. Please enter your invitation code.',
            isAuthError: true,
          });
          addToast('Session expired. Please enter your invitation code.', 'error');
          requestCodeInputFocus();
          return false;
        }

        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.success) {
          const errMsg =
            data?.error ||
            (res.status >= 500
              ? 'Server error occurred while updating party roster.'
              : 'Failed to update party roster.');
          dispatch({
            type: 'SAVE_ROSTER_FAILURE',
            error: errMsg,
            isAuthError: false,
          });
          addToast(errMsg, 'error');
          return false;
        }

        const updatedMembers: GuestHouseholdMemberItem[] = Array.isArray(data.data?.members)
          ? data.data.members
          : stateRef.current.members;

        dispatch({
          type: 'SAVE_ROSTER_SUCCESS',
          guestName: data.data?.guestName ?? stateRef.current.guestName,
          householdName: data.data?.householdName ?? stateRef.current.householdName,
          members: updatedMembers,
        });

        emitSessionChanged();
        addToast('Party roster and standing allergies updated!', 'success');
        return true;
      } catch (err: unknown) {
        if (isAbortError(err)) return false;
        const errorMsg =
          err instanceof Error ? err.message : 'An error occurred while updating party roster.';
        dispatch({
          type: 'SAVE_ROSTER_FAILURE',
          error: errorMsg,
          isAuthError: false,
        });
        addToast(errorMsg, 'error');
        return false;
      } finally {
        isSavingRef.current = false;
      }
    },
    [addToast, dispatch, emitSessionChanged, requestCodeInputFocus]
  );

  const clearRosterError = useCallback(() => {
    dispatch({ type: 'CLEAR_ROSTER_ERROR' });
  }, [dispatch]);

  const setField = useCallback((field: keyof AddressFormData, value: string) => {
    dispatch({ type: 'SET_FIELD', field, value });
  }, [dispatch]);

  const setCode = useCallback((code: string) => {
    dispatch({ type: 'SET_CODE', code });
  }, [dispatch]);

  useEffect(() => {
    return subscribeGuestSessionChanged(() => {
      if (isInternalSessionEmitRef.current) return;
      locallyValidatedSessionRef.current = false;
      if (
        optionsRef.current?.preloadedSession !== undefined &&
        optionsRef.current?.enableAddressForm === false
      ) {
        return;
      }
      cancelInFlightValidation();
      const controller = new AbortController();
      validationAbortControllerRef.current = controller;
      void checkInitialSession(controller.signal, {
        background: !stateRef.current.isInitialLoading,
      });
    });
  }, [cancelInFlightValidation, checkInitialSession]);

  const handleSwitchHousehold = useCallback(async () => {
    cancelInFlightValidation();
    locallyValidatedSessionRef.current = false;
    const previousCode = stateRef.current.code;
    let nextHasPasscode = stateRef.current.hasPasscodeSession;
    let nextSessionType: GuestSessionType = nextHasPasscode ? 'passcode' : 'none';

    try {
      const res = await fetch(withBasePath('/api/guest/session'), { method: 'DELETE' });
      const json = await res.json().catch(() => null);
      const payload = json?.data ?? json;
      if (typeof payload?.hasPasscodeSession === 'boolean') {
        nextHasPasscode = payload.hasPasscodeSession;
      }
      if (payload?.status === 'passcode' || nextHasPasscode) {
        nextSessionType = 'passcode';
      } else {
        nextSessionType = 'none';
      }
    } catch {
      // Clear local portal state even if network request fails
    }

    cancelPendingAddressDraftTimers();
    clearGuestDraftSessionStorage(previousCode);
    clearAllGuestSurfaceDirty();
    lastSyncedAddressJsonRef.current = '';

    dispatch({
      type: 'SWITCH_HOUSEHOLD',
      sessionType: nextSessionType,
      hasPasscodeSession: nextHasPasscode,
    });
    requestCodeInputFocus();
    emitSessionChanged();
    addToast('Switched out of household invitation. Enter another invitation code anytime.', 'info');
  }, [
    addToast,
    cancelInFlightValidation,
    cancelPendingAddressDraftTimers,
    dispatch,
    emitSessionChanged,
    requestCodeInputFocus,
  ]);

  const handleRetry = useCallback(async () => {
    if (
      isSavingRef.current ||
      stateRef.current.status === 'saving' ||
      (stateRef.current.status === 'validating' && !stateRef.current.isInitialLoading)
    ) {
      return;
    }

    cancelInFlightValidation();
    const controller = new AbortController();
    validationAbortControllerRef.current = controller;

    const currentCode = stateRef.current.code.trim();
    if (currentCode) {
      await validateCode(currentCode, controller.signal, false);
    } else {
      await checkInitialSession(controller.signal);
    }
  }, [cancelInFlightValidation, checkInitialSession, validateCode]);

  const enableAddressForm = options?.enableAddressForm !== false;

  const isAddressDirty = useMemo(
    () => enableAddressForm && state.sessionActive && isAddressFormDirty(state.form, state.baseline),
    [enableAddressForm, state.baseline, state.form, state.sessionActive]
  );

  useEffect(() => {
    setGuestSurfaceDirty('guest-address-portal', isAddressDirty);
    return () => {
      setGuestSurfaceDirty('guest-address-portal', false);
    };
  }, [isAddressDirty]);

  useGuestBeforeUnloadGuard(isAddressDirty);

  useEffect(() => {
    return () => {
      cancelPendingAddressDraftTimers();
    };
  }, [cancelPendingAddressDraftTimers]);

  useEffect(() => {
    if (!enableAddressForm || !state.sessionActive || !state.code) {
      cancelPendingAddressDraftTimers();
      return;
    }
    const storageKey = getGuestAddressStorageKey(state.code);
    if (!isAddressDirty) {
      cancelPendingAddressDraftTimers();
      safeWriteSessionJson(storageKey, null);
      return;
    }

    if (addressSessionTimerRef.current !== null) {
      clearTimeout(addressSessionTimerRef.current);
    }
    const formSnapshot = state.form;
    addressSessionTimerRef.current = setTimeout(() => {
      addressSessionTimerRef.current = null;
      safeWriteSessionJson<PersistedAddressDraft>(storageKey, {
        updatedAt: new Date().toISOString(),
        address: formSnapshot,
      });
    }, 120);

    return () => {
      if (addressSessionTimerRef.current !== null) {
        clearTimeout(addressSessionTimerRef.current);
        addressSessionTimerRef.current = null;
      }
    };
  }, [
    cancelPendingAddressDraftTimers,
    enableAddressForm,
    isAddressDirty,
    state.code,
    state.form,
    state.sessionActive,
  ]);

  useEffect(() => {
    if (!enableAddressForm || !state.sessionActive || !state.code) {
      if (addressServerTimerRef.current !== null) {
        clearTimeout(addressServerTimerRef.current);
        addressServerTimerRef.current = null;
      }
      return;
    }

    if (!isAddressDirty && !lastSyncedAddressJsonRef.current) {
      if (addressServerTimerRef.current !== null) {
        clearTimeout(addressServerTimerRef.current);
        addressServerTimerRef.current = null;
      }
      return;
    }

    let cancelled = false;
    const expectedCode = state.code;
    const isClearMode = !isAddressDirty;
    const MAX_SYNC_RETRIES = 3;
    const BASE_RETRY_DELAY_MS = 1200;

    const scheduleSync = (delayMs: number, retryAttempt: number) => {
      if (addressServerTimerRef.current !== null) {
        clearTimeout(addressServerTimerRef.current);
      }
      addressServerTimerRef.current = setTimeout(async () => {
        addressServerTimerRef.current = null;
        if (
          cancelled ||
          !stateRef.current.sessionActive ||
          stateRef.current.code !== expectedCode
        ) {
          return;
        }

        if (isClearMode) {
          if (!lastSyncedAddressJsonRef.current) return;
          try {
            const res = await fetch(withBasePath('/api/rsvp/draft'), {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ address: null }),
            });
            if (
              cancelled ||
              !stateRef.current.sessionActive ||
              stateRef.current.code !== expectedCode
            ) {
              return;
            }
            if (res && res.ok) {
              lastSyncedAddressJsonRef.current = '';
              return;
            }
            const isNonRetryableStatus =
              Boolean(res) &&
              typeof res.status === 'number' &&
              res.status >= 400 &&
              res.status < 500 &&
              res.status !== 429;
            if (!isNonRetryableStatus && retryAttempt < MAX_SYNC_RETRIES) {
              scheduleSync(BASE_RETRY_DELAY_MS * 2 ** retryAttempt, retryAttempt + 1);
            }
          } catch {
            if (
              !cancelled &&
              stateRef.current.sessionActive &&
              stateRef.current.code === expectedCode &&
              retryAttempt < MAX_SYNC_RETRIES
            ) {
              scheduleSync(BASE_RETRY_DELAY_MS * 2 ** retryAttempt, retryAttempt + 1);
            }
          }
          return;
        }

        const currentForm = stateRef.current.form;
        const currentFormJson = JSON.stringify(currentForm);
        if (currentFormJson === lastSyncedAddressJsonRef.current) return;
        try {
          const res = await fetch(withBasePath('/api/rsvp/draft'), {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ address: currentForm }),
          });
          if (
            cancelled ||
            !stateRef.current.sessionActive ||
            stateRef.current.code !== expectedCode
          ) {
            return;
          }
          if (res && res.ok) {
            lastSyncedAddressJsonRef.current = currentFormJson;
            return;
          }
          const isNonRetryableStatus =
            Boolean(res) &&
            typeof res.status === 'number' &&
            res.status >= 400 &&
            res.status < 500 &&
            res.status !== 429;
          if (!isNonRetryableStatus && retryAttempt < MAX_SYNC_RETRIES) {
            scheduleSync(BASE_RETRY_DELAY_MS * 2 ** retryAttempt, retryAttempt + 1);
          }
        } catch {
          if (
            !cancelled &&
            stateRef.current.sessionActive &&
            stateRef.current.code === expectedCode &&
            retryAttempt < MAX_SYNC_RETRIES
          ) {
            scheduleSync(BASE_RETRY_DELAY_MS * 2 ** retryAttempt, retryAttempt + 1);
          }
        }
      }, delayMs);
    };

    scheduleSync(600, 0);

    return () => {
      cancelled = true;
      if (addressServerTimerRef.current !== null) {
        clearTimeout(addressServerTimerRef.current);
        addressServerTimerRef.current = null;
      }
    };
  }, [enableAddressForm, isAddressDirty, state.code, state.form, state.sessionActive]);

  return {
    state,
    handleValidateCode,
    handleLookupByName,
    clearAuthError,
    handleSaveAddress,
    handleSaveRoster,
    clearRosterError,
    handleSwitchHousehold,
    handleRetry,
    setField,
    setCode,
    rosterError: state.rosterError,
    isLoading: state.isInitialLoading,
    isValidating: state.status === 'validating',
    isSaving: state.status === 'saving',
    isAuthenticated: state.sessionActive,
    isAddressDirty,
  };
}
