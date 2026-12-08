'use client';

import React, { useState } from 'react';
import { MediaImage } from '@/components/MediaImage';
import type { AttractionDTO } from '@/features/attractions';
import { Icon } from '@/components/ui/Icon';
import { Heading, type HeadingLevel } from '@/components/ui/Layout';
import { AccessibleExternalLink } from '@/components/ui/AccessibleExternalLink';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { sanitizeUrl } from '@/utils/validation';
import { evaluateHotelCutoff } from '@/utils/hotelCutoff';
import { formatCategoryLabel } from '@/utils/category';
import {
  resolveDirectionsUrl,
  formatDistanceFromVenue,
  type LatLonCoordinates,
} from '@/utils/maps';

/**
 * @interface ThingsToDoCardProps
 * @description Defines the props for the ThingsToDoCard component.
 * @property {AttractionDTO} attraction - The attraction object containing details to display.
 * @property {LatLonCoordinates | null} [venueCoords] - Optional primary wedding venue coordinates for distance display.
 * @property {string | null} [timezone] - Optional venue IANA timezone for evaluating hotel block cutoff expiration.
 */
interface ThingsToDoCardProps {
  attraction: AttractionDTO;
  venueCoords?: LatLonCoordinates | null;
  headingLevel?: HeadingLevel;
  timezone?: string | null;
  layout?: 'vertical' | 'horizontal';
}

/**
 * @function ThingsToDoCard
 * @description A React component that displays a card for a "thing to do" or attraction/hotel block.
 * It includes an image, category badge, name, description, optional hotel block details, and links to website and directions.
 * @param {ThingsToDoCardProps} props - The props for the component.
 * @returns {JSX.Element} The rendered ThingsToDoCard component.
 */
