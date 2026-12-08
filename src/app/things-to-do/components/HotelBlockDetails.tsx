'use client';

import React, { useState } from 'react';
import type { AttractionDTO } from '@/features/attractions';
import { Icon } from '@/components/ui/Icon';
import { AccessibleExternalLink } from '@/components/ui/AccessibleExternalLink';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { evaluateHotelCutoff } from '@/utils/hotelCutoff';

interface HotelBlockDetailsProps {
  attraction: AttractionDTO;
  safeBookingUrl?: string;
  timezone?: string | null;
}

/**
 * Renders hotel room-block metadata (rate, promo code with clipboard copy,
 * timezone-aware cutoff date / expired warning banner, shuttle details, and
 * active or expired booking CTA). Returns null when no hotel block metadata is present.
 */
export const HotelBlockDetails: React.FC<HotelBlockDetailsProps> = ({
  attraction,
  safeBookingUrl,
  timezone,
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

  const cutoff = evaluateHotelCutoff(attraction.cutoffDate, timezone);

  const hasHotelBlock = Boolean(
    attraction.promoCode?.trim() ||
    attraction.roomRate?.trim() ||
    cutoff.displayDate ||
    safeBookingUrl ||
    attraction.shuttleInfo?.trim()
  );

  if (!hasHotelBlock) {
    return null;
  }

  return (
    <div className="mb-4 p-4 rounded-lg bg-gray-50 dark:bg-gray-900/60 border border-gray-200 dark:border-gray-700 space-y-3 text-sm">
      {attraction.roomRate && (
        <div className="flex items-center text-gray-800 dark:text-gray-200 font-medium">
          <Icon name="Tag" size={16} className="mr-2 text-primary" />
          <span>Rate: <strong className="font-semibold">{attraction.roomRate}</strong></span>
        </div>
      )}

      {attraction.promoCode && (
        <div className="flex flex-wrap items-center justify-between gap-2 p-2 bg-white dark:bg-gray-800 rounded border border-gray-200 dark:border-gray-700">
          <div className="flex items-center min-w-0">
            <Icon name="Gift" size={16} className="mr-2 text-primary shrink-0" />
            <span className="text-gray-700 dark:text-gray-300 break-words">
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

      {safeBookingUrl && (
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
  );
};
