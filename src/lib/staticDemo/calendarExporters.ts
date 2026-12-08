import {
  formatScheduleEventToCalendarEvent,
  isValidScheduleEventWindow,
  type CalendarEvent,
} from '@/utils/calendar';
import { createIcsFile, createMultiEventIcsFile } from '@/utils/calendarIcs';
import { isFeatureEnabled } from '@/lib/modules';
import type {
  DemoAppConfigRecord,
  DemoSubEventRecord,
} from './types';

export function buildSubEventIcs(
  event: DemoSubEventRecord,
  config?: DemoAppConfigRecord,
): { filename: string; content: string } | null {
  if (
    config &&
    (config.showAddToCalendar === false || !isFeatureEnabled('addToCalendar', config.modules))
  ) {
    return null;
  }

  const rawStart = typeof event.startTime === 'string' ? event.startTime.trim() : '';
  const parsedStart = rawStart ? new Date(rawStart) : null;
  if (!parsedStart || Number.isNaN(parsedStart.getTime())) {
    return null;
  }

  const rawEnd = typeof event.endTime === 'string' ? event.endTime.trim() : '';
  if (rawEnd) {
    const parsedEnd = new Date(rawEnd);
    if (Number.isNaN(parsedEnd.getTime()) || parsedEnd.getTime() < parsedStart.getTime()) {
      return null;
    }
  }

  const calendarEvent = formatScheduleEventToCalendarEvent(
    {
      id: event.id,
      title: event.title,
      startTime: rawStart,
      endTime: rawEnd || undefined,
      locationName: event.locationName || undefined,
      location: event.location || undefined,
      attireRules: event.attireRules || undefined,
      description: event.description || undefined,
    },
    undefined,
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
  const cleanTitle = (event.title || 'event').replace(/["\r\n\t]/g, '').trim() || 'event';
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
  if (
    config &&
    (config.showAddToCalendar === false || !isFeatureEnabled('addToCalendar', config.modules))
  ) {
    return null;
  }

  const timezone = config?.timezone || 'UTC';
  const calendarEvents: CalendarEvent[] = [];

  for (const event of events) {
    if (!isValidScheduleEventWindow(event.startTime, event.endTime)) {
      continue;
    }
    const rawStart = typeof event.startTime === 'string' ? event.startTime.trim() : '';
    const rawEnd = typeof event.endTime === 'string' ? event.endTime.trim() : '';
    const calendarEvent = formatScheduleEventToCalendarEvent(
      {
        id: event.id,
        title: event.title,
        startTime: rawStart,
        endTime: rawEnd || undefined,
        locationName: event.locationName || undefined,
        location: event.location || undefined,
        attireRules: event.attireRules || undefined,
        description: event.description || undefined,
      },
      undefined,
      timezone,
    );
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
