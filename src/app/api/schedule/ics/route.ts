import { NextRequest, NextResponse } from 'next/server';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { subEventService } from '@/features/sub-events';
import { getAppConfig } from '@/lib/config';
import {
  isCalendarExportEnabled,
  isScheduleEventAttending,
  mapScheduleEventToCalendarEvent,
  validateScheduleEventWindow,
  type CalendarEvent,
} from '@/utils/calendar';
import { createMultiEventIcsFile } from '@/utils/calendarIcs';
import { ApiError } from '@/utils/ApiError';

export const GET = withApiMiddleware(async (request: NextRequest) => {
  const rawScope = request.nextUrl.searchParams.get('scope')?.trim().toLowerCase() || 'all';
  if (rawScope !== 'all' && rawScope !== 'attending') {
    throw new ApiError(400, 'Invalid scope parameter. Expected "all" or "attending".');
  }

  const config = await getAppConfig();
  if (!isCalendarExportEnabled(config)) {
    throw new ApiError(404, 'Calendar exports are disabled.');
  }

  const session = await getGuestInviteSession(request);
  if (rawScope === 'attending' && !session?.code) {
    throw new ApiError(401, 'Sign in with your invitation code to export your attending events.');
  }

  const scheduleEvents = await subEventService.getScheduleForGuest(session?.code);
  const scopedEvents =
    rawScope === 'attending'
      ? scheduleEvents.filter((event) => isScheduleEventAttending(event.userRsvp))
      : scheduleEvents;

  const timezone = config?.timezone || 'UTC';
  const calendarEvents: CalendarEvent[] = [];

  for (const event of scopedEvents) {
    if (!validateScheduleEventWindow(event.startTime, event.endTime).valid) {
      continue;
    }
    const calendarEvent = mapScheduleEventToCalendarEvent(event, timezone);
    if (calendarEvent) {
      calendarEvents.push(calendarEvent);
    }
  }

  if (calendarEvents.length === 0) {
    throw new ApiError(
      422,
      rawScope === 'attending'
        ? 'No confirmed attending events with scheduled times are available to export.'
        : 'Calendar export is unavailable until at least one event has a scheduled start time.'
    );
  }

  const icsContent = createMultiEventIcsFile(calendarEvents);
  if (!icsContent) {
    throw new ApiError(500, 'Failed to generate calendar itinerary.');
  }

  const filename =
    rawScope === 'attending' ? 'my-attending-events.ics' : 'wedding-schedule.ics';

  return new NextResponse(icsContent, {
    status: 200,
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  });
});
