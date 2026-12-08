import { createEvent, type EventAttributes } from 'ics';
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

/**
 * Creates an ICS file string for an event.
 * ICS is a universal calendar file format compatible with Apple Calendar, Outlook, and others.
 * Prepends standard RFC 5545 VTIMEZONE block for full compatibility with Google Calendar and other calendar clients.
 * @param {CalendarEvent} event - The event object.
 * @returns {string} The generated ICS file content as a string.
 */
export function createIcsFile(event: CalendarEvent): string {
  const icsEvent: EventAttributes = {
    title: event.name,
    description: event.description,
    location: event.location,
    start: formatDateTuple(event.startDate, event.startTime),
    end: formatDateTuple(event.endDate, event.endTime),
    startOutputType: 'local',
    endOutputType: 'local',
  };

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
