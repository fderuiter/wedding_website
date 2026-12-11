'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import InteractiveTimeline, {
  type ScheduleRsvpStatusInfo,
} from '@/components/schedule/InteractiveTimeline';
import { Button } from '@/components/ui/Button';
import { useDirtyConfirmClose } from '@/components/ui/Dialog';
import { FormGroup, FormMessage, Input, Label } from '@/components/ui/forms';
import { Icon } from '@/components/ui/Icon';
import { EnsureToastProvider, useOptionalToast } from '@/components/ui/ToastProvider';
import {
  GuestHelpTrigger,
  getSafeHostEmailLink,
  getSafeHostPhoneLink,
} from '@/components/guest/GuestHelpModal';
import { GuestSignInLinkRecovery } from '@/components/guest/GuestSignInLinkRecovery';
import { HouseholdRsvpWorkspace } from '@/components/guest/HouseholdRsvpWorkspace';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { useTheme } from '@/components/ThemeProvider';
import { useFocusHandoff } from '@/hooks/useFocusHandoff';
import { useGuestAddressPortal } from '@/hooks/useGuestAddressPortal';
import type { HomepageScheduleSessionSnapshot } from '@/types/guestBootstrap';
import { formatFriendlyTimezone } from '@/utils/dateTime';
import { useIsAnyGuestDraftDirty } from '@/utils/guestDraftSync';

interface GuestPortalClientProps {
  preloadedSession?: HomepageScheduleSessionSnapshot | null;
}

