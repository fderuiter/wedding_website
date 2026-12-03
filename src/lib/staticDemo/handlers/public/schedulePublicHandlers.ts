import { isFeatureEnabled } from '@/lib/modules';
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
import { buildSubEventIcs } from '../../exporters';
import {
  binaryResponse,
  errorJson,
  wrapMiddlewareJson,
} from '../../responseHelpers';
import type { NormalizedDemoRequest, StaticDemoStore } from '../../types';
import { resolveActiveInvitation } from './shared';

export async function handleSchedulePublicRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
): Promise<Response | null> {
  const { method, pathname } = req;

  if (pathname === '/api/schedule' && method === 'GET') {
    const snapshot = store.getSnapshot();
    const config = getActiveAppConfig(snapshot);
    const activeInvite = resolveActiveInvitation(snapshot);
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

    return wrapMiddlewareJson({
      success: true,
      data: eventsWithRsvp,
      isGuest: Boolean(snapshot.guestSession || activeInvite),
      guestName: activeInvite?.guestName ?? 'Alex & Jordan',
      householdName: activeInvite?.householdName ?? '',
      householdMembers,
      plusOneAllocations: activeInvite?.plusOneAllocations ?? 2,
      savedPlusOneNames,
      rsvpDraft: activeInvite ? extractRsvpDraft(activeInvite.extraFields) : null,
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
    });
  }

  const icsMatch = pathname.match(/^\/api\/schedule\/([^/]+)\/ics$/);
  if (icsMatch && method === 'GET') {
    const eventId = decodeURIComponent(icsMatch[1]);
    const snapshot = store.getSnapshot();
    const config = getActiveAppConfig(snapshot);
    const calendarEnabled =
      (config.showAddToCalendar !== false) &&
      isFeatureEnabled('addToCalendar', config.modules);
    if (!calendarEnabled) {
      return errorJson(404, 'Calendar exports are disabled.');
    }
    const subEvent = snapshot.subEvent.find((e) => e.id === eventId);
    if (!subEvent) {
      return errorJson(404, 'Schedule event not found');
    }
    const builtIcs = buildSubEventIcs(subEvent, config);
    if (!builtIcs) {
      return errorJson(422, 'Calendar export is unavailable until a start time is scheduled.');
    }
    const { filename, content } = builtIcs;
    return binaryResponse(content, 'text/calendar; charset=utf-8', {
      'Content-Disposition': `attachment; filename="${filename}"`,
    });
  }

  return null;
}
