'use client';

import React, { useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { FormGroup, FormMessage, Input, Label } from '@/components/ui/forms';
import { Icon } from '@/components/ui/Icon';
import { useFocusHandoff } from '@/hooks/useFocusHandoff';
import { withBasePath } from '@/lib/basePath';
import { cn } from '@/utils/cn';
import {
  RECOVERY_CONFIRMATION_MESSAGE,
  parseRecoveryIdentifier,
  type RecoveryLookupMode,
} from '@/utils/guestSignInRecovery';

export interface GuestSignInLinkRecoveryProps {
  className?: string;
  headingLevel?: 'h2' | 'h3' | 'h4';
  hostContactHref?: string | null;
  onFocusHostContact?: () => void;
}

const LOOKUP_MODE_CONFIG: Record<
  RecoveryLookupMode,
  {
    label: string;
    inputType: 'email' | 'text';
    autoComplete: 'email' | 'name';
    placeholder: string;
  }
> = {
  email: {
    label: 'Email Address',
    inputType: 'email',
    autoComplete: 'email',
    placeholder: 'e.g. eleanor.vance@example.org',
  },
  name: {
    label: 'Full Guest Name',
    inputType: 'text',
    autoComplete: 'name',
    placeholder: 'e.g. Eleanor Vance',
  },
};

export function GuestSignInLinkRecovery({
  className,
  headingLevel = 'h3',
  hostContactHref,
  onFocusHostContact,
}: GuestSignInLinkRecoveryProps) {
  const uid = useId();
  const inputId = `guest-recovery-identifier-${uid}`;
  const errorId = `guest-recovery-error-${uid}`;
  const privacyId = `guest-recovery-privacy-${uid}`;

  const [lookupMode, setLookupMode] = useState<RecoveryLookupMode>('email');
  const [identifier, setIdentifier] = useState('');
  const [honeypot, setHoneypot] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmationMessage, setConfirmationMessage] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const resetButtonRef = useRef<HTMLButtonElement | null>(null);
  const { requestFocusHandoff } = useFocusHandoff();

  const HeadingTag = headingLevel;
  const activeModeConfig = LOOKUP_MODE_CONFIG[lookupMode];

  const handleModeChange = (nextMode: RecoveryLookupMode) => {
    setLookupMode(nextMode);
    if (error) {
      setError(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting) return;

    setError(null);

    if (!honeypot.trim()) {
      const parsed = parseRecoveryIdentifier({ identifier, mode: lookupMode });
      if (!parsed.ok) {
        setError(parsed.error);
        requestFocusHandoff(() => inputRef.current);
        return;
      }
    }

    setIsSubmitting(true);
    try {
      const response = await fetch(withBasePath('/api/guest/recover'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          identifier: identifier.trim(),
          ...(honeypot ? { website: honeypot } : {}),
        }),
      });

      const payload = await response
        .json()
        .catch(() => null as Record<string, unknown> | null);

      if (!response.ok) {
        const apiError =
          (typeof payload?.error === 'string' && payload.error) ||
          (typeof payload?.message === 'string' && payload.message) ||
          'Unable to process your sign-in link request right now. Please try again.';
        setError(apiError);
        requestFocusHandoff(() => inputRef.current);
        return;
      }

      const dataObj =
        payload?.data && typeof payload.data === 'object'
          ? (payload.data as Record<string, unknown>)
          : null;
      const message =
        (typeof payload?.message === 'string' && payload.message) ||
        (typeof dataObj?.message === 'string' && dataObj.message) ||
        RECOVERY_CONFIRMATION_MESSAGE;

      requestFocusHandoff(() => resetButtonRef.current);
      setConfirmationMessage(message);
      setIdentifier('');
    } catch {
      setError('Network error while requesting your sign-in link. Please try again.');
      requestFocusHandoff(() => inputRef.current);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleReset = () => {
    requestFocusHandoff(() => inputRef.current);
    setConfirmationMessage(null);
    setError(null);
  };

  return (
    <div
      data-purpose="self-service-recovery-panel"
      data-testid="guest-signin-link-recovery"
      className={cn(
        'bg-gray-50/90 dark:bg-zinc-800/70 p-4 sm:p-5 rounded-2xl border border-gray-200/80 dark:border-zinc-700 space-y-3.5 text-left',
        className
      )}
    >
      <div className="space-y-1">
        <HeadingTag className="text-sm font-bold text-gray-900 dark:text-zinc-100">
          Email or Text Me My Sign-In Link
        </HeadingTag>
        <p className="text-xs leading-relaxed text-gray-600 dark:text-zinc-300">
          Enter the email address or full guest name on your invitation to receive a personal
          one-click RSVP link.
        </p>
      </div>

      {confirmationMessage ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="guest-recovery-confirmation"
          className="rounded-xl border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/90 dark:bg-emerald-950/35 p-3.5 space-y-2.5 text-xs sm:text-sm text-emerald-950 dark:text-emerald-100"
        >
          <div className="flex items-start gap-2.5">
            <Icon
              name="Check"
              className="h-4 w-4 text-emerald-700 dark:text-emerald-300 shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <p className="font-medium leading-relaxed">{confirmationMessage}</p>
          </div>
          <div className="space-y-2">
            <div>
              <button
                ref={resetButtonRef}
                type="button"
                onClick={handleReset}
                className="text-xs font-semibold underline underline-offset-2 text-emerald-900 dark:text-emerald-200 hover:opacity-80 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary,#B91C1C)]"
              >
                Try another email or guest name
              </button>
            </div>
            <p className="text-xs leading-relaxed text-emerald-900 dark:text-emerald-200">
              Didn&apos;t receive a link?{' '}
              {hostContactHref ? (
                <a
                  href={hostContactHref}
                  onClick={
                    onFocusHostContact
                      ? (e) => {
                        e.preventDefault();
                        onFocusHostContact();
                      }
                      : undefined
                  }
                  className="font-semibold underline underline-offset-2 text-emerald-950 dark:text-emerald-100 hover:opacity-80 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary,#B91C1C)]"
                >
                  Contact the hosts below
                </a>
              ) : (
                'Contact the hosts directly using the details on your invitation'
              )}
              .
            </p>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} noValidate className="space-y-3">
          <div
            role="group"
            aria-label="Recovery lookup method"
            className="grid grid-cols-2 gap-1 rounded-xl bg-gray-200/75 dark:bg-zinc-900/80 p-1 border border-gray-200/80 dark:border-zinc-700"
          >
            {(['email', 'name'] as const).map((mode) => {
              const selected = lookupMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  data-testid={`recovery-mode-${mode}`}
                  aria-pressed={selected}
                  disabled={isSubmitting}
                  onClick={() => handleModeChange(mode)}
                  className={cn(
                    'rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring,var(--color-primary,#B91C1C))]',
                    selected
                      ? 'bg-white dark:bg-zinc-800 text-gray-900 dark:text-zinc-50 shadow-sm border border-gray-200/80 dark:border-zinc-700'
                      : 'text-gray-600 dark:text-zinc-300 hover:text-gray-900 dark:hover:text-zinc-100'
                  )}
                >
                  {LOOKUP_MODE_CONFIG[mode].label}
                </button>
              );
            })}
          </div>

          <FormGroup state={error ? 'error' : 'default'} busy={isSubmitting} className="space-y-2.5">
            <Label
              htmlFor={inputId}
              className="block text-xs font-semibold text-gray-800 dark:text-zinc-200 mb-0"
            >
              {activeModeConfig.label}
            </Label>
            <Input
              ref={inputRef}
              id={inputId}
              data-testid="guest-recovery-identifier-input"
              name="identifier"
              type={activeModeConfig.inputType}
              value={identifier}
              onChange={(e) => {
                setIdentifier(e.target.value);
                if (error) setError(null);
              }}
              placeholder={activeModeConfig.placeholder}
              autoComplete={activeModeConfig.autoComplete}
              busy={isSubmitting}
              aria-invalid={error ? 'true' : undefined}
              aria-describedby={error ? `${errorId} ${privacyId}` : privacyId}
              required
              className="w-full bg-white dark:bg-zinc-900 text-sm"
            />
            {error && (
              <FormMessage id={errorId} className="text-xs">
                {error}
              </FormMessage>
            )}
          </FormGroup>

          <div aria-hidden="true" className="hidden">
            <label htmlFor={`${inputId}-website`}>Website</label>
            <input
              id={`${inputId}-website`}
              name="website"
              type="text"
              tabIndex={-1}
              autoComplete="off"
              value={honeypot}
              onChange={(e) => setHoneypot(e.target.value)}
            />
          </div>

          <Button
            type="submit"
            busy={isSubmitting}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-bold rounded-xl"
          >
            {isSubmitting ? (
              <>
                <Icon name="Loader2" className="animate-spin h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Sending Sign-In Link...</span>
              </>
            ) : (
              <>
                <span>Send Sign-In Link</span>
                <Icon name="ArrowRight" className="h-4 w-4 shrink-0" aria-hidden="true" />
              </>
            )}
          </Button>
        </form>
      )}

      <p
        id={privacyId}
        className="text-[11px] leading-snug text-gray-600 dark:text-zinc-300 text-center"
      >
        For guest privacy, we send links only to the contact details saved on your household
        invitation.
      </p>
    </div>
  );
}