function GuestAddressPageInner({ preloadedSession }: GuestPortalClientProps) {
  const {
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
    rosterError,
    isLoading,
    isValidating,
    isSaving,
    isAuthenticated,
    isAddressDirty,
  } = useGuestAddressPortal({ preloadedSession });
  const theme = useTheme();
  const toastContext = useOptionalToast();
  const isOtherDraftDirty = useIsAnyGuestDraftDirty(!isAddressDirty);
  const isAnyDraftDirty = isAddressDirty || isOtherDraftDirty;
  const [rsvpStatus, setRsvpStatus] = useState<ScheduleRsvpStatusInfo | null>(null);
  const [draftStatusLabel, setDraftStatusLabel] = useState<string | null>(null);
  const [fallbackSwitchStatus, setFallbackSwitchStatus] = useState('');
  const [selectedLookupTab, setSelectedLookupTab] = useState<'name' | 'code' | null>(null);
  const [fullNameQuery, setFullNameQuery] = useState('');
  const [verifierQuery, setVerifierQuery] = useState('');
  const [requiresVerifier, setRequiresVerifier] = useState(false);
  const [verifierPrompt, setVerifierPrompt] = useState('');
  const [nameLookupError, setNameLookupError] = useState<string | null>(null);
  const codeInputRef = useRef<HTMLInputElement | null>(null);
  const fullNameInputRef = useRef<HTMLInputElement | null>(null);
  const verifierInputRef = useRef<HTMLInputElement | null>(null);
  const { requestFocusHandoff } = useFocusHandoff();

  const onSwitchHouseholdClick = useCallback(async () => {
    await handleSwitchHousehold();
    setFullNameQuery('');
    setVerifierQuery('');
    setRequiresVerifier(false);
    setVerifierPrompt('');
    setNameLookupError(null);
    if (!toastContext) {
      setFallbackSwitchStatus(
        'Switched out of household invitation. Enter another invitation code or look up another household anytime.'
      );
    }
    requestFocusHandoff(
      () => fullNameInputRef.current ?? codeInputRef.current ?? '#guest-full-name-input'
    );
  }, [handleSwitchHousehold, requestFocusHandoff, toastContext]);

  const handleRequestSwitchHousehold = useDirtyConfirmClose(
    isAnyDraftDirty,
    () => {
      void onSwitchHouseholdClick();
    },
    'You have unsaved RSVP or address edits. Switch households and clear unsubmitted local changes?'
  );

  const focusInvitationCodeInput = useCallback(() => {
    const target = fullNameInputRef.current ?? codeInputRef.current;
    target?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    target?.focus();
  }, []);

  const handleSelectLookupTab = useCallback(
    (tab: 'name' | 'code') => {
      setSelectedLookupTab(tab);
      setNameLookupError(null);
      clearAuthError();
      if (tab === 'code') {
        setRequiresVerifier(false);
        setVerifierPrompt('');
        setVerifierQuery('');
      }
    },
    [clearAuthError]
  );

  const handleNameLookupSubmit = useCallback(
    async (e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      setNameLookupError(null);

      const trimmedName = fullNameQuery.trim();
      if (!trimmedName) {
        setNameLookupError('Please enter your full first and last name as shown on your invitation.');
        fullNameInputRef.current?.focus();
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

      const result = await handleLookupByName(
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
          fullNameInputRef.current?.focus();
        }
      }
    },
    [fullNameQuery, handleLookupByName, requiresVerifier, verifierQuery]
  );

  const emailContact = useMemo(
    () => getSafeHostEmailLink(theme.contactEmail),
    [theme.contactEmail]
  );
  const phoneContact = useMemo(
    () => getSafeHostPhoneLink(theme.contactPhone),
    [theme.contactPhone]
  );

  const {
    form,
    code,
    guestName,
    householdName,
    members,
    rsvpDraft,
    schedule,
    error,
    codeGuidance,
    status,
    sessionType,
  } = state;
  const hasActiveErrorToast = Boolean(
    error &&
      Array.isArray(toastContext?.toasts) &&
      toastContext.toasts.some((toast) => toast.type === 'error' && toast.message === error)
  );
  const effectivePortalTimezone = rsvpStatus?.timezone || theme.timezone || 'UTC';
  const friendlyPortalTimezone = useMemo(
    () => formatFriendlyTimezone(effectivePortalTimezone),
    [effectivePortalTimezone]
  );
  const showAuthenticatedDeadlineBanner = Boolean(
    rsvpStatus && rsvpStatus.rsvpOpen && rsvpStatus.rsvpFormattedDeadline
  );
  const showAuthenticatedClosedBanner = Boolean(rsvpStatus && !rsvpStatus.rsvpOpen);

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--color-background)] px-4 py-12">
        <h1 className="sr-only">Guest RSVP &amp; Address Portal</h1>
        <div className="flex flex-col items-center gap-3" role="status" aria-live="polite">
          <Icon name="Loader2" className="animate-spin h-8 w-8 text-[var(--color-primary-text)] dark:text-red-300" />
          <p className="text-sm font-medium text-gray-600 dark:text-zinc-300">
            Loading guest portal...
          </p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    const isPasscodeVisitor = sessionType === 'passcode';
    const canUseNameLookup =
      theme.rsvpAccessMode === 'OPEN_NAME_LOOKUP' ||
      (theme.rsvpAccessMode === 'PASSCODE_AND_NAME' && isPasscodeVisitor);
    const activeTab: 'name' | 'code' = canUseNameLookup
      ? (selectedLookupTab ?? 'name')
      : 'code';
    const codeEntryCard = (
      <div
        className={`w-full ${
          isPasscodeVisitor || canUseNameLookup ? 'max-w-2xl mx-auto' : 'max-w-md'
        } bg-white dark:bg-zinc-800 rounded-3xl shadow-xl p-8 border border-gray-100 dark:border-zinc-700 space-y-6`}
      >
        {!toastContext && (
          <LiveStatusRegion data-testid="guest-portal-switch-status">
            {fallbackSwitchStatus}
          </LiveStatusRegion>
        )}
        <div className="text-center space-y-2">
          <h1 className="text-2xl font-bold text-[var(--color-primary-text)] dark:text-red-300">
            Guest RSVP &amp; Address Portal
          </h1>
          <p className="text-sm text-gray-600 dark:text-zinc-300">
            {isPasscodeVisitor && canUseNameLookup
              ? 'You are signed in with the shared website passcode. Look up your household by name or enter your personal invitation code to unlock RSVPs, meal selections, and mailing address updates.'
              : isPasscodeVisitor
                ? 'You are signed in with the shared website passcode. Enter your personal household invitation code to unlock RSVPs, meal selections, private events, and mailing address updates.'
                : canUseNameLookup
                  ? 'Look up your household by name or enter your personal invitation code to RSVP to your wedding events and share or update your postal mailing address.'
                  : 'Enter your personal invitation code to RSVP to your wedding events and share or update your postal mailing address.'}
          </p>
        </div>

        {canUseNameLookup && (
          <div
            role="tablist"
            aria-label="Household lookup method"
            className="grid grid-cols-2 rounded-xl bg-gray-100 dark:bg-zinc-900/70 p-1"
          >
            <button
              id="tab-find-by-name"
              type="button"
              role="tab"
              aria-selected={activeTab === 'name'}
              aria-controls="panel-find-by-name"
              onClick={() => handleSelectLookupTab('name')}
              className={`rounded-lg py-2 text-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] ${
                activeTab === 'name'
                  ? 'bg-white dark:bg-zinc-800 font-semibold text-gray-900 dark:text-zinc-100 shadow-sm'
                  : 'font-medium text-gray-600 dark:text-zinc-300 hover:text-gray-900 dark:hover:text-zinc-100'
              }`}
            >
              Find by Name
            </button>
            <button
              id="tab-enter-code"
              type="button"
              role="tab"
              aria-selected={activeTab === 'code'}
              aria-controls="panel-enter-code"
              onClick={() => handleSelectLookupTab('code')}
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
              <FormGroup state={nameLookupError && !requiresVerifier ? 'error' : 'default'} busy={isValidating}>
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="guest-full-name-input" className="mb-0">
                    Full Name on Invitation
                  </Label>
                  <GuestHelpTrigger defaultCategory="passcode" label="Need Help?" />
                </div>
                <Input
                  ref={fullNameInputRef}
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
                  <FormMessage id="guest-name-lookup-error">
                    {nameLookupError}
                  </FormMessage>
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
                    <FormMessage id="guest-lookup-verifier-error">
                      {nameLookupError}
                    </FormMessage>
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
                    onClick={handleRetry}
                    busy={isValidating}
                  >
                    Retry
                  </Button>
                </div>
              </div>
            )}

            <form onSubmit={handleValidateCode} noValidate className="space-y-4">
              <FormGroup state={error ? 'error' : 'default'} busy={isValidating}>
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="guest-invitation-code" className="mb-0">
                    Invitation Code
                  </Label>
                  <GuestHelpTrigger defaultCategory="passcode" label="Need Help?" />
                </div>
                <Input
                  ref={codeInputRef}
                  id="guest-invitation-code"
                  type="text"
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase())}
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
                {isValidating ? 'Verifying Code...' : 'Access Guest Portal'}
              </Button>
            </form>
          </div>
        )}

        {theme.isMessagingActive && (
          <div className="pt-2 border-t border-gray-100 dark:border-zinc-700 space-y-4">
            <GuestSignInLinkRecovery headingLevel="h2" />
          </div>
        )}
      </div>
    );

    if (isPasscodeVisitor) {
      return (
        <div className="min-h-screen bg-[var(--color-background)] px-4 py-10 sm:py-12 text-[var(--color-foreground)]">
          <div className="mx-auto w-full max-w-4xl space-y-10">
            {codeEntryCard}

            {rsvpStatus && rsvpStatus.rsvpOpen && rsvpStatus.rsvpFormattedDeadline && (
              <section
                aria-label="RSVP deadline notice"
                data-testid="guest-rsvp-deadline-banner"
                className="rounded-3xl border border-amber-200 dark:border-amber-800/80 bg-amber-50/90 dark:bg-amber-950/30 p-5 sm:p-6 shadow-sm flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
              >
                <div className="flex items-start gap-3">
                  <Icon
                    name="Calendar"
                    className="h-5 w-5 text-amber-800 dark:text-amber-300 shrink-0 mt-0.5"
                  />
                  <div className="text-sm text-amber-950 dark:text-amber-100 space-y-0.5">
                    <p className="font-bold">
                      RSVP Deadline: {rsvpStatus.rsvpFormattedDeadline}
                    </p>
                    <p>
                      Online RSVPs remain open through midnight on{' '}
                      <strong>{rsvpStatus.rsvpFormattedDeadline}</strong> (
                      {formatFriendlyTimezone(rsvpStatus.timezone)}).
                    </p>
                  </div>
                </div>
              </section>
            )}

            <div
              data-testid="guest-public-schedule-section"
              className="bg-white dark:bg-zinc-800 rounded-3xl shadow-xl p-6 sm:p-8 border border-gray-100 dark:border-zinc-700"
            >
              <InteractiveTimeline
                events={[]}
                timezone={theme.timezone || undefined}
                title="Public Wedding Schedule"
                className="!px-0 !py-2"
                emptyStateMessage="Wedding schedule events will appear here as soon as they are published."
                hideStatusBanner
                showAddToCalendar={theme.showAddToCalendar}
                onRsvpStatusChange={setRsvpStatus}
                onRequestInvitationCode={focusInvitationCodeInput}
              />
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--color-background)] px-4 py-12 text-[var(--color-foreground)]">
        {codeEntryCard}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--color-background)] px-4 py-10 sm:py-12 text-[var(--color-foreground)]">
      <div className="mx-auto w-full max-w-6xl space-y-10">
        {/* Welcome Banner */}
        <div
          role="region"
          aria-labelledby="guest-portal-welcome-heading"
          className="bg-white dark:bg-zinc-800 rounded-3xl shadow-md p-6 sm:p-8 border border-gray-100 dark:border-zinc-700 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4"
        >
          <div className="space-y-1">
            <h1
              id="guest-portal-welcome-heading"
              className="text-2xl sm:text-3xl font-bold text-[var(--color-primary-text)] dark:text-red-300"
            >
              Guest RSVP &amp; Address Portal
            </h1>
            <p className="text-sm sm:text-base text-gray-600 dark:text-zinc-300">
              Welcome, <strong>{guestName || 'Guest'}</strong>! Review your household party and
              invited events below to submit your RSVPs, and optionally share your postal mailing
              address.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 self-start sm:self-center">
            {draftStatusLabel && (!rsvpStatus || rsvpStatus.rsvpOpen) && (
              <div
                data-testid="guest-portal-header-draft-status"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-800 dark:text-emerald-300"
              >
                <span
                  aria-hidden="true"
                  className="inline-block h-2 w-2 rounded-full bg-emerald-600 dark:bg-emerald-400"
                />
                <span>{draftStatusLabel}</span>
              </div>
            )}
            {code && (
              <div className="inline-flex items-center gap-2 rounded-xl bg-gray-100 dark:bg-zinc-700/80 px-3.5 py-2 text-xs font-semibold text-gray-700 dark:text-zinc-200 border border-gray-200 dark:border-zinc-600">
                <span>Invite Code:</span>
                <span className="font-mono tracking-wider">{code}</span>
              </div>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleRequestSwitchHousehold}
              data-testid="guest-switch-household-button"
            >
              Switch Household
            </Button>
            <GuestHelpTrigger
              defaultCategory="dietary"
              label="Need Help?"
              config={
                rsvpStatus
                  ? {
                    rsvpOpen: rsvpStatus.rsvpOpen,
                    isRsvpOpen: rsvpStatus.rsvpOpen,
                    rsvpDeadlineDate: rsvpStatus.rsvpDeadlineDate,
                    rsvpClosedMessage: rsvpStatus.rsvpClosedMessage,
                    timezone: rsvpStatus.timezone,
                  }
                  : undefined
              }
            />
          </div>
        </div>

        {/* RSVP Deadline, Closed Status, or Persistent Venue Timezone Banner */}
        {showAuthenticatedDeadlineBanner && rsvpStatus && (
          <section
            aria-label="RSVP deadline notice"
            data-testid="guest-rsvp-deadline-banner"
            className="rounded-3xl border border-amber-200 dark:border-amber-800/80 bg-amber-50/90 dark:bg-amber-950/30 p-5 sm:p-6 shadow-sm flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
          >
            <div className="flex items-start gap-3">
              <Icon
                name="Calendar"
                className="h-5 w-5 text-amber-800 dark:text-amber-300 shrink-0 mt-0.5"
              />
              <div className="text-sm text-amber-950 dark:text-amber-100 space-y-0.5">
                <p className="font-bold">
                  RSVP Deadline: {rsvpStatus.rsvpFormattedDeadline}
                </p>
                <p>
                  Online RSVPs remain open through midnight on{' '}
                  <strong>{rsvpStatus.rsvpFormattedDeadline}</strong> (
                  {formatFriendlyTimezone(rsvpStatus.timezone)}).
                </p>
              </div>
            </div>
          </section>
        )}

        {showAuthenticatedClosedBanner && rsvpStatus && (
          <section
            aria-label="Online RSVPs closed"
            data-testid="guest-rsvp-closed-banner"
            className="rounded-3xl border border-gray-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 p-6 shadow-md space-y-4"
          >
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <Icon
                  name="Calendar"
                  className="h-5 w-5 text-[var(--color-primary-text)] dark:text-red-300 shrink-0"
                />
                <h2 className="text-lg font-bold text-gray-900 dark:text-zinc-100">
                  Online RSVPs Are Closed
                </h2>
              </div>
              <p className="text-sm text-gray-700 dark:text-zinc-200 leading-relaxed">
                {rsvpStatus.rsvpClosedMessage}
              </p>
              <p className="text-xs sm:text-sm text-gray-600 dark:text-zinc-300">
                Your saved responses remain visible below in read-only mode, and you can still
                update your mailing address below.
              </p>
              <p
                data-testid="guest-timezone-context"
                className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium text-gray-700 dark:text-zinc-200 pt-1"
              >
                <Icon
                  name="Globe"
                  className="h-4 w-4 shrink-0 text-[var(--color-primary-text)] dark:text-red-300"
                />
                <span>
                  All times in{' '}
                  <strong className="font-semibold text-gray-900 dark:text-zinc-100">
                    {friendlyPortalTimezone}
                  </strong>
                  .
                </span>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              {emailContact && (
                <a
                  href={emailContact.href}
                  className="inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-semibold bg-[var(--btn-primary-bg,var(--color-primary,#B91C1C))] text-[var(--btn-primary-text,#ffffff)] shadow-sm hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary,#B91C1C)]"
                >
                  <Icon name="Mail" className="h-4 w-4 shrink-0" />
                  <span>Email {emailContact.email}</span>
                </a>
              )}
              {phoneContact && (
                <a
                  href={phoneContact.href}
                  className="inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-semibold border border-gray-300 dark:border-zinc-600 bg-white dark:bg-zinc-800 text-gray-800 dark:text-zinc-100 hover:bg-gray-100 dark:hover:bg-zinc-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary,#B91C1C)]"
                >
                  <Icon name="Phone" className="h-4 w-4 shrink-0" />
                  <span>Call {phoneContact.displayPhone}</span>
                </a>
              )}
              <GuestHelpTrigger
                defaultCategory="dietary"
                label="Host Contact Details & Help"
                config={{
                  rsvpOpen: false,
                  isRsvpOpen: false,
                  rsvpClosedMessage: rsvpStatus.rsvpClosedMessage,
                  timezone: rsvpStatus.timezone,
                }}
              />
            </div>
          </section>
        )}

        {!showAuthenticatedDeadlineBanner && !showAuthenticatedClosedBanner && (
          <div
            data-testid="guest-timezone-context"
            className="rounded-2xl border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-5 py-3.5 shadow-xs flex items-center gap-2 text-sm text-gray-700 dark:text-zinc-200"
          >
            <Icon
              name="Globe"
              className="h-4 w-4 shrink-0 text-[var(--color-primary-text)] dark:text-red-300"
            />
            <span>
              All times in{' '}
              <strong className="font-semibold text-gray-900 dark:text-zinc-100">
                {friendlyPortalTimezone}
              </strong>
              .
            </span>
          </div>
        )}

        {/* Primary Section: Unified Household Party & All Invited Events Workspace */}
        <div
          data-testid="guest-rsvp-primary-section"
          className="bg-white dark:bg-zinc-800 rounded-3xl shadow-xl p-6 sm:p-8 border border-gray-100 dark:border-zinc-700"
        >
          <HouseholdRsvpWorkspace
            key={code || 'session'}
            invitationCode={code}
            guestName={guestName}
            householdName={householdName || undefined}
            initialMembers={members}
            initialDraft={rsvpDraft}
            initialSchedule={schedule}
            timezone={theme.timezone || undefined}
            mode="inline"
            onRsvpStatusChange={setRsvpStatus}
            onDraftStatusChange={setDraftStatusLabel}
            onSaveRoster={handleSaveRoster}
            rosterError={rosterError}
            onClearRosterError={clearRosterError}
          />
        </div>

        {/* Secondary Section: Optional Postal Mailing Address */}
        <section
          aria-labelledby="guest-mailing-address-heading"
          data-testid="guest-address-secondary-section"
          className="bg-white dark:bg-zinc-800 rounded-3xl shadow-md p-6 sm:p-8 border border-gray-100 dark:border-zinc-700 space-y-6"
        >
          <div className="border-b pb-4 border-gray-100 dark:border-zinc-700 flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2
                id="guest-mailing-address-heading"
                className="text-xl sm:text-2xl font-bold text-[var(--color-primary-text)] dark:text-red-300"
              >
                Mailing Address
              </h2>
              <p className="text-sm text-gray-600 dark:text-zinc-300 mt-1">
                Optional: provide your physical postal address so we can send save-the-dates,
                official paper invitations, and thank-you cards.
              </p>
            </div>
            <span className="inline-flex items-center rounded-full bg-gray-100 dark:bg-zinc-700 px-3 py-1 text-xs font-medium text-gray-700 dark:text-zinc-200">
              Optional
            </span>
          </div>

          {error && (
            <div
              role={hasActiveErrorToast ? undefined : 'alert'}
              data-testid="guest-address-save-error-alert"
              className="rounded-2xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-4 text-sm text-rose-800 dark:text-rose-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
            >
              <span>{error}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleSaveAddress()}
                busy={isSaving}
              >
                Retry Save
              </Button>
            </div>
          )}

          <form onSubmit={handleSaveAddress} className="space-y-4">
            <FormGroup busy={isSaving}>
              <Label htmlFor="address-line1">Address Line 1</Label>
              <Input
                id="address-line1"
                name="addressLine1"
                type="text"
                autoComplete="address-line1"
                busy={isSaving}
                value={form.addressLine1}
                onChange={(e) => setField('addressLine1', e.target.value)}
                placeholder="123 Main Street"
              />
            </FormGroup>

            <FormGroup busy={isSaving}>
              <Label htmlFor="address-line2">Address Line 2 (Optional)</Label>
              <Input
                id="address-line2"
                name="addressLine2"
                type="text"
                autoComplete="address-line2"
                busy={isSaving}
                value={form.addressLine2}
                onChange={(e) => setField('addressLine2', e.target.value)}
                placeholder="Apt 4B, Suite 100"
              />
            </FormGroup>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <FormGroup busy={isSaving}>
                <Label htmlFor="address-city">City</Label>
                <Input
                  id="address-city"
                  name="city"
                  type="text"
                  autoComplete="address-level2"
                  busy={isSaving}
                  value={form.city}
                  onChange={(e) => setField('city', e.target.value)}
                  placeholder="San Francisco"
                />
              </FormGroup>

              <FormGroup busy={isSaving}>
                <Label htmlFor="address-state">State / Province / Region</Label>
                <Input
                  id="address-state"
                  name="state"
                  type="text"
                  autoComplete="address-level1"
                  busy={isSaving}
                  value={form.state}
                  onChange={(e) => setField('state', e.target.value)}
                  placeholder="CA"
                />
              </FormGroup>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <FormGroup busy={isSaving}>
                <Label htmlFor="address-zip">ZIP / Postal Code</Label>
                <Input
                  id="address-zip"
                  name="zipCode"
                  type="text"
                  autoComplete="postal-code"
                  busy={isSaving}
                  value={form.zipCode}
                  onChange={(e) => setField('zipCode', e.target.value)}
                  placeholder="94102"
                />
              </FormGroup>

              <FormGroup busy={isSaving}>
                <Label htmlFor="address-country">Country</Label>
                <Input
                  id="address-country"
                  name="country"
                  type="text"
                  autoComplete="country-name"
                  busy={isSaving}
                  value={form.country}
                  onChange={(e) => setField('country', e.target.value)}
                  placeholder="United States"
                />
              </FormGroup>
            </div>

            <div className="pt-4 flex items-center justify-end gap-3">
              <Button
                type="submit"
                busy={isSaving}
                disabled={!isAddressDirty && !isSaving}
              >
                {isSaving ? 'Saving...' : 'Save Mailing Address'}
              </Button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}

export default function GuestAddressPage({ preloadedSession }: GuestPortalClientProps = {}) {
  if (typeof EnsureToastProvider === 'function') {
    return (
      <EnsureToastProvider>
        <GuestAddressPageInner preloadedSession={preloadedSession} />
      </EnsureToastProvider>
    );
  }
  return <GuestAddressPageInner preloadedSession={preloadedSession} />;
}
