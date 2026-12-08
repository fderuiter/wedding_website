/**
 * Shared cached IANA timezone validation, calendar date validation,
 * 24-hour (`h23`) wall-clock part extraction, and DST-safe instant resolution.
 *
 * Uses only standard ECMAScript `Date` and `Intl.DateTimeFormat` APIs so it is
 * portable across server, browser, and static-demo bundles.
 */

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_CACHE_SIZE = 100;

interface ZonedDateTimeParts {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
}

const VALID_TIMEZONE_CACHE = new Map<string, boolean>([
  ['UTC', true],
  ['GMT', true],
]);

const ZONED_PARTS_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

/**
 * Inserts an entry into a `Map` with FIFO eviction once `maxSize` is reached
 * so untrusted timezone strings cannot grow module caches without bound.
 */
export function setBoundedCacheEntry<K, V>(
  cache: Map<K, V>,
  key: K,
  value: V,
  maxSize: number = MAX_CACHE_SIZE,
): void {
  if (!cache.has(key) && cache.size >= maxSize) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, value);
}

/**
 * Returns true if `timeZone` is a non-empty IANA timezone identifier recognized
 * by `Intl.DateTimeFormat`, caching both valid and invalid lookups.
 */
export function isValidIanaTimeZone(timeZone?: string | null): timeZone is string {
  if (!timeZone || typeof timeZone !== 'string') return false;
  const trimmed = timeZone.trim();
  if (!trimmed) return false;
  if (trimmed === 'UTC' || trimmed === 'GMT') return true;

  const cachedValid = VALID_TIMEZONE_CACHE.get(trimmed);
  if (cachedValid !== undefined) {
    return cachedValid;
  }

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    setBoundedCacheEntry(VALID_TIMEZONE_CACHE, trimmed, true);
    return true;
  } catch {
    setBoundedCacheEntry(VALID_TIMEZONE_CACHE, trimmed, false);
    return false;
  }
}

/**
 * Resolves a safe IANA timezone identifier, falling back to `fallback` (default `'UTC'`)
 * when omitted, blank, or unrecognized by ICU.
 */
export function resolveIanaTimeZone(
  timeZone?: string | null,
  fallback: string = 'UTC',
): string {
  if (!isValidIanaTimeZone(timeZone)) return fallback;
  return timeZone.trim();
}

/**
 * Validates that numeric `(year, month, day)` components represent a real Gregorian
 * calendar date without `Date.UTC` rollover (e.g. rejects `2026-02-31`).
 */
export function isValidCalendarDateParts(
  year: number,
  month: number,
  day: number,
): boolean {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return false;
  }

  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    !Number.isNaN(probe.getTime()) &&
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

/**
 * Validates that a string is a real calendar date in `YYYY-MM-DD` format.
 */
export function isValidDateOnly(value?: string | null): boolean {
  if (!value || typeof value !== 'string') return false;
  const match = DATE_ONLY_REGEX.exec(value.trim());
  if (!match) return false;

  return isValidCalendarDateParts(
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  );
}

function getZonedPartsFormatter(validTimeZone: string): Intl.DateTimeFormat {
  let formatter = ZONED_PARTS_FORMATTER_CACHE.get(validTimeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: validTimeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    setBoundedCacheEntry(ZONED_PARTS_FORMATTER_CACHE, validTimeZone, formatter);
  }
  return formatter;
}

/**
 * Extracts zero-padded 24-hour (`h23`) wall-clock date/time components for a UTC `Date`
 * instant in a validated IANA timezone, normalizing ICU `'24'` midnight hours to `'00'`.
 */
export function getZonedDateTimeParts(
  date: Date,
  validTimeZone: string,
): ZonedDateTimeParts {
  const parts = getZonedPartsFormatter(validTimeZone).formatToParts(date);

  const lookup: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      lookup[part.type] = part.value;
    }
  }

  const rawHour = lookup.hour || '00';
  const normalizedHour = rawHour === '24' ? '00' : rawHour.padStart(2, '0');

  return {
    year: (lookup.year || '1970').padStart(4, '0'),
    month: (lookup.month || '01').padStart(2, '0'),
    day: (lookup.day || '01').padStart(2, '0'),
    hour: normalizedHour,
    minute: (lookup.minute || '00').padStart(2, '0'),
    second: (lookup.second || '00').padStart(2, '0'),
  };
}

/**
 * Computes the UTC offset in minutes at a specific `Date` instant for a validated timezone.
 */
export function getOffsetMinutesAtInstant(
  instant: Date,
  validTimeZone: string,
): number {
  const parts = getZonedDateTimeParts(instant, validTimeZone);
  const wallUtcMs = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  const instantSecondsMs = Math.trunc(instant.getTime() / 1000) * 1000;
  return Math.round((wallUtcMs - instantSecondsMs) / 60000);
}

/**
 * Resolves a wall-clock date/time in `timeZone` to its UTC `Date` instant and UTC offset
 * in minutes, using forward disambiguation across spring-forward DST gaps.
 */
export function resolveZonedDateTimeInstant(
  parts: {
    year: number;
    month: number;
    day: number;
    hour?: number;
    minute?: number;
    second?: number;
  },
  timeZone?: string | null,
): { instant: Date; offsetMinutes: number } | null {
  const { year, month, day, hour = 0, minute = 0, second = 0 } = parts;

  if (
    !isValidCalendarDateParts(year, month, day) ||
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    !Number.isInteger(second) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }

  const targetWallUtcMs = Date.UTC(year, month - 1, day, hour, minute, second, 0);
  if (Number.isNaN(targetWallUtcMs)) return null;

  const validTimeZone = resolveIanaTimeZone(timeZone);
  if (validTimeZone === 'UTC' || validTimeZone === 'GMT') {
    return {
      instant: new Date(targetWallUtcMs),
      offsetMinutes: 0,
    };
  }

  const offset0 = getOffsetMinutesAtInstant(
    new Date(targetWallUtcMs),
    validTimeZone,
  );
  const candidate1Ms = targetWallUtcMs - offset0 * 60000;
  const offset1 = getOffsetMinutesAtInstant(
    new Date(candidate1Ms),
    validTimeZone,
  );
  if (offset1 === offset0) {
    return {
      instant: new Date(candidate1Ms),
      offsetMinutes: offset1,
    };
  }

  const candidate2Ms = targetWallUtcMs - offset1 * 60000;
  const offset2 = getOffsetMinutesAtInstant(
    new Date(candidate2Ms),
    validTimeZone,
  );
  if (offset2 === offset1) {
    return {
      instant: new Date(candidate2Ms),
      offsetMinutes: offset2,
    };
  }

  // Spring-forward DST gap: neither candidate reproduces the skipped wall-clock time.
  // Disambiguate forward by selecting the post-transition instant (the later epoch ms).
  if (candidate1Ms >= candidate2Ms) {
    return {
      instant: new Date(candidate1Ms),
      offsetMinutes: offset1,
    };
  }
  return {
    instant: new Date(candidate2Ms),
    offsetMinutes: offset2,
  };
}
