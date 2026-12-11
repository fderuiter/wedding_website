'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { FormGroup, FormMessage, Input, Label } from '@/components/ui/forms';
import { Icon } from '@/components/ui/Icon';
import { motion, Variants } from 'framer-motion';
import { MotionProvider } from '@/components/ui/MotionProvider';
import { useTheme } from '@/components/ThemeProvider';
import { Overlay } from '@/components/ui/Overlay';
import { GuestSignInLinkRecovery } from '@/components/guest/GuestSignInLinkRecovery';
import { useGuestLoginMachine } from '@/hooks/useGuestLoginMachine';
import { withBasePath } from '@/lib/basePath';
import { getSafeGuestLoginMailtoUrl } from '@/utils/guestLoginContact';
import { notifyGuestSessionChanged } from '@/utils/guestSessionEvents';
import { getSafeCallbackUrl } from '@/utils/safeCallbackUrl';

const HOST_CONTACT_SECTION_ID = 'guest-login-host-contact';

export interface GuestLoginClientProps {
  hostContactMailtoUrl?: string | null;
}

const fadeUp: Variants = {
  hidden: { opacity: 0, y: 20 },
  visible: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.6,
      ease: [0.22, 1, 0.36, 1]
    }
  }
};

function GuestLoginForm({ hostContactMailtoUrl }: GuestLoginClientProps) {
  const { contactEmail, isMessagingActive, rsvpAccessMode } = useTheme();
  const router = useRouter();
  const {
    passcode,
    showPasscode,
    error,
    loading,
    showHelp,
    isLoginDisabled,
    passcodeInputRef,
    handleLogin,
    setPasscode,
    setShowPasscode,
    setShowHelp,
  } = useGuestLoginMachine();

  const searchParams = useSearchParams();
  const codeParam = searchParams?.get('code')?.trim() ?? '';
  const scopedMailtoUrl =
    typeof hostContactMailtoUrl === 'string' &&
    hostContactMailtoUrl.trim().toLowerCase().startsWith('mailto:')
      ? hostContactMailtoUrl.trim()
      : null;
  const mailtoUrl = scopedMailtoUrl ?? getSafeGuestLoginMailtoUrl(contactEmail);
  const helpTriggerRef = useRef<HTMLButtonElement>(null);
  const hostContactRef = useRef<HTMLElement>(null);
  const fullNameInputRef = useRef<HTMLInputElement>(null);
  const verifierInputRef = useRef<HTMLInputElement>(null);
  const [hasPhotoQrSession, setHasPhotoQrSession] = useState(false);
  const [hasPasscodeSession, setHasPasscodeSession] = useState(false);
  const [loginMode, setLoginMode] = useState<'code' | 'name'>('code');
  const [fullName, setFullName] = useState('');
  const [verifier, setVerifier] = useState('');
  const [requiresVerifier, setRequiresVerifier] = useState(false);
  const [verifierMessage, setVerifierMessage] = useState('');
  const [nameError, setNameError] = useState('');
  const [nameLoading, setNameLoading] = useState(false);

  const canUseNameLookup =
    rsvpAccessMode === 'OPEN_NAME_LOOKUP' ||
    (rsvpAccessMode === 'PASSCODE_AND_NAME' && hasPasscodeSession);
  const activeMode: 'code' | 'name' = canUseNameLookup ? loginMode : 'code';

  const focusHostContact = () => {
    hostContactRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    hostContactRef.current?.focus();
  };

  useEffect(() => {
    if (codeParam || typeof fetch !== 'function') return;
    const controller = new AbortController();
    fetch(withBasePath('/api/guest/session'), { signal: controller.signal })
      .then((res) => (res && res.ok && typeof res.json === 'function' ? res.json() : null))
      .then((json) => {
        if (controller.signal.aborted) return;
        const payload = json?.data ?? json;
        setHasPhotoQrSession(payload?.status === 'photo_qr');
        setHasPasscodeSession(
          payload?.status === 'passcode' || Boolean(payload?.hasPasscodeSession)
        );
      })
      .catch(() => {
        // Ignore transient or mocked-out session check errors on login form
      });

    return () => {
      controller.abort();
    };
  }, [codeParam]);

  const handleNameLookupSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setNameError('');

    const trimmedName = fullName.trim();
    if (!trimmedName) {
      setNameError('Please enter your full first and last name as shown on your invitation.');
      fullNameInputRef.current?.focus();
      return;
    }

    const trimmedVerifier = verifier.trim();
    if (requiresVerifier && !trimmedVerifier) {
      setNameError(
        'Please enter a partner name, email address, or postal code to confirm your household.'
      );
      verifierInputRef.current?.focus();
      return;
    }

    setNameLoading(true);
    try {
      const res = await fetch(withBasePath('/api/guest/name-lookup'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: trimmedName,
          ...(requiresVerifier && trimmedVerifier ? { verifier: trimmedVerifier } : {}),
        }),
      });
      const json = await res.json().catch(() => null);
      const payload = json?.data ?? json;

      if (payload?.requiresVerifier || payload?.status === 'disambiguation_required') {
        setRequiresVerifier(true);
        setVerifierMessage(
          payload.message ||
            'Multiple households match that name. Please enter a partner name, email address, or postal code to confirm your household.'
        );
        setTimeout(() => verifierInputRef.current?.focus(), 0);
        return;
      }

      if (res.ok && (json?.success || payload?.valid || payload?.status === 'authenticated')) {
        const rawCallback = searchParams?.get('callbackUrl') ?? '/guest';
        const targetUrl = getSafeCallbackUrl(rawCallback || '/guest');
        notifyGuestSessionChanged();
        router.refresh?.();
        router.push(targetUrl);
        return;
      }

      setNameError(
        payload?.error ||
          json?.error ||
          'We could not find a matching household. Please check the spelling of your first and last name, or enter your personal invitation code.'
      );
      if (requiresVerifier) {
        verifierInputRef.current?.focus();
      } else {
        fullNameInputRef.current?.focus();
      }
    } catch {
      setNameError('Something went wrong while looking up your household. Please try again.');
    } finally {
      setNameLoading(false);
    }
  };

  return (
    <>
      <form
        onSubmit={activeMode === 'name' ? handleNameLookupSubmit : handleLogin}
        noValidate={activeMode === 'name'}
        className="bg-white dark:bg-gray-800 rounded-3xl shadow-2xl p-8 sm:p-10 flex flex-col gap-6 border border-gray-100 dark:border-gray-700 relative overflow-hidden"
      >
        <div className="absolute top-0 left-0 right-0 h-1.5 bg-gradient-to-r from-primary to-secondary" />

        <div className="text-center space-y-2">
          <h1 className="text-3xl font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-primary to-secondary dark:from-primary-light dark:to-secondary-light tracking-tight py-1">
            Guest Portal
          </h1>
          <p className="text-gray-600 dark:text-gray-300 text-sm">
            {canUseNameLookup
              ? 'Sign in with your event passcode, personal invitation code, or look up your household by full name.'
              : 'Enter your event passcode or personal invitation code to view schedules, event details, and your RSVP.'}
          </p>
        </div>

        {canUseNameLookup && (
          <div
            role="tablist"
            aria-label="Guest sign-in method"
            className="grid grid-cols-2 rounded-xl bg-gray-100 dark:bg-gray-900/70 p-1"
          >
            <button
              id="login-tab-code"
              type="button"
              role="tab"
              aria-selected={activeMode === 'code'}
              aria-controls="login-panel-code"
              onClick={() => {
                setLoginMode('code');
                setNameError('');
                setRequiresVerifier(false);
                setVerifierMessage('');
                setVerifier('');
              }}
              className={`rounded-lg py-2 text-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                activeMode === 'code'
                  ? 'bg-white dark:bg-gray-800 font-semibold text-gray-900 dark:text-gray-100 shadow-sm'
                  : 'font-medium text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100'
              }`}
            >
              Passcode / Code
            </button>
            <button
              id="login-tab-name"
              type="button"
              role="tab"
              aria-selected={activeMode === 'name'}
              aria-controls="login-panel-name"
              onClick={() => {
                setLoginMode('name');
                setNameError('');
              }}
              className={`rounded-lg py-2 text-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                activeMode === 'name'
                  ? 'bg-white dark:bg-gray-800 font-semibold text-gray-900 dark:text-gray-100 shadow-sm'
                  : 'font-medium text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100'
              }`}
            >
              Find by Name
            </button>
          </div>
        )}

        {activeMode === 'name' && canUseNameLookup ? (
          <div
            id="login-panel-name"
            role="tabpanel"
            aria-labelledby="login-tab-name"
            className="flex flex-col gap-4"
          >
            {requiresVerifier && verifierMessage && (
              <div
                role="status"
                data-testid="guest-login-disambiguation"
                className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/35 p-3 text-sm text-amber-950 dark:text-amber-100"
              >
                {verifierMessage}
              </div>
            )}

            <FormGroup
              state={nameError && !requiresVerifier ? 'error' : 'default'}
              busy={nameLoading}
              className="flex flex-col gap-2 space-y-0"
            >
              <Label htmlFor="guest-login-full-name" className="ml-1 dark:text-gray-200">
                Full Name on Invitation
              </Label>
              <Input
                ref={fullNameInputRef}
                id="guest-login-full-name"
                name="fullName"
                type="text"
                autoComplete="name"
                value={fullName}
                onChange={(e) => {
                  setFullName(e.target.value);
                  setNameError('');
                  if (requiresVerifier) {
                    setRequiresVerifier(false);
                    setVerifierMessage('');
                    setVerifier('');
                  }
                }}
                busy={nameLoading}
                required
                aria-describedby={nameError && !requiresVerifier ? 'guest-login-name-error' : undefined}
                placeholder="e.g. Eleanor Vance"
                style={{ borderRadius: '1rem' }}
                className="h-auto p-4 rounded-2xl bg-gray-50/50 dark:bg-gray-700/50 text-lg text-gray-800 dark:text-gray-100 transition-all hover:bg-gray-100 dark:hover:bg-gray-700"
              />
              {nameError && !requiresVerifier && (
                <FormMessage
                  id="guest-login-name-error"
                  className="mt-1 text-red-700 dark:text-red-200 text-sm font-medium bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800/50 p-3 rounded-xl text-center"
                >
                  {nameError}
                </FormMessage>
              )}
            </FormGroup>

            {requiresVerifier && (
              <FormGroup
                state={nameError ? 'error' : 'default'}
                busy={nameLoading}
                className="flex flex-col gap-2 space-y-0"
              >
                <Label htmlFor="guest-login-verifier" className="ml-1 dark:text-gray-200">
                  Partner Name, Email, or Postal Code
                </Label>
                <Input
                  ref={verifierInputRef}
                  id="guest-login-verifier"
                  name="verifier"
                  type="text"
                  value={verifier}
                  onChange={(e) => {
                    setVerifier(e.target.value);
                    setNameError('');
                  }}
                  busy={nameLoading}
                  required
                  aria-describedby={nameError ? 'guest-login-verifier-error' : undefined}
                  placeholder="e.g. partner name, email, or ZIP/postal code"
                  style={{ borderRadius: '1rem' }}
                  className="h-auto p-4 rounded-2xl bg-gray-50/50 dark:bg-gray-700/50 text-base text-gray-800 dark:text-gray-100 transition-all hover:bg-gray-100 dark:hover:bg-gray-700"
                />
                {nameError && (
                  <FormMessage
                    id="guest-login-verifier-error"
                    className="mt-1 text-red-700 dark:text-red-200 text-sm font-medium bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800/50 p-3 rounded-xl text-center"
                  >
                    {nameError}
                  </FormMessage>
                )}
              </FormGroup>
            )}

            <div className="flex justify-end pt-1">
              <Button
                ref={helpTriggerRef}
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowHelp(true)}
                aria-expanded={showHelp}
                aria-controls={showHelp ? 'guest-help-drawer' : undefined}
                className="h-auto text-xs sm:text-sm font-medium text-primary hover:underline hover:bg-transparent dark:text-primary-light rounded-lg px-1 py-0.5"
              >
                Need help finding your code?
              </Button>
            </div>

            <Button
              type="submit"
              variant="primary"
              size="lg"
              aria-busy={nameLoading}
              style={{ borderRadius: '1rem', fontWeight: 700 }}
              className="w-full h-auto bg-primary bg-gradient-to-r from-primary to-secondary text-white px-6 py-4 rounded-2xl font-bold text-lg shadow-lg shadow-primary/20 hover:shadow-xl hover:shadow-primary/30 transition-all active:scale-[0.98]"
            >
              {nameLoading ? (
                <>
                  <Icon name="Loader2" className="animate-spin mr-2 h-5 w-5 shrink-0" aria-hidden="true" />
                  <span>Finding Household...</span>
                </>
              ) : (
                <span>{requiresVerifier ? 'Confirm My Household' : 'Find My Household'}</span>
              )}
            </Button>
          </div>
        ) : (
          <div
            id="login-panel-code"
            role={canUseNameLookup ? 'tabpanel' : undefined}
            aria-labelledby={canUseNameLookup ? 'login-tab-code' : undefined}
            className="flex flex-col gap-6"
          >
            <FormGroup
              state={error ? 'error' : 'default'}
              busy={loading}
              className="flex flex-col gap-2 space-y-0"
            >
              {error && (
                <FormMessage
                  id="login-error"
                  className="mt-0 mb-3 text-red-700 dark:text-red-200 text-sm font-medium bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800/50 p-3 rounded-xl text-center"
                >
                  {error}
                </FormMessage>
              )}

              <Label htmlFor="passcode" className="ml-1 dark:text-gray-200">
                Passcode or Invitation Code
              </Label>
              <div className="relative group">
                <Input
                  ref={passcodeInputRef}
                  type={showPasscode ? 'text' : 'password'}
                  id="passcode"
                  name="passcode"
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  busy={loading}
                  required
                  autoComplete="current-password"
                  placeholder="Enter passcode or invitation code"
                  style={{ borderRadius: '1rem' }}
                  className="h-auto p-4 rounded-2xl bg-gray-50/50 dark:bg-gray-700/50 text-lg text-gray-800 dark:text-gray-100 pr-12 transition-all hover:bg-gray-100 dark:hover:bg-gray-700"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowPasscode(!showPasscode)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 h-8 w-8 p-1 rounded-full text-gray-500 hover:text-primary dark:text-gray-300 dark:hover:text-primary"
                  aria-label={showPasscode ? 'Hide code' : 'Show code'}
                >
                  {showPasscode ? <Icon name="EyeOff" size={22} /> : <Icon name="Eye" size={22} />}
                </Button>
              </div>
              <div className="flex justify-end pt-1">
                <Button
                  ref={helpTriggerRef}
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowHelp(true)}
                  aria-expanded={showHelp}
                  aria-controls={showHelp ? 'guest-help-drawer' : undefined}
                  className="h-auto text-xs sm:text-sm font-medium text-primary hover:underline hover:bg-transparent dark:text-primary-light rounded-lg px-1 py-0.5"
                >
                  Need help finding your code?
                </Button>
              </div>
              {rsvpAccessMode === 'PASSCODE_AND_NAME' && !hasPasscodeSession && (
                <p className="text-xs text-gray-500 dark:text-gray-400 text-center">
                  Misplaced your personal code? Sign in with the shared event passcode to look up
                  your household by name on the Guest Portal.
                </p>
              )}
            </FormGroup>

            <Button
              type="submit"
              variant="primary"
              size="lg"
              aria-disabled={isLoginDisabled}
              aria-busy={loading}
              style={{ borderRadius: '1rem', fontWeight: 700 }}
              className="w-full h-auto bg-primary bg-gradient-to-r from-primary to-secondary text-white px-6 py-4 rounded-2xl font-bold text-lg shadow-lg shadow-primary/20 hover:shadow-xl hover:shadow-primary/30 transition-all active:scale-[0.98]"
            >
              {loading ? (
                <>
                  <Icon name="Loader2" className="animate-spin mr-2 h-5 w-5 shrink-0" aria-hidden="true" />
                  <span>Signing in...</span>
                </>
              ) : (
                <span>Access Portal</span>
              )}
            </Button>
          </div>
        )}

        {hasPhotoQrSession && (
          <div className="pt-2 border-t border-gray-100 dark:border-gray-700 text-center">
            <Link
              href="/photos?tab=guest"
              data-testid="back-to-wedding-photos-link"
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold text-gray-800 dark:text-gray-100 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
            >
              <Icon name="ArrowLeft" className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Back to Wedding Photos</span>
            </Link>
          </div>
        )}
      </form>

      <Overlay
        isOpen={showHelp}
        onClose={() => setShowHelp(false)}
        triggerRef={helpTriggerRef}
        id="guest-help-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="help-drawer-title"
        layoutClassName="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4"
        className="bg-white dark:bg-gray-800 rounded-3xl shadow-2xl p-6 sm:p-8 w-full max-w-lg max-h-[calc(100vh-2rem)] overflow-y-auto border border-gray-100 dark:border-gray-700 space-y-5 text-gray-800 dark:text-gray-100 relative"
      >
        <div className="flex items-center justify-between border-b border-gray-100 dark:border-gray-700 pb-3">
          <div className="flex items-center gap-2">
            <Icon name="HelpCircle" className="w-5 h-5 text-primary" />
            <h2 id="help-drawer-title" className="text-lg font-bold text-gray-900 dark:text-white">
              Sign-In Help
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setShowHelp(false)}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-300 dark:hover:text-white p-1 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            aria-label="Close help drawer"
          >
            <Icon name="X" className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-4">
          <div className="space-y-2.5 text-sm text-gray-600 dark:text-gray-300">
            <p className="font-semibold text-gray-900 dark:text-gray-100">
              Where to find your code:
            </p>
            <ul className="list-disc pl-5 space-y-1.5 text-xs sm:text-sm">
              <li>Check your physical wedding invitation or save-the-date card.</li>
              <li>Look for a digital invitation or confirmation email sent by the hosts.</li>
              <li>Enter either the shared event passcode or your personal invitation code in the sign-in box.</li>
            </ul>
          </div>

          {isMessagingActive && (
            <GuestSignInLinkRecovery
              headingLevel="h3"
              hostContactHref={`#${HOST_CONTACT_SECTION_ID}`}
              onFocusHostContact={focusHostContact}
            />
          )}

          <section
            ref={hostContactRef}
            id={HOST_CONTACT_SECTION_ID}
            tabIndex={-1}
            aria-labelledby="guest-login-host-contact-heading"
            data-testid="guest-login-host-contact-card"
            className="bg-gray-50 dark:bg-gray-700/50 p-4 sm:p-5 rounded-2xl border border-gray-200 dark:border-gray-700 space-y-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            {mailtoUrl ? (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <h3
                    id="guest-login-host-contact-heading"
                    className="text-sm font-semibold text-gray-900 dark:text-gray-100"
                  >
                    Still can&apos;t find your code?
                  </h3>
                  <p className="text-xs text-gray-600 dark:text-gray-300 leading-relaxed">
                    {isMessagingActive
                      ? 'Send a quick email to the hosts if you do not receive a sign-in link.'
                      : 'Send a quick email to the hosts and they can share your code with you.'}
                  </p>
                </div>
                <a
                  href={mailtoUrl}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-white dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700 border border-gray-300 dark:border-gray-600 text-gray-900 dark:text-gray-100 text-sm font-semibold rounded-xl shadow-sm transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                >
                  <Icon name="Mail" className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Contact Host</span>
                </a>
              </div>
            ) : (
              <div className="space-y-1.5">
                <h3
                  id="guest-login-host-contact-heading"
                  className="text-sm font-semibold text-gray-900 dark:text-gray-100"
                >
                  Still can&apos;t find your code?
                </h3>
                <p className="text-xs sm:text-sm text-gray-600 dark:text-gray-300 leading-relaxed">
                  Please message the hosts directly by text or phone so they can share your code with you.
                </p>
              </div>
            )}
          </section>
        </div>

        <div className="pt-3 border-t border-gray-100 dark:border-gray-700 flex justify-end">
          <button
            type="button"
            onClick={() => setShowHelp(false)}
            className="px-4 py-2 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200 text-sm font-medium rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Got it, thanks
          </button>
        </div>
      </Overlay>
    </>
  );
}

export default function GuestLoginPage({ hostContactMailtoUrl }: GuestLoginClientProps = {}) {
  return (
    <MotionProvider>
      <div className="min-h-screen flex items-center justify-center bg-[var(--color-background)] px-4 py-12 text-[var(--color-foreground)]">
        <motion.div
          initial="hidden"
          animate="visible"
          variants={fadeUp}
          className="w-full max-w-md"
        >
          <Suspense fallback={
            <div className="bg-white dark:bg-gray-800 rounded-3xl shadow-2xl p-8 sm:p-10 flex flex-col gap-6 border border-gray-100 dark:border-gray-700 relative overflow-hidden items-center justify-center min-h-[300px]">
              <h1 className="sr-only">Guest Portal</h1>
              <Icon name="Loader2" className="animate-spin h-10 w-10 text-primary" />
            </div>
          }>
            <GuestLoginForm hostContactMailtoUrl={hostContactMailtoUrl} />
          </Suspense>
        </motion.div>
      </div>
    </MotionProvider>
  );
}
