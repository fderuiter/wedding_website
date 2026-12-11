import { Metadata } from 'next';
import { notFound } from 'next/navigation';
import ThingsToDoList from './components/ThingsToDoList';
import { SafeLinkifiedText } from '@/components/ui/SafeLinkifiedText';
import { attractionsRepository, type AttractionDTO } from '@/features/attractions';
import { withPageQuery } from '@/lib/query-wrapper';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { enforceActiveGuestPageSession } from '@/core/auth/guestInviteSession';
import {
  extractTravelLogisticsCards,
  loadVisibleHomepageLogistics,
  resolveVenueLocationFromConfig,
} from '@/lib/travelLogistics';
import { isNonPlaceholderVenueText } from '@/utils/maps';

export const metadata: Metadata = {
  title: 'Things to Do',
  alternates: {
    canonical: '/things-to-do',
  },
};

/**
 * @page ThingsToDoPage
 * @description A page that lists recommended local attractions, restaurants, hotel blocks,
 * travel advice, and shared logistics guidance for wedding guests.
 *
 * @returns {JSX.Element} The rendered "Things to Do" page.
 */
export default async function ThingsToDoPage() {
  const [, config] = await Promise.all([
    enforceActiveGuestPageSession(),
    getAppConfig(),
  ]);
  if (!isFeatureEnabled('attractions', config.modules)) {
    notFound();
  }

  const [attractions, visibleLogisticsNodes] = await Promise.all([
    withPageQuery(
      async () => {
        const rawAttractions = await attractionsRepository.getVisibleAttractions();
        return rawAttractions.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      },
      [] as AttractionDTO[]
    ),
    loadVisibleHomepageLogistics({ includePublicSubEvents: false }),
  ]);

  const { resolvedCenter, venuePin } = resolveVenueLocationFromConfig(config);
  const travelLogisticsCards = extractTravelLogisticsCards(visibleLogisticsNodes);

  const heading = isNonPlaceholderVenueText(config.venueCity)
    ? `Things to Do in ${config.venueCity.trim()}`
    : 'Things to Do';

  const travelParagraphs = (config.travelAdvice || '')
    .split(/\r?\n\s*\r?\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);

  const hasTravelGuidance = travelParagraphs.length > 0 || travelLogisticsCards.length > 0;

  return (
    <div className="container mx-auto px-4 py-8">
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
                <p key={index} className="type-body text-gray-700 dark:text-gray-300 whitespace-pre-line">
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
      <ThingsToDoList
        attractions={attractions}
        defaultCenter={resolvedCenter}
        venue={venuePin}
        timezone={config.timezone}
      />
    </div>
  );
}
