import { logisticsService } from '@/features/logistics';
import { isPrivateContentNode, type ContentNodeDTO } from '@/features/content';
import { withPageQuery } from '@/lib/query-wrapper';
import { getCachedGeocodeBestMatch } from '@/lib/geocoding';
import { isStaticExportBuild } from '@/lib/staticExport';
import { scheduleVenueCoordinateBackfill } from '@/lib/venueCoordinateBackfill';
import {
  hasValidCoordinates,
  isNonPlaceholderVenueText,
  formatVenueStreetAddress,
  type LatLonCoordinates,
} from '@/utils/maps';
import type { VenueMapPin } from '@/app/things-to-do/components/ThingsToDoMap';

export interface VenueConfigLike {
  id?: string | null;
  venueName?: string | null;
  venueAddress?: string | null;
  venueCity?: string | null;
  venueState?: string | null;
  venueZip?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

export interface ResolvedVenueLocation {
  resolvedCenter?: [number, number];
  venueCoords?: LatLonCoordinates;
  venuePin: VenueMapPin | null;
}

export interface TravelLogisticsCard {
  id: string;
  title?: string;
  description?: string;
}

/**
 * Resolves primary wedding venue coordinates from stored config values or synchronously
 * cached geocoding results, scheduling a non-blocking background backfill on cache miss.
 */
export function resolveVenueLocationFromConfig(
  config: VenueConfigLike
): ResolvedVenueLocation {
  let resolvedCenter: [number, number] | undefined;
  let hasExactVenuePin = false;

  if (hasValidCoordinates(config.latitude, config.longitude)) {
    resolvedCenter = [config.latitude as number, config.longitude as number];
    hasExactVenuePin = true;
  } else if (!isStaticExportBuild()) {
    const venueAddressParts = [
      config.venueName,
      config.venueAddress,
      config.venueCity,
      config.venueState,
      config.venueZip,
    ];
    if (venueAddressParts.some((part) => isNonPlaceholderVenueText(part))) {
      const cached = getCachedGeocodeBestMatch(venueAddressParts);
      if (cached.hit) {
        if (cached.match && hasValidCoordinates(cached.match.latitude, cached.match.longitude)) {
          resolvedCenter = [cached.match.latitude, cached.match.longitude];
          hasExactVenuePin =
            isNonPlaceholderVenueText(config.venueAddress) ||
            isNonPlaceholderVenueText(config.venueName);
        }
      } else {
        void scheduleVenueCoordinateBackfill({
          configId: config.id || 'global',
          venueName: config.venueName,
          venueAddress: config.venueAddress,
          venueCity: config.venueCity,
          venueState: config.venueState,
          venueZip: config.venueZip,
        });
      }
    }
  }

  const venuePin: VenueMapPin | null =
    hasExactVenuePin && resolvedCenter
      ? {
        name: isNonPlaceholderVenueText(config.venueName)
          ? config.venueName!.trim()
          : 'Wedding Venue',
        address: formatVenueStreetAddress(config),
        latitude: resolvedCenter[0],
        longitude: resolvedCenter[1],
      }
      : null;

  const venueCoords: LatLonCoordinates | undefined = resolvedCenter
    ? { latitude: resolvedCenter[0], longitude: resolvedCenter[1] }
    : undefined;

  return {
    resolvedCenter,
    venueCoords,
    venuePin,
  };
}

/**
 * Loads visible (non-private) homepage logistics/content nodes via `logisticsService.getHomepageLogistics`.
 */
export async function loadVisibleHomepageLogistics(options?: {
  includePublicSubEvents?: boolean;
}): Promise<ContentNodeDTO[]> {
  const rawNodes = await withPageQuery(
    () =>
      options === undefined
        ? logisticsService.getHomepageLogistics()
        : logisticsService.getHomepageLogistics(options),
    [] as ContentNodeDTO[]
  );
  return rawNodes.filter((node) => !isPrivateContentNode(node));
}

/**
 * Extracts visible `Logistics` travel cards (excluding ceremony/reception details and
 * accommodations intro cards) so `/` and `/things-to-do` render identical travel guidance.
 */
export function extractTravelLogisticsCards(
  contentNodes: ContentNodeDTO[]
): TravelLogisticsCard[] {
  const cards: TravelLogisticsCard[] = [];

  for (const node of contentNodes) {
    if (isPrivateContentNode(node)) continue;
    const isLogisticsType = node.type === 'Logistics' || node.tags.includes('Logistics');
    if (!isLogisticsType) continue;

    const data = node.data as Record<string, unknown> | null | undefined;
    if (!data || typeof data !== 'object') continue;
    if (data.isVisible === false) continue;

    const ceremonyTitle = typeof data.ceremonyTitle === 'string' ? data.ceremonyTitle.trim() : '';
    const title = typeof data.title === 'string' ? data.title.trim() : '';
    const description = typeof data.description === 'string' ? data.description.trim() : '';

    if (ceremonyTitle || title.includes('Accommodations')) continue;
    if (!title && !description) continue;

    cards.push({
      id: node.id,
      title: title || undefined,
      description: description || undefined,
    });
  }

  return cards;
}
