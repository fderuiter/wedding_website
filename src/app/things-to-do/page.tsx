import { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ThingsToDoHeader } from './components/ThingsToDoHeader';
import ThingsToDoList from './components/ThingsToDoList';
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

  return (
    <div className="container mx-auto px-4 py-8">
      <ThingsToDoHeader
        venueCity={config.venueCity}
        travelAdvice={config.travelAdvice}
        travelLogisticsCards={travelLogisticsCards}
      />
      <ThingsToDoList
        attractions={attractions}
        defaultCenter={resolvedCenter}
        venue={venuePin}
        timezone={config.timezone}
      />
    </div>
  );
}
