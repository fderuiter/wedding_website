import { isFeatureEnabled } from '@/lib/modules';
import type { GuestWorkspaceBootstrapSnapshot } from '@/types/guestBootstrap';
import {
  DEFAULT_RSVP_CLOSED_MESSAGE,
  evaluateRsvpCutoff,
} from '@/utils/rsvpDeadline';
import {
  extractRsvpDraft,
  isPlaceholderPlusOneName,
  normalizeCustomAnswers,
  normalizeCustomQuestions,
  normalizeMealOptions,
  normalizeMealSelections,
  normalizePlusOneNames,
} from '@/utils/rsvpPrompts';
import { normalizePartyTags } from '@/utils/invitationValidation';
import type { InvitationCodeDTO } from '@/features/registry';
import { buildDemoHouseholdMembersForGuest } from '../../demoSeed';
import {
  findDemoGuestByCode,
  getActiveArchetypeDataset,
  getEffectiveDemoSettings,
} from '../../demoStore';

const DEMO_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const SHARED_DEMO_PASSCODES = new Set(['WEDDING2026', 'DEMO2026', 'GUEST2026']);

export function generateDemoInvitationCode(length = 8): string {
  let code = '';
  for (let i = 0; i < length; i += 1) {
    code += DEMO_CODE_CHARS[Math.floor(Math.random() * DEMO_CODE_CHARS.length)];
  }
  return code;
}

export function isAddressCollectionOnly(partyTags: unknown): boolean {
  return normalizePartyTags(partyTags).includes('address-collection');
}

export function activeGuestCode(
  guest: InvitationCodeDTO | null | undefined,
  fallback: string,
): string {
  return guest?.code || fallback;
}

export function toClientRsvpStatus(
  status: string | undefined | null,
): 'attending' | 'declined' | 'pending' {
  const normalized = String(status ?? 'pending').trim().toLowerCase();
  if (normalized === 'attending') return 'attending';
  if (normalized === 'declined') return 'declined';
  return 'pending';
}

export function buildScheduleForGuest(invitationCode?: string | null) {
  const dataset = getActiveArchetypeDataset();
  const normalizedCode = typeof invitationCode === 'string' ? invitationCode.trim() : '';
  const matchedGuest = normalizedCode ? findDemoGuestByCode(normalizedCode) : null;

  const accessibleSubEvents = dataset.subEvents
    .filter((evt) => {
      if (!evt.isPrivate) return true;
      if (!matchedGuest) return false;
      return dataset.subEventAccess.some(
        (acc) => acc.subEventId === evt.id && acc.invitationCodeId === matchedGuest.id,
      );
    })
    .sort((a, b) => {
      const aTime = a.startTime ? new Date(a.startTime).getTime() : Number.POSITIVE_INFINITY;
      const bTime = b.startTime ? new Date(b.startTime).getTime() : Number.POSITIVE_INFINITY;
      const safeA = Number.isNaN(aTime) ? Number.POSITIVE_INFINITY : aTime;
      const safeB = Number.isNaN(bTime) ? Number.POSITIVE_INFINITY : bTime;
      return safeA - safeB;
    });

  const baseDietary = (matchedGuest?.dietaryNotes || '').trim();

  return accessibleSubEvents.map((evt) => {
    const rsvp = matchedGuest
      ? dataset.subEventRsvps.find(
        (entry) => entry.subEventId === evt.id && entry.invitationCodeId === matchedGuest.id,
      ) ?? null
      : null;

    const startIso =
      evt.startTime instanceof Date
        ? evt.startTime.toISOString()
        : typeof evt.startTime === 'string'
          ? evt.startTime
          : null;
    const endIso =
      evt.endTime instanceof Date
        ? evt.endTime.toISOString()
        : typeof evt.endTime === 'string'
          ? evt.endTime
          : null;

    const guestMembers = matchedGuest ? buildDemoHouseholdMembersForGuest(matchedGuest) : [];
    const userRsvp = rsvp
      ? {
        status: toClientRsvpStatus(rsvp.status),
        plusOneCount: rsvp.plusOneCount ?? 0,
        dietaryNotes: rsvp.dietaryNotes ?? '',
        mealSelections: normalizeMealSelections(rsvp.mealSelections),
        customAnswers: normalizeCustomAnswers(rsvp.customAnswers),
        plusOneNames: normalizePlusOneNames(rsvp.plusOneNames),
        memberRsvps:
          rsvp.memberRsvps && rsvp.memberRsvps.length > 0
            ? rsvp.memberRsvps.map((mr) => ({
              householdMemberId: mr.householdMemberId,
              status: mr.status,
              mealOptionId: mr.mealOptionId ?? null,
              dietaryNotes: mr.dietaryNotes ?? null,
            }))
            : guestMembers.map((m, mIdx) => {
              const clientStatus = toClientRsvpStatus(rsvp.status);
              const cap =
                clientStatus === 'attending' ? 1 + Math.max(0, rsvp.plusOneCount ?? 0) : 0;
              const mStatus =
                clientStatus === 'declined'
                  ? ('declined' as const)
                  : clientStatus === 'pending'
                    ? ('pending' as const)
                    : mIdx < cap
                      ? ('attending' as const)
                      : ('declined' as const);
              const normalizedMeals = normalizeMealSelections(rsvp.mealSelections);
              return {
                householdMemberId: m.id,
                status: mStatus,
                mealOptionId: mStatus === 'attending' ? (normalizedMeals[mIdx] ?? null) : null,
                dietaryNotes: mStatus === 'declined' ? null : (m.dietaryNotes ?? null),
              };
            }),
      }
      : matchedGuest && baseDietary
        ? {
          status: 'pending' as const,
          plusOneCount: 0,
          dietaryNotes: baseDietary,
        }
        : null;

    return {
      id: evt.id,
      title: evt.title,
      description: evt.description || '',
      startTime: startIso,
      endTime: endIso,
      locationName: evt.locationName || '',
      location: evt.location || '',
      category: evt.category || 'Wedding Weekend',
      isPrivate: Boolean(evt.isPrivate),
      isReadOnly: false,
      attireRules:
        'attireRules' in evt && typeof evt.attireRules === 'string' ? evt.attireRules : null,
      mealOptions: normalizeMealOptions(evt.mealOptions),
      customQuestions: normalizeCustomQuestions(evt.customQuestions),
      userRsvp,
    };
  });
}

