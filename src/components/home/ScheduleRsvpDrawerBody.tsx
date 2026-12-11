'use client';

import { useEffect } from 'react';
import { Button } from '@/components/ui/Button';
import { FormGroup, FormMessage, Input, Label } from '@/components/ui/forms';
import { Icon } from '@/components/ui/Icon';
import { HouseholdRsvpWorkspace } from '@/components/guest/HouseholdRsvpWorkspace';
import { GuestHelpTrigger } from '@/components/guest/GuestHelpModal';
import { useGuestAddressPortal } from '@/hooks/useGuestAddressPortal';
import type { HomepageScheduleSessionSnapshot } from '@/types/guestBootstrap';
import { notifyGuestSessionChanged } from '@/utils/guestSessionEvents';

interface ScheduleRsvpDrawerBodyProps {
  timezone?: string;
  preloadedSession?: HomepageScheduleSessionSnapshot | null;
  onDirtyChange: (_dirty: boolean) => void;
}

export function ScheduleRsvpDrawerBody({
  timezone,
  preloadedSession,
  onDirtyChange,
}: ScheduleRsvpDrawerBodyProps) {
  const {
    state,
    handleValidateCode,
    handleSaveRoster,
    clearRosterError,
    setCode,
    rosterError,
    isLoading,
    isValidating,
    isAuthenticated,
  } = useGuestAddressPortal({ preloadedSession, enableAddressForm: false });

  useEffect(() => {
    if (!isAuthenticated) {
      onDirtyChange(false);
    }
  }, [isAuthenticated, onDirtyChange]);

  if (isLoading) {
    return (
      <div
        className="py-12 flex flex-col items-center justify-center gap-3"
        role="status"
        aria-live="polite"
      >
        <Icon
          name="Loader2"
          className="animate-spin h-7 w-7 text-[var(--color-primary-text)] dark:text-red-300"
        />
        <p className="text-sm font-medium text-gray-600 dark:text-zinc-300">
          Checking your household invitation...
        </p>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="mx-auto max-w-md py-6 space-y-5" data-testid="schedule-rsvp-drawer-signin">
        <div className="space-y-1.5 text-center">
          <h3 className="text-xl font-bold text-[var(--color-primary-text)] dark:text-red-300">
            Unlock Your Household RSVPs
          </h3>
          <p className="text-sm text-gray-600 dark:text-zinc-300">
            Enter your personal household invitation code to respond to all invited events, select
            entrées, and share standing allergies in one place.
          </p>
        </div>

        {state.codeGuidance && (
          <div
            role="status"
            className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/35 p-3.5 text-xs sm:text-sm text-amber-950 dark:text-amber-100"
          >
            {state.codeGuidance}
          </div>
        )}

        <form onSubmit={handleValidateCode} noValidate className="space-y-4">
          <FormGroup state={state.error ? 'error' : 'default'} busy={isValidating}>
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="guest-invitation-code" className="mb-0">
                Invitation Code
              </Label>
              <GuestHelpTrigger defaultCategory="passcode" label="Need Help?" />
            </div>
            <Input
              id="guest-invitation-code"
              type="text"
              value={state.code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="e.g. LOVE2026"
              className="uppercase font-mono tracking-wider"
              busy={isValidating}
              required
            />
            {state.error && <FormMessage>{state.error}</FormMessage>}
          </FormGroup>

          <Button type="submit" className="w-full" busy={isValidating}>
            {isValidating ? 'Verifying Code...' : 'Continue to Household RSVPs'}
          </Button>
        </form>
      </div>
    );
  }

  const resolvedDrawerSchedule =
    state.schedule ??
    (preloadedSession?.isGuest &&
    (!state.code ||
      !preloadedSession.invitationCode ||
      state.code.toUpperCase() === preloadedSession.invitationCode.toUpperCase())
      ? preloadedSession.schedule
      : null);

  return (
    <HouseholdRsvpWorkspace
      key={state.code || 'session'}
      invitationCode={state.code}
      guestName={state.guestName}
      householdName={state.householdName || undefined}
      initialMembers={state.members}
      initialDraft={state.rsvpDraft}
      initialSchedule={resolvedDrawerSchedule}
      timezone={timezone}
      mode="drawer"
      onDirtyChange={onDirtyChange}
      onSaveRoster={handleSaveRoster}
      rosterError={rosterError}
      onClearRosterError={clearRosterError}
      onSubmitted={notifyGuestSessionChanged}
    />
  );
}
