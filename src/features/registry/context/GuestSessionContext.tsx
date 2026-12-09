'use client';

import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { apiClient } from '@/lib/apiClient';
import { useOptionalToast } from '@/components/ui/ToastProvider';
import { notifyGuestSessionChanged, subscribeGuestSessionChanged } from '@/utils/guestSessionEvents';
import { SessionRecoveryModal } from '../components/SessionRecoveryModal';

type GuestSessionStatus = 'authenticated' | 'unauthenticated' | 'expired' | 'error';
export type RecoveryModalMode = 'verify' | 'expired';

export interface InitialGuestSession {
  isVerified: boolean;
  invitationCode?: string | null;
  guestName?: string | null;
  email?: string | null;
  hasPasscodeSession?: boolean;
}

interface GuestSessionState {
  invitationCode: string;
  guestName: string;
  email?: string | null;
  isVerified: boolean;
  hasPasscodeSession: boolean;
  isLoading: boolean;
  status: GuestSessionStatus;
  lastErrorCode: string | null;
  draftInvitationCode: string;
  isRecoveryModalOpen: boolean;
  recoveryModalMode: RecoveryModalMode;
}

export interface GuestSessionContextType extends GuestSessionState {
  setSession: (session: {
    invitationCode: string;
    guestName: string;
    email?: string | null;
    isVerified?: boolean;
  }) => void;
  clearSession: () => Promise<void>;
  refreshSession: () => Promise<void>;
  openRecoveryModal: (mode?: RecoveryModalMode) => void;
  closeRecoveryModal: () => void;
  recoverSession: (code?: string, modeOverride?: RecoveryModalMode) => Promise<boolean>;
}

const defaultContextValue: GuestSessionContextType = {
  invitationCode: '',
  guestName: '',
  email: null,
  isVerified: false,
  hasPasscodeSession: false,
  isLoading: false,
  status: 'unauthenticated',
  lastErrorCode: null,
  draftInvitationCode: '',
  isRecoveryModalOpen: false,
  recoveryModalMode: 'expired',
  setSession: () => {},
  clearSession: async () => {},
  refreshSession: async () => {},
  openRecoveryModal: () => {},
  closeRecoveryModal: () => {},
  recoverSession: async () => false,
};

export const GuestSessionContext = createContext<GuestSessionContextType>(defaultContextValue);

function buildInitialSessionState(initialSession?: InitialGuestSession): GuestSessionState {
  if (initialSession === undefined) {
    return {
      invitationCode: '',
      guestName: '',
      email: null,
      isVerified: false,
      hasPasscodeSession: false,
      isLoading: true,
      status: 'unauthenticated',
      lastErrorCode: null,
      draftInvitationCode: '',
      isRecoveryModalOpen: false,
      recoveryModalMode: 'expired',
    };
  }

  const isVerified = Boolean(initialSession.isVerified || initialSession.invitationCode);
  const code = isVerified ? (initialSession.invitationCode || '') : '';
  const guestName = isVerified ? (initialSession.guestName || '') : '';
  const email =
    isVerified && typeof initialSession.email === 'string' && initialSession.email.trim().length > 0
      ? initialSession.email.trim()
      : null;

  return {
    invitationCode: code,
    guestName,
    email,
    isVerified,
    hasPasscodeSession: Boolean(initialSession.hasPasscodeSession),
    isLoading: false,
    status: isVerified ? 'authenticated' : 'unauthenticated',
    lastErrorCode: null,
    draftInvitationCode: code,
    isRecoveryModalOpen: false,
    recoveryModalMode: 'expired',
  };
}

