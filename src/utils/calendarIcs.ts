import { createEvent, createEvents, type EventAttributes } from 'ics';
import { buildVTimezoneBlock, type CalendarEvent } from './calendar';

/**
 * Formats a date and time string into a tuple of numbers for the 'ics' library.
 * @param {string} date - The date string in 'YYYY-MM-DD' format.
 * @param {string} time - The time string in 'HH:MM' format.
 * @returns {[number, number, number, number, number]} A tuple representing [year, month, day, hours, minutes].
 */
function formatDateTuple(date: string, time: string): [number, number, number, number, number] {
  const [year, month, day] = date.split('-').map(Number);
  const [hours, minutes] = time.split(':').map(Number);
  return [year, month, day, hours, minutes];
}

function buildDeterministicEventUid(event: CalendarEvent): string {
  const rawId = typeof event.id === 'string' ? event.id.trim() : '';
  if (rawId) {
    const safeId = rawId.replace(/[^A-Za-z0-9._-]/g, '-');
    return `${safeId}@wedding-schedule.ics`;
  }
  const fallbackSlug = `${event.name}-${event.startDate}-${event.startTime}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'wedding-event';
  return `${fallbackSlug}@wedding-schedule.ics`;
}

function toIcsEventAttributes(event: CalendarEvent): EventAttributes {
  return {
    uid: buildDeterministicEventUid(event),
    title: event.name,
    description: event.description,
    location: event.location,
    start: formatDateTuple(event.startDate, event.startTime),
    end: formatDateTuple(event.endDate, event.endTime),
    startOutputType: 'local',
    endOutputType: 'local',
  };
}

/**
 * Creates an ICS file string for an event.
 * ICS is a universal calendar file format compatible with Apple Calendar, Outlook, and others.
 * Prepends standard RFC 5545 VTIMEZONE block for full compatibility with Google Calendar and other calendar clients.
 * @param {CalendarEvent} event - The event object.
 * @returns {string} The generated ICS file content as a string.
 */
export function createIcsFile(event: CalendarEvent): string {
  const icsEvent = toIcsEventAttributes(event);

  const { error, value } = createEvent(icsEvent);

  if (error) {
    console.error(error);
    return '';
  }

  let icsContent = value || '';
  if (event.timeZone) {
    icsContent = icsContent
      .replace('DTSTART:', `DTSTART;TZID=${event.timeZone}:`)
      .replace('DTEND:', `DTEND;TZID=${event.timeZone}:`);

    const vtimezoneBlock = buildVTimezoneBlock(event.timeZone, event.startDate, event.startTime);
    icsContent = icsContent.replace('BEGIN:VEVENT', `${vtimezoneBlock}\r\nBEGIN:VEVENT`);
  }

  return icsContent;
}

/**
 * Creates a single RFC 5545 VCALENDAR file string containing multiple VEVENT blocks.
 * Assigns a deterministic UID per event, attaches TZID parameters to every DTSTART/DTEND,
 * and prepends one deduplicated VTIMEZONE block per unique time zone before the first VEVENT.
 * @param {CalendarEvent[]} events - Ordered list of calendar events to include.
 * @returns {string} The generated multi-event ICS file content, or an empty string if none.
 */
export function createMultiEventIcsFile(events: CalendarEvent[]): string {
  if (!Array.isArray(events) || events.length === 0) {
    return '';
  }

  const icsEvents: EventAttributes[] = events.map(toIcsEventAttributes);
  const { error, value } = createEvents(icsEvents);

  if (error || !value) {
    if (error) {
      console.error(error);
    }
    return '';
  }

  let eventIndex = 0;
  let icsContent = value.replace(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g, (block) => {
    const sourceEvent = events[eventIndex];
    eventIndex += 1;
    if (!sourceEvent?.timeZone) {
      return block;
    }
    return block
      .replace('DTSTART:', `DTSTART;TZID=${sourceEvent.timeZone}:`)
      .replace('DTEND:', `DTEND;TZID=${sourceEvent.timeZone}:`);
  });

  const uniqueTimeZones = new Map<string, { startDate: string; startTime: string }>();
  for (const event of events) {
    if (event.timeZone && !uniqueTimeZones.has(event.timeZone)) {
      uniqueTimeZones.set(event.timeZone, {
        startDate: event.startDate,
        startTime: event.startTime,
      });
    }
  }

  if (uniqueTimeZones.size > 0) {
    const vtimezoneBlocks = Array.from(uniqueTimeZones.entries())
      .map(([tz, ref]) => buildVTimezoneBlock(tz, ref.startDate, ref.startTime))
      .join('\r\n');
    icsContent = icsContent.replace('BEGIN:VEVENT', `${vtimezoneBlocks}\r\nBEGIN:VEVENT`);
  }

  return icsContent;
}
