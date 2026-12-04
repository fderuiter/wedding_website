/** @jest-environment node */

import { mapSettledWithConcurrency, mapWithConcurrency } from '../concurrency';

describe('concurrency utilities', () => {
  describe('mapSettledWithConcurrency', () => {
    it('returns an empty array immediately when input is empty', async () => {
      const mapper = jest.fn();
      await expect(mapSettledWithConcurrency([], 4, mapper)).resolves.toEqual([]);
      expect(mapper).not.toHaveBeenCalled();
    });

    it('bounds active worker concurrency and preserves input index ordering', async () => {
      let active = 0;
      let peakActive = 0;
      const items = [30, 5, 20, 10, 15, 2];

      const results = await mapSettledWithConcurrency(items, 2, async (delayMs, idx) => {
        active += 1;
        peakActive = Math.max(peakActive, active);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        active -= 1;
        return `${idx}:${delayMs}`;
      });

      expect(peakActive).toBeLessThanOrEqual(2);
      expect(results).toEqual(['0:30', '1:5', '2:20', '3:10', '4:15', '5:2']);
    });
  });

  describe('mapWithConcurrency', () => {
    it('returns an empty array immediately when input is empty', async () => {
      const mapper = jest.fn();
      await expect(mapWithConcurrency([], 4, mapper)).resolves.toEqual([]);
      expect(mapper).not.toHaveBeenCalled();
    });

    it('awaits in-flight workers before rethrowing the first error and stops scheduling queued items', async () => {
      const startedIndices: number[] = [];
      let slowWorkerCompleted = false;

      await expect(
        mapWithConcurrency(['slow-ok', 'fast-fail', 'never-scheduled'], 2, async (item, idx) => {
          startedIndices.push(idx);
          if (item === 'fast-fail') {
            throw new Error('upload failed');
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
          slowWorkerCompleted = true;
          return item;
        })
      ).rejects.toThrow('upload failed');

      expect(slowWorkerCompleted).toBe(true);
      expect(startedIndices).toEqual([0, 1]);
    });
  });
});
