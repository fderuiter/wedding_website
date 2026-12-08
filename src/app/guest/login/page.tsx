import type { Metadata } from 'next';
import { createPageMetadata } from '@/app/metadata';
import { getAppConfig } from '@/lib/config';
import { getSafeGuestLoginMailtoUrl } from '@/utils/guestLoginContact';
import GuestLoginClient from './GuestLoginClient';

export const metadata: Metadata = createPageMetadata({
  title: 'Guest Sign-In',
  description: 'Sign in with your event passcode or personal invitation code to view wedding details.',
  noIndex: true,
});

export default async function GuestLoginPage() {
  const config = await getAppConfig();
  const hostContactMailtoUrl = getSafeGuestLoginMailtoUrl(config.contactEmail);

  return <GuestLoginClient hostContactMailtoUrl={hostContactMailtoUrl} />;
}
