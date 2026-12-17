import { Metadata } from 'next';
import HomePageClient from '@/components/home/HomePageClient';
import {
  resolveShowcaseSocialPreviewUrl,
  SHOWCASE_DESCRIPTION,
  SHOWCASE_OG_IMAGE_ALT,
  SHOWCASE_OG_IMAGE_HEIGHT,
  SHOWCASE_OG_IMAGE_WIDTH,
  SHOWCASE_SITE_NAME,
  SHOWCASE_TITLE,
} from '@/app/metadata';
import { resolveAbsoluteUrl, resolveSiteBaseUrl } from '@/lib/basePath';
import { getAppConfig, toPublicAppConfig } from '@/lib/config';
import { attractionsRepository, type AttractionDTO } from '@/features/attractions';
import { subEventService } from '@/features/sub-events';
import { ContentNodeSchema, isPrivateContentNode, type AppConfigDTO, type ContentNodeDTO } from '@/features/content';
import { enforceActiveGuestPageSession, getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { isFeatureEnabled } from '@/lib/modules';
import { withPageQuery } from '@/lib/query-wrapper';
import { isStaticExportBuild } from '@/lib/sampleData/builder';
import type { InitialScheduleMeta } from '@/types/guestBootstrap';
import { evaluateRsvpCutoff } from '@/utils/rsvpDeadline';
import {
  loadVisibleHomepageLogistics,
  resolveVenueLocationFromConfig,
} from '@/lib/travelLogistics';

const REPO_URL = 'https://github.com/fderuiter/wedding_website';
const LICENSE_URL = 'https://www.gnu.org/licenses/agpl-3.0.html';

function cleanVenueField(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const upper = trimmed.toUpperCase();
  if (upper === 'TBD' || upper === 'TBD VENUE') return undefined;
  return trimmed;
}

function buildHomePageJsonLd(config: AppConfigDTO, isStaticExport: boolean): Record<string, unknown> {
  const baseUrl = resolveSiteBaseUrl(config.baseUrl || 'http://localhost:3000');

  if (isStaticExport) {
    return {
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: SHOWCASE_SITE_NAME,
      applicationCategory: 'WebApplication',
      operatingSystem: 'Web, Docker, Node.js',
      description: SHOWCASE_DESCRIPTION,
      url: baseUrl,
      image: resolveShowcaseSocialPreviewUrl(baseUrl),
      license: LICENSE_URL,
      codeRepository: REPO_URL,
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
      },
    };
  }

  const partner1 = config.partner1Name || config.brideName || '';
  const partner2 = config.partner2Name || config.groomName || '';
  const cleanVenueName = cleanVenueField(config.venueName);
  const cleanStreetAddress = cleanVenueField(config.venueAddress);
  const cleanLocality = cleanVenueField(config.venueCity);
  const cleanRegion = cleanVenueField(config.venueState);
  const cleanPostalCode = cleanVenueField(config.venueZip);

  const title = partner1 && partner2
    ? `${partner1} & ${partner2}'s Wedding`
    : 'Wedding Website';
  const description = config.seoDescription || (
    partner1 && partner2
      ? `Join ${partner1} and ${partner2} for their wedding celebration${cleanVenueName ? ` at ${cleanVenueName}` : ''}.`
      : 'Welcome to our wedding website.'
  );

  const addressFields: Record<string, string> = {};
  if (cleanStreetAddress) addressFields.streetAddress = cleanStreetAddress;
  if (cleanLocality) addressFields.addressLocality = cleanLocality;
  if (cleanRegion) addressFields.addressRegion = cleanRegion;
  if (cleanPostalCode) addressFields.postalCode = cleanPostalCode;

  const hasAddressFields = Object.keys(addressFields).length > 0;
  const location =
    cleanVenueName || hasAddressFields
      ? {
        '@type': 'Place',
        ...(cleanVenueName ? { name: cleanVenueName } : {}),
        ...(hasAddressFields
          ? {
            address: {
              '@type': 'PostalAddress',
              ...addressFields,
              addressCountry: 'US',
            },
          }
          : {}),
      }
      : undefined;

  return {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: title,
    startDate: config.weddingDate.toISOString(),
    eventStatus: 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    ...(location ? { location } : {}),
    description,
  };
}

