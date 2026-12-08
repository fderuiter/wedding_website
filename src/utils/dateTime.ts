/**
 * Stateless utilities for converting, validating, and formatting schedule timestamps.
 */

import {
  getZonedDateTimeParts,
  isValidCalendarDateParts,
  isValidIanaTimeZone,
  resolveZonedDateTimeInstant,
  setBoundedCacheEntry,
} from './zonedDateTime';

export { isValidIanaTimeZone };

const LOCAL_FORMATTER_CACHE_KEY = '__LOCAL__';

const SUB_EVENT_SCHEDULE_FORMATTER_CACHE = new Map<
  string,
  { dateTimeFmt: Intl.DateTimeFormat; timeOnlyFmt: Intl.DateTimeFormat }
>();

const FRIENDLY_TIMEZONE_FORMATTER_CACHE = new Map<
  string,
  Intl.DateTimeFormat | null
>();

function getSubEventScheduleFormatters(tz?: string): {
  dateTimeFmt: Intl.DateTimeFormat;
  timeOnlyFmt: Intl.DateTimeFormat;
} {
  const cacheKey = tz ?? LOCAL_FORMATTER_CACHE_KEY;
  let cached = SUB_EVENT_SCHEDULE_FORMATTER_CACHE.get(cacheKey);
  if (!cached) {
    cached = {
      dateTimeFmt: new Intl.DateTimeFormat('en-US', {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        ...(tz ? { timeZone: tz } : {}),
      }),
      timeOnlyFmt: new Intl.DateTimeFormat('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        ...(tz ? { timeZone: tz } : {}),
      }),
    };
    setBoundedCacheEntry(SUB_EVENT_SCHEDULE_FORMATTER_CACHE, cacheKey, cached);
  }
  return cached;
}

function getFriendlyTimezoneFormatter(
  validTimeZone: string,
  style: 'longGeneric' | 'shortGeneric' | 'short'
): Intl.DateTimeFormat | null {
  const cacheKey = `${validTimeZone}:${style}`;
  if (FRIENDLY_TIMEZONE_FORMATTER_CACHE.has(cacheKey)) {
    return FRIENDLY_TIMEZONE_FORMATTER_CACHE.get(cacheKey) ?? null;
  }
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: validTimeZone,
      timeZoneName: style,
    });
    setBoundedCacheEntry(FRIENDLY_TIMEZONE_FORMATTER_CACHE, cacheKey, formatter);
    return formatter;
  } catch {
    setBoundedCacheEntry(FRIENDLY_TIMEZONE_FORMATTER_CACHE, cacheKey, null);
    return null;
  }
}