export const GuestSessionProvider: React.FC<{
  children: React.ReactNode;
  initialSession?: InitialGuestSession;
}> = ({ children, initialSession }) => {
  const toast = useOptionalToast();

  const [sessionState, setSessionState] = useState<GuestSessionState>(() =>
    buildInitialSessionState(initialSession)
  );
  const hasInitialSessionRef = useRef(initialSession !== undefined);

  const isInternalSessionEmitRef = useRef(false);
  const emitSessionChanged = useCallback(() => {
    isInternalSessionEmitRef.current = true;
    try {
      notifyGuestSessionChanged();
    } finally {
      isInternalSessionEmitRef.current = false;
    }
  }, []);

  const openRecoveryModal = useCallback((mode: RecoveryModalMode = 'expired') => {
    setSessionState(prev => ({
      ...prev,
      isRecoveryModalOpen: true,
      recoveryModalMode: mode,
    }));
  }, []);

  const closeRecoveryModal = useCallback(() => {
    setSessionState(prev => ({
      ...prev,
      isRecoveryModalOpen: false,
      recoveryModalMode: 'expired',
    }));
  }, []);

  const fetchAndApplySession = useCallback(
    async (options?: { preserveExpiryPrompt?: boolean }) => {
      const preserveExpiryPrompt = options?.preserveExpiryPrompt ?? true;
      try {
        const data = await apiClient.get('/api/registry/session');
        const passcodeActive = Boolean(data?.hasPasscodeSession);
        if (data && (data.isVerified || data.invitationCode || data.code)) {
          const code = data.invitationCode || data.code || '';
          const name = data.guestName || '';
          const sessionEmail =
            typeof data.email === 'string' && data.email.trim().length > 0
              ? data.email.trim()
              : null;
          setSessionState(prev => ({
            ...prev,
            invitationCode: code,
            guestName: name,
            email: sessionEmail,
            isVerified: true,
            hasPasscodeSession: passcodeActive,
            isLoading: false,
            status: 'authenticated',
            lastErrorCode: null,
            draftInvitationCode: code || prev.draftInvitationCode || prev.invitationCode,
            isRecoveryModalOpen: false,
          }));
        } else {
          setSessionState(prev => {
            const wasAuth =
              prev.isVerified ||
              prev.status === 'authenticated' ||
              Boolean(prev.invitationCode || prev.draftInvitationCode);
            const draftCode = prev.invitationCode || prev.draftInvitationCode || '';
            const currentName = prev.guestName || '';

            if (wasAuth && preserveExpiryPrompt) {
              return {
                ...prev,
                invitationCode: draftCode,
                guestName: currentName,
                isVerified: false,
                hasPasscodeSession: passcodeActive,
                isLoading: false,
                status: 'expired',
                lastErrorCode: 'SESSION_EXPIRED',
                draftInvitationCode: draftCode,
                isRecoveryModalOpen: true,
                recoveryModalMode: 'expired',
              };
            } else {
              return {
                ...prev,
                invitationCode: '',
                guestName: '',
                email: null,
                isVerified: false,
                hasPasscodeSession: passcodeActive,
                isLoading: false,
                status: 'unauthenticated',
                lastErrorCode: null,
                draftInvitationCode: '',
                isRecoveryModalOpen: false,
              };
            }
          });
        }
      } catch (err: unknown) {
        const errorCode = err instanceof Error ? err.message : 'NETWORK_ERROR';
        setSessionState(prev => {
          const wasAuth =
            prev.isVerified ||
            prev.status === 'authenticated' ||
            Boolean(prev.invitationCode || prev.draftInvitationCode);
          const draftCode = prev.invitationCode || prev.draftInvitationCode || '';
          const currentName = prev.guestName || '';

          if (wasAuth && preserveExpiryPrompt) {
            return {
              ...prev,
              invitationCode: draftCode,
              guestName: currentName,
              isVerified: false,
              isLoading: false,
              status: 'expired',
              lastErrorCode: errorCode,
              draftInvitationCode: draftCode,
              isRecoveryModalOpen: true,
              recoveryModalMode: 'expired',
            };
          } else {
            return {
              ...prev,
              invitationCode: '',
              guestName: '',
              email: null,
              isVerified: false,
              isLoading: false,
              status: 'error',
              lastErrorCode: errorCode,
              draftInvitationCode: '',
              isRecoveryModalOpen: false,
            };
          }
        });
      }
    },
    []
  );

  const refreshSession = useCallback(async () => {
    await fetchAndApplySession({ preserveExpiryPrompt: true });
  }, [fetchAndApplySession]);

  const syncExternalSession = useCallback(async () => {
    await fetchAndApplySession({ preserveExpiryPrompt: false });
  }, [fetchAndApplySession]);

  useEffect(() => {
    if (hasInitialSessionRef.current) {
      return;
    }
    refreshSession();
  }, [refreshSession]);

  useEffect(() => {
    return subscribeGuestSessionChanged(() => {
      if (isInternalSessionEmitRef.current) {
        return;
      }
      void syncExternalSession();
    });
  }, [syncExternalSession]);

  const prevStatusRef = useRef<GuestSessionStatus>(sessionState.status);
  useEffect(() => {
    const prevStatus = prevStatusRef.current;
    if (prevStatus !== sessionState.status) {
      prevStatusRef.current = sessionState.status;
      if (sessionState.status === 'expired') {
        if (toast) {
          toast.addToast(
            'Session expired. Re-verify invitation code',
            'error',
            undefined,
            undefined,
            {
              label: 'Re-verify',
              onClick: () => {
                openRecoveryModal();
              },
            }
          );
        }
      } else if (sessionState.status === 'error') {
        if (toast) {
          toast.addToast(
            'Unable to check session state. Retry?',
            'error',
            undefined,
            undefined,
            {
              label: 'Retry',
              onClick: () => {
                refreshSession();
              },
            }
          );
        }
      }
    }
  }, [sessionState.status, toast, openRecoveryModal, refreshSession]);

  const setSession = useCallback(
    (newSession: {
      invitationCode: string;
      guestName: string;
      email?: string | null;
      isVerified?: boolean;
    }) => {
      const verified = newSession.isVerified ?? true;
      setSessionState(prev => ({
        ...prev,
        invitationCode: newSession.invitationCode,
        guestName: newSession.guestName,
        email:
          newSession.email !== undefined
            ? typeof newSession.email === 'string' && newSession.email.trim().length > 0
              ? newSession.email.trim()
              : null
            : prev.email ?? null,
        isVerified: verified,
        isLoading: false,
        status: verified ? 'authenticated' : 'unauthenticated',
        draftInvitationCode: newSession.invitationCode || prev.draftInvitationCode,
        lastErrorCode: null,
        isRecoveryModalOpen: false,
      }));
      emitSessionChanged();
    },
    [emitSessionChanged]
  );

  const clearSession = useCallback(async () => {
    try {
      await apiClient.delete('/api/registry/session');
    } catch {
      // Ignore API failure and clear client state
    } finally {
      setSessionState(prev => ({
        invitationCode: '',
        guestName: '',
        email: null,
        isVerified: false,
        hasPasscodeSession: prev.hasPasscodeSession,
        isLoading: false,
        status: 'unauthenticated',
        lastErrorCode: null,
        draftInvitationCode: '',
        isRecoveryModalOpen: false,
        recoveryModalMode: 'expired',
      }));
      emitSessionChanged();
    }
  }, [emitSessionChanged]);

  const recoverSession = useCallback(
    async (codeToVerify?: string, modeOverride?: RecoveryModalMode): Promise<boolean> => {
      const targetCode = (
        codeToVerify ||
        sessionState.draftInvitationCode ||
        sessionState.invitationCode
      )
        .trim()
        .toUpperCase();

      if (!targetCode) {
        setSessionState(prev => ({ ...prev, lastErrorCode: 'MISSING_CODE' }));
        return false;
      }

      const activeModalMode = modeOverride ?? sessionState.recoveryModalMode;

      try {
        const data = await apiClient.post('/api/registry/validate-code', {
          code: targetCode,
        });
        if (data && data.valid) {
          const verifiedCode = data.code || targetCode;
          const verifiedEmail =
            typeof data.email === 'string' && data.email.trim().length > 0
              ? data.email.trim()
              : null;

          setSessionState(prev => ({
            ...prev,
            invitationCode: verifiedCode,
            guestName: data.guestName || prev.guestName,
            email: verifiedEmail ?? prev.email ?? null,
            isVerified: true,
            isLoading: false,
            status: 'authenticated',
            lastErrorCode: null,
            draftInvitationCode: verifiedCode,
            isRecoveryModalOpen: false,
            recoveryModalMode: 'expired',
          }));

          if (toast) {
            toast.addToast(
              activeModalMode === 'verify'
                ? 'Invitation code verified!'
                : 'Session restored successfully!',
              'success'
            );
          }
          emitSessionChanged();

          return true;
        } else {
          setSessionState(prev => ({
            ...prev,
            lastErrorCode:
              data?.reason === 'shared_passcode' && typeof data?.error === 'string' && data.error.trim()
                ? data.error
                : 'INVALID_CODE',
          }));
          return false;
        }
      } catch (err: unknown) {
        setSessionState(prev => ({
          ...prev,
          lastErrorCode: err instanceof Error ? err.message : 'RECOVERY_FAILED',
        }));
        return false;
      }
    },
    [
      toast,
      sessionState.draftInvitationCode,
      sessionState.invitationCode,
      sessionState.recoveryModalMode,
      emitSessionChanged,
    ]
  );

  return (
    <GuestSessionContext.Provider
      value={{
        ...sessionState,
        setSession,
        clearSession,
        refreshSession,
        openRecoveryModal,
        closeRecoveryModal,
        recoverSession,
      }}
    >
      {children}
      <SessionRecoveryModal />
    </GuestSessionContext.Provider>
  );
};

export function useGuestSession(): GuestSessionContextType {
  const context = useContext(GuestSessionContext);
  return context || defaultContextValue;
}
