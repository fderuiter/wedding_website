import type { AttractionDTO } from '@/features/attractions';
import { isHotelRecommendation, partitionAttractionsByHotel } from '../attractions';

function makeAttraction(overrides: Partial<AttractionDTO>): AttractionDTO {
  return {
    id: 'attr-1',
    name: 'Sample Place',
    description: 'Sample description',
    imageUrl: '/images/placeholder.png',
    image: null,
    website: 'https://example.com',
    directions: 'https://maps.google.com',
    category: 'dining',
    latitude: 38.2975,
    longitude: -122.2869,
    isVisible: true,
    isSample: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('attractions hotel classification utilities', () => {
  describe('isHotelRecommendation', () => {
    it('classifies hotel/lodging categories case-insensitively', () => {
      expect(isHotelRecommendation(makeAttraction({ category: 'hotel' }))).toBe(true);
      expect(isHotelRecommendation(makeAttraction({ category: 'Hotel' }))).toBe(true);
      expect(isHotelRecommendation(makeAttraction({ category: 'HOTELS' }))).toBe(true);
      expect(isHotelRecommendation(makeAttraction({ category: 'Stay' }))).toBe(true);
      expect(isHotelRecommendation(makeAttraction({ category: 'Lodging' }))).toBe(true);
      expect(isHotelRecommendation(makeAttraction({ category: 'Accommodations' }))).toBe(true);
    });

    it('classifies attractions with room-block details as hotels even if category differs', () => {
      expect(
        isHotelRecommendation(makeAttraction({ category: 'venue', promoCode: 'WED26' }))
      ).toBe(true);
      expect(
        isHotelRecommendation(makeAttraction({ category: 'venue', roomRate: '$189/night' }))
      ).toBe(true);
      expect(
        isHotelRecommendation(makeAttraction({ category: 'venue', cutoffDate: 'May 15, 2026' }))
      ).toBe(true);
      expect(
        isHotelRecommendation(
          makeAttraction({ category: 'venue', bookingUrl: 'https://hotel.example.com/book' })
        )
      ).toBe(true);
      expect(
        isHotelRecommendation(makeAttraction({ category: 'venue', shuttleInfo: 'Every 30 min' }))
      ).toBe(true);
    });

    it('returns false for non-hotel attractions or invisible items', () => {
      expect(isHotelRecommendation(makeAttraction({ category: 'dining' }))).toBe(false);
      expect(
        isHotelRecommendation(makeAttraction({ category: 'venue', bookingUrl: 'javascript:alert(1)' }))
      ).toBe(false);
      expect(
        isHotelRecommendation(makeAttraction({ category: 'hotel', isVisible: false }))
      ).toBe(false);
    });
  });

  describe('partitionAttractionsByHotel', () => {
    it('partitions visible attractions into hotels and local attractions while omitting hidden ones', () => {
      const hotel = makeAttraction({ id: 'h1', name: 'Grand Hotel', category: 'hotel' });
      const dining = makeAttraction({ id: 'd1', name: 'Downtown Bistro', category: 'dining' });
      const park = makeAttraction({ id: 'p1', name: 'Sculpture Garden', category: 'activities' });
      const hidden = makeAttraction({ id: 'x1', name: 'Hidden Spot', category: 'dining', isVisible: false });

      const result = partitionAttractionsByHotel([dining, hotel, hidden, park]);
      expect(result.hotels).toEqual([hotel]);
      expect(result.localAttractions).toEqual([dining, park]);
    });
  });
});