export function buildDemoGuestBootstrap(
  matchedGuest: InvitationCodeDTO,
): GuestWorkspaceBootstrapSnapshot {
  const settings = getEffectiveDemoSettings();
  const cutoff = evaluateRsvpCutoff({
    rsvpOpen: Boolean(settings.rsvpOpen),
    rsvpDeadlineDate:
      typeof settings.rsvpDeadlineDate === 'string' ? settings.rsvpDeadlineDate : null,
    rsvpGracePeriodHours: Number(settings.rsvpGracePeriodHours ?? 0),
    rsvpClosedMessage:
      typeof settings.rsvpClosedMessage === 'string'
        ? settings.rsvpClosedMessage
        : DEFAULT_RSVP_CLOSED_MESSAGE,
    timezone: typeof settings.timezone === 'string' ? settings.timezone : 'America/Chicago',
  });
  const dataset = getActiveArchetypeDataset();
  const savedPlusOneNames = Array.from(
    new Set(
      dataset.subEventRsvps
        .filter((r) => r.invitationCodeId === matchedGuest.id)
        .flatMap((r) => r.plusOneNames || [])
        .filter((n) => Boolean(n) && !isPlaceholderPlusOneName(n)),
    ),
  );
  const events = buildScheduleForGuest(matchedGuest.code);
  const members = buildDemoHouseholdMembersForGuest(matchedGuest).map((member, idx) => ({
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
  }));

  return {
    address: {
      addressLine1: matchedGuest.addressLine1 || '',
      addressLine2: matchedGuest.addressLine2 || '',
      city: matchedGuest.city || '',
      state: matchedGuest.state || '',
      zipCode: matchedGuest.zipCode || '',
      country: matchedGuest.country || '',
    },
    householdName: matchedGuest.householdName || '',
    members,
    rsvpDraft: extractRsvpDraft(matchedGuest.extraFields),
    schedule: {
      events: events as unknown as GuestWorkspaceBootstrapSnapshot['schedule']['events'],
      plusOneAllocations: Math.max(0, matchedGuest.plusOneAllocations ?? 0),
      savedPlusOneNames,
      rsvpOpen: cutoff.isOpen,
      rsvpDeadlineDate: cutoff.deadlineDate,
      rsvpFormattedDeadline: cutoff.formattedDeadline,
      timezone: cutoff.timezone,
      rsvpClosedMessage: cutoff.closedMessage,
      showAddToCalendar:
        (settings.showAddToCalendar !== false) &&
        isFeatureEnabled('addToCalendar', settings.modules),
    },
  };
}
