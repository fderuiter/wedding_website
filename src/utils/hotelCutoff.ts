import {
  isValidCalendarDateParts,
  isValidDateOnly,
} from './zonedDateTime';
import {
  formatRsvpDeadlineDate,
  getVenueMidnightCutoffUtcMs,
  resolveValidTimezone,
} from './rsvpDeadline';

const ISO_DATETIME_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}/;
const MONTH_DAY_YEAR_RE =
  /^([a-zA-Z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,|\s)\s*(\d{4})$/;
const DAY_MONTH_YEAR_RE =
  /^(\d{1,2})(?:st|nd|rd|th)?\s+([a-zA-Z]+)\.?(?:,|\s)\s*(\d{4})$/;
const US_SLASH_DATE_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

const MONTH_NAME_TO_NUMBER: Readonly<Record<string, number>> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function formatDateOnlyParts(year: number, month: number, day: number): string | null {
  if (!isValidCalendarDateParts(year, month, day)) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Parses a hotel block cutoff date into a canonical `YYYY-MM-DD` string.
 * Supports:
 * - Strict ISO `YYYY-MM-DD` dates
 * - ISO datetime strings (`YYYY-MM-DDTHH:mm:ss...`)
 * - Legacy readable English dates (e.g. `October 15, 2026`, `Oct 15, 2026`, `15 October 2026`)
 * - US slash dates (`MM/DD/YYYY`)
 *
 * Returns `null` for empty, invalid calendar dates (e.g. `2026-02-31`), or unparseable free text.
 */
export function parseHotelCutoffDate(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') {
    return null;
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  if (isValidDateOnly(trimmed)) {
    return trimmed;
  }

  const isoPrefixMatch = ISO_DATETIME_PREFIX_RE.exec(trimmed);
  if (isoPrefixMatch) {
    const candidate = isoPrefixMatch[1];
    return isValidDateOnly(candidate) ? candidate : null;
  }

  const monthDayYearMatch = MONTH_DAY_YEAR_RE.exec(trimmed);
  if (monthDayYearMatch) {
    const month = MONTH_NAME_TO_NUMBER[monthDayYearMatch[1].toLowerCase()];
    if (!month) return null;
    const day = Number(monthDayYearMatch[2]);
    const year = Number(monthDayYearMatch[3]);
    return formatDateOnlyParts(year, month, day);
  }

  const dayMonthYearMatch = DAY_MONTH_YEAR_RE.exec(trimmed);
  if (dayMonthYearMatch) {
    const day = Number(dayMonthYearMatch[1]);
    const month = MONTH_NAME_TO_NUMBER[dayMonthYearMatch[2].toLowerCase()];
    if (!month) return null;
    const year = Number(dayMonthYearMatch[3]);
    return formatDateOnlyParts(year, month, day);
  }

  const slashMatch = US_SLASH_DATE_RE.exec(trimmed);
  if (slashMatch) {
    const month = Number(slashMatch[1]);
    const day = Number(slashMatch[2]);
    const year = Number(slashMatch[3]);
    return formatDateOnlyParts(year, month, day);
  }

  return null;
}

export interface HotelCutoffEvaluation {
  /** Canonical `YYYY-MM-DD` date when parseable, or `null` for empty/unparseable values. */
  normalizedDate: string | null;
  /** Human-readable display date (or raw trimmed string for unparseable legacy values). */
  displayDate: string | null;
  /** True only when the date is parseable and `now` is at or past midnight after the cutoff day in `timezone`. */
  isExpired: boolean;
  /** Resolved IANA timezone identifier (falls back to `'UTC'` when missing or invalid). */
  timezone: string;
}

/**
 * Evaluates a hotel block cutoff date against `now` in the venue's IANA timezone
 * (falling back to `'UTC'` when missing or invalid).
 *
 * Unparseable legacy strings preserve backward compatibility by returning `displayDate`
 * as the raw trimmed text with `isExpired: false`.
 */
export function evaluateHotelCutoff(
  cutoffDate?: string | null,
  timeZone?: string | null,
  now: Date = new Date()
): HotelCutoffEvaluation {
  const timezone = resolveValidTimezone(timeZone);
  const raw = typeof cutoffDate === 'string' ? cutoffDate.trim() : '';
  if (!raw) {
    return {
      normalizedDate: null,
      displayDate: null,
      isExpired: false,
      timezone,
    };
  }

  const normalizedDate = parseHotelCutoffDate(raw);
  if (!normalizedDate) {
    return {
      normalizedDate: null,
      displayDate: raw,
      isExpired: false,
      timezone,
    };
  }

  const displayDate = formatRsvpDeadlineDate(normalizedDate) ?? raw;
  const midnightCutoffMs = getVenueMidnightCutoffUtcMs(normalizedDate, timezone);
  const isExpired = midnightCutoffMs !== null && now.getTime() >= midnightCutoffMs;

  return {
    normalizedDate,
    displayDate,
    isExpired,
    timezone,
  };
}
