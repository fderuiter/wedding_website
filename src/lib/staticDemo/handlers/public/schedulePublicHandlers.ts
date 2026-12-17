import {
  isCalendarExportEnabled,
  isScheduleEventAttending,
  validateScheduleEventWindow,
} from '@/utils/calendar';
import { extractRsvpDraft } from '@/utils/rsvpPrompts';
import { getActiveAppConfig } from '../../dtoMappers';
import { buildMultiSubEventIcs, buildSubEventIcs } from '../../calendarExporters';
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
      isGuest: Boolean(authenticatedInvite),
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

  if (pathname === '/api/schedule/ics' && method === 'GET') {
    const rawScope = req.searchParams.get('scope')?.trim().toLowerCase() || 'all';
    if (rawScope !== 'all' && rawScope !== 'attending') {
      return errorJson(400, 'Invalid scope parameter. Expected "all" or "attending".');
    }

    const snapshot = store.getSnapshot();
    const config = getActiveAppConfig(snapshot);
    if (!isCalendarExportEnabled(config)) {
      return errorJson(404, 'Calendar exports are disabled.');
    }

    const authenticatedInvite = resolveAuthenticatedGuestInvitation(snapshot);
    if (rawScope === 'attending' && !authenticatedInvite) {
      return errorJson(401, 'Sign in with your invitation code to export your attending events.');
    }

    const scheduleData = buildStaticDemoScheduleForInvite(snapshot, authenticatedInvite);
    const scopedEvents =
      rawScope === 'attending'
        ? scheduleData.eventsWithRsvp.filter((evt) => isScheduleEventAttending(evt.userRsvp))
        : scheduleData.eventsWithRsvp;

    const filename =
      rawScope === 'attending' ? 'my-attending-events.ics' : 'wedding-schedule.ics';
    const builtIcs = buildMultiSubEventIcs(scopedEvents, config, filename);
    if (!builtIcs) {
      return errorJson(
        422,
        rawScope === 'attending'
          ? 'No confirmed attending events with scheduled times are available to export.'
          : 'Calendar export is unavailable until at least one event has a scheduled start time.',
      );
    }

    return binaryResponse(builtIcs.content, 'text/calendar; charset=utf-8', {
      'Content-Disposition': `attachment; filename="${builtIcs.filename}"`,
    });
  }

  const icsMatch = pathname.match(/^\/api\/schedule\/([^/]+)\/ics$/);
  if (icsMatch && method === 'GET') {
    const eventId = decodeURIComponent(icsMatch[1]);
    const snapshot = store.getSnapshot();
    const config = getActiveAppConfig(snapshot);
    if (!isCalendarExportEnabled(config)) {
      return errorJson(404, 'Calendar exports are disabled.');
    }
    const authenticatedInvite = resolveAuthenticatedGuestInvitation(snapshot);
    const scheduleData = buildStaticDemoScheduleForInvite(snapshot, authenticatedInvite);
    const subEvent = scheduleData.eventsWithRsvp.find((e) => e.id === eventId);
    if (!subEvent) {
      return errorJson(404, 'Schedule event not found.');
    }
    const windowValidation = validateScheduleEventWindow(subEvent.startTime, subEvent.endTime);
    if (!windowValidation.valid) {
      return errorJson(
        422,
        windowValidation.reason === 'invalid_end'
          ? 'Calendar export has an invalid end time.'
          : 'Calendar export is unavailable until a start time is scheduled.',
      );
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
