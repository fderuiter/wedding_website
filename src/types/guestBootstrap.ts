import type { ScheduleEventWithRsvp } from '@/features/sub-events';
import type { RsvpDraftData } from '@/utils/rsvpPrompts';

export type GuestPortalSessionStatus = 'invitation' | 'passcode' | 'photo_qr' | 'none';

export interface InitialScheduleMeta {
  isGuest: boolean;
  rsvpOpen: boolean;
  rsvpDeadlineDate: string | null;
  rsvpFormattedDeadline: string | null;
  timezone: string;
  rsvpClosedMessage: string;
  showAddToCalendar: boolean;
}

interface GuestBootstrapAddress {
  addressLine1: string;
  addressLine2: string;
  city: string;
  state: string;
  zipCode: string;
  country: string;
}

export interface GuestBootstrapHouseholdMember {
  id: string;
  fullName: string;
  firstName: string;
  lastName: string;
  role: 'PRIMARY' | 'PARTNER' | 'CHILD' | 'PLUS_ONE';
  email: string | null;
  phone: string | null;
  dietaryNotes: string | null;
  tags: string[];
  displayOrder: number;
  seatNumber: number | null;
}

export interface GuestScheduleBootstrapSnapshot {
  events: ScheduleEventWithRsvp[];
  plusOneAllocations: number | null;
  savedPlusOneNames: string[];
  rsvpOpen: boolean;
  rsvpDeadlineDate: string | null;
  rsvpFormattedDeadline: string | null;
  timezone: string;
  rsvpClosedMessage: string | null;
  showAddToCalendar: boolean;
}

export interface GuestWorkspaceBootstrapSnapshot {
  address: GuestBootstrapAddress;
  householdName: string;
  members: GuestBootstrapHouseholdMember[];
  rsvpDraft: RsvpDraftData | null;
  schedule: GuestScheduleBootstrapSnapshot;
}

export interface HomepageScheduleSessionSnapshot {
  isGuest: boolean;
  invitationCode: string | null;
  guestName: string | null;
  householdName: string | null;
  members: GuestBootstrapHouseholdMember[];
  rsvpDraft: RsvpDraftData | null;
  schedule: GuestScheduleBootstrapSnapshot | null;
  address?: GuestBootstrapAddress | null;
  hasPasscodeSession?: boolean;
}

export function isBootstrapFlagEnabled(rawValue: string | null | undefined): boolean {
  if (!rawValue) return false;
  const normalized = rawValue.trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
}
