import type { AttractionDTO } from '@/features/attractions';
import { normalizeCategoryKey } from '@/utils/category';
import { sanitizeUrl } from '@/utils/validation';

const HOTEL_CATEGORY_KEYS = new Set([
  'hotel',
  'hotels',
  'stay',
  'lodging',
  'accommodation',
  'accommodations',
]);

/**
 * Classifies whether a visible attraction represents a hotel / accommodation
 * recommendation (either by category or by populated room-block metadata).
 */
export function isHotelRecommendation(attraction: AttractionDTO): boolean {
  if (attraction.isVisible === false) return false;

  const normalizedCategory = normalizeCategoryKey(attraction.category);
  const isHotelCategory = HOTEL_CATEGORY_KEYS.has(normalizedCategory);
  const hasRoomBlockDetails = Boolean(
    attraction.promoCode?.trim() ||
    attraction.roomRate?.trim() ||
    attraction.cutoffDate?.trim() ||
    sanitizeUrl(attraction.bookingUrl) ||
    attraction.shuttleInfo?.trim()
  );

  return isHotelCategory || hasRoomBlockDetails;
}

/**
 * Partitions visible attractions into hotel blocks and local attractions/dining
 * while preserving their relative ordering.
 */
export function partitionAttractionsByHotel(attractions: AttractionDTO[]): {
  hotels: AttractionDTO[];
  localAttractions: AttractionDTO[];
} {
  const hotels: AttractionDTO[] = [];
  const localAttractions: AttractionDTO[] = [];

  for (const attraction of attractions) {
    if (attraction.isVisible === false) continue;
    if (isHotelRecommendation(attraction)) {
      hotels.push(attraction);
    } else {
      localAttractions.push(attraction);
    }
  }

  return { hotels, localAttractions };
}
