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
 * Returns true if the given category string corresponds to a hotel or
 * accommodation category (case-insensitively), regardless of visibility.
 */
export function isHotelCategory(category?: string | null): boolean {
  const normalizedCategory = normalizeCategoryKey(category);
  return HOTEL_CATEGORY_KEYS.has(normalizedCategory);
}

/**
 * Returns true if an attraction has any populated room-block metadata
 * (promo code, room rate, cutoff date, valid booking URL, or shuttle details),
 * regardless of visibility.
 */
export function hasHotelBlockDetails(
  attraction: Partial<
    Pick<AttractionDTO, 'promoCode' | 'roomRate' | 'cutoffDate' | 'bookingUrl' | 'shuttleInfo'>
  >
): boolean {
  return Boolean(
    attraction.promoCode?.trim() ||
    attraction.roomRate?.trim() ||
    attraction.cutoffDate?.trim() ||
    sanitizeUrl(attraction.bookingUrl) ||
    attraction.shuttleInfo?.trim()
  );
}

/**
 * Classifies whether a visible attraction represents a hotel / accommodation
 * recommendation (either by category or by populated room-block metadata).
 */
export function isHotelRecommendation(attraction: AttractionDTO): boolean {
  if (attraction.isVisible === false) return false;
  return isHotelCategory(attraction.category) || hasHotelBlockDetails(attraction);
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
