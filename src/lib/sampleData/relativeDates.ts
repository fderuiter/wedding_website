/**
 * Shared relative future date utilities for sample archetypes and the static demo.
 *
 * Keeps demo wedding dates, hotel block cutoff dates, and sub-event timestamps
 * evergreen relative to a reference clock (snapped to a Saturday 6–8 months ahead
 * in each archetype's venue timezone). Intentionally Zod-free so it can be safely
 * imported by root/public client components without violating bundle guards.
 */

import {
  extractVenueDateAndTime,
  resolveVenueDateTimeInstant,
  subtractCalendarDays,
} from '@/utils/venueDateTime';
import { getZonedDateTimeParts, isValidDateOnly } from '@/utils/zonedDateTime';

export type DemoArchetypeKey = 'classic' | 'destination' | 'romantic';

interface ArchetypeDateSpec {
  timezone: string;
  monthsAhead: number;
  ceremonyTime: string;
  cutoffDaysBefore: number;
}

const ARCHETYPE_DATE_SPECS: Readonly<Record<DemoArchetypeKey, ArchetypeDateSpec>> = {
  classic: {
    timezone: 'America/Chicago',
    monthsAhead: 6,
    ceremonyTime: '16:00',
    cutoffDaysBefore: 35,
  },
  romantic: {
    timezone: 'America/Los_Angeles',
    monthsAhead: 7,
    ceremonyTime: '16:00',
    cutoffDaysBefore: 40,
  },
  destination: {
    timezone: 'America/New_York',
    monthsAhead: 8,
    ceremonyTime: '16:30',
    cutoffDaysBefore: 45,
  },
};

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface ArchetypeSchedule {
  archetype: DemoArchetypeKey;
  timezone: string;
  /** Canonical venue-local Saturday wedding date (`YYYY-MM-DD`). */
  weddingDateOnly: string;
  /** UTC ISO timestamp for the ceremony start in the venue timezone. */
  weddingDateIso: string;
  /** Canonical hotel block cutoff date (`YYYY-MM-DD`), 35–45 days before the wedding. */
  hotelCutoffDate: string;
  /** Resolves a sub-event timestamp offset by `dayOffset` days from the wedding date at local `timeHHMM`. */
  resolveEventIso: (dayOffset: number, timeHHMM: string) => string;
}

function formatUtcDateOnly(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shiftCalendarDays(dateOnlyStr: string, offsetDays: number): string {
  const match = DATE_ONLY_REGEX.exec(dateOnlyStr.trim());
  if (!match) return dateOnlyStr;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const shifted = new Date(Date.UTC(year, month - 1, day + offsetDays));
  return formatUtcDateOnly(shifted);
}

function resolveVenueIsoOrFallback(
  dateOnlyStr: string,
  timeHHMM: string,
  timezone: string,
): string {
  const instant = resolveVenueDateTimeInstant(dateOnlyStr, timeHHMM, timezone);
  if (instant) {
    return instant.toISOString();
  }
  return `${dateOnlyStr}T${timeHHMM}:00.000Z`;
}

function computeFutureSaturdayDateOnly(
  referenceDate: Date,
  monthsAhead: number,
  timezone: string,
): string {
  const safeRef = Number.isNaN(referenceDate.getTime()) ? new Date() : referenceDate;
  const parts = getZonedDateTimeParts(safeRef, timezone);
  const baseYear = Number(parts.year);
  const baseMonth = Number(parts.month);
  const baseDay = Number(parts.day);

  const totalMonths = baseYear * 12 + (baseMonth - 1) + monthsAhead;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  const daysInTargetMonth = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  const clampedDay = Math.min(baseDay, daysInTargetMonth);

  const targetUtc = new Date(Date.UTC(targetYear, targetMonth - 1, clampedDay));
  const dayOfWeek = targetUtc.getUTCDay();
  const daysUntilSaturday = (6 - dayOfWeek + 7) % 7;
  const saturdayUtc = new Date(
    Date.UTC(targetYear, targetMonth - 1, clampedDay + daysUntilSaturday),
  );
  return formatUtcDateOnly(saturdayUtc);
}

function buildScheduleForDateOnly(
  archetype: DemoArchetypeKey,
  weddingDateOnly: string,
  spec: ArchetypeDateSpec,
): ArchetypeSchedule {
  const weddingDateIso = resolveVenueIsoOrFallback(
    weddingDateOnly,
    spec.ceremonyTime,
    spec.timezone,
  );
  const hotelCutoffDate = subtractCalendarDays(weddingDateOnly, spec.cutoffDaysBefore);
  return {
    archetype,
    timezone: spec.timezone,
    weddingDateOnly,
    weddingDateIso,
    hotelCutoffDate,
    resolveEventIso: (dayOffset: number, timeHHMM: string) =>
      resolveVenueIsoOrFallback(
        shiftCalendarDays(weddingDateOnly, dayOffset),
        timeHHMM,
        spec.timezone,
      ),
  };
}

/**
 * Computes a deterministic future wedding schedule for an archetype relative to
 * `referenceDate` (defaults to the current clock). Each wedding date snaps to a
 * Saturday 6–8 months ahead in the venue timezone, with hotel cutoffs 35–45 days prior.
 */
export function getArchetypeSchedule(
  archetype: DemoArchetypeKey = 'classic',
  referenceDate: Date = new Date(),
): ArchetypeSchedule {
  const spec = ARCHETYPE_DATE_SPECS[archetype] ?? ARCHETYPE_DATE_SPECS.classic;
  const weddingDateOnly = computeFutureSaturdayDateOnly(
    referenceDate,
    spec.monthsAhead,
    spec.timezone,
  );
  return buildScheduleForDateOnly(archetype, weddingDateOnly, spec);
}

/**
 * Derives an archetype schedule anchored to an existing `weddingDate` (e.g., a
 * build-time wedding date serialized in SSR HTML) so server and client hydration
 * snapshots match identically before client-side clock synchronization runs.
 */
export function getArchetypeScheduleFromWeddingDate(
  archetype: DemoArchetypeKey,
  weddingDate: Date | string,
): ArchetypeSchedule {
  const spec = ARCHETYPE_DATE_SPECS[archetype] ?? ARCHETYPE_DATE_SPECS.classic;
  const extracted =
    typeof weddingDate === 'string' && isValidDateOnly(weddingDate.trim())
      ? weddingDate.trim()
      : extractVenueDateAndTime(weddingDate, spec.timezone).date;

  if (extracted && isValidDateOnly(extracted)) {
    return buildScheduleForDateOnly(archetype, extracted, spec);
  }
  return getArchetypeSchedule(archetype);
}
