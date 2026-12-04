import { isFeatureEnabled } from '@/lib/modules';
import type { GuestWorkspaceBootstrapSnapshot } from '@/types/guestBootstrap';
import { normalizePartyTags } from '@/utils/invitationValidation';
import {
  extractRsvpDraft,
  isPlaceholderPlusOneName,
  type CustomRsvpQuestionDTO,
  type MealOptionDTO,
} from '@/utils/rsvpPrompts';
import {
  getActiveAppConfig,
  getOrderedDemoHouseholdMembers,
} from '../../dtoMappers';
import type { DemoInvitationCodeRecord, StaticDemoSnapshot } from '../../types';

export function hasUnpromotedAddressCollectionTag(partyTags: unknown): boolean {
  return normalizePartyTags(partyTags).includes('address-collection');
}

export function resolveActiveInvitation(
  snapshot: StaticDemoSnapshot,
): DemoInvitationCodeRecord | null {
  if (snapshot.guestSession?.code) {
    const exact = snapshot.invitationCode.find(
      (inv) => inv.code.toUpperCase() === snapshot.guestSession?.code.toUpperCase(),
    );
    if (exact) {
      return hasUnpromotedAddressCollectionTag(exact.partyTags) ? null : exact;
    }
  }
  return (
    snapshot.invitationCode.find(
      (inv) => !inv.isSample && !hasUnpromotedAddressCollectionTag(inv.partyTags),
    ) ??
    snapshot.invitationCode.find(
      (inv) => !hasUnpromotedAddressCollectionTag(inv.partyTags),
    ) ??
    null
  );
}

export function resolveAuthenticatedGuestInvitation(
  snapshot: StaticDemoSnapshot,
): DemoInvitationCodeRecord | null {
  if (!snapshot.guestSession || snapshot.guestSession.sessionType !== 'invite') {
    return null;
  }
  const code = snapshot.guestSession.code?.trim();
  if (!code) return null;
  const exact = snapshot.invitationCode.find(
    (inv) => inv.code.toUpperCase() === code.toUpperCase(),
  );
  if (!exact || hasUnpromotedAddressCollectionTag(exact.partyTags)) {
    return null;
  }
  return exact;
}

