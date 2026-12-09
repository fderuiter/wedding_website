import type { Metadata } from 'next';
import { createPageMetadata } from '@/app/metadata';
import { isStaticExportBuild } from '@/core/auth/adminPageGuard';
import { isGuestRequest } from '@/core/auth/guest.server';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { buildGuestWorkspaceBootstrap } from '@/lib/guestPortalBootstrap';
import type { HomepageScheduleSessionSnapshot } from '@/types/guestBootstrap';
import GuestPortalClient from './GuestPortalClient';

export const metadata: Metadata = createPageMetadata({
  title: 'Guest RSVP & Address Portal',
  description: 'Enter your invitation code to RSVP to wedding events and update your mailing address.',
  noIndex: true,
});

async function loadGuestPreloadedSession(): Promise<HomepageScheduleSessionSnapshot | undefined> {
  try {
    const [inviteSession, hasPasscodeSession] = await Promise.all([
      getGuestInviteSession().catch(() => null),
      isGuestRequest().catch(() => false),
    ]);

    if (inviteSession) {
      const bootstrap = await buildGuestWorkspaceBootstrap(inviteSession.code);
      return {
        isGuest: true,
        invitationCode: inviteSession.code,
        guestName: inviteSession.guestName,
        householdName: bootstrap.householdName,
        members: bootstrap.members,
        rsvpDraft: bootstrap.rsvpDraft,
        schedule: bootstrap.schedule,
        address: bootstrap.address,
        hasPasscodeSession,
      };
    }

    return {
      isGuest: false,
      invitationCode: null,
      guestName: null,
      householdName: null,
      members: [],
      rsvpDraft: null,
      schedule: null,
      hasPasscodeSession,
    };
  } catch {
    return undefined;
  }
}

export default async function GuestAddressPage() {
  if (isStaticExportBuild()) {
    return <GuestPortalClient />;
  }

  const preloadedSession = await loadGuestPreloadedSession();
  return <GuestPortalClient preloadedSession={preloadedSession} />;
}
