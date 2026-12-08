import {
  isValidDateOnly,
  resolveIanaTimeZone,
  resolveZonedDateTimeInstant,
} from './zonedDateTime';

export const RSVP_GRACE_PERIOD_HOURS_OPTIONS = [0, 12, 24, 48, 72, 168] as const;

export type RsvpGracePeriodHours = (typeof RSVP_GRACE_PERIOD_HOURS_OPTIONS)[number];

export const DEFAULT_RSVP_CLOSED_MESSAGE =
  'Online RSVPs are now closed. Please contact the hosts directly if your plans or dietary needs have changed.';

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

let utcDeadlineDateFormatter: Intl.DateTimeFormat | null = null;

function getUtcDeadlineDateFormatter(): Intl.DateTimeFormat {
  if (!utcDeadlineDateFormatter) {
    utcDeadlineDateFormatter = new Intl.DateTimeFormat('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }
  return utcDeadlineDateFormatter;
}

/**
 * Sanitizes custom RSVP closing messages by iteratively stripping control characters,
 * HTML tags, dangerous URI schemes (`javascript:`, `data:`, `vbscript:`), and angle brackets.
 */
export function sanitizeRsvpClosedMessage(value?: string | null, maxLength = 500): string {
  if (!value || typeof value !== 'string') return '';

  let sanitized = value
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\u0000-\u001F\u007F]/g, '');

  let previous: string;
  do {
    previous = sanitized;
    sanitized = sanitized.replace(/<\/?[a-zA-Z!?][^<>@]*>/g, '');
  } while (sanitized !== previous);

  do {
    previous = sanitized;
    sanitized = sanitized.replace(/\b(?:javascript|data|vbscript)\s*:/gi, '');
  } while (sanitized !== previous);

  return sanitized
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, maxLength);
}

/**
 * Validates that a string is a real calendar date in `YYYY-MM-DD` format.
 */
export function isValidRsvpDeadlineDate(value?: string | null): boolean {
  return isValidDateOnly(value);
}

/**
 * Validates whether a number is one of the allowed grace-period hour presets.
 */
export function isValidRsvpGracePeriodHours(value: unknown): value is RsvpGracePeriodHours {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    (RSVP_GRACE_PERIOD_HOURS_OPTIONS as readonly number[]).includes(value)
  );
}

/**
 * Resolves a safe IANA timezone identifier, falling back to `UTC` if invalid or omitted.
 */
export function resolveValidTimezone(timeZone?: string | null): string {
  return resolveIanaTimeZone(timeZone, 'UTC');
}

/**
 * Formats a `YYYY-MM-DD` cutoff date as a human-readable date string (e.g. `August 15, 2026`)
 * anchored at UTC noon so local/server timezones never shift the calendar day.
 */
export function formatRsvpDeadlineDate(dateStr?: string | null): string | null {
  if (!dateStr || !isValidRsvpDeadlineDate(dateStr)) return null;
  const match = DATE_ONLY_REGEX.exec(dateStr.trim());
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcNoon = new Date(Date.UTC(year, month - 1, day, 12, 0, 0, 0));

  return getUtcDeadlineDateFormatter().format(utcNoon);
}

/**
 * Computes the exact UTC epoch timestamp (in milliseconds) for midnight at the end of
 * `dateStr` (`00:00:00.000` of the following calendar day) in the venue's IANA timezone.
 */
export function getVenueMidnightCutoffUtcMs(
  dateStr?: string | null,
  timeZone?: string | null
): number | null {
  if (!dateStr || !isValidRsvpDeadlineDate(dateStr)) return null;
  const match = DATE_ONLY_REGEX.exec(dateStr.trim());
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const safeTz = resolveValidTimezone(timeZone);

  // Midnight closing `YYYY-MM-DD` corresponds to 00:00:00.000 of the next calendar day in `safeTz`
  const nextDayUtc = new Date(Date.UTC(year, month - 1, day + 1, 0, 0, 0, 0));
  if (safeTz === 'UTC' || safeTz === 'GMT') {
    return nextDayUtc.getTime();
  }

  const resolved = resolveZonedDateTimeInstant(
    {
      year: nextDayUtc.getUTCFullYear(),
      month: nextDayUtc.getUTCMonth() + 1,
      day: nextDayUtc.getUTCDate(),
      hour: 0,
      minute: 0,
      second: 0,
    },
    safeTz
  );
  return resolved ? resolved.instant.getTime() : null;
}

export interface RsvpCutoffConfigInput {
  rsvpOpen?: boolean | null;
  rsvpDeadlineDate?: string | null;
  rsvpGracePeriodHours?: number | null;
  rsvpClosedMessage?: string | null;
  timezone?: string | null;
}

export interface RsvpCutoffEvaluation {
  isOpen: boolean;
  isManuallyLocked: boolean;
  isPastDeadline: boolean;
  isInGraceWindow: boolean;
  deadlineDate: string | null;
  formattedDeadline: string | null;
  timezone: string;
  closedMessage: string;
}

/**
 * Evaluates whether online RSVPs are currently open using the server clock (`now`),
 * manual open toggle (`rsvpOpen`), global cutoff date (`rsvpDeadlineDate`) in the
 * venue's IANA timezone, and silent grace period (`rsvpGracePeriodHours`).
 */
export function evaluateRsvpCutoff(
  config?: RsvpCutoffConfigInput | null,
  now: Date = new Date()
): RsvpCutoffEvaluation {
  const isManuallyLocked = config?.rsvpOpen === false;
  const timezone = resolveValidTimezone(config?.timezone);
  const rawDeadline = typeof config?.rsvpDeadlineDate === 'string' ? config.rsvpDeadlineDate.trim() : '';
  const deadlineDate = isValidRsvpDeadlineDate(rawDeadline) ? rawDeadline : null;
  const formattedDeadline = formatRsvpDeadlineDate(deadlineDate);

  const sanitizedCustomMessage = sanitizeRsvpClosedMessage(config?.rsvpClosedMessage);
  const closedMessage = sanitizedCustomMessage || DEFAULT_RSVP_CLOSED_MESSAGE;

  const graceHours = isValidRsvpGracePeriodHours(config?.rsvpGracePeriodHours)
    ? config.rsvpGracePeriodHours
    : 0;

  const midnightCutoffMs = deadlineDate ? getVenueMidnightCutoffUtcMs(deadlineDate, timezone) : null;
  const nowMs = now.getTime();

  let isPastDeadline = false;
  let isInGraceWindow = false;
  let isPastGraceWindow = false;

  if (midnightCutoffMs !== null) {
    const effectiveCloseMs = midnightCutoffMs + graceHours * 3_600_000;
    isPastDeadline = nowMs >= midnightCutoffMs;
    isPastGraceWindow = nowMs >= effectiveCloseMs;
    isInGraceWindow = !isManuallyLocked && isPastDeadline && !isPastGraceWindow;
  }

  const isOpen = !isManuallyLocked && !isPastGraceWindow;

  return {
    isOpen,
    isManuallyLocked,
    isPastDeadline,
    isInGraceWindow,
    deadlineDate,
    formattedDeadline,
    timezone,
    closedMessage,
  };
}
