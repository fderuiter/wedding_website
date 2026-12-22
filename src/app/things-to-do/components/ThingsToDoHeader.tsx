'use client';

import { useEffectiveDemoSiteConfig } from '@/components/demo/DemoContext';
import { SafeLinkifiedText } from '@/components/ui/SafeLinkifiedText';
import type { TravelLogisticsCard } from '@/lib/travelLogistics';
import { isNonPlaceholderVenueText } from '@/utils/maps';

interface ThingsToDoHeaderProps {
  venueCity?: string | null;
  travelAdvice?: string | null;
  travelLogisticsCards: TravelLogisticsCard[];
}

export function ThingsToDoHeader({
  venueCity,
  travelAdvice,
  travelLogisticsCards,
}: ThingsToDoHeaderProps) {
  const effectiveConfig = useEffectiveDemoSiteConfig({
    venueCity,
    travelAdvice,
  });

  const heading = isNonPlaceholderVenueText(effectiveConfig.venueCity)
    ? `Things to Do in ${effectiveConfig.venueCity.trim()}`
    : 'Things to Do';

  const travelParagraphs = (effectiveConfig.travelAdvice || '')
    .split(/\r?\n\s*\r?\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);

  const hasTravelGuidance = travelParagraphs.length > 0 || travelLogisticsCards.length > 0;

  return (
    <>
      <h1 className="text-4xl font-bold text-center mb-8 text-primary dark:text-primary">
        {heading}
      </h1>
      {hasTravelGuidance && (
        <section
          aria-labelledby="travel-advice-heading"
          data-testid="getting-here-travel-section"
          className="mx-auto mb-10 max-w-4xl rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-6 sm:p-8 shadow-[var(--shadow-lg)] space-y-5"
          style={{ boxShadow: 'var(--shadow-lg)' }}
        >
          <h2
            id="travel-advice-heading"
            className="text-2xl font-bold text-primary dark:text-primary"
          >
            Getting Here &amp; Travel Advice
          </h2>
          {travelParagraphs.length > 0 && (
            <div className="space-y-3">
              {travelParagraphs.map((paragraph, index) => (
                <p
                  key={index}
                  className="type-body text-gray-700 dark:text-gray-300 whitespace-pre-line"
                >
                  <SafeLinkifiedText text={paragraph} />
                </p>
              ))}
            </div>
          )}
          {travelLogisticsCards.length > 0 && (
            <div
              data-testid="travel-logistics-cards"
              className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1"
            >
              {travelLogisticsCards.map((card) => (
                <article
                  key={card.id}
                  className="rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50/70 dark:bg-gray-900/50 p-4 space-y-1.5"
                >
                  {card.title && (
                    <h3 className="text-base font-semibold text-gray-900 dark:text-gray-100 leading-snug">
                      {card.title}
                    </h3>
                  )}
                  {card.description && (
                    <p className="text-sm text-gray-700 dark:text-gray-300 whitespace-pre-line">
                      <SafeLinkifiedText text={card.description} />
                    </p>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>
      )}
    </>
  );
}
