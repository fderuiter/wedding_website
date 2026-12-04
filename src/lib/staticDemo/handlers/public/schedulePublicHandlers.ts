import { isFeatureEnabled } from '@/lib/modules';
import { extractRsvpDraft } from '@/utils/rsvpPrompts';
import { getActiveAppConfig } from '../../dtoMappers';
import { buildSubEventIcs } from '../../exporters';
import {
  binaryResponse,
  errorJson,
  wrapMiddlewareJson,
} from '../../responseHelpers';
import type { NormalizedDemoRequest, StaticDemoStore } from '../../types';
import {
  buildStaticDemoScheduleForInvite,
  resolveActiveInvitation,
  resolveAuthenticatedGuestInvitation,
} from './shared';

export async function handleSchedulePublicRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
): Promise<Response | null> {
  const { method, pathname } = req;

  if (pathname === '/api/schedule' && method === 'GET') {
    const snapshot = store.getSnapshot();
    const activeInvite = resolveActiveInvitation(snapshot);
    const authenticatedInvite = resolveAuthenticatedGuestInvitation(snapshot);
    const scheduleData = buildStaticDemoScheduleForInvite(snapshot, activeInvite);

    return wrapMiddlewareJson({
      success: true,
      data: scheduleData.eventsWithRsvp,
      isGuest: Boolean(snapshot.guestSession || activeInvite),
      invitationCode: authenticatedInvite?.code ?? null,
      guestName: activeInvite?.guestName ?? 'Alex & Jordan',
      householdName: activeInvite?.householdName ?? '',
      householdMembers: scheduleData.householdMembers,
      plusOneAllocations: activeInvite?.plusOneAllocations ?? 2,
      savedPlusOneNames: scheduleData.savedPlusOneNames,
      rsvpDraft: activeInvite ? extractRsvpDraft(activeInvite.extraFields) : null,
      rsvpOpen: scheduleData.rsvpOpen,
      rsvpDeadlineDate: scheduleData.rsvpDeadlineDate,
      rsvpFormattedDeadline: scheduleData.rsvpFormattedDeadline,
      timezone: scheduleData.timezone,
      rsvpClosedMessage: scheduleData.rsvpClosedMessage,
      showAddToCalendar: scheduleData.showAddToCalendar,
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
