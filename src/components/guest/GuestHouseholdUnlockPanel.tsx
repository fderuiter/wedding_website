'use client';

import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
  type SubmitEvent,
} from 'react';
import { Button } from '@/components/ui/Button';
import { FormGroup, FormMessage, Input, Label } from '@/components/ui/forms';
import { Icon } from '@/components/ui/Icon';
import { SegmentedTabs } from '@/components/ui/SegmentedTabs';
import { useOptionalToast } from '@/components/ui/ToastProvider';
import { useOptionalDemo } from '@/components/demo/DemoContext';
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
  onValidateCode: (
    e?: SubmitEvent<HTMLFormElement>,
    explicitCode?: string
  ) => Promise<void> | void;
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
  const demo = useOptionalDemo();
  const isDemoMode = Boolean(demo?.isDemoMode);

  const demoSampleHouseholds = useMemo(() => {
    if (!isDemoMode || !demo?.activeDataset?.guests?.length) {
      return [];
    }
    return demo.activeDataset.guests
      .filter((guest) => Boolean(guest.code?.trim()))
      .slice(0, 3)
      .map((guest) => ({
        code: guest.code.trim().toUpperCase(),
        label: guest.householdName?.trim() || guest.guestName.trim(),
      }));
  }, [demo, isDemoMode]);

  const codePlaceholder =
    isDemoMode && demoSampleHouseholds[0]?.code
      ? `e.g. ${demoSampleHouseholds[0].code}`
      : 'e.g. LOVE2026';

  const handleDemoChipClick = useCallback(
    (sampleCode: string) => {
      if (isValidating) {
        return;
      }
      onClearAuthError();
      onCodeChange(sampleCode);
      void onValidateCode(undefined, sampleCode);
    },
    [isValidating, onClearAuthError, onCodeChange, onValidateCode]
  );

  const [selectedLookupTab, setSelectedLookupTab] = useState<'name' | 'code' | null>(null);
  const [fullNameQuery, setFullNameQuery] = useState('');
  const [verifierQuery, setVerifierQuery] = useState('');
  const [requiresVerifier, setRequiresVerifier] = useState(false);
  const [verifierPrompt, setVerifierPrompt] = useState('');
  const [nameLookupError, setNameLookupError] = useState<string | null>(null);

  const internalCodeInputRef = useRef<HTMLInputElement | null>(null);
  const internalFullNameInputRef = useRef<HTMLInputElement | null>(null);
  const verifierInputRef = useRef<HTMLInputElement | null>(null);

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
        <SegmentedTabs<'name' | 'code'>
          aria-label="Household lookup method"
          layout="stretch"
          showActiveIcon={false}
          value={activeTab}
          onChange={handleSelectLookupTab}
          tabs={[
            {
              value: 'name',
              id: 'tab-find-by-name',
              panelId: 'panel-find-by-name',
              label: 'Find by Name',
            },
            {
              value: 'code',
              id: 'tab-enter-code',
              panelId: 'panel-enter-code',
              label: 'Enter Invite Code',
            },
          ]}
        />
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
                placeholder={codePlaceholder}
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

          {isDemoMode && demoSampleHouseholds.length > 0 && (
            <div
              data-testid="guest-demo-sample-households"
              className="rounded-xl border border-stone-200/90 dark:border-zinc-700 bg-stone-50/90 dark:bg-zinc-900/60 p-3.5 space-y-2.5"
            >
              <p className="text-xs font-semibold text-stone-700 dark:text-zinc-300">
                Quick Demo Access: Tap a sample household
              </p>
              <div className="flex flex-wrap gap-2">
                {demoSampleHouseholds.map((sample) => (
                  <button
                    key={sample.code}
                    type="button"
                    disabled={isValidating}
                    data-testid={`demo-sample-household-${sample.code}`}
                    aria-label={`Unlock sample household: ${sample.label} · ${sample.code}`}
                    onClick={() => handleDemoChipClick(sample.code)}
                    className="inline-flex items-center min-h-[36px] px-3 py-1.5 rounded-full border border-stone-200 dark:border-zinc-600 bg-white dark:bg-zinc-800 text-xs font-medium text-stone-800 dark:text-zinc-100 shadow-2xs hover:border-stone-300 hover:bg-stone-50 dark:hover:border-zinc-500 dark:hover:bg-zinc-700/80 active:scale-[0.98] transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-2 dark:focus-visible:ring-offset-zinc-900"
                  >
                    <span>{sample.label}</span>
                    <span className="mx-1 text-muted-text">·</span>
                    <span className="font-mono font-semibold text-[var(--color-primary-text)] dark:text-red-300">
                      {sample.code}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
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
