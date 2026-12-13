'use client';

import { useEffect } from 'react';
import { Icon } from '@/components/ui/Icon';
import { GuestHouseholdUnlockPanel } from '@/components/guest/GuestHouseholdUnlockPanel';
import { HouseholdRsvpWorkspace } from '@/components/guest/HouseholdRsvpWorkspace';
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
    handleLookupByName,
    clearAuthError,
    handleSaveRoster,
    clearRosterError,
    handleRetry,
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
      <GuestHouseholdUnlockPanel
        variant="drawer"
        dataTestId="schedule-rsvp-drawer-signin"
        heading="Unlock Your Household RSVPs"
        headingLevel="h3"
        recoveryHeadingLevel="h4"
        description={({ canUseNameLookup }) =>
          canUseNameLookup
            ? 'Look up your household by name or enter your personal invitation code to respond to all invited events in one place.'
            : 'Enter your personal household invitation code to respond to all invited events, select entrées, and share standing allergies in one place.'
        }
        submitLabel="Continue to Household RSVPs"
        code={state.code}
        onCodeChange={setCode}
        error={state.error}
        status={state.status}
        codeGuidance={state.codeGuidance}
        sessionType={state.sessionType}
        hasPasscodeSession={state.hasPasscodeSession}
        isValidating={isValidating}
        onValidateCode={handleValidateCode}
        onLookupByName={handleLookupByName}
        onClearAuthError={clearAuthError}
        onRetry={handleRetry}
      />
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
