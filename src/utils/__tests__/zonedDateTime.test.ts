import {
  getOffsetMinutesAtInstant,
  getZonedDateTimeParts,
  isValidCalendarDateParts,
  isValidDateOnly,
  isValidIanaTimeZone,
  resolveIanaTimeZone,
  resolveZonedDateTimeInstant,
  setBoundedCacheEntry,
} from '../zonedDateTime';
import { resolveVenueDateTimeInstant } from '../venueDateTime';
import {
  buildVTimezoneBlock,
  createOutlookCalendarLink,
  createYahooCalendarLink,
} from '../calendar';
import { evaluateRsvpCutoff, getVenueMidnightCutoffUtcMs } from '../rsvpDeadline';
import {
  formatFriendlyTimezone,
  formatSubEventSchedule,
  fromDateTimeLocalValue,
} from '../dateTime';

describe('zonedDateTime shared primitives', () => {
  describe('setBoundedCacheEntry', () => {
    it('evicts the oldest entry in FIFO order once maxSize is reached', () => {
      const cache = new Map<string, number>();
      setBoundedCacheEntry(cache, 'a', 1, 2);
      setBoundedCacheEntry(cache, 'b', 2, 2);
      setBoundedCacheEntry(cache, 'c', 3, 2);

      expect(cache.size).toBe(2);
      expect(cache.has('a')).toBe(false);
      expect(cache.get('b')).toBe(2);
      expect(cache.get('c')).toBe(3);
    });

    it('updates an existing key without evicting another entry', () => {
      const cache = new Map<string, number>();
      setBoundedCacheEntry(cache, 'a', 1, 2);
      setBoundedCacheEntry(cache, 'b', 2, 2);
      setBoundedCacheEntry(cache, 'a', 10, 2);

      expect(cache.size).toBe(2);
      expect(cache.get('a')).toBe(10);
      expect(cache.get('b')).toBe(2);
    });
  });

  describe('isValidIanaTimeZone & resolveIanaTimeZone', () => {
    it('validates and resolves valid IANA timezones and falls back for invalid inputs', () => {
      expect(isValidIanaTimeZone('America/Chicago')).toBe(true);
      expect(isValidIanaTimeZone('  Europe/London  ')).toBe(true);
      expect(isValidIanaTimeZone('UTC')).toBe(true);
      expect(isValidIanaTimeZone('GMT')).toBe(true);
      expect(isValidIanaTimeZone('Not/A_Real_Zone')).toBe(false);
      expect(isValidIanaTimeZone('')).toBe(false);
      expect(isValidIanaTimeZone(null)).toBe(false);

      expect(resolveIanaTimeZone('  Pacific/Auckland  ')).toBe('Pacific/Auckland');
      expect(resolveIanaTimeZone('Invalid/Zone', 'America/Chicago')).toBe('America/Chicago');
      expect(resolveIanaTimeZone(undefined)).toBe('UTC');
    });
  });

  describe('isValidCalendarDateParts & isValidDateOnly', () => {
    it('accepts real calendar dates and rejects rollover or malformed dates', () => {
      expect(isValidCalendarDateParts(2026, 6, 20)).toBe(true);
      expect(isValidCalendarDateParts(2028, 2, 29)).toBe(true);
      expect(isValidCalendarDateParts(2026, 2, 29)).toBe(false);
      expect(isValidCalendarDateParts(2026, 2, 31)).toBe(false);
      expect(isValidCalendarDateParts(2026, 4, 31)).toBe(false);
      expect(isValidCalendarDateParts(2026, 0, 10)).toBe(false);
      expect(isValidCalendarDateParts(2026.5, 6, 20)).toBe(false);

      expect(isValidDateOnly('2026-06-20')).toBe(true);
      expect(isValidDateOnly('2026-02-31')).toBe(false);
      expect(isValidDateOnly('2026-06-20T12:00:00Z')).toBe(false);
      expect(isValidDateOnly('')).toBe(false);
    });
  });

  describe('getZonedDateTimeParts & getOffsetMinutesAtInstant', () => {
    it('extracts zero-padded h23 parts with midnight normalized to 00 and computes offsets', () => {
      // 2026-09-20T05:00:00.000Z is 00:00:00 CDT (-300 min) in America/Chicago
      const chicagoMidnight = new Date('2026-09-20T05:00:00.000Z');
      expect(getZonedDateTimeParts(chicagoMidnight, 'America/Chicago')).toEqual({
        year: '2026',
        month: '09',
        day: '20',
        hour: '00',
        minute: '00',
        second: '00',
      });
      expect(getOffsetMinutesAtInstant(chicagoMidnight, 'America/Chicago')).toBe(-300);
    });
  });

  describe('spring-forward DST gap parity across all four date modules', () => {
    const gapCases = [
      {
        timeZone: 'America/Chicago',
        date: '2026-03-08',
        time: '02:30',
        expectedUtcIso: '2026-03-08T08:30:00.000Z',
        expectedOffset: -300,
      },
      {
        timeZone: 'Europe/London',
        date: '2026-03-29',
        time: '01:30',
        expectedUtcIso: '2026-03-29T01:30:00.000Z',
        expectedOffset: 60,
      },
      {
        timeZone: 'Pacific/Auckland',
        date: '2026-09-27',
        time: '02:30',
        expectedUtcIso: '2026-09-26T14:30:00.000Z',
        expectedOffset: 780,
      },
      {
        timeZone: 'America/Havana',
        date: '2026-03-08',
        time: '00:30',
        expectedUtcIso: '2026-03-08T05:30:00.000Z',
        expectedOffset: -240,
      },
    ];

    it.each(gapCases)(
      'resolves spring-forward DST gap $date $time in $timeZone to matching UTC instant ($expectedUtcIso) across shared, venue, schedule, Yahoo, and Outlook helpers',
      ({ timeZone, date, time, expectedUtcIso, expectedOffset }) => {
        const [year, month, day] = date.split('-').map(Number);
        const [hour, minute] = time.split(':').map(Number);
        const expectedMs = Date.parse(expectedUtcIso);

        // 1. Shared zonedDateTime primitive
        const shared = resolveZonedDateTimeInstant({ year, month, day, hour, minute }, timeZone);
        expect(shared).not.toBeNull();
        expect(shared!.instant.toISOString()).toBe(expectedUtcIso);
        expect(shared!.offsetMinutes).toBe(expectedOffset);

        // 2. venueDateTime
        const venueInstant = resolveVenueDateTimeInstant(date, time, timeZone);
        expect(venueInstant).not.toBeNull();
        expect(venueInstant!.toISOString()).toBe(expectedUtcIso);

        // 3. dateTime (schedule local conversion)
        const scheduleIso = fromDateTimeLocalValue(`${date}T${time}`, timeZone);
        expect(scheduleIso).toBe(expectedUtcIso);

        // 4. calendar (Yahoo and Outlook must resolve to the exact same UTC instant)
        const calEvent = {
          name: 'DST Gap Event',
          description: 'DST test',
          location: 'Venue',
          startDate: date,
          startTime: time,
          endDate: date,
          endTime: time,
          timeZone,
        };
        const yahooUrl = new URL(createYahooCalendarLink(calEvent));
        const yahooSt = yahooUrl.searchParams.get('st')!;
        const expectedYahooSt = expectedUtcIso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
        expect(yahooSt).toBe(expectedYahooSt);

        const outlookUrl = new URL(createOutlookCalendarLink(calEvent));
        const outlookStartDt = outlookUrl.searchParams.get('startdt')!;
        expect(Date.parse(outlookStartDt)).toBe(expectedMs);
      }
    );

    it('matches midnight DST gap in America/Havana across rsvpDeadline and all other modules', () => {
      // Closing date 2026-03-07 -> midnight 2026-03-08 00:00 in America/Havana (gap 00:00 -> 01:00)
      const expectedIso = '2026-03-08T05:00:00.000Z';
      const expectedMs = Date.parse(expectedIso);

      expect(getVenueMidnightCutoffUtcMs('2026-03-07', 'America/Havana')).toBe(expectedMs);
      expect(resolveVenueDateTimeInstant('2026-03-08', '00:00', 'America/Havana')!.toISOString()).toBe(
        expectedIso
      );
      expect(fromDateTimeLocalValue('2026-03-08T00:00', 'America/Havana')).toBe(expectedIso);

      const calEvent = {
        name: 'Midnight Havana',
        description: '',
        location: '',
        startDate: '2026-03-08',
        startTime: '00:00',
        endDate: '2026-03-08',
        endTime: '00:00',
        timeZone: 'America/Havana',
      };
      const yahooSt = new URL(createYahooCalendarLink(calEvent)).searchParams.get('st');
      const outlookStart = new URL(createOutlookCalendarLink(calEvent)).searchParams.get('startdt')!;
      expect(yahooSt).toBe('20260308T050000Z');
      expect(Date.parse(outlookStart)).toBe(expectedMs);
    });
  });

  describe('calendar rollover date rejection', () => {
    it('rejects impossible rollover dates like 2026-02-31 instead of rolling forward to March', () => {
      const impossibleEvent = {
        name: 'Impossible Date',
        description: 'Test',
        location: 'Venue',
        startDate: '2026-02-31',
        startTime: '10:00',
        endDate: '2026-02-31',
        endTime: '11:00',
        timeZone: 'America/Chicago',
      };

      const yahooUrl = new URL(createYahooCalendarLink(impossibleEvent));
      expect(yahooUrl.searchParams.get('st')).toBe('20260231T100000Z');
      expect(yahooUrl.searchParams.get('st')).not.toContain('20260303');

      const outlookUrl = new URL(createOutlookCalendarLink(impossibleEvent));
      expect(outlookUrl.searchParams.get('startdt')).toBe('2026-02-31T10:00:00+00:00');
      expect(outlookUrl.searchParams.get('startdt')).not.toContain('2026-03-03');

      // Also verify VTIMEZONE fallback does not crash on impossible date
      const vtz = buildVTimezoneBlock('America/Toronto', '2026-02-31', '10:00');
      expect(vtz).toContain('TZID:America/Toronto');
    });
  });

  describe('warm Intl.DateTimeFormat allocation benchmark', () => {
    it('allocates zero Intl.DateTimeFormat instances across 1,000 warm calls to RSVP, calendar, and schedule helpers', () => {
      const tz = 'America/Chicago';
      const now = new Date('2026-08-16T04:59:59.000Z');
      const rsvpConfig = {
        rsvpOpen: true,
        rsvpDeadlineDate: '2026-08-15',
        rsvpGracePeriodHours: 24,
        rsvpClosedMessage: 'Closed',
        timezone: tz,
      };
      const calEvent = {
        name: 'Ceremony',
        description: 'Wedding ceremony',
        location: 'Main Hall',
        startDate: '2026-06-20',
        startTime: '16:00',
        endDate: '2026-06-20',
        endTime: '17:00',
        timeZone: tz,
      };

      // Warm-up pass
      evaluateRsvpCutoff(rsvpConfig, now);
      createYahooCalendarLink(calEvent);
      createOutlookCalendarLink(calEvent);
      formatSubEventSchedule('2026-06-20T21:00:00.000Z', '2026-06-20T22:00:00.000Z', tz);
      formatFriendlyTimezone(tz, now);

      const dtfSpy = jest.spyOn(Intl, 'DateTimeFormat');
      try {
        for (let i = 0; i < 1000; i += 1) {
          evaluateRsvpCutoff(rsvpConfig, now);
          createYahooCalendarLink(calEvent);
          createOutlookCalendarLink(calEvent);
          formatSubEventSchedule('2026-06-20T21:00:00.000Z', '2026-06-20T22:00:00.000Z', tz);
          formatFriendlyTimezone(tz, now);
        }

        expect(dtfSpy).toHaveBeenCalledTimes(0);
      } finally {
        dtfSpy.mockRestore();
      }
    });
  });
});
