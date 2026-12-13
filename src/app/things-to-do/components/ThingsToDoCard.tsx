'use client';

import React from 'react';
import { MediaImage } from '@/components/MediaImage';
import type { AttractionDTO } from '@/features/attractions';
import { Icon } from '@/components/ui/Icon';
import { Heading, type HeadingLevel } from '@/components/ui/Layout';
import { AccessibleExternalLink } from '@/components/ui/AccessibleExternalLink';
import { sanitizeUrl } from '@/utils/urlSafety';
import { formatCategoryLabel } from '@/utils/category';
import {
  resolveDirectionsUrl,
  formatDistanceFromVenue,
  hasValidCoordinates,
  type LatLonCoordinates,
} from '@/utils/maps';
import { HotelBlockDetails } from './HotelBlockDetails';

/**
 * @interface ThingsToDoCardProps
 * @description Defines the props for the ThingsToDoCard component.
 * @property {AttractionDTO} attraction - The attraction object containing details to display.
 * @property {LatLonCoordinates | null} [venueCoords] - Optional primary wedding venue coordinates for distance display.
 * @property {string | null} [timezone] - Optional venue IANA timezone for evaluating hotel block cutoff expiration.
 * @property {boolean} [isSelected] - Highlights the card with an active border ring when synced with the map.
 * @property {(attractionId: string) => void} [onShowOnMap] - Optional callback to focus this attraction's pin on the map.
 */
interface ThingsToDoCardProps {
  attraction: AttractionDTO;
  venueCoords?: LatLonCoordinates | null;
  headingLevel?: HeadingLevel;
  timezone?: string | null;
  layout?: 'vertical' | 'horizontal';
  isSelected?: boolean;
  onShowOnMap?: (attractionId: string) => void;
}

const isSafeUrl = (url?: string): url is string => {
  if (!url) return false;
  if (url.startsWith('//')) return false;
  const lower = url.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('vbscript:')
  ) {
    return false;
  }
  return (
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('mailto:') ||
    lower.startsWith('tel:') ||
    !lower.includes(':') ||
    (lower.startsWith('/') && !lower.startsWith('//'))
  );
};

/**
 * @function ThingsToDoCard
 * @description A React component that displays a card for a "thing to do" or attraction/hotel block.
 * It includes an image, category badge, name, description, optional hotel block details, and links to website and directions.
 * @param {ThingsToDoCardProps} props - The props for the component.
 * @returns {JSX.Element} The rendered ThingsToDoCard component.
 */
