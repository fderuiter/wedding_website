import { NextRequest, NextResponse } from 'next/server';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { subEventService } from '@/features/sub-events';
import { getAppConfig } from '@/lib/config';
import {
  isCalendarExportEnabled,
  mapScheduleEventToCalendarEvent,
  sanitizeIcsFilename,
  validateScheduleEventWindow,
} from '@/utils/calendar';
import { createIcsFile } from '@/utils/calendarIcs';
import { ApiError } from '@/utils/ApiError';

export const GET = withApiMiddleware(
  async (request: NextRequest, { params }: { params: Promise<{ id: string }> | { id: string } }) => {
    const resolvedParams = await Promise.resolve(params);
    const id = resolvedParams?.id;

    if (!id || typeof id !== 'string' || !id.trim()) {
      throw new ApiError(404, 'Sub-event ID is required.');
    }

    const config = await getAppConfig();
    if (!isCalendarExportEnabled(config)) {
      throw new ApiError(404, 'Calendar exports are disabled.');
    }

    const session = await getGuestInviteSession(request);
    const event = await subEventService.getSubEventByIdForGuest(id.trim(), session?.code);
    const timezone = config?.timezone || 'UTC';

    const windowValidation = validateScheduleEventWindow(event.startTime, event.endTime);
    if (!windowValidation.valid) {
      throw new ApiError(
        422,
        windowValidation.reason === 'invalid_end'
          ? 'Calendar export has an invalid end time.'
          : 'Calendar export is unavailable until a start time is scheduled.'
      );
    }

    const calendarEvent = mapScheduleEventToCalendarEvent(event, timezone);

    if (!calendarEvent) {
      throw new ApiError(422, 'Calendar export is unavailable until a start time is scheduled.');
    }

    const icsContent = createIcsFile(calendarEvent);
    if (!icsContent) {
      throw new ApiError(500, 'Failed to generate calendar event');
    }

    const cleanTitle = sanitizeIcsFilename(event.title);

    return new NextResponse(icsContent, {
      status: 200,
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': `attachment; filename="${cleanTitle}.ics"`,
      },
    });
  }
);
