import {
  isCalendarExportEnabled,
  mapScheduleEventToCalendarEvent,
  sanitizeIcsFilename,
  validateScheduleEventWindow,
  type CalendarEvent,
} from '@/utils/calendar';
import { createIcsFile, createMultiEventIcsFile } from '@/utils/calendarIcs';
import type {
  DemoAppConfigRecord,
  DemoSubEventRecord,
} from './types';

export function buildSubEventIcs(
  event: DemoSubEventRecord,
  config?: DemoAppConfigRecord,
): { filename: string; content: string } | null {
  if (!isCalendarExportEnabled(config)) {
    return null;
  }

  if (!validateScheduleEventWindow(event.startTime, event.endTime).valid) {
    return null;
  }

  const calendarEvent = mapScheduleEventToCalendarEvent(
    event,
    config?.timezone || 'UTC',
  );
  if (!calendarEvent) {
    return null;
  }

  const icsContent =
    createIcsFile(calendarEvent) ||
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Wedding Showcase//EN',
      'BEGIN:VEVENT',
      `UID:${event.id}@wedding.showcase`,
      `SUMMARY:${event.title}`,
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
  const cleanTitle = sanitizeIcsFilename(event.title);
  return {
    filename: `${cleanTitle}.ics`,
    content: icsContent,
  };
}

export function buildMultiSubEventIcs(
  events: DemoSubEventRecord[],
  config?: DemoAppConfigRecord,
  filename = 'wedding-schedule.ics',
): { filename: string; content: string } | null {
  if (!isCalendarExportEnabled(config)) {
    return null;
  }

  const timezone = config?.timezone || 'UTC';
  const calendarEvents: CalendarEvent[] = [];

  for (const event of events) {
    if (!validateScheduleEventWindow(event.startTime, event.endTime).valid) {
      continue;
    }
    const calendarEvent = mapScheduleEventToCalendarEvent(event, timezone);
    if (calendarEvent) {
      calendarEvents.push(calendarEvent);
    }
  }

  if (calendarEvents.length === 0) {
    return null;
  }

  const icsContent = createMultiEventIcsFile(calendarEvents);
  if (!icsContent) {
    return null;
  }

  return {
    filename,
    content: icsContent,
  };
}
