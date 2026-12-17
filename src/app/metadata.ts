import type { Metadata, Viewport } from 'next';
import { getAppConfig, toUnauthenticatedAppConfig } from '@/lib/config';
import {
  getPortalBaseUrl,
  resolveAbsoluteUrl,
  resolveSiteBaseUrl,
  stripBasePath,
  withBasePath,
} from '@/lib/basePath';
import { getLocalImageDimensions } from '@/utils/image-metadata';
import {
  getValidatedCanonicalUrl,
  resolveRequestHost,
  resolveRequestProtocol,
} from '@/utils/hostValidation';
import { deriveBrandMonogram } from '@/features/content';
import { isAdminRequest } from '@/core/auth/auth.server';
import { isGuestRequest } from '@/core/auth/guest.server';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';

export const SHOWCASE_SITE_NAME = 'Wedding Website & Custom Registry';
export const SHOWCASE_TITLE = 'Wedding Website & Custom Registry — Live Demo';
export const SHOWCASE_DESCRIPTION =
  'Interactive browser demo of the open-source, self-hostable wedding website and custom gift registry platform with multi-event RSVPs, seating charts, photo moderation, and interactive 3D scenes.';
export const SHOWCASE_OG_IMAGE_ALT =
  'Wedding Website & Custom Registry open-source platform preview';
export const SHOWCASE_OG_IMAGE_WIDTH = 1280;
export const SHOWCASE_OG_IMAGE_HEIGHT = 640;
const SHOWCASE_BRAND = 'Wedding Website Contributors';
const SHOWCASE_KEYWORDS = [
  'open-source wedding website',
  'self-hosted wedding website',
  'custom gift registry',
  'wedding rsvp',
  'seating chart',
  'nextjs',
  'prisma',
  'postgresql',
  'docker',
  'live demo',
];

export function resolveShowcaseSocialPreviewUrl(resolvedSiteUrl: string): string {
  const portalBase = getPortalBaseUrl();
  try {
    const origin = new URL(resolvedSiteUrl).origin;
    return `${origin}${portalBase}docs/assets/social-preview.png`;
  } catch {
    return `${portalBase}docs/assets/social-preview.png`;
  }
}

function interpolateKeywords(templateStr: string, config: any): string[] {
  if (!templateStr) return [];
  const interpolated = templateStr.replace(/\{\{(\w+)\}\}/g, (match, key) => {
    if (config[key] !== undefined && config[key] !== null) return config[key];
    if (key === 'partner1Name' || key === 'brideName') return config.partner1Name ?? config.brideName ?? match;
    if (key === 'partner2Name' || key === 'groomName') return config.partner2Name ?? config.groomName ?? match;
    return match;
  });
  return interpolated.split(',').map(s => s.trim()).filter(Boolean);
}

export async function generateViewport(): Promise<Viewport> {
  const config = await getAppConfig();
  const themeColor = config.colorPrimary || '#B91C1C';
  return {
    themeColor,
  };
}

