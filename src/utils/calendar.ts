import { createEvent, createEvents, type EventAttributes } from 'ics';
import { joinEventLocations } from './maps';
import {
  getOffsetMinutesAtInstant,
  getZonedDateTimeParts,
  isValidCalendarDateParts,
  isValidIanaTimeZone,
  resolveIanaTimeZone,
  resolveZonedDateTimeInstant,
} from './zonedDateTime';

/**
 * @interface CalendarEvent
 * @description Defines the structure for a calendar event object.
 * @property {string} name - The name of the event.
 * @property {string} startDate - The start date of the event in YYYY-MM-DD format.
 * @property {string} startTime - The start time of the event in HH:MM format.
 * @property {string} endDate - The end date of the event in YYYY-MM-DD format.
 * @property {string} endTime - The end time of the event in HH:MM format.
 * @property {string} timeZone - The time zone of the event.
 * @property {string} location - The location of the event.
 * @property {string} description - A description of the event.
 */
export interface CalendarEvent {
  id?: string
  name: string
  startDate: string
  startTime: string
  endDate: string
  endTime: string
  timeZone: string
  location: string
  description: string
}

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

/**
 * Formats date and time into YYYYMMDDTHHMMSS string for calendar URLs.
 * @param {string} date - The date string in 'YYYY-MM-DD' format.
 * @param {string} time - The time string in 'HH:MM' format.
 * @returns {string} The formatted date-time string.
 */
function formatDateTimeForUrl(date: string, time: string): string {
  return `${date.replace(/-/g, '')}T${time.replace(/:/g, '')}00`;
}

/**
 * Helper function to build a calendar URL with query parameters.
 * @param {string} baseUrl - The base URL for the calendar service.
 * @param {Record<string, string>} params - A key-value map of query parameters.
 * @returns {string} The fully constructed URL.
 */
function buildCalendarUrl(baseUrl: string, params: Record<string, string>): string {
  const url = new URL(baseUrl);
  Object.entries(params).forEach(([key, value]) => {
    url.searchParams.set(key, value);
  });
  return url.toString();
}

/**
 * Formats a Date instance into localized YYYY-MM-DD and 24-hour HH:MM strings.
 */
function formatDateInTimeZone(date: Date, timeZone?: string): { date: string; time: string } {
  const validTimeZone = resolveIanaTimeZone(timeZone);
  const parts = getZonedDateTimeParts(date, validTimeZone);
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}

/**
 * Resolves a local YYYY-MM-DD and HH:MM(:SS) wall-clock timestamp in timeZone
 * into its corresponding UTC Date instant and UTC offset in minutes.
 */
function resolveLocalDateTime(
  date: string,
  time: string,
  timeZone?: string
): { instant: Date; offsetMinutes: number } | null {
  const dateParts = date.trim().split('-').map(Number);
  const timeParts = time.trim().split(':').map(Number);
  if (dateParts.length !== 3 || timeParts.length < 2 || timeParts.length > 3) {
    return null;
  }

  const [year, month, day] = dateParts;
  const [hour, minute, second = 0] = timeParts;
  if (!isValidCalendarDateParts(year, month, day)) {
    return null;
  }

  return resolveZonedDateTimeInstant(
    { year, month, day, hour, minute, second },
    timeZone
  );
}

/**
 * Formats an offset in minutes into ISO (±HH:MM) or RFC 5545 (±HHMM) notation.
 */
function formatUtcOffsetMinutes(offsetMinutes: number, withColon: boolean): string {
  const sign = offsetMinutes < 0 ? '-' : '+';
  const absMinutes = Math.abs(offsetMinutes);
  const hours = String(Math.floor(absMinutes / 60)).padStart(2, '0');
  const minutes = String(absMinutes % 60).padStart(2, '0');
  return withColon ? `${sign}${hours}:${minutes}` : `${sign}${hours}${minutes}`;
}

/**
 * Converts a structured schedule event node payload into a CalendarEvent interface.
 * Handles ISO timestamp parsing (e.g. 2026-06-20T15:00:00.000Z) or date/time parameters.
 */