export function buildStaticDemoScheduleForInvite(
  snapshot: StaticDemoSnapshot,
  activeInvite: DemoInvitationCodeRecord | null,
) {
  const config = getActiveAppConfig(snapshot);
  const sortedEvents = [...snapshot.subEvent].sort((a, b) => {
    const timeA = a.startTime ? new Date(a.startTime).getTime() : Number.POSITIVE_INFINITY;
    const timeB = b.startTime ? new Date(b.startTime).getTime() : Number.POSITIVE_INFINITY;
    const safeA = Number.isNaN(timeA) ? Number.POSITIVE_INFINITY : timeA;
    const safeB = Number.isNaN(timeB) ? Number.POSITIVE_INFINITY : timeB;
    if (safeA !== safeB) return safeA - safeB;
    return a.id.localeCompare(b.id);
  });

  const visibleEvents = sortedEvents.filter((event) => {
    if (!event.isPrivate) return true;
    if (!activeInvite) return false;
    return snapshot.subEventAccess.some(
      (acc) =>
        acc.subEventId === event.id && acc.invitationCodeId === activeInvite.id,
    );
  });

  const householdMembers = activeInvite
    ? getOrderedDemoHouseholdMembers(snapshot, activeInvite)
    : [];
  const memberById = new Map(householdMembers.map((m) => [m.id, m]));

  const eventsWithRsvp = visibleEvents.map((event) => {
    const existingRsvp = activeInvite
      ? snapshot.subEventRsvp.find(
        (r) =>
          r.subEventId === event.id && r.invitationCodeId === activeInvite.id,
      )
      : null;
    const mealOptions: MealOptionDTO[] = Array.isArray(event.mealOptions)
      ? event.mealOptions
      : [];
    const customQuestions: CustomRsvpQuestionDTO[] = Array.isArray(
      event.customQuestions,
    )
      ? event.customQuestions
      : [];
    const memberRsvps = existingRsvp
      ? (snapshot.subEventMemberRsvp ?? [])
        .filter((mr) => mr.subEventRsvpId === existingRsvp.id)
        .map((mr) => ({
          ...mr,
          member: memberById.get(mr.householdMemberId) ?? undefined,
        }))
      : [];

    return {
      ...event,
      mealOptions,
      customQuestions,
      userRsvp: existingRsvp
        ? {
          status: existingRsvp.status,
          plusOneCount: existingRsvp.plusOneCount,
          dietaryNotes: existingRsvp.dietaryNotes ?? '',
          mealSelections: existingRsvp.mealSelections ?? [],
          customAnswers: existingRsvp.customAnswers ?? {},
          plusOneNames: existingRsvp.plusOneNames ?? [],
          memberRsvps,
        }
        : {
          status: 'pending',
          plusOneCount: 0,
          dietaryNotes: activeInvite?.dietaryNotes ?? '',
          mealSelections: [],
          customAnswers: {},
          plusOneNames: [],
          memberRsvps: [],
        },
    };
  });

  const secondaryMemberNames = householdMembers
    .filter((m) => m.role !== 'PRIMARY')
    .map((m) => m.fullName.trim())
    .filter((n) => Boolean(n) && !isPlaceholderPlusOneName(n));
  const combinedFallbackName = [
    activeInvite?.plusOneFirstName,
    activeInvite?.plusOneLastName,
  ]
    .filter(Boolean)
    .join(' ')
    .trim();
  const savedPlusOneNames =
    secondaryMemberNames.length > 0
      ? secondaryMemberNames
      : combinedFallbackName && !isPlaceholderPlusOneName(combinedFallbackName)
        ? [combinedFallbackName]
        : [];

  return {
    config,
    householdMembers,
    eventsWithRsvp,
    savedPlusOneNames,
    rsvpOpen: config.rsvpOpen !== false,
    rsvpDeadlineDate: config.rsvpDeadlineDate || null,
    rsvpFormattedDeadline: config.rsvpDeadlineDate
      ? config.rsvpDeadlineDate.slice(0, 10)
      : null,
    timezone: config.timezone || 'America/Chicago',
    rsvpClosedMessage:
      config.rsvpClosedMessage ||
      'Online RSVPs are now closed. Please contact the hosts directly if your plans or dietary needs have changed.',
    showAddToCalendar:
      (config.showAddToCalendar !== false) &&
      isFeatureEnabled('addToCalendar', config.modules),
  };
}

export function buildStaticDemoGuestBootstrap(
  snapshot: StaticDemoSnapshot,
  invite: DemoInvitationCodeRecord,
): GuestWorkspaceBootstrapSnapshot {
  const scheduleData = buildStaticDemoScheduleForInvite(snapshot, invite);
  return {
    address: {
      addressLine1: invite.addressLine1 || '',
      addressLine2: invite.addressLine2 || '',
      city: invite.city || '',
      state: invite.state || '',
      zipCode: invite.zipCode || '',
      country: invite.country || '',
    },
    householdName: invite.householdName || '',
    members: scheduleData.householdMembers.map((member, idx) => ({
      id: member.id,
      fullName: member.fullName,
      firstName: member.firstName ?? '',
      lastName: member.lastName ?? '',
      role: member.role,
      email: member.email ?? null,
      phone: member.phone ?? null,
      dietaryNotes: member.dietaryNotes ?? null,
      tags: Array.isArray(member.tags) ? member.tags : [],
      displayOrder: typeof member.displayOrder === 'number' ? member.displayOrder : idx,
      seatNumber: member.seatNumber ?? null,
    })),
    rsvpDraft: extractRsvpDraft(invite.extraFields),
    schedule: {
      events:
        scheduleData.eventsWithRsvp as unknown as GuestWorkspaceBootstrapSnapshot['schedule']['events'],
      plusOneAllocations: invite.plusOneAllocations ?? 0,
      savedPlusOneNames: scheduleData.savedPlusOneNames,
      rsvpOpen: scheduleData.rsvpOpen,
      rsvpDeadlineDate: scheduleData.rsvpDeadlineDate,
      rsvpFormattedDeadline: scheduleData.rsvpFormattedDeadline,
      timezone: scheduleData.timezone,
      rsvpClosedMessage: scheduleData.rsvpClosedMessage,
      showAddToCalendar: scheduleData.showAddToCalendar,
    },
  };
}