const ThingsToDoCard: React.FC<ThingsToDoCardProps> = ({
  attraction,
  venueCoords,
  headingLevel = 'h2',
  timezone,
  layout = 'vertical',
}) => {
  const [copied, setCopied] = useState(false);

  const handleCopyCode = async () => {
    if (!attraction.promoCode) return;
    try {
      await navigator.clipboard.writeText(attraction.promoCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback if clipboard API is restricted
    }
  };

  const safeBookingUrl = sanitizeUrl(attraction.bookingUrl);
  const safeWebsiteUrl = sanitizeUrl(attraction.website);
  const directionsUrl = resolveDirectionsUrl(attraction);
  const distanceLabel = formatDistanceFromVenue(venueCoords, attraction);
  const categoryLabel = formatCategoryLabel(attraction.category);
  const isHorizontal = layout === 'horizontal';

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

  const isBookingUrlSafe = safeBookingUrl && isSafeUrl(safeBookingUrl);
  const isWebsiteUrlSafe = safeWebsiteUrl && isSafeUrl(safeWebsiteUrl);
  const cutoff = evaluateHotelCutoff(attraction.cutoffDate, timezone);

  const hasHotelBlock = Boolean(
    attraction.promoCode?.trim() ||
    attraction.roomRate?.trim() ||
    cutoff.displayDate ||
    (isBookingUrlSafe && safeBookingUrl) ||
    attraction.shuttleInfo?.trim()
  );

  return (
    <article
      className={`group bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 shadow-[var(--shadow-lg)] overflow-hidden transition-shadow duration-[var(--motion-duration-normal)] hover:shadow-xl flex ${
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

        {hasHotelBlock && (
          <div className="mb-4 p-4 rounded-lg bg-gray-50 dark:bg-gray-900/60 border border-gray-200 dark:border-gray-700 space-y-3 text-sm">
            {attraction.roomRate && (
              <div className="flex items-center text-gray-800 dark:text-gray-200 font-medium">
                <Icon name="Tag" size={16} className="mr-2 text-primary" />
                <span>Rate: <strong className="font-semibold">{attraction.roomRate}</strong></span>
              </div>
            )}

            {attraction.promoCode && (
              <div className="flex items-center justify-between gap-2 p-2 bg-white dark:bg-gray-800 rounded border border-gray-200 dark:border-gray-700">
                <div className="flex items-center overflow-hidden">
                  <Icon name="Gift" size={16} className="mr-2 text-primary shrink-0" />
                  <span className="text-gray-700 dark:text-gray-300 truncate">
                    Code: <code className="font-mono font-bold bg-gray-100 dark:bg-gray-700 px-1.5 py-0.5 rounded text-primary">{attraction.promoCode}</code>
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleCopyCode}
                  aria-label={
                    copied
                      ? `Copied! Promo code ${attraction.promoCode} for ${attraction.name} copied`
                      : `Copy Code: copy promo code ${attraction.promoCode} for ${attraction.name}`
                  }
                  className="px-2.5 py-1 text-xs font-semibold rounded bg-primary text-white hover:bg-primary/90 transition-colors shrink-0"
                >
                  {copied ? 'Copied!' : 'Copy Code'}
                </button>
                <LiveStatusRegion>
                  {copied ? `Promo code ${attraction.promoCode} copied to clipboard.` : ''}
                </LiveStatusRegion>
              </div>
            )}

            {cutoff.displayDate && (
              cutoff.isExpired ? (
                <div
                  role="alert"
                  data-testid="hotel-cutoff-expired-banner"
                  className="flex items-start gap-2 p-2.5 rounded-md bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800/60 text-xs font-medium"
                >
                  <Icon
                    name="AlertTriangle"
                    size={16}
                    className="mt-0.5 shrink-0 text-rose-600 dark:text-rose-400"
                  />
                  <span>Room block expired on {cutoff.displayDate}</span>
                </div>
              ) : (
                <div className="flex items-start p-2 rounded bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/50">
                  <Icon name="Calendar" size={16} className="mr-2 mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
                  <span><strong>Cutoff Date:</strong> {cutoff.displayDate}</span>
                </div>
              )
            )}

            {attraction.shuttleInfo && (
              <div className="flex items-start text-gray-700 dark:text-gray-300">
                <Icon name="Truck" size={16} className="mr-2 mt-0.5 shrink-0 text-primary" />
                <span><strong>Shuttle:</strong> {attraction.shuttleInfo}</span>
              </div>
            )}

            {isBookingUrlSafe && safeBookingUrl && (
              <div className="pt-1">
                {cutoff.isExpired ? (
                  <AccessibleExternalLink
                    href={safeBookingUrl}
                    srContext={`for ${attraction.name}`}
                    className="w-full min-h-11 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs sm:text-sm font-medium text-gray-700 dark:text-gray-200 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 hover:text-gray-900 dark:hover:text-white transition-colors"
                  >
                    <span>Check Standard Rates (Block Expired)</span>
                    <Icon
                      name="ExternalLink"
                      size={15}
                      className="text-gray-500 dark:text-gray-400 shrink-0"
                    />
                  </AccessibleExternalLink>
                ) : (
                  <AccessibleExternalLink
                    href={safeBookingUrl}
                    srContext={`for ${attraction.name}`}
                    className="w-full min-h-11 inline-flex items-center justify-center px-4 py-2.5 bg-primary text-white font-semibold rounded-lg hover:bg-primary/90 transition-colors"
                  >
                    <Icon name="ExternalLink" size={16} className="mr-2" />
                    Book Hotel Block
                  </AccessibleExternalLink>
                )}
              </div>
            )}
          </div>
        )}

        <div className="mt-auto flex justify-between items-center pt-4 border-t border-gray-200 dark:border-gray-700">
          {isWebsiteUrlSafe && safeWebsiteUrl ? (
            <AccessibleExternalLink
              href={safeWebsiteUrl}
              srContext={`for ${attraction.name}`}
              className="min-h-11 min-w-11 inline-flex items-center text-primary dark:text-primary hover:text-primary dark:hover:text-primary transition-colors"
            >
              <Icon name="Globe" size={18} className="mr-2" />
              Website
            </AccessibleExternalLink>
          ) : <div />}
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
};

export default ThingsToDoCard;