export function formatScheduleEventToCalendarEvent(
  scheduleItem: {
    id?: string;
    title?: string;
    ceremonyTitle?: string;
    receptionTitle?: string;
    startTime?: string | null;
    endTime?: string | null;
    locationName?: string;
    location?: string;
    attireRules?: string;
    attire?: string;
    description?: string;
  },
  defaultDateStr?: string,
  timeZone: string = 'UTC'
): CalendarEvent | null {
  const resolvedTimeZone = resolveIanaTimeZone(timeZone);
  const name = scheduleItem.title || scheduleItem.ceremonyTitle || scheduleItem.receptionTitle || 'Wedding Event';
  const location = joinEventLocations(scheduleItem.locationName, scheduleItem.location);
  const attire = scheduleItem.attireRules || scheduleItem.attire || '';
  const rawDesc = scheduleItem.description || '';
  const description = attire ? `${rawDesc}${rawDesc ? ' | ' : ''}Attire: ${attire}` : rawDesc;

  const trimmedStart = typeof scheduleItem.startTime === 'string' ? scheduleItem.startTime.trim() : '';
  const parsedStart = trimmedStart ? new Date(trimmedStart) : null;
  const hasValidStart = Boolean(parsedStart && !isNaN(parsedStart.getTime()));
  const trimmedDefaultDate = typeof defaultDateStr === 'string' ? defaultDateStr.trim() : '';

  if (!hasValidStart && !trimmedDefaultDate) {
    return null;
  }

  let startDate = trimmedDefaultDate;
  let startTime = '12:00';
  let endDate = trimmedDefaultDate;
  let endTime = '13:00';

  if (hasValidStart && parsedStart) {
    const formattedStart = formatDateInTimeZone(parsedStart, resolvedTimeZone);
    startDate = formattedStart.date;
    startTime = formattedStart.time;
  }

  const trimmedEnd = typeof scheduleItem.endTime === 'string' ? scheduleItem.endTime.trim() : '';
  const parsedEnd = trimmedEnd ? new Date(trimmedEnd) : null;
  if (parsedEnd && !isNaN(parsedEnd.getTime())) {
    const formattedEnd = formatDateInTimeZone(parsedEnd, resolvedTimeZone);
    endDate = formattedEnd.date;
    endTime = formattedEnd.time;
  } else if (hasValidStart && parsedStart) {
    const defaultEnd = new Date(parsedStart.getTime() + 60 * 60 * 1000);
    const formattedEnd = formatDateInTimeZone(defaultEnd, resolvedTimeZone);
    endDate = formattedEnd.date;
    endTime = formattedEnd.time;
  }

  return {
    id: scheduleItem.id,
    name,
    startDate,
    startTime,
    endDate,
    endTime,
    timeZone: resolvedTimeZone,
    location,
    description,
  };
}

/**
 * Creates a URL to add an event to Google Calendar.
 * @param {CalendarEvent} event - The event object.
 * @returns {string} The generated Google Calendar URL.
 */
export function createGoogleCalendarLink(event: CalendarEvent): string {
  const start = formatDateTimeForUrl(event.startDate, event.startTime);
  const end = formatDateTimeForUrl(event.endDate, event.endTime);

  return buildCalendarUrl('https://calendar.google.com/calendar/render', {
    action: 'TEMPLATE',
    text: event.name,
    dates: `${start}/${end}`,
    ctz: event.timeZone,
    details: event.description,
    location: event.location,
  });
}

/**
 * Creates a URL to add an event to Yahoo Calendar.
 * @param {CalendarEvent} event - The event object.
 * @returns {string} The generated Yahoo Calendar URL.
 */
export function createYahooCalendarLink(event: CalendarEvent): string {
  const formatYahooUtcTimestamp = (date: string, time: string): string => {
    const resolved = resolveLocalDateTime(date, time, event.timeZone);
    if (!resolved) {
      return `${formatDateTimeForUrl(date, time)}Z`;
    }
    return resolved.instant.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  };

  const start = formatYahooUtcTimestamp(event.startDate, event.startTime);
  const end = formatYahooUtcTimestamp(event.endDate, event.endTime);

  return buildCalendarUrl('https://calendar.yahoo.com/', {
    v: '60',
    view: 'd',
    type: '20',
    title: event.name,
    st: start,
    et: end,
    desc: event.description,
    in_loc: event.location,
  });
}