/**
 * Build homepage metadata from application configuration or open-source showcase defaults in STATIC_EXPORT mode.
 *
 * @returns A `Metadata` object for the homepage containing a page title and description, `alternates.canonical`, and Open Graph and Twitter card fields.
 */
export async function generateMetadata(): Promise<Metadata> {
  const isStaticExport = isStaticExportBuild();
  const config = await getAppConfig();
  const baseUrl = resolveSiteBaseUrl(config.baseUrl || 'http://localhost:3000');

  if (isStaticExport) {
    const socialPreviewUrl = resolveShowcaseSocialPreviewUrl(baseUrl);
    return {
      title: {
        absolute: SHOWCASE_TITLE,
      },
      description: SHOWCASE_DESCRIPTION,
      alternates: {
        canonical: baseUrl,
      },
      openGraph: {
        title: SHOWCASE_TITLE,
        description: SHOWCASE_DESCRIPTION,
        url: baseUrl,
        type: 'website',
        siteName: SHOWCASE_SITE_NAME,
        images: [
          {
            url: socialPreviewUrl,
            width: SHOWCASE_OG_IMAGE_WIDTH,
            height: SHOWCASE_OG_IMAGE_HEIGHT,
            alt: SHOWCASE_OG_IMAGE_ALT,
          },
        ],
      },
      twitter: {
        card: 'summary_large_image',
        title: SHOWCASE_TITLE,
        description: SHOWCASE_DESCRIPTION,
        images: [socialPreviewUrl],
      },
    };
  }

  const partner1 = config.partner1Name || config.brideName || '';
  const partner2 = config.partner2Name || config.groomName || '';
  const cleanVenueName = cleanVenueField(config.venueName);

  const title = partner1 && partner2
    ? `${partner1} & ${partner2}'s Wedding`
    : 'Wedding Website';
  const siteTitle = config.seoTitle || title;
  const description = config.seoDescription || (
    partner1 && partner2
      ? `Join ${partner1} and ${partner2} for their wedding celebration${cleanVenueName ? ` at ${cleanVenueName}` : ''}.`
      : 'Welcome to our wedding website.'
  );
  const ogImageUrl = config.ogImageUrl || '/images/placeholder.png';
  const imageUrl = resolveAbsoluteUrl(baseUrl, ogImageUrl);

  return {
    title: `Home | ${siteTitle}`,
    description,
    alternates: {
      canonical: baseUrl,
    },
    openGraph: {
      title,
      description,
      url: baseUrl,
      type: 'website',
      images: [imageUrl],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [imageUrl],
    },
  };
}

/**
 * Assemble page data and render the homepage component.
 *
 * Builds a public-facing app config and a wedding `CalendarEvent`, attempts to load homepage content
 * nodes from the logistics service (falls back to an empty array on failure), and returns the
 * homepage JSX element populated with those values.
 *
 * @returns The homepage JSX element populated with the public app configuration, a calendar event for the wedding, and the fetched content nodes (or an empty array if fetching fails).
 */
