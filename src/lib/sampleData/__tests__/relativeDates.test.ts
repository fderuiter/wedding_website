/**
 * @jest-environment node
 */

import { evaluateHotelCutoff } from '@/utils/hotelCutoff';
import {
  getArchetypeSchedule,
  getArchetypeScheduleFromWeddingDate,
  type DemoArchetypeKey,
} from '../relativeDates';
import { buildArchetypePresets } from '../archetypes';

function getUtcDayOfWeek(dateOnly: string): number {
  const [y, m, d] = dateOnly.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function calendarDaysBetween(earlierDateOnly: string, laterDateOnly: string): number {
  const [y1, m1, d1] = earlierDateOnly.split('-').map(Number);
  const [y2, m2, d2] = laterDateOnly.split('-').map(Number);
  const ms1 = Date.UTC(y1, m1 - 1, d1);
  const ms2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((ms2 - ms1) / 86_400_000);
}

describe('Relative demo dates and clean archetype presets', () => {
  const fixedRef = new Date('2026-12-15T18:00:00.000Z');

  test.each<DemoArchetypeKey>(['classic', 'destination', 'romantic'])(
    'getArchetypeSchedule(%s) snaps to a future Saturday 6–8 months ahead with active 35–45 day hotel cutoff',
    (archetype) => {
      const schedule = getArchetypeSchedule(archetype, fixedRef);

      expect(schedule.weddingDateOnly).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(getUtcDayOfWeek(schedule.weddingDateOnly)).toBe(6);

      const weddingMs = Date.parse(schedule.weddingDateIso);
      expect(weddingMs).toBeGreaterThan(fixedRef.getTime());

      const daysAhead = (weddingMs - fixedRef.getTime()) / 86_400_000;
      expect(daysAhead).toBeGreaterThanOrEqual(175);
      expect(daysAhead).toBeLessThanOrEqual(255);

      const cutoffDiff = calendarDaysBetween(schedule.hotelCutoffDate, schedule.weddingDateOnly);
      expect(cutoffDiff).toBeGreaterThanOrEqual(35);
      expect(cutoffDiff).toBeLessThanOrEqual(45);

      const cutoffEval = evaluateHotelCutoff(schedule.hotelCutoffDate, schedule.timezone, fixedRef);
      expect(cutoffEval.isExpired).toBe(false);
      expect(cutoffEval.normalizedDate).toBe(schedule.hotelCutoffDate);

      const welcomeStart = Date.parse(schedule.resolveEventIso(-1, '18:00'));
      const ceremonyStart = Date.parse(schedule.resolveEventIso(0, '16:00'));
      const brunchEnd = Date.parse(schedule.resolveEventIso(1, '13:00'));
      expect(welcomeStart).toBeLessThan(ceremonyStart);
      expect(ceremonyStart).toBeLessThan(brunchEnd);
    },
  );

  test('getArchetypeSchedule handles month-end rollover safely across leap years', () => {
    const aug31 = new Date('2027-08-31T15:00:00.000Z');
    const schedule = getArchetypeSchedule('classic', aug31);
    expect(getUtcDayOfWeek(schedule.weddingDateOnly)).toBe(6);
    expect(schedule.weddingDateOnly.startsWith('2028-02-') || schedule.weddingDateOnly.startsWith('2028-03-')).toBe(true);
  });

  test('getArchetypeScheduleFromWeddingDate reproduces the exact same schedule for hydration', () => {
    const computed = getArchetypeSchedule('classic', fixedRef);
    const anchored = getArchetypeScheduleFromWeddingDate('classic', computed.weddingDateIso);

    expect(anchored.weddingDateOnly).toBe(computed.weddingDateOnly);
    expect(anchored.weddingDateIso).toBe(computed.weddingDateIso);
    expect(anchored.hotelCutoffDate).toBe(computed.hotelCutoffDate);
    expect(anchored.resolveEventIso(-1, '18:00')).toBe(computed.resolveEventIso(-1, '18:00'));
  });

  test('buildArchetypePresets(referenceDate) produces valid schemas with zero example.com vendor or payment URLs', () => {
    const presets = buildArchetypePresets(fixedRef);

    for (const archetype of ['classic', 'destination', 'romantic'] as const) {
      const preset = presets[archetype];
      const expectedSchedule = getArchetypeSchedule(archetype, fixedRef);

      expect(preset.siteConfig.weddingDate).toBe(expectedSchedule.weddingDateIso);
      expect(preset.siteConfig.defaultPaymentHandle).not.toMatch(/example\.com/i);
      expect(preset.siteConfig.defaultPaymentHandle).not.toMatch(/^https?:\/\//i);

      for (const item of preset.registryItems) {
        expect(item.vendorUrl).toBeUndefined();
        if (item.paymentHandle) {
          expect(item.paymentHandle).not.toMatch(/example\.com/i);
          expect(item.paymentHandle).not.toMatch(/^https?:\/\//i);
        }
      }

      const hotel = preset.attractions.find((a) => Boolean(a.promoCode));
      expect(hotel?.cutoffDate).toBe(expectedSchedule.hotelCutoffDate);
      expect(
        evaluateHotelCutoff(hotel?.cutoffDate, preset.siteConfig.timezone, fixedRef).isExpired,
      ).toBe(false);

      for (const evt of preset.subEvents) {
        expect(Date.parse(evt.startTime)).toBeGreaterThan(fixedRef.getTime());
        expect(Date.parse(evt.endTime)).toBeGreaterThan(Date.parse(evt.startTime));
      }
    }
  });
});
