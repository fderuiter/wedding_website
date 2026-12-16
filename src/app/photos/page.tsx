import { Metadata } from 'next';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { AccessibleExternalLink } from '@/components/ui/AccessibleExternalLink';
import { Icon } from '@/components/ui/Icon';
import { contentService } from '@/features/content';
import type { ContentNodeDTO } from '@/features/content';
import { withPageQuery } from '@/lib/query-wrapper';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { isAdminRequest } from '@/core/auth/auth.server';
import { isGuestRequest } from '@/core/auth/guest.server';
import {
  enforceActiveGuestPageSession,
  getActivePhotoUploadSession,
  getGuestInviteSession,
} from '@/core/auth/guestInviteSession';
import {
  GUEST_PHOTO_COOKIE,
  getSignedPhotoUploadSession,
} from '@/core/auth/photoUploadToken';

import {
  PHOTOS_INITIAL_PAGE_LIMIT,
  encodePhotoCursor,
  type PhotoCategoryCounts,
} from '@/utils/photoPagination';
import { getOrLoadPublicPhotoCounts } from '@/lib/photoPollSnapshotCache';
import {
  PhotoCategory,
  PhotoGalleryClient,
  type PhotoTabPaginationState,
  PublicPhotoItem,
} from '@/components/photos/PhotoGalleryClient';

export const metadata: Metadata = {
  title: 'Photos',
  alternates: {
    canonical: '/photos',
  },
};

interface PhotosPageProps {
  searchParams?: Promise<{ tab?: string | string[] }>;
}

async function clearStaleServerPhotoSessionCookie(): Promise<void> {
  try {
    const cookieStore = await cookies();
    if (cookieStore && typeof cookieStore.delete === 'function') {
      cookieStore.delete(GUEST_PHOTO_COOKIE);
      cookieStore.delete(`__Host-${GUEST_PHOTO_COOKIE}`);
    }
  } catch {
    // Server Components cannot mutate response cookies directly; clearPhotoSession=1 + /api/guest/session handle HTTP Set-Cookie
  }
}

function redirectToGuestLogin(clearPhotoSession = false): never {
  const target = clearPhotoSession
    ? '/guest/login?callbackUrl=%2Fphotos%3Ftab%3Dguest&clearPhotoSession=1'
    : '/guest/login?callbackUrl=%2Fphotos%3Ftab%3Dguest';
  try {
    redirect(target);
  } catch (err: unknown) {
    if (
      err &&
      typeof err === 'object' &&
      'digest' in err &&
      typeof (err as { digest?: unknown }).digest === 'string' &&
      (err as { digest: string }).digest.startsWith('NEXT_REDIRECT;')
    ) {
      (err as { digest: string }).digest = (err as { digest: string }).digest.replace(
        /;30[78];$/,
        ';303;'
      );
    }
    throw err;
  }
}
/**
 * @page PhotosPage
 * @description A page that displays a gallery of wedding photos and guest uploads.
 *
 * This component renders a native, tabbed photo gallery client displaying curated
 * couple photos and moderated guest shared pictures with responsive lightbox viewing
 * and administrator archive exports.
 *
 * @returns {Promise<JSX.Element>} The rendered photos page.
 */