export default async function HomePage() {
  const isStaticExport = isStaticExportBuild();

  const [config, guestScheduleCode] = await Promise.all([
    getAppConfig(),
    isStaticExport
      ? Promise.resolve<string | null>(null)
      : (async () => {
        await enforceActiveGuestPageSession();
        const guestSession = await getGuestInviteSession();
        return guestSession?.code ?? null;
      })(),
  ]);

  const publicConfig = toPublicAppConfig(config);
  const shouldLoadGuestSchedule = isStaticExport || Boolean(guestScheduleCode);

  const [visibleContentNodes, guestSchedule, attractions] = await Promise.all([
    loadVisibleHomepageLogistics({
      includePublicSubEvents: !shouldLoadGuestSchedule,
    }),
    shouldLoadGuestSchedule
      ? withPageQuery(
        () =>
          subEventService.getScheduleForGuest(guestScheduleCode, {
            includeContentNodeFallback: false,
          }),
        []
      )
      : Promise.resolve([]),
    isFeatureEnabled('attractions', config.modules)
      ? withPageQuery(
        async () => {
          const rawAttractions = await attractionsRepository.getVisibleAttractions();
          return [...rawAttractions].sort((a, b) => {
            const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
            const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
            return timeB - timeA;
          });
        },
        [] as AttractionDTO[]
      )
      : Promise.resolve([] as AttractionDTO[]),
  ]);

  const { venueCoords } = resolveVenueLocationFromConfig(config);
  let contentNodes = visibleContentNodes;

  if (shouldLoadGuestSchedule && guestSchedule.length > 0) {
    const nonScheduleNodes = contentNodes.filter((n) => {
      if (isPrivateContentNode(n)) {
        return false;
      }
      const data = n.data as any;
      return !(
        n.type === 'Schedule' ||
        n.tags.includes('Schedule') ||
        n.tags.includes('schedule') ||
        Boolean(data?.startTime)
      );
    });

    const authorizedScheduleNodes: ContentNodeDTO[] = guestSchedule.map((evt) => {
      const startIso =
        evt.startTime instanceof Date
          ? evt.startTime.toISOString()
          : evt.startTime || undefined;
      const endIso =
        evt.endTime instanceof Date
          ? evt.endTime.toISOString()
          : evt.endTime || undefined;
      const category =
        typeof evt.category === 'string' && evt.category.trim()
          ? evt.category.trim()
          : undefined;

      return ContentNodeSchema.parse({
        id: evt.id,
        type: 'Schedule',
        tags: ['Homepage', 'Schedule'],
        data: {
          title: evt.title,
          description: evt.description || '',
          startTime: startIso,
          endTime: endIso,
          locationName: evt.locationName || evt.location || '',
          location: evt.location || '',
          category,
          categoryTags: category ? [category] : [],
          attireRules: evt.attireRules || undefined,
          isPrivate: Boolean(evt.isPrivate),
          isReadOnly: Boolean(evt.isReadOnly),
          mealOptions: evt.mealOptions ?? [],
          customQuestions: evt.customQuestions ?? [],
          userRsvp: evt.userRsvp ?? undefined,
        },
        createdAt: new Date(0),
        updatedAt: new Date(0),
      });
    });

    contentNodes = [...nonScheduleNodes, ...authorizedScheduleNodes];
  }

  let initialScheduleMeta: InitialScheduleMeta | undefined;
  if (!isStaticExport) {
    const rsvpCutoff = evaluateRsvpCutoff({
      rsvpOpen: config.rsvpOpen,
      rsvpDeadlineDate: config.rsvpDeadlineDate,
      rsvpGracePeriodHours: config.rsvpGracePeriodHours,
      rsvpClosedMessage: config.rsvpClosedMessage,
      timezone: config.timezone,
    });
    initialScheduleMeta = {
      isGuest: Boolean(guestScheduleCode),
      rsvpOpen: rsvpCutoff.isOpen,
      rsvpDeadlineDate: rsvpCutoff.deadlineDate,
      rsvpFormattedDeadline: rsvpCutoff.formattedDeadline,
      timezone: rsvpCutoff.timezone,
      rsvpClosedMessage: rsvpCutoff.closedMessage,
      showAddToCalendar:
        config.showAddToCalendar !== false &&
        isFeatureEnabled('addToCalendar', config.modules),
    };
  }

  const jsonLd = buildHomePageJsonLd(config, isStaticExport);
  const serializedJsonLd = JSON.stringify(jsonLd).replace(/</g, '\\u003c');

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializedJsonLd }}
      />
      <HomePageClient
        config={publicConfig}
        contentNodes={contentNodes}
        attractions={attractions}
        venueCoords={venueCoords}
        initialScheduleMeta={initialScheduleMeta}
      />
    </>
  );
}