export async function generateMetadata(): Promise<Metadata> {
  const rawConfig = await getAppConfig();

  const isStaticExport =
    process.env.STATIC_EXPORT === 'true' ||
    process.env.STATIC_EXPORT === '1' ||
    process.env.npm_lifecycle_event === 'build:export';

  let isAuthenticated = isStaticExport;
  if (!isStaticExport) {
    try {
      isAuthenticated =
        (await isAdminRequest()) ||
        (await isGuestRequest()) ||
        Boolean(await getGuestInviteSession());
    } catch {
      isAuthenticated = false;
    }
  }

  const config = isAuthenticated ? rawConfig : toUnauthenticatedAppConfig(rawConfig);

  const partner1 = config.partner1Name || config.brideName || '';
  const partner2 = config.partner2Name || config.groomName || '';
  const couplesNames = partner1 && partner2 ? `${partner1} & ${partner2}` : '';
  const monogram = deriveBrandMonogram(config);
  const brandIdentity = isAuthenticated
    ? config.brandMonogram || couplesNames || monogram
    : config.brandMonogram?.trim() || 'Wedding Website';

  const rawOgImageUrl = isAuthenticated ? config.ogImageUrl || '/api/og' : '/api/og';
  const ogImageUrl = rawOgImageUrl === '/images/placeholder.png' ? '/api/og' : rawOgImageUrl;
  const faviconUrl = config.faviconUrl || '/assets/favicon.png';
  const seoKeywords = config.seoKeywords || '';

  let siteUrl = config.baseUrl || 'http://localhost:3000';
  try {
    const { headers } = await import('next/headers');
    const headersList = await headers();
    const host = resolveRequestHost(headersList);
    const proto = resolveRequestProtocol(headersList);
    if (host) {
      siteUrl = getValidatedCanonicalUrl(host, proto, siteUrl);
    }
  } catch {
    // Fallback if headers are not available during static generation
  }

  const resolvedSiteUrl = resolveSiteBaseUrl(siteUrl);

  if (isStaticExport) {
    const socialPreviewUrl = resolveShowcaseSocialPreviewUrl(resolvedSiteUrl);
    const showcaseFavicon = withBasePath(faviconUrl);
    return {
      title: {
        default: SHOWCASE_TITLE,
        template: `%s | ${SHOWCASE_SITE_NAME}`,
      },
      description: SHOWCASE_DESCRIPTION,
      keywords: SHOWCASE_KEYWORDS,
      authors: [{ name: SHOWCASE_BRAND, url: resolvedSiteUrl }],
      creator: SHOWCASE_BRAND,
      publisher: SHOWCASE_BRAND,
      icons: {
        icon: showcaseFavicon,
        shortcut: showcaseFavicon,
        apple: showcaseFavicon,
      },
      openGraph: {
        type: 'website',
        url: resolvedSiteUrl,
        title: SHOWCASE_TITLE,
        description: SHOWCASE_DESCRIPTION,
        images: [
          {
            url: socialPreviewUrl,
            width: SHOWCASE_OG_IMAGE_WIDTH,
            height: SHOWCASE_OG_IMAGE_HEIGHT,
            alt: SHOWCASE_OG_IMAGE_ALT,
          },
        ],
        locale: 'en_US',
        siteName: SHOWCASE_SITE_NAME,
      },
      twitter: {
        card: 'summary_large_image',
        title: SHOWCASE_TITLE,
        description: SHOWCASE_DESCRIPTION,
        images: [socialPreviewUrl],
      },
      metadataBase: new URL(resolvedSiteUrl),
    };
  }

  let venueLoc = '';
  if (config.venueName) {
    venueLoc = ` at ${config.venueName}`;
    if (config.venueCity) {
      venueLoc += ` in ${config.venueCity}`;
      if (config.venueState) {
        venueLoc += `, ${config.venueState}`;
      }
    }
  }

  const defaultTitle = partner1 && partner2
    ? `${partner1} & ${partner2}'s Wedding`
    : 'Wedding Website';

  const defaultDescription = partner1 && partner2
    ? `Join ${partner1} and ${partner2} for their wedding celebration${venueLoc}.`
    : 'Welcome to our wedding website.';

  const unprefixedOgImageUrl = stripBasePath(ogImageUrl);
  const siteConfig = {
    title: config.seoTitle || defaultTitle,
    description: config.seoDescription || defaultDescription,
    url: resolvedSiteUrl,
    ogImage: resolveAbsoluteUrl(resolvedSiteUrl, ogImageUrl),
    favicon: withBasePath(faviconUrl),
  };

  const dynamicKeywords = interpolateKeywords(seoKeywords, config);
  const dims = isAuthenticated ? await getLocalImageDimensions(unprefixedOgImageUrl) : null;
  const ogImageObj = {
    url: siteConfig.ogImage,
    width: dims?.width || 1200,
    height: dims?.height || 630,
    alt: isAuthenticated
      ? config.brandLogoAlt ||
        (partner1 && partner2
          ? `A photo for ${partner1} and ${partner2}'s wedding.`
          : 'Wedding website cover photo.')
      : 'Wedding website cover photo.',
  };

  return {
    title: {
      default: siteConfig.title,
      template: `%s | ${siteConfig.title}`,
    },
    description: siteConfig.description,
    keywords: dynamicKeywords,
    authors: [{ name: brandIdentity, url: siteConfig.url }],
    creator: brandIdentity,
    publisher: brandIdentity,
    ...(!isAuthenticated
      ? {
        robots: {
          index: false,
          follow: false,
        },
      }
      : {}),
    icons: {
      icon: siteConfig.favicon,
      shortcut: siteConfig.favicon,
      apple: siteConfig.favicon,
    },
    openGraph: {
      type: 'website',
      url: siteConfig.url,
      title: siteConfig.title,
      description: siteConfig.description,
      images: [ogImageObj],
      locale: 'en_US',
      siteName: siteConfig.title,
    },
    twitter: {
      card: 'summary_large_image',
      title: siteConfig.title,
      description: siteConfig.description,
      images: [siteConfig.ogImage],
    },
    metadataBase: new URL(siteConfig.url),
  };
}

interface PageMetadataOptions {
  title: string;
  description?: string;
  canonical?: string;
  noIndex?: boolean;
}

export function createPageMetadata({
  title,
  description,
  canonical,
  noIndex = false,
}: PageMetadataOptions): Metadata {
  const resolvedCanonical = canonical ? stripBasePath(canonical) : undefined;
  return {
    title,
    ...(description ? { description } : {}),
    ...(resolvedCanonical ? { alternates: { canonical: resolvedCanonical } } : {}),
    ...(noIndex
      ? {
        robots: {
          index: false,
          follow: false,
        },
      }
      : {}),
  };
}


