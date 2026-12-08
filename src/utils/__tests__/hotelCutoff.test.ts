import { evaluateHotelCutoff, parseHotelCutoffDate } from '../hotelCutoff';

describe('hotelCutoff utilities', () => {
  describe('parseHotelCutoffDate', () => {
    it('accepts strict YYYY-MM-DD dates and trims surrounding whitespace', () => {
      expect(parseHotelCutoffDate('2026-10-15')).toBe('2026-10-15');
      expect(parseHotelCutoffDate('  2026-10-15  ')).toBe('2026-10-15');
      expect(parseHotelCutoffDate('2028-02-29')).toBe('2028-02-29');
    });

    it('parses ISO datetime strings by extracting the leading calendar date', () => {
      expect(parseHotelCutoffDate('2026-10-15T00:00:00.000Z')).toBe('2026-10-15');
    });

    it('parses legacy readable English dates and US slash dates', () => {
      expect(parseHotelCutoffDate('October 15, 2026')).toBe('2026-10-15');
      expect(parseHotelCutoffDate('Oct 15, 2026')).toBe('2026-10-15');
      expect(parseHotelCutoffDate('Oct. 5th, 2026')).toBe('2026-10-05');
      expect(parseHotelCutoffDate('15 October 2026')).toBe('2026-10-15');
      expect(parseHotelCutoffDate('10/15/2026')).toBe('2026-10-15');
      expect(parseHotelCutoffDate('9/1/2026')).toBe('2026-09-01');
    });

    it('returns null for empty, invalid calendar dates, or unparseable free text', () => {
      expect(parseHotelCutoffDate(null)).toBeNull();
      expect(parseHotelCutoffDate(undefined)).toBeNull();
      expect(parseHotelCutoffDate('')).toBeNull();
      expect(parseHotelCutoffDate('   ')).toBeNull();
      expect(parseHotelCutoffDate('2026-02-31')).toBeNull();
      expect(parseHotelCutoffDate('2026-02-29')).toBeNull();
      expect(parseHotelCutoffDate('February 30, 2026')).toBeNull();
      expect(parseHotelCutoffDate('Book 30 days prior to arrival')).toBeNull();
      expect(parseHotelCutoffDate('TBD')).toBeNull();
    });
  });

  describe('evaluateHotelCutoff', () => {
    it('evaluates expiration at midnight after the cutoff day in the venue timezone', () => {
      // 2026-10-15 in America/Los_Angeles (PDT, UTC-7) ends at 2026-10-16T07:00:00.000Z
      const justBeforeMidnight = new Date('2026-10-16T06:59:59.000Z');
      const atMidnight = new Date('2026-10-16T07:00:00.000Z');

      const activeResult = evaluateHotelCutoff(
        '2026-10-15',
        'America/Los_Angeles',
        justBeforeMidnight
      );
      expect(activeResult).toEqual({
        normalizedDate: '2026-10-15',
        displayDate: 'October 15, 2026',
        isExpired: false,
        timezone: 'America/Los_Angeles',
      });

      const expiredResult = evaluateHotelCutoff(
        '2026-10-15',
        'America/Los_Angeles',
        atMidnight
      );
      expect(expiredResult).toEqual({
        normalizedDate: '2026-10-15',
        displayDate: 'October 15, 2026',
        isExpired: true,
        timezone: 'America/Los_Angeles',
      });
    });

    it('falls back to UTC when timezone is missing or invalid', () => {
      const justBeforeUtcMidnight = new Date('2026-10-15T23:59:59.000Z');
      const atUtcMidnight = new Date('2026-10-16T00:00:00.000Z');

      expect(evaluateHotelCutoff('2026-10-15', undefined, justBeforeUtcMidnight)).toEqual({
        normalizedDate: '2026-10-15',
        displayDate: 'October 15, 2026',
        isExpired: false,
        timezone: 'UTC',
      });

      expect(evaluateHotelCutoff('2026-10-15', 'Invalid/Timezone', atUtcMidnight)).toEqual({
        normalizedDate: '2026-10-15',
        displayDate: 'October 15, 2026',
        isExpired: true,
        timezone: 'UTC',
      });
    });

    it('parses and evaluates legacy readable date strings', () => {
      const afterCutoff = new Date('2026-10-17T00:00:00.000Z');
      expect(evaluateHotelCutoff('October 15, 2026', 'UTC', afterCutoff)).toEqual({
        normalizedDate: '2026-10-15',
        displayDate: 'October 15, 2026',
        isExpired: true,
        timezone: 'UTC',
      });
    });

    it('preserves raw text without expiring for unparseable legacy strings', () => {
      const result = evaluateHotelCutoff(
        '  Two weeks before wedding  ',
        'America/New_York',
        new Date('2030-01-01T00:00:00.000Z')
      );
      expect(result).toEqual({
        normalizedDate: null,
        displayDate: 'Two weeks before wedding',
        isExpired: false,
        timezone: 'America/New_York',
      });
    });

    it('returns null displayDate for empty or missing cutoffDate', () => {
      expect(evaluateHotelCutoff(null, 'America/Chicago')).toEqual({
        normalizedDate: null,
        displayDate: null,
        isExpired: false,
        timezone: 'America/Chicago',
      });
      expect(evaluateHotelCutoff('   ', 'America/Chicago')).toEqual({
        normalizedDate: null,
        displayDate: null,
        isExpired: false,
        timezone: 'America/Chicago',
      });
    });
  });
});