export function toDateTimeLocalValue(
  value?: string | Date | null,
  timeZone?: string | null
): string {
  if (!value) return '';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value.trim())) {
    return value.trim();
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';

  if (isValidIanaTimeZone(timeZone)) {
    const parts = getZonedDateTimeParts(date, timeZone.trim());
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  }

  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fromDateTimeLocalValue(
  value?: string | null,
  timeZone?: string | null
): string | null {
  if (!value || !value.trim()) return null;
  const trimmed = value.trim();

  const localMatch = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (localMatch && isValidIanaTimeZone(timeZone)) {
    const year = Number.parseInt(localMatch[1], 10);
    const month = Number.parseInt(localMatch[2], 10);
    const day = Number.parseInt(localMatch[3], 10);
    const hour = Number.parseInt(localMatch[4], 10);
    const minute = Number.parseInt(localMatch[5], 10);
    const second = localMatch[6] ? Number.parseInt(localMatch[6], 10) : 0;

    if (!isValidCalendarDateParts(year, month, day)) {
      return null;
    }

    const resolved = resolveZonedDateTimeInstant(
      { year, month, day, hour, minute, second },
      timeZone.trim()
    );
    return resolved ? resolved.instant.toISOString() : null;
  }

  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export function isEndTimeBeforeStartTime(
  startTime?: string | Date | null,
  endTime?: string | Date | null
): boolean {
  if (!startTime || !endTime) return false;
  const startStr = typeof startTime === 'string' ? startTime.trim() : startTime;
  const endStr = typeof endTime === 'string' ? endTime.trim() : endTime;
  if (!startStr || !endStr) return false;

  const startMs = (startStr instanceof Date ? startStr : new Date(startStr)).getTime();
  const endMs = (endStr instanceof Date ? endStr : new Date(endStr)).getTime();
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return false;

  return endMs < startMs;
}

export function formatSubEventSchedule(
  startTime?: string | Date | null,
  endTime?: string | Date | null,
  timeZone?: string | null
): string | null {
  const tz = isValidIanaTimeZone(timeZone) ? timeZone.trim() : undefined;

  const parseValue = (raw?: string | Date | null): Date | null => {
    if (!raw) return null;
    if (raw instanceof Date) {
      return Number.isNaN(raw.getTime()) ? null : raw;
    }
    if (tz && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(raw.trim())) {
      const converted = fromDateTimeLocalValue(raw, tz);
      if (converted) {
        const d = new Date(converted);
        return Number.isNaN(d.getTime()) ? null : d;
      }
    }
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
  };

  const validStart = parseValue(startTime);
  const validEnd = parseValue(endTime);

  if (!validStart && !validEnd) return null;

  const { dateTimeFmt, timeOnlyFmt } = getSubEventScheduleFormatters(tz);

  if (validStart && validEnd) {
    let sameDay: boolean;
    if (tz) {
      const startParts = getZonedDateTimeParts(validStart, tz);
      const endParts = getZonedDateTimeParts(validEnd, tz);
      sameDay =
        startParts.year === endParts.year &&
        startParts.month === endParts.month &&
        startParts.day === endParts.day;
    } else {
      sameDay =
        validStart.getFullYear() === validEnd.getFullYear() &&
        validStart.getMonth() === validEnd.getMonth() &&
        validStart.getDate() === validEnd.getDate();
    }

    if (sameDay) {
      return `${dateTimeFmt.format(validStart)} – ${timeOnlyFmt.format(validEnd)}`;
    }
    return `${dateTimeFmt.format(validStart)} – ${dateTimeFmt.format(validEnd)}`;
  }

  if (validStart) {
    return dateTimeFmt.format(validStart);
  }

  return `Until ${dateTimeFmt.format(validEnd!)}`;
}

export function formatFriendlyTimezone(
  timeZone?: string | null,
  referenceDate: Date = new Date()
): string {
  const raw = typeof timeZone === 'string' && timeZone.trim() ? timeZone.trim() : 'America/Chicago';
  const upper = raw.toUpperCase();
  if (upper === 'UTC' || upper === 'ETC/UTC' || upper === 'GMT' || upper === 'ETC/GMT') {
    return 'Coordinated Universal Time (UTC)';
  }

  if (!isValidIanaTimeZone(raw)) {
    return raw;
  }

  const ref = Number.isNaN(referenceDate.getTime()) ? new Date() : referenceDate;

  const extractTzName = (style: 'longGeneric' | 'shortGeneric' | 'short'): string => {
    const formatter = getFriendlyTimezoneFormatter(raw, style);
    if (!formatter) return '';
    try {
      const part = formatter
        .formatToParts(ref)
        .find((p) => p.type === 'timeZoneName')?.value;
      return part ? part.trim() : '';
    } catch {
      return '';
    }
  };

  const longGeneric = extractTzName('longGeneric') || raw;
  const shortGeneric = extractTzName('shortGeneric');
  const shortSpecific = extractTzName('short');

  let abbr = '';
  if (
    shortGeneric &&
    !shortGeneric.includes(' ') &&
    shortGeneric.length <= 6 &&
    shortGeneric !== longGeneric
  ) {
    abbr = shortGeneric;
  } else if (shortSpecific && shortSpecific !== longGeneric) {
    abbr = shortSpecific;
  }

  return abbr ? `${longGeneric} (${abbr})` : longGeneric;
}
