'use client';

import React, { useRef, useState } from 'react';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { FormGroup, Label, Input, FormMessage } from '@/components/ui/forms';
import { Icon } from '@/components/ui/Icon';
import { useGuestSession, type RecoveryModalMode } from '../context/GuestSessionContext';

interface SessionRecoveryModalProps {
  isOpen?: boolean;
  mode?: RecoveryModalMode;
  onClose?: () => void;
  onSuccess?: () => void;
}

interface SessionRecoveryFormProps {
  mode: RecoveryModalMode;
  defaultCode: string;
  recoverSession: (code: string, modeOverride?: RecoveryModalMode) => Promise<boolean>;
  onClose: () => void;
  onSuccess?: () => void;
}

const SessionRecoveryForm: React.FC<SessionRecoveryFormProps> = ({
  mode,
  defaultCode,
  recoverSession,
  onClose,
  onSuccess,
}) => {
  const [draftCode, setDraftCode] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const code = draftCode ?? defaultCode;

  const handleSubmit = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const cleanCode = code.trim().toUpperCase();
    if (!cleanCode) {
      setErrorMessage('Please enter an invitation code.');
      inputRef.current?.focus();
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);

    let didSucceed = false;
    try {
      const success = await recoverSession(cleanCode, mode);
      if (success) {
        didSucceed = true;
        if (onSuccess) onSuccess();
        onClose();
      } else {
        setErrorMessage('Invalid invitation code. Please check and try again.');
      }
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'An error occurred during session recovery.');
    } finally {
      setIsSubmitting(false);
      if (!didSucceed) {
        inputRef.current?.focus();
      }
    }
  };

  return (
    <form onSubmit={handleSubmit} className="mt-4 space-y-4" noValidate>
      <FormGroup required busy={isSubmitting} state={errorMessage ? 'error' : 'default'}>
        <Label htmlFor="recovery-invitation-code">Invitation Code</Label>
        <Input
          ref={inputRef}
          id="recovery-invitation-code"
          type="text"
          placeholder="e.g. ABCDEF12"
          value={code}
          onChange={(e) => {
            setDraftCode(e.target.value.toUpperCase());
            setErrorMessage(null);
          }}
          required
          busy={isSubmitting}
          autoFocus
        />
        {errorMessage && <FormMessage>{errorMessage}</FormMessage>}
      </FormGroup>

      <div className="flex justify-end gap-3 mt-6">
        <Button
          type="button"
          variant="outline"
          onClick={onClose}
          disabled={isSubmitting}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          aria-disabled={isSubmitting || !code.trim()}
          aria-busy={isSubmitting}
        >
          {isSubmitting ? (
            <>
              <Icon name="Loader2" className="animate-spin mr-2 h-4 w-4" aria-hidden="true" />
              Verifying...
            </>
          ) : mode === 'verify' ? (
            'Verify Code'
          ) : (
            'Re-verify Code'
          )}
        </Button>
      </div>
    </form>
  );
};

export const SessionRecoveryModal: React.FC<SessionRecoveryModalProps> = ({
  isOpen,
  mode,
  onClose,
  onSuccess,
}) => {
  const {
    isRecoveryModalOpen,
    recoveryModalMode,
    closeRecoveryModal,
    draftInvitationCode,
    invitationCode,
    recoverSession,
  } = useGuestSession();

  const activeIsOpen = isOpen ?? isRecoveryModalOpen;
  const activeMode: RecoveryModalMode = mode ?? recoveryModalMode ?? 'expired';

  const handleClose = () => {
    if (onClose) {
      onClose();
    } else {
      closeRecoveryModal();
    }
  };

  const modalTitle =
    activeMode === 'verify' ? 'Verify Invitation Code' : 'Session Expired';
  const modalDescription =
    activeMode === 'verify'
      ? "Enter the personal household code printed on your wedding invitation to unlock the couple's direct shipping address."
      : 'Your guest session has expired or requires re-verification. Re-verify your invitation code to restore your session without losing form inputs.';

  return (
    <Dialog
      isOpen={activeIsOpen}
      onClose={handleClose}
      title={modalTitle}
      description={modalDescription}
      showCloseButton
    >
      <SessionRecoveryForm
        key={activeIsOpen ? `open-${activeMode}` : 'closed'}
        mode={activeMode}
        defaultCode={draftInvitationCode || invitationCode || ''}
        recoverSession={recoverSession}
        onClose={handleClose}
        onSuccess={onSuccess}
      />
    </Dialog>
  );
};
