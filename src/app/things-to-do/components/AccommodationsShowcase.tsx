'use client';

import React from 'react';
import type { AttractionDTO } from '@/features/attractions';
import type { LatLonCoordinates } from '@/utils/maps';
import ThingsToDoCard from './ThingsToDoCard';

interface AccommodationsShowcaseProps {
  hotels: AttractionDTO[];
  venueCoords?: LatLonCoordinates;
  timezone?: string | null;
  selectedAttractionId?: string | null;
  onShowOnMap?: (attractionId: string) => void;
}

/**
 * Renders the dedicated full-width "Accommodations & Hotel Blocks" section
 * above the local attractions explorer. Returns null when no hotels exist.
 */
export const AccommodationsShowcase: React.FC<AccommodationsShowcaseProps> = React.memo(({
  hotels,
  venueCoords,
  timezone,
  selectedAttractionId,
  onShowOnMap,
}) => {
  if (hotels.length === 0) {
    return null;
  }

  return (
    <section
      aria-labelledby="accommodations-heading"
      data-testid="hotel-blocks-showcase"
      className="space-y-6"
    >
      <div className="border-b border-gray-200 dark:border-gray-700 pb-3">
        <h2
          id="accommodations-heading"
          className="text-2xl sm:text-3xl font-bold text-primary dark:text-primary"
        >
          Accommodations &amp; Hotel Blocks
        </h2>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
        {hotels.map((hotel) => (
          <ThingsToDoCard
            key={hotel.id || hotel.name}
            attraction={hotel}
            venueCoords={venueCoords}
            headingLevel="h3"
            timezone={timezone}
            isSelected={Boolean(hotel.id && selectedAttractionId === hotel.id)}
            onShowOnMap={onShowOnMap}
          />
        ))}
      </div>
    </section>
  );
});
AccommodationsShowcase.displayName = 'AccommodationsShowcase';
