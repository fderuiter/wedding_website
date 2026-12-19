import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/prisma';
import { geocodeBestMatch } from '@/lib/geocoding';
import { logger } from '@/lib/logger';
import { isStaticExportBuild } from '@/lib/staticExport';
import { hasValidCoordinates, isNonPlaceholderVenueText } from '@/utils/maps';

export interface VenueCoordinateBackfillInput {
  configId: string;
  venueName?: string | null;
  venueAddress?: string | null;
  venueCity?: string | null;
  venueState?: string | null;
  venueZip?: string | null;
}

const inFlightBackfills = new Map<string, Promise<void>>();

function buildBackfillKey(
  configId: string,
  parts: Array<string | null | undefined>
): string | null {
  const cleanParts = parts
    .filter((part): part is string => isNonPlaceholderVenueText(part))
    .map((part) => part.trim())
    .filter((part) => !/^https?:\/\//i.test(part) && !part.startsWith('/'));

  if (cleanParts.length === 0) {
    return null;
  }

  return `${configId}::${cleanParts.join(', ').toLowerCase()}`;
}

/**
 * Schedules a single deduplicated background lookup for missing venue coordinates.
 * When valid coordinates resolve, atomically persists them to `AppConfig` only if the
 * stored coordinates are still `(0, 0)` and revalidates `/things-to-do`.
 * Never throws or blocks the caller's HTTP response.
 */
export function scheduleVenueCoordinateBackfill(
  input: VenueCoordinateBackfillInput
): Promise<void> | null {
  if (isStaticExportBuild()) {
    return null;
  }

  const configId = input.configId || 'global';
  const parts = [
    input.venueName,
    input.venueAddress,
    input.venueCity,
    input.venueState,
    input.venueZip,
  ];

  const key = buildBackfillKey(configId, parts);
  if (!key) {
    return null;
  }

  const existing = inFlightBackfills.get(key);
  if (existing) {
    return existing;
  }

  const task = (async () => {
    try {
      const match = await geocodeBestMatch(parts);
      if (!match || !hasValidCoordinates(match.latitude, match.longitude)) {
        return;
      }

      const result = await prisma.appConfig.updateMany({
        where: {
          id: configId,
          latitude: 0,
          longitude: 0,
        },
        data: {
          latitude: match.latitude,
          longitude: match.longitude,
        },
      });

      if (result.count > 0) {
        for (const path of ['/things-to-do', '/'] as const) {
          try {
            revalidatePath(path);
          } catch (revalidateErr) {
            logger.warn(
              `Failed to revalidate ${path} after venue coordinate backfill:`,
              revalidateErr instanceof Error ? revalidateErr.message : String(revalidateErr)
            );
          }
        }
      }
    } catch (err) {
      logger.warn(
        'Background venue coordinate backfill failed:',
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      inFlightBackfills.delete(key);
    }
  })();

  inFlightBackfills.set(key, task);
  return task;
}
