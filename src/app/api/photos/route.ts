import { NextRequest } from 'next/server';
import { contentService } from '@/features/content';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { apiJson } from '@/utils/apiResponse';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { prisma } from '@/lib/prisma';
import { ApiError } from '@/utils/ApiError';
import { buildDualOriginPhotoQrUrls } from '@/core/auth/photoUploadToken';
import { resolveTenantClaimsForSigning } from '@/core/auth/tenantClaims.node';

interface AppConfigTokenVersionLookup {
  findUnique?: (args: {
    where: { id: string };
    select: { guestPhotoQrTokenVersion: true };
  }) => Promise<{ guestPhotoQrTokenVersion?: number | null } | null>;
  findFirst?: (args: {
    select: { guestPhotoQrTokenVersion: true };
  }) => Promise<{ guestPhotoQrTokenVersion?: number | null } | null>;
}

async function resolveLivePhotoQrTokenVersion(
  siteId: string | undefined,
  fallbackVersion: number | undefined
): Promise<number> {
  const defaultVersion =
    typeof fallbackVersion === 'number' && fallbackVersion >= 1 ? fallbackVersion : 1;
  try {
    const delegate = (prisma as unknown as { appConfig?: AppConfigTokenVersionLookup })?.appConfig;
    if (!delegate) {
      return defaultVersion;
    }
    const targetId = siteId && siteId.trim() ? siteId.trim() : 'global';
    let row: { guestPhotoQrTokenVersion?: number | null } | null | undefined;
    if (typeof delegate.findUnique === 'function') {
      row = await delegate.findUnique({
        where: { id: targetId },
        select: { guestPhotoQrTokenVersion: true },
      });
    }
    if ((row === undefined || row === null) && typeof delegate.findFirst === 'function') {
      row = await delegate.findFirst({
        select: { guestPhotoQrTokenVersion: true },
      });
    }
    const liveVersion = row?.guestPhotoQrTokenVersion;
    if (typeof liveVersion === 'number' && Number.isInteger(liveVersion) && liveVersion >= 1) {
      return liveVersion;
    }
  } catch {
    // Fall back to cached config version when prisma lookup is unavailable
  }
  return defaultVersion;
}

/**
 * @function GET
 * @description Fetches approved public photos for the gallery and live reception slideshow,
 * along with active QR upload URLs reflecting the current `guestPhotoQrTokenVersion`.
 * Backed by contentService.getPublicPhotos() which filters for approved and visible photos.
 *
 * @param {NextRequest} request - The incoming Next.js request.
 * @returns {Promise<NextResponse>} JSON response containing approved photos and active QR URLs.
 */
export const GET = withApiMiddleware(async (request: NextRequest) => {
  const config = await getAppConfig();
  if (!isFeatureEnabled('gallery', config.modules)) {
    throw new ApiError(404, "Feature 'gallery' is disabled");
  }

  const { searchParams } = new URL(request.url);
  const sinceParam = searchParams.get('since');
  const includeQrParam = searchParams.get('includeQr');
  const includeQr = includeQrParam?.trim().toLowerCase() !== 'false';
  let sinceDate: Date | undefined;

  if (sinceParam) {
    const parsed = new Date(sinceParam);
    if (isNaN(parsed.getTime())) {
      throw new ApiError(400, 'Invalid "since" parameter. Must be a valid ISO 8601 date string.');
    }
    sinceDate = parsed;
  }

  const [nodes, activeIds, tokenVersion] = await Promise.all([
    sinceDate
      ? contentService.getPublicPhotos({ since: sinceDate })
      : contentService.getPublicPhotos(),
    sinceDate
      ? typeof (contentService as { getActivePublicPhotoIds?: () => Promise<string[]> })
        .getActivePublicPhotoIds === 'function'
        ? (
          contentService as unknown as { getActivePublicPhotoIds: () => Promise<string[]> }
        ).getActivePublicPhotoIds()
        : contentService.getPublicPhotos().then((allNodes) =>
          Array.isArray(allNodes)
            ? allNodes
              .filter((n) => Boolean((n.data as { url?: string } | undefined)?.url))
              .map((n) => n.id)
            : []
        )
      : Promise.resolve(undefined),
    includeQr
      ? resolveLivePhotoQrTokenVersion(config.id, config.guestPhotoQrTokenVersion)
      : Promise.resolve(undefined),
  ]);

  const photos = nodes
    .map((node) => {
      const data = node.data as
        | {
          url?: string;
          title?: string;
          altText?: string;
          caption?: string;
          uploaderName?: string;
          mediaId?: string;
          displayOrder?: unknown;
        }
        | undefined;
      const url = data?.url;
      if (!url) return null;
      const caption = data?.caption?.trim() || undefined;
      const uploaderName = data?.uploaderName?.trim() || undefined;
      const explicitTitle = data?.title?.trim() || undefined;
      const explicitAltText = data?.altText?.trim() || undefined;
      const fallbackLabel = caption || (uploaderName ? `Photo by ${uploaderName}` : undefined);
      const isGuestUpload = Boolean(node.tags?.includes('guest-upload'));
      const displayOrder =
        typeof data?.displayOrder === 'number' && Number.isFinite(data.displayOrder)
          ? data.displayOrder
          : undefined;
      const resolvedTitle = explicitTitle || caption || fallbackLabel;
      return {
        id: node.id,
        ...(data?.mediaId ? { mediaId: data.mediaId } : {}),
        url,
        ...(resolvedTitle ? { title: resolvedTitle } : {}),
        altText: explicitAltText || caption || explicitTitle || fallbackLabel || 'Reception Photo',
        ...(caption ? { caption } : {}),
        ...(uploaderName ? { uploaderName } : {}),
        ...(isGuestUpload ? { isGuestUpload: true } : {}),
        ...(displayOrder !== undefined ? { displayOrder } : {}),
        createdAt: node.createdAt ? new Date(node.createdAt).toISOString() : undefined,
        ...(node.updatedAt ? { updatedAt: new Date(node.updatedAt).toISOString() } : {}),
      };
    })
    .filter(Boolean);

  if (!includeQr) {
    return apiJson({
      success: true,
      photos,
      ...(activeIds !== undefined ? { activeIds } : {}),
    });
  }

  const resolvedTokenVersion = tokenVersion ?? 1;

  let uploadUrl = '/photos?tab=guest';
  let activeUploadUrl = '/photos?tab=guest';
  let configuredUploadUrl: string | null = config.baseUrl
    ? `${config.baseUrl.trim().replace(/\/+$/, '')}/photos?tab=guest`
    : null;

  try {
    const tenantClaims = await resolveTenantClaimsForSigning(request, config);
    const qrUrls = await buildDualOriginPhotoQrUrls(
      request,
      config.baseUrl,
      resolvedTokenVersion,
      tenantClaims
    );
    uploadUrl = qrUrls.uploadUrl;
    activeUploadUrl = qrUrls.activeUploadUrl;
    configuredUploadUrl = qrUrls.configuredUploadUrl;
  } catch {
    uploadUrl = configuredUploadUrl ?? activeUploadUrl;
  }

  return apiJson({
    success: true,
    photos,
    ...(activeIds !== undefined ? { activeIds } : {}),
    uploadUrl,
    activeUploadUrl,
    configuredUploadUrl,
    tokenVersion: resolvedTokenVersion,
  });
});
