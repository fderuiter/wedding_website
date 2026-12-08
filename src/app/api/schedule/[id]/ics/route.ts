import { NextRequest, NextResponse } from 'next/server';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { subEventService } from '@/features/sub-events';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { formatScheduleEventToCalendarEvent } from '@/utils/calendar';
import { createIcsFile } from '@/utils/calendarIcs';
import { joinEventLocations } from '@/utils/maps';
import { ApiError } from '@/utils/ApiError';

export const GET = withApiMiddleware(
  async (request: NextRequest, { params }: { params: Promise<{ id: string }> | { id: string } }) => {
    const resolvedParams = await Promise.resolve(params);
    const id = resolvedParams?.id;

    if (!id || typeof id !== 'string' || !id.trim()) {
      throw new ApiError(404, 'Sub-event ID is required.');
    }

    const config = await getAppConfig();
    if (
      config?.showAddToCalendar === false ||
      !isFeatureEnabled('addToCalendar', config?.modules)
    ) {
      throw new ApiError(404, 'Calendar exports are disabled.');
    }

    const session = await getGuestInviteSession(request);
    const event = await subEventService.getSubEventByIdForGuest(id.trim(), session?.code);
    const timezone = config?.timezone || 'UTC';

    const rawStartTime = event.startTime ? String(event.startTime).trim() : '';
    const parsedStart = rawStartTime ? new Date(rawStartTime) : null;
    if (!parsedStart || Number.isNaN(parsedStart.getTime())) {
      throw new ApiError(422, 'Calendar export is unavailable until a start time is scheduled.');
    }

    const rawEndTime = event.endTime ? String(event.endTime).trim() : '';
    if (rawEndTime) {
      const parsedEnd = new Date(rawEndTime);
      if (Number.isNaN(parsedEnd.getTime()) || parsedEnd.getTime() < parsedStart.getTime()) {
        throw new ApiError(422, 'Calendar export has an invalid end time.');
      }
    }

    const combinedLocation = joinEventLocations(event.locationName, event.location);
    const calendarEvent = formatScheduleEventToCalendarEvent(
      {
        id: event.id,
        title: event.title,
        startTime: rawStartTime,
        endTime: rawEndTime || undefined,
        locationName: event.locationName || undefined,
        location: event.location || combinedLocation || undefined,
        attireRules: event.attireRules || undefined,
        description: event.description || undefined,
      },
      undefined,
      timezone
    );

    if (!calendarEvent) {
      throw new ApiError(422, 'Calendar export is unavailable until a start time is scheduled.');
    }

    const icsContent = createIcsFile(calendarEvent);
    if (!icsContent) {
      throw new ApiError(500, 'Failed to generate calendar event');
    }

    const cleanTitle = (event.title || 'event').replace(/["\r\n\t]/g, '').trim() || 'event';

    return new NextResponse(icsContent, {
      status: 200,
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': `attachment; filename="${cleanTitle}.ics"`,
      },
    });
  }
);