const ThingsToDoCard: React.FC<ThingsToDoCardProps> = React.memo(({
  attraction,
  venueCoords,
  headingLevel = 'h2',
  timezone,
  layout = 'vertical',
  isSelected = false,
  onShowOnMap,
}) => {
  const safeBookingUrl = sanitizeUrl(attraction.bookingUrl);
  const safeWebsiteUrl = sanitizeUrl(attraction.website);
  const directionsUrl = resolveDirectionsUrl(attraction);
  const distanceLabel = formatDistanceFromVenue(venueCoords, attraction);
  const categoryLabel = formatCategoryLabel(attraction.category);
  const isHorizontal = layout === 'horizontal';
  const canShowOnMap = Boolean(
    onShowOnMap && attraction.id && hasValidCoordinates(attraction.latitude, attraction.longitude)
  );

  const validatedBookingUrl = safeBookingUrl && isSafeUrl(safeBookingUrl) ? safeBookingUrl : undefined;
  const isWebsiteUrlSafe = safeWebsiteUrl && isSafeUrl(safeWebsiteUrl);

  return (
    <article
      id={attraction.id ? `attraction-card-${attraction.id}` : undefined}
      data-selected={isSelected ? 'true' : undefined}
      tabIndex={-1}
      className={`group bg-white dark:bg-gray-800 rounded-xl border ${
        isSelected
          ? 'border-primary ring-2 ring-primary/30 dark:border-primary dark:ring-primary/40'
          : 'border-gray-200 dark:border-gray-700'
      } shadow-[var(--shadow-lg)] overflow-hidden transition-shadow duration-[var(--motion-duration-normal)] hover:shadow-xl flex scroll-mt-24 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-focus-ring,#B91C1C)] focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900 ${
        isHorizontal ? 'flex-col sm:flex-row' : 'flex-col h-full'
      }`}
      style={{ boxShadow: 'var(--shadow-lg)' }}
    >
      <div
        className={`relative overflow-hidden bg-gray-100 dark:bg-gray-900 ${
          isHorizontal ? 'h-48 sm:h-auto sm:w-48 shrink-0' : 'h-48 sm:h-56 w-full'
        }`}
      >
        <MediaImage
          media={attraction.image}
          fallbackUrl={attraction.imageUrl || '/images/placeholder.png'}
          fallbackAlt={attraction.name}
          className="object-cover w-full h-full transition-transform duration-[var(--motion-duration-normal)] group-hover:scale-105"
        />
      </div>
      <div className={`${isHorizontal ? 'p-5' : 'p-6'} flex flex-col flex-grow min-w-0`}>
        {categoryLabel && (
          <span
            data-testid="attraction-category-badge"
            className="inline-block self-start px-2.5 py-0.5 mb-2 text-xs font-medium rounded-full bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200"
          >
            {categoryLabel}
          </span>
        )}
        <Heading
          as={headingLevel}
          variant="none"
          unstyledColor
          className={`${isHorizontal ? 'text-xl' : 'text-2xl'} font-bold mb-2 text-primary dark:text-primary`}
        >
          {attraction.name}
        </Heading>
        {distanceLabel && (
          <p
            data-testid="venue-distance-badge"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-gray-700 dark:text-gray-300 mb-2"
          >
            <Icon name="MapPin" size={15} className="text-primary shrink-0" />
            <span>{distanceLabel}</span>
          </p>
        )}
        <p className="text-gray-600 dark:text-gray-400 mb-4 flex-grow">{attraction.description}</p>

        <HotelBlockDetails
          attraction={attraction}
          safeBookingUrl={validatedBookingUrl}
          timezone={timezone}
        />

        <div className="mt-auto flex flex-wrap justify-between items-center gap-2 pt-4 border-t border-gray-200 dark:border-gray-700">
          <div className="flex flex-wrap items-center gap-3">
            {canShowOnMap && onShowOnMap && attraction.id && (
              <button
                type="button"
                onClick={() => onShowOnMap(attraction.id)}
                className="min-h-11 min-w-11 inline-flex items-center gap-1.5 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 py-2 text-sm font-medium text-gray-800 dark:text-gray-100 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-focus-ring,#B91C1C)] print:hidden"
              >
                <Icon name="Map" size={16} />
                Show on map
                <span className="sr-only"> for {attraction.name}</span>
              </button>
            )}
            {isWebsiteUrlSafe && safeWebsiteUrl ? (
              <AccessibleExternalLink
                href={safeWebsiteUrl}
                srContext={`for ${attraction.name}`}
                className="min-h-11 min-w-11 inline-flex items-center text-primary dark:text-primary hover:text-primary dark:hover:text-primary transition-colors"
              >
                <Icon name="Globe" size={18} className="mr-2" />
                Website
              </AccessibleExternalLink>
            ) : null}
          </div>
          {directionsUrl ? (
            <AccessibleExternalLink
              href={directionsUrl}
              srContext={`for ${attraction.name}`}
              className="min-h-11 min-w-11 inline-flex items-center text-primary dark:text-primary hover:text-primary dark:hover:text-primary transition-colors"
            >
              <Icon name="MapPin" size={18} className="mr-2" />
              Directions
            </AccessibleExternalLink>
          ) : null}
        </div>
      </div>
    </article>
  );
});
ThingsToDoCard.displayName = 'ThingsToDoCard';

export default ThingsToDoCard;
