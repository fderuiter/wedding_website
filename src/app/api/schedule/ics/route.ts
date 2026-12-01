import { NextRequest, NextResponse } from 'next/server';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { subEventService } from '@/features/sub-events';
import { getAppConfig } from '@/lib/config';
import {
  createMultiEventIcsFile,
  formatScheduleEventToCalendarEvent,
  isCalendarExportEnabled,
} from '@/utils/calendar';
import { joinEventLocations } from '@/utils/maps';
import { extractVenueDateAndTime } from '@/utils/venueDateTime';
import { ApiError } from '@/utils/ApiError';

export const GET = withApiMiddleware(async (request: NextRequest) => {
  const config = await getAppConfig();
  if (!isCalendarExportEnabled(config)) {
    throw new ApiError(404, 'Calendar export is disabled.');
  }

  const session = await getGuestInviteSession(request);
  const schedule = await subEventService.getScheduleForGuest(session?.code);
  const timezone = config?.timezone || 'UTC';
  const defaultDateStr =
    extractVenueDateAndTime(config?.weddingDate, timezone).date || undefined;

  const calendarEvents = (schedule || []).map((event) => {
    const combinedLocation = joinEventLocations(event.locationName, event.location);
    return formatScheduleEventToCalendarEvent(
      {
        id: event.id,
        title: event.title,
        startTime: event.startTime ? String(event.startTime) : undefined,
        endTime: event.endTime ? String(event.endTime) : undefined,
        locationName: event.locationName || undefined,
        location: event.location || combinedLocation || undefined,
        attireRules: event.attireRules || undefined,
        description: event.description || undefined,
      },
      defaultDateStr,
      timezone
    );
  });

  const icsContent = createMultiEventIcsFile(calendarEvents);
  if (!icsContent) {
    throw new ApiError(500, 'Failed to generate calendar events');
  }

  return new NextResponse(icsContent, {
    status: 200,
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'attachment; filename="wedding-weekend-schedule.ics"',
    },
  });
});