/**
 * Creates a URL to add an event to Outlook.com Calendar.
 * @param {CalendarEvent} event - The event object.
 * @returns {string} The generated Outlook.com Calendar URL.
 */
export function createOutlookCalendarLink(event: CalendarEvent): string {
  const validTimeZone = resolveIanaTimeZone(event.timeZone);
  const formatIsoDateTime = (date: string, time: string) => {
    const resolved = resolveLocalDateTime(date, time, validTimeZone);
    if (!resolved) {
      return `${date}T${time}${time.length === 5 ? ':00' : ''}+00:00`;
    }
    const parts = getZonedDateTimeParts(resolved.instant, validTimeZone);
    const offset = formatUtcOffsetMinutes(resolved.offsetMinutes, true);
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${offset}`;
  };

  const start = formatIsoDateTime(event.startDate, event.startTime);
  const end = formatIsoDateTime(event.endDate, event.endTime);

  return buildCalendarUrl('https://outlook.live.com/calendar/0/deeplink/compose', {
    path: '/calendar/action/compose',
    rru: 'addevent',
    subject: event.name,
    startdt: start,
    enddt: end,
    body: event.description,
    location: event.location,
  });
}

/**
 * Calculates the formatted UTC offset (+HHMM or -HHMM) for a given timezone ID using Intl API,
 * anchored to the provided event date/time rather than the current system clock.
 * Falls back to +0000 if timezone is invalid or unrecognized.
 */
function getUtcOffset(
  timeZone: string,
  referenceDate?: string | Date,
  referenceTime: string = '12:00'
): string {
  if (!isValidIanaTimeZone(timeZone)) {
    return '+0000';
  }
  const trimmedTz = timeZone.trim();

  if (referenceDate instanceof Date) {
    if (!isNaN(referenceDate.getTime())) {
      return formatUtcOffsetMinutes(getOffsetMinutesAtInstant(referenceDate, trimmedTz), false);
    }
  } else if (typeof referenceDate === 'string' && referenceDate.trim()) {
    const trimmedDate = referenceDate.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmedDate)) {
      const resolved = resolveLocalDateTime(trimmedDate, referenceTime, trimmedTz);
      if (resolved) {
        return formatUtcOffsetMinutes(resolved.offsetMinutes, false);
      }
    } else {
      const parsed = new Date(trimmedDate);
      if (!isNaN(parsed.getTime())) {
        return formatUtcOffsetMinutes(getOffsetMinutesAtInstant(parsed, trimmedTz), false);
      }
    }
  }

  return formatUtcOffsetMinutes(getOffsetMinutesAtInstant(new Date(), trimmedTz), false);
}

/**
 * Generates RFC 5545 compliant VTIMEZONE component string for a given timezone ID.
 * Supports standard timezones (e.g. America/New_York, UTC) and falls back gracefully to
 * generic VTIMEZONE block definitions for unrecognized or custom timezones.
 * @param {string} timeZone - The timezone string.
 * @param {string | Date} [referenceDate] - Optional event date to anchor fallback DST offsets.
 * @param {string} [referenceTime] - Optional event wall time in HH:MM format.
 * @returns {string} Standard VTIMEZONE block string.
 */
export function buildVTimezoneBlock(
  timeZone: string,
  referenceDate?: string | Date,
  referenceTime: string = '12:00'
): string {
  const tz = timeZone.trim() || 'UTC';

  // Standard pre-defined timezone blocks for well-known timezones
  const knownBlocks: Record<string, string[]> = {
    'America/New_York': [
      'BEGIN:VTIMEZONE',
      'TZID:America/New_York',
      'BEGIN:DAYLIGHT',
      'DTSTART:19700308T020000',
      'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
      'TZOFFSETFROM:-0500',
      'TZOFFSETTO:-0400',
      'TZNAME:EDT',
      'END:DAYLIGHT',
      'BEGIN:STANDARD',
      'DTSTART:19701101T020000',
      'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
      'TZOFFSETFROM:-0400',
      'TZOFFSETTO:-0500',
      'TZNAME:EST',
      'END:STANDARD',
      'END:VTIMEZONE',
    ],
    'America/Chicago': [
      'BEGIN:VTIMEZONE',
      'TZID:America/Chicago',
      'BEGIN:DAYLIGHT',
      'DTSTART:19700308T020000',
      'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
      'TZOFFSETFROM:-0600',
      'TZOFFSETTO:-0500',
      'TZNAME:CDT',
      'END:DAYLIGHT',
      'BEGIN:STANDARD',
      'DTSTART:19701101T020000',
      'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
      'TZOFFSETFROM:-0500',
      'TZOFFSETTO:-0600',
      'TZNAME:CST',
      'END:STANDARD',
      'END:VTIMEZONE',
    ],
    'America/Denver': [
      'BEGIN:VTIMEZONE',
      'TZID:America/Denver',
      'BEGIN:DAYLIGHT',
      'DTSTART:19700308T020000',
      'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
      'TZOFFSETFROM:-0700',
      'TZOFFSETTO:-0600',
      'TZNAME:MDT',
      'END:DAYLIGHT',
      'BEGIN:STANDARD',
      'DTSTART:19701101T020000',
      'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
      'TZOFFSETFROM:-0600',
      'TZOFFSETTO:-0700',
      'TZNAME:MST',
      'END:STANDARD',
      'END:VTIMEZONE',
    ],
    'America/Los_Angeles': [
      'BEGIN:VTIMEZONE',
      'TZID:America/Los_Angeles',
      'BEGIN:DAYLIGHT',
      'DTSTART:19700308T020000',
      'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
      'TZOFFSETFROM:-0800',
      'TZOFFSETTO:-0700',
      'TZNAME:PDT',
      'END:DAYLIGHT',
      'BEGIN:STANDARD',
      'DTSTART:19701101T020000',
      'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
      'TZOFFSETFROM:-0700',
      'TZOFFSETTO:-0800',
      'TZNAME:PST',
      'END:STANDARD',
      'END:VTIMEZONE',
    ],
    'America/Phoenix': [
      'BEGIN:VTIMEZONE',
      'TZID:America/Phoenix',
      'BEGIN:STANDARD',
      'DTSTART:19700101T000000',
      'TZOFFSETFROM:-0700',
      'TZOFFSETTO:-0700',
      'TZNAME:MST',
      'END:STANDARD',
      'END:VTIMEZONE',
    ],
    'America/Anchorage': [
      'BEGIN:VTIMEZONE',
      'TZID:America/Anchorage',
      'BEGIN:DAYLIGHT',
      'DTSTART:19700308T020000',
      'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
      'TZOFFSETFROM:-0900',
      'TZOFFSETTO:-0800',
      'TZNAME:AKDT',
      'END:DAYLIGHT',
      'BEGIN:STANDARD',
      'DTSTART:19701101T020000',
      'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
      'TZOFFSETFROM:-0800',
      'TZOFFSETTO:-0900',
      'TZNAME:AKST',
      'END:STANDARD',
      'END:VTIMEZONE',
    ],
    'Pacific/Honolulu': [
      'BEGIN:VTIMEZONE',
      'TZID:Pacific/Honolulu',
      'BEGIN:STANDARD',
      'DTSTART:19700101T000000',
      'TZOFFSETFROM:-1000',
      'TZOFFSETTO:-1000',
      'TZNAME:HST',
      'END:STANDARD',
      'END:VTIMEZONE',
    ],
    'UTC': [
      'BEGIN:VTIMEZONE',
      'TZID:UTC',
      'BEGIN:STANDARD',
      'DTSTART:19700101T000000',
      'TZOFFSETFROM:+0000',
      'TZOFFSETTO:+0000',
      'TZNAME:UTC',
      'END:STANDARD',
      'END:VTIMEZONE',
    ],
    'GMT': [
      'BEGIN:VTIMEZONE',
      'TZID:GMT',
      'BEGIN:STANDARD',
      'DTSTART:19700101T000000',
      'TZOFFSETFROM:+0000',
      'TZOFFSETTO:+0000',
      'TZNAME:GMT',
      'END:STANDARD',
      'END:VTIMEZONE',
    ],
    'Europe/London': [
      'BEGIN:VTIMEZONE',
      'TZID:Europe/London',
      'BEGIN:DAYLIGHT',
      'DTSTART:19700329T010000',
      'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
      'TZOFFSETFROM:+0000',
      'TZOFFSETTO:+0100',
      'TZNAME:BST',
      'END:DAYLIGHT',
      'BEGIN:STANDARD',
      'DTSTART:19701025T020000',
      'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
      'TZOFFSETFROM:+0100',
      'TZOFFSETTO:+0000',
      'TZNAME:GMT',
      'END:STANDARD',
      'END:VTIMEZONE',
    ],
    'Europe/Paris': [
      'BEGIN:VTIMEZONE',
      'TZID:Europe/Paris',
      'BEGIN:DAYLIGHT',
      'DTSTART:19700329T020000',
      'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
      'TZOFFSETFROM:+0100',
      'TZOFFSETTO:+0200',
      'TZNAME:CEST',
      'END:DAYLIGHT',
      'BEGIN:STANDARD',
      'DTSTART:19701025T030000',
      'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
      'TZOFFSETFROM:+0200',
      'TZOFFSETTO:+0100',
      'TZNAME:CET',
      'END:STANDARD',
      'END:VTIMEZONE',
    ],
  };

  if (knownBlocks[tz]) {
    return knownBlocks[tz].join('\r\n');
  }

  // Fallback: Dynamically calculate offset using Intl.DateTimeFormat or default to +0000
  const offset = getUtcOffset(tz, referenceDate, referenceTime);
  return [
    'BEGIN:VTIMEZONE',
    `TZID:${tz}`,
    'BEGIN:STANDARD',
    'DTSTART:19700101T000000',
    `TZOFFSETFROM:${offset}`,
    `TZOFFSETTO:${offset}`,
    `TZNAME:${tz}`,
    'END:STANDARD',
    'END:VTIMEZONE',
  ].join('\r\n');
}

/**
 * Validates whether a schedule event has a parseable startTime and, if present,
 * a parseable endTime that is not before startTime.
 */
export function isValidScheduleEventWindow(
  startTime?: string | Date | null,
  endTime?: string | Date | null
): boolean {
  const rawStart =
    startTime instanceof Date
      ? startTime.toISOString()
      : typeof startTime === 'string'
        ? startTime.trim()
        : '';
  const parsedStart = rawStart ? new Date(rawStart) : null;
  if (!parsedStart || Number.isNaN(parsedStart.getTime())) {
    return false;
  }

  const rawEnd =
    endTime instanceof Date
      ? endTime.toISOString()
      : typeof endTime === 'string'
        ? endTime.trim()
        : '';
  if (rawEnd) {
    const parsedEnd = new Date(rawEnd);
    if (Number.isNaN(parsedEnd.getTime()) || parsedEnd.getTime() < parsedStart.getTime()) {
      return false;
    }
  }

  return true;
}

/**
 * Determines whether a household has at least one confirmed attending response
 * for a schedule event, checking per-member RSVPs when present.
 */
export function isScheduleEventAttending(
  userRsvp?: {
    status?: string | null;
    memberRsvps?: Array<{ status?: string | null }> | null;
  } | null
): boolean {
  if (!userRsvp) {
    return false;
  }
  if (Array.isArray(userRsvp.memberRsvps) && userRsvp.memberRsvps.length > 0) {
    return userRsvp.memberRsvps.some(
      (member) => typeof member?.status === 'string' && member.status.trim().toLowerCase() === 'attending'
    );
  }
  return typeof userRsvp.status === 'string' && userRsvp.status.trim().toLowerCase() === 'attending';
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