export default async function PhotosPage(props?: PhotosPageProps) {
  const isStaticExport =
    process.env.STATIC_EXPORT === 'true' ||
    process.env.STATIC_EXPORT === '1' ||
    process.env.npm_lifecycle_event === 'build:export';
  const [config, resolvedSearchParams, { isAdmin, guestSession }] = await Promise.all([
    getAppConfig(),
    isStaticExport || !props?.searchParams
      ? Promise.resolve(undefined)
      : props.searchParams,
    enforceActiveGuestPageSession().then(async () => {
      if (isStaticExport) {
        return { isAdmin: false, guestSession: null };
      }
      const [resolvedIsAdmin, resolvedGuestSession] = await Promise.all([
        isAdminRequest(),
        getGuestInviteSession().catch(() => null),
      ]);
      return { isAdmin: resolvedIsAdmin, guestSession: resolvedGuestSession };
    }),
  ]);
  if (!isFeatureEnabled('gallery', config.modules)) {
    return notFound();
  }

  let isPhotoScopedVisitor = false;

  if (!isStaticExport) {
    const signedPhoto = await getSignedPhotoUploadSession();
    if (signedPhoto) {
      const hasFullAuth = isAdmin || (await isGuestRequest()) || Boolean(guestSession);
      if (!hasFullAuth) {
        const activePhotoSession = await getActivePhotoUploadSession(
          undefined,
          config.guestPhotoQrTokenVersion
        );
        if (!activePhotoSession) {
          await clearStaleServerPhotoSessionCookie();
          redirectToGuestLogin(true);
        }
        isPhotoScopedVisitor = true;
      }
    }
  }

  const rawRequestedTab = Array.isArray(resolvedSearchParams?.tab)
    ? resolvedSearchParams?.tab[0]
    : resolvedSearchParams?.tab;
  const requestedTab: PhotoCategory | undefined =
    rawRequestedTab === 'guest' || rawRequestedTab === 'curated'
      ? rawRequestedTab
      : undefined;

  const serviceWithCounts = contentService as unknown as {
    getPublicPhotoCounts?: () => Promise<PhotoCategoryCounts>;
  };
  const hasCountQuery = typeof serviceWithCounts.getPublicPhotoCounts === 'function';

  let initialCounts: PhotoCategoryCounts | undefined;
  let defaultTab: PhotoCategory;
  let rawPhotoNodes: ContentNodeDTO[];

  if (hasCountQuery) {
    const knownTab: PhotoCategory | undefined =
      requestedTab ?? (isPhotoScopedVisitor ? 'guest' : undefined);
    const optimisticTab: PhotoCategory = knownTab ?? 'curated';

    const [resolvedCounts, optimisticPhotoNodes] = await Promise.all([
      withPageQuery(
        () => getOrLoadPublicPhotoCounts(() => serviceWithCounts.getPublicPhotoCounts!()),
        { curated: 0, guest: 0 }
      ),
      withPageQuery(
        () =>
          contentService.getPublicPhotos({
            category: optimisticTab,
            limit: PHOTOS_INITIAL_PAGE_LIMIT,
            peekNext: true,
          }),
        [] as ContentNodeDTO[]
      ),
    ]);

    initialCounts = resolvedCounts;
    defaultTab =
      knownTab ??
      (initialCounts.curated > 0 || initialCounts.guest === 0 ? 'curated' : 'guest');

    if (defaultTab !== optimisticTab) {
      rawPhotoNodes = await withPageQuery(
        () =>
          contentService.getPublicPhotos({
            category: defaultTab,
            limit: PHOTOS_INITIAL_PAGE_LIMIT,
            peekNext: true,
          }),
        [] as ContentNodeDTO[]
      );
    } else {
      rawPhotoNodes = optimisticPhotoNodes;
    }
  } else {
    rawPhotoNodes = await withPageQuery(
      () =>
        contentService.getPublicPhotos({
          ...(requestedTab ? { category: requestedTab } : isPhotoScopedVisitor ? { category: 'guest' } : {}),
          limit: PHOTOS_INITIAL_PAGE_LIMIT,
          peekNext: true,
        }),
      [] as ContentNodeDTO[]
    );
    const hasCuratedNode = rawPhotoNodes.some((n) => !n.tags?.includes('guest-upload'));
    defaultTab =
      requestedTab ??
      (isPhotoScopedVisitor
        ? 'guest'
        : hasCuratedNode || rawPhotoNodes.length === 0
          ? 'curated'
          : 'guest');
  }

  const hasMoreInitialTab = rawPhotoNodes.length > PHOTOS_INITIAL_PAGE_LIMIT;
  const photoNodes = hasMoreInitialTab
    ? rawPhotoNodes.slice(0, PHOTOS_INITIAL_PAGE_LIMIT)
    : rawPhotoNodes;
  const initialNextCursor =
    hasMoreInitialTab && photoNodes.length > 0
      ? encodePhotoCursor(photoNodes[photoNodes.length - 1])
      : null;

  const initialPhotos: PublicPhotoItem[] = photoNodes
    .map((n): PublicPhotoItem | null => {
      const data = n.data as
        | {
          url?: string;
          title?: string;
          altText?: string;
          mediaId?: string;
          caption?: string;
          uploaderName?: string;
          displayOrder?: unknown;
        }
        | undefined;
      if (!data?.url) {
        return null;
      }
      const isGuestUpload = Boolean(n.tags?.includes('guest-upload'));
      const caption = data.caption?.trim() || undefined;
      const uploaderName = data.uploaderName?.trim() || undefined;
      const explicitTitle = data.title?.trim() || undefined;
      const explicitAltText = data.altText?.trim() || undefined;
      const createdAtDate = n.createdAt ? new Date(n.createdAt) : null;
      const createdAt =
        createdAtDate && !Number.isNaN(createdAtDate.getTime())
          ? createdAtDate.toISOString()
          : undefined;
      const updatedAtDate = n.updatedAt ? new Date(n.updatedAt) : null;
      const updatedAt =
        updatedAtDate && !Number.isNaN(updatedAtDate.getTime())
          ? updatedAtDate.toISOString()
          : undefined;
      const displayOrder =
        typeof data.displayOrder === 'number' && Number.isFinite(data.displayOrder)
          ? data.displayOrder
          : undefined;
      return {
        id: n.id,
        ...(data.mediaId ? { mediaId: data.mediaId } : {}),
        url: data.url,
        title:
          explicitTitle ||
          caption ||
          explicitAltText ||
          (uploaderName ? `Photo by ${uploaderName}` : undefined),
        ...(explicitAltText ? { altText: explicitAltText } : {}),
        ...(caption ? { caption } : {}),
        ...(uploaderName ? { uploaderName } : {}),
        isGuestUpload,
        category: isGuestUpload ? 'guest' : 'curated',
        ...(createdAt ? { createdAt } : {}),
        ...(updatedAt ? { updatedAt } : {}),
        ...(displayOrder !== undefined ? { displayOrder } : {}),
      };
    })
    .filter((item): item is PublicPhotoItem => item !== null);

  const otherTab: PhotoCategory = defaultTab === 'curated' ? 'guest' : 'curated';
  const initialPagination: Partial<Record<PhotoCategory, PhotoTabPaginationState>> | undefined =
    initialCounts
      ? {
        [defaultTab]: {
          nextCursor: initialNextCursor,
          hasMore: hasMoreInitialTab && Boolean(initialNextCursor),
          loaded: true,
        },
        [otherTab]: {
          nextCursor: null,
          hasMore: initialCounts[otherTab] > 0,
          loaded: initialCounts[otherTab] === 0,
        },
      }
      : hasMoreInitialTab && Boolean(initialNextCursor)
        ? {
          [defaultTab]: {
            nextCursor: initialNextCursor,
            hasMore: true,
            loaded: true,
          },
        }
        : undefined;
  const defaultUploaderName = guestSession?.guestName?.trim() || undefined;
  const albumUrl = config.photoAlbumUrl?.trim() || '';

  return (
    <div className="container mx-auto px-4 py-8">
      <h1 className="text-4xl font-bold text-center mb-8 text-primary dark:text-primary">
        Our Wedding Photos
      </h1>
      <p className="text-center text-lg mb-8">
        {albumUrl
          ? 'Browse photos from our celebration below, visit our shared photo album, or upload your own favorite moments.'
          : 'Browse photos from our celebration below or upload your own favorite moments to share with us.'}
      </p>

      <ErrorBoundary title="Gallery Error" message="Could not render photo gallery.">
        <div className="mb-10">
          <PhotoGalleryClient
            initialPhotos={initialPhotos}
            defaultTab={defaultTab}
            isAdmin={isAdmin}
            {...(defaultUploaderName ? { defaultUploaderName } : {})}
            {...(initialCounts ? { initialCounts } : {})}
            {...(initialPagination ? { initialPagination } : {})}
          />
        </div>
      </ErrorBoundary>

      {albumUrl && (
        <div className="flex justify-center mt-12">
          <AccessibleExternalLink
            href={albumUrl}
            className="group inline-flex items-center gap-2 rounded-full bg-primary bg-gradient-to-r from-primary to-secondary px-8 py-3 text-white shadow-lg transition hover:shadow-xl focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2"
          >
            View Full Album
            <Icon name="Camera" className="w-5 h-5" />
          </AccessibleExternalLink>
        </div>
      )}
    </div>
  );
}
