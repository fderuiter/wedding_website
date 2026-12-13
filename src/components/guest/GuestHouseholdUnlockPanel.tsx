'use client';

import {
  useCallback,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type SubmitEvent,
} from 'react';
import { Button } from '@/components/ui/Button';
import { FormGroup, FormMessage, Input, Label } from '@/components/ui/forms';
import { Icon } from '@/components/ui/Icon';
import { useOptionalToast } from '@/components/ui/ToastProvider';
import { GuestHelpTrigger } from '@/components/guest/GuestHelpModal';
import { GuestSignInLinkRecovery } from '@/components/guest/GuestSignInLinkRecovery';
import { useTheme } from '@/components/ThemeProvider';
import type { GuestSessionType } from '@/hooks/useGuestAddressPortal';

export interface GuestHouseholdUnlockDescriptionContext {
  canUseNameLookup: boolean;
  isPasscodeVisitor: boolean;
}

export interface GuestHouseholdUnlockPanelProps {
  variant: 'drawer' | 'card';
  heading: string;
  headingLevel?: 'h1' | 'h2' | 'h3';
  description:
    | string
    | ((context: GuestHouseholdUnlockDescriptionContext) => string);
  submitLabel: string;
  code: string;
  onCodeChange: (code: string) => void;
  error: string | null;
  status: 'idle' | 'validating' | 'authenticated' | 'saving' | 'error';
  codeGuidance: string | null;
  sessionType: GuestSessionType;
  hasPasscodeSession: boolean;
  isValidating: boolean;
  onValidateCode: (e?: SubmitEvent<HTMLFormElement>) => Promise<void> | void;
  onLookupByName: (
    rawFullName: string,
    rawVerifier?: string
  ) => Promise<{
    ok: boolean;
    requiresVerifier?: boolean;
    message?: string;
    error?: string;
  }>;
  onClearAuthError: () => void;
  onRetry: () => Promise<void> | void;
  codeInputRef?: RefObject<HTMLInputElement | null>;
  fullNameInputRef?: RefObject<HTMLInputElement | null>;
  topContent?: ReactNode;
  dataTestId?: string;
  recoveryHeadingLevel?: 'h2' | 'h3' | 'h4';
}

export function GuestHouseholdUnlockPanel({
  variant,
  heading,
  headingLevel,
  description,
  submitLabel,
  code,
  onCodeChange,
  error,
  status,
  codeGuidance,
  sessionType,
  hasPasscodeSession,
  isValidating,
  onValidateCode,
  onLookupByName,
  onClearAuthError,
  onRetry,
  codeInputRef,
  fullNameInputRef,
  topContent,
  dataTestId,
  recoveryHeadingLevel,
}: GuestHouseholdUnlockPanelProps) {
  const theme = useTheme();
  const toastContext = useOptionalToast();

  const [selectedLookupTab, setSelectedLookupTab] = useState<'name' | 'code' | null>(null);
  const [fullNameQuery, setFullNameQuery] = useState('');
  const [verifierQuery, setVerifierQuery] = useState('');
  const [requiresVerifier, setRequiresVerifier] = useState(false);
  const [verifierPrompt, setVerifierPrompt] = useState('');
  const [nameLookupError, setNameLookupError] = useState<string | null>(null);

  const internalCodeInputRef = useRef<HTMLInputElement | null>(null);
  const internalFullNameInputRef = useRef<HTMLInputElement | null>(null);
  const verifierInputRef = useRef<HTMLInputElement | null>(null);
  const nameTabRef = useRef<HTMLButtonElement | null>(null);
  const codeTabRef = useRef<HTMLButtonElement | null>(null);

  const resolvedCodeInputRef = codeInputRef ?? internalCodeInputRef;
  const resolvedFullNameInputRef = fullNameInputRef ?? internalFullNameInputRef;

  const isPasscodeVisitor = sessionType === 'passcode' || hasPasscodeSession;
  const canUseNameLookup =
    theme.rsvpAccessMode === 'OPEN_NAME_LOOKUP' ||
    (theme.rsvpAccessMode === 'PASSCODE_AND_NAME' && isPasscodeVisitor);
  const activeTab: 'name' | 'code' = canUseNameLookup ? (selectedLookupTab ?? 'name') : 'code';

  const hasActiveErrorToast = Boolean(
    error &&
      Array.isArray(toastContext?.toasts) &&
      toastContext.toasts.some((toast) => toast.type === 'error' && toast.message === error)
  );

  const resolvedHeadingLevel = headingLevel ?? (variant === 'card' ? 'h1' : 'h3');
  const HeadingTag = resolvedHeadingLevel;
  const resolvedRecoveryHeadingLevel =
    recoveryHeadingLevel ?? (variant === 'card' ? 'h2' : 'h4');

  const resolvedDescription =
    typeof description === 'function'
      ? description({ canUseNameLookup, isPasscodeVisitor })
      : description;

  const handleSelectLookupTab = useCallback(
    (tab: 'name' | 'code') => {
      setSelectedLookupTab(tab);
      setNameLookupError(null);
      onClearAuthError();
      if (tab === 'code') {
        setRequiresVerifier(false);
        setVerifierPrompt('');
        setVerifierQuery('');
      }
    },
    [onClearAuthError]
  );

  const handleTabKeyDown = useCallback(
    (e: KeyboardEvent<HTMLButtonElement>, currentTab: 'name' | 'code') => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const nextTab = currentTab === 'name' ? 'code' : 'name';
        handleSelectLookupTab(nextTab);
        (nextTab === 'name' ? nameTabRef : codeTabRef).current?.focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        handleSelectLookupTab('name');
        nameTabRef.current?.focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        handleSelectLookupTab('code');
        codeTabRef.current?.focus();
      }
    },
    [handleSelectLookupTab]
  );

  const handleNameLookupSubmit = useCallback(
    async (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      setNameLookupError(null);

      const trimmedName = fullNameQuery.trim();
      if (!trimmedName) {
        setNameLookupError(
          'Please enter your full first and last name as shown on your invitation.'
        );
        resolvedFullNameInputRef.current?.focus();
        return;
      }

      const trimmedVerifier = verifierQuery.trim();
      if (requiresVerifier && !trimmedVerifier) {
        setNameLookupError(
          'Please enter a partner name, email address, or postal code to confirm your household.'
        );
        verifierInputRef.current?.focus();
        return;
      }

      const result = await onLookupByName(
        trimmedName,
        requiresVerifier ? trimmedVerifier : undefined
      );

      if (result.ok) {
        setFullNameQuery('');
        setVerifierQuery('');
        setRequiresVerifier(false);
        setVerifierPrompt('');
        setNameLookupError(null);
        return;
      }

      if (result.requiresVerifier) {
        setRequiresVerifier(true);
        setVerifierPrompt(
          result.message ||
            'Multiple households match that name. Please enter a partner name, email address, or postal code to confirm your household.'
        );
        setTimeout(() => verifierInputRef.current?.focus(), 0);
        return;
      }

      if (result.error) {
        setNameLookupError(result.error);
        if (requiresVerifier) {
          verifierInputRef.current?.focus();
        } else {
          resolvedFullNameInputRef.current?.focus();
        }
      }
    },
    [fullNameQuery, onLookupByName, requiresVerifier, resolvedFullNameInputRef, verifierQuery]
  );

  const containerClassName =
    variant === 'card'
      ? `w-full ${
        isPasscodeVisitor || canUseNameLookup ? 'max-w-2xl mx-auto' : 'max-w-md'
      } bg-white dark:bg-zinc-800 rounded-3xl shadow-xl p-8 border border-gray-100 dark:border-zinc-700 space-y-6`
      : 'mx-auto max-w-md py-6 space-y-5';

  const headingClassName =
    variant === 'card'
      ? 'text-2xl font-bold text-[var(--color-primary-text)] dark:text-red-300'
      : 'text-xl font-bold text-[var(--color-primary-text)] dark:text-red-300';

  const recoveryDividerClassName =
    variant === 'card'
      ? 'pt-2 border-t border-gray-100 dark:border-zinc-700 space-y-4'
      : 'pt-5 border-t border-gray-200/80 dark:border-zinc-700 space-y-4';

  return (
    <div className={containerClassName} data-testid={dataTestId}>
      {topContent}

      <div className={variant === 'card' ? 'text-center space-y-2' : 'space-y-1.5 text-center'}>
        <HeadingTag className={headingClassName}>{heading}</HeadingTag>
        <p className="text-sm text-gray-600 dark:text-zinc-300">{resolvedDescription}</p>
      </div>

      {canUseNameLookup && (
        <div
          role="tablist"
          aria-label="Household lookup method"
          className="grid grid-cols-2 rounded-xl bg-gray-100 dark:bg-zinc-900/70 p-1"
        >
          <button
            ref={nameTabRef}
            id="tab-find-by-name"
            type="button"
            role="tab"
            aria-selected={activeTab === 'name'}
            aria-controls="panel-find-by-name"
            onClick={() => handleSelectLookupTab('name')}
            onKeyDown={(e) => handleTabKeyDown(e, 'name')}
            className={`rounded-lg py-2 text-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] ${
              activeTab === 'name'
                ? 'bg-white dark:bg-zinc-800 font-semibold text-gray-900 dark:text-zinc-100 shadow-sm'
                : 'font-medium text-gray-600 dark:text-zinc-300 hover:text-gray-900 dark:hover:text-zinc-100'
            }`}
          >
            Find by Name
          </button>
          <button
            ref={codeTabRef}
            id="tab-enter-code"
            type="button"
            role="tab"
            aria-selected={activeTab === 'code'}
            aria-controls="panel-enter-code"
            onClick={() => handleSelectLookupTab('code')}
            onKeyDown={(e) => handleTabKeyDown(e, 'code')}
            className={`rounded-lg py-2 text-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] ${
              activeTab === 'code'
                ? 'bg-white dark:bg-zinc-800 font-semibold text-gray-900 dark:text-zinc-100 shadow-sm'
                : 'font-medium text-gray-600 dark:text-zinc-300 hover:text-gray-900 dark:hover:text-zinc-100'
            }`}
          >
            Enter Invite Code
          </button>
        </div>
      )}

      {error && status === 'error' && (
        <div
          id="guest-portal-error-alert"
          role={hasActiveErrorToast ? undefined : 'alert'}
          data-testid="guest-portal-error-alert"
          className="rounded-2xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-4 text-sm text-rose-800 dark:text-rose-200 space-y-3"
        >
          <div className="flex items-start gap-2.5">
            <Icon
              name="AlertTriangle"
              className="h-5 w-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5"
            />
            <p className="font-medium leading-snug">{error}</p>
          </div>
          <div className="flex justify-end">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onRetry}
              busy={isValidating}
            >
              Retry
            </Button>
          </div>
        </div>
      )}

      {activeTab === 'name' && canUseNameLookup ? (
        <div
          id="panel-find-by-name"
          role="tabpanel"
          aria-labelledby="tab-find-by-name"
          className="space-y-4"
        >
          {requiresVerifier && verifierPrompt && (
            <div
              role="status"
              data-testid="guest-name-lookup-disambiguation"
              className="rounded-2xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/35 p-4 text-sm text-amber-950 dark:text-amber-100 space-y-2"
            >
              <div className="flex items-start gap-2.5">
                <Icon
                  name="HelpCircle"
                  className="h-5 w-5 text-amber-700 dark:text-amber-300 shrink-0 mt-0.5"
                />
                <p className="font-medium leading-snug">{verifierPrompt}</p>
              </div>
            </div>
          )}

          <form onSubmit={handleNameLookupSubmit} noValidate className="space-y-4">
            <FormGroup
              state={nameLookupError && !requiresVerifier ? 'error' : 'default'}
              busy={isValidating}
            >
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="guest-full-name-input" className="mb-0">
                  Full Name on Invitation
                </Label>
                <GuestHelpTrigger defaultCategory="passcode" label="Need Help?" />
              </div>
              <Input
                ref={resolvedFullNameInputRef}
                id="guest-full-name-input"
                name="fullName"
                type="text"
                autoComplete="name"
                value={fullNameQuery}
                onChange={(e) => {
                  setFullNameQuery(e.target.value);
                  setNameLookupError(null);
                  if (requiresVerifier) {
                    setRequiresVerifier(false);
                    setVerifierPrompt('');
                    setVerifierQuery('');
                  }
                }}
                placeholder="e.g. Eleanor Vance"
                busy={isValidating}
                aria-describedby={
                  nameLookupError && !requiresVerifier
                    ? 'guest-name-lookup-error'
                    : 'guest-full-name-hint'
                }
                required
              />
              <p id="guest-full-name-hint" className="text-xs text-gray-500 dark:text-zinc-400">
                Enter your first and last name as shown on your wedding invitation.
              </p>
              {nameLookupError && !requiresVerifier && (
                <FormMessage id="guest-name-lookup-error">{nameLookupError}</FormMessage>
              )}
            </FormGroup>

            {requiresVerifier && (
              <FormGroup state={nameLookupError ? 'error' : 'default'} busy={isValidating}>
                <Label htmlFor="guest-lookup-verifier">
                  Partner Name, Email, or Postal Code
                </Label>
                <Input
                  ref={verifierInputRef}
                  id="guest-lookup-verifier"
                  name="verifier"
                  type="text"
                  value={verifierQuery}
                  onChange={(e) => {
                    setVerifierQuery(e.target.value);
                    setNameLookupError(null);
                  }}
                  placeholder="e.g. partner name, email, or ZIP/postal code"
                  busy={isValidating}
                  aria-describedby={nameLookupError ? 'guest-lookup-verifier-error' : undefined}
                  required
                />
                {nameLookupError && (
                  <FormMessage id="guest-lookup-verifier-error">{nameLookupError}</FormMessage>
                )}
              </FormGroup>
            )}

            <Button type="submit" className="w-full" busy={isValidating}>
              {isValidating
                ? 'Finding Household...'
                : requiresVerifier
                  ? 'Confirm My Household'
                  : 'Find My Household'}
            </Button>

            {requiresVerifier && (
              <div className="text-center">
                <button
                  type="button"
                  onClick={() => handleSelectLookupTab('code')}
                  className="text-xs font-semibold text-[var(--color-primary-text)] dark:text-red-300 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] rounded"
                >
                  Or enter your personal invitation code instead
                </button>
              </div>
            )}
          </form>
        </div>
      ) : (
        <div
          id="panel-enter-code"
          role={canUseNameLookup ? 'tabpanel' : undefined}
          aria-labelledby={canUseNameLookup ? 'tab-enter-code' : undefined}
          className="space-y-4"
        >
          {codeGuidance && (
            <div
              role="status"
              data-testid="guest-portal-passcode-guidance"
              className="rounded-2xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/35 p-4 text-sm text-amber-950 dark:text-amber-100"
            >
              <div className="flex items-start gap-2.5">
                <Icon
                  name="HelpCircle"
                  className="h-5 w-5 text-amber-700 dark:text-amber-300 shrink-0 mt-0.5"
                />
                <p className="font-medium leading-snug">{codeGuidance}</p>
              </div>
            </div>
          )}

          <form onSubmit={onValidateCode} noValidate className="space-y-4">
            <FormGroup state={error ? 'error' : 'default'} busy={isValidating}>
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="guest-invitation-code" className="mb-0">
                  Invitation Code
                </Label>
                <GuestHelpTrigger defaultCategory="passcode" label="Need Help?" />
              </div>
              <Input
                ref={resolvedCodeInputRef}
                id="guest-invitation-code"
                type="text"
                value={code}
                onChange={(e) => onCodeChange(e.target.value.toUpperCase())}
                placeholder="e.g. LOVE2026"
                className="uppercase font-mono tracking-wider"
                busy={isValidating}
                aria-describedby={
                  error && status === 'error' ? 'guest-portal-error-alert' : undefined
                }
                required
              />
              {error && status !== 'error' && (
                <FormMessage
                  id="guest-invitation-code-error"
                  role={hasActiveErrorToast ? 'none' : undefined}
                >
                  {error}
                </FormMessage>
              )}
            </FormGroup>

            <Button type="submit" className="w-full" busy={isValidating}>
              {isValidating ? 'Verifying Code...' : submitLabel}
            </Button>
          </form>
        </div>
      )}

      {theme.isMessagingActive && (
        <div className={recoveryDividerClassName}>
          <GuestSignInLinkRecovery headingLevel={resolvedRecoveryHeadingLevel} />
        </div>
      )}
    </div>
  );
}
