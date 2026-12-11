import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { contentService } from '@/features/content';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { apiJson } from '@/utils/apiResponse';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { ApiError } from '@/utils/ApiError';
import {
  buildDualOriginPhotoQrUrls,
  resolvePhotoQrOriginKey,
} from '@/core/auth/photoUploadToken';
import { resolveTenantClaimsForSigning } from '@/core/auth/tenantClaims.node';
import {
  buildPhotoPollSnapshot,
  getOrLoadPhotoPollSnapshot,
  type PhotoPollSnapshot,
} from '@/lib/photoPollSnapshotCache';

function computePhotosEtag(params: {
  activeIdsHash: string;
  maxUpdatedAtIso: string | null;
  includeQr: boolean;
  tokenVersion?: number;
  qrOriginKey?: string;
}): string {
  const hash = crypto.createHash('sha256');
  hash.update(params.activeIdsHash);
  hash.update('|');
  hash.update(params.maxUpdatedAtIso ?? 'none');
  hash.update('|');
  hash.update(params.includeQr ? 'qr1' : 'qr0');
  if (params.includeQr) {
    hash.update('|');
    hash.update(String(params.tokenVersion ?? 1));
    hash.update('|');
    hash.update(params.qrOriginKey ?? '');
  }
  return `W/"${hash.digest('hex').slice(0, 24)}"`;
}

function normalizeWeakEtag(tag: string): string {
  return tag.trim().replace(/^W\//i, '');
}

function ifNoneMatchMatches(ifNoneMatchHeader: string | null, currentEtag: string): boolean {
  if (!ifNoneMatchHeader) {
    return false;
  }
  const trimmed = ifNoneMatchHeader.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed === '*') {
    return true;
  }
  const normalizedCurrent = normalizeWeakEtag(currentEtag);
  return trimmed
    .split(',')
    .some((candidate) => {
      const part = candidate.trim();
      return part === '*' || normalizeWeakEtag(part) === normalizedCurrent;
    });
}

function loadCachedPhotoPollSnapshot(): Promise<PhotoPollSnapshot> {
  return getOrLoadPhotoPollSnapshot(async () => {
    const service = contentService as unknown as {
      getActivePublicPhotoSnapshot?: () => Promise<{
        activeIds: string[];
        maxUpdatedAt: Date | null;
      }>;
      getActivePublicPhotoIds?: () => Promise<string[]>;
    };

    if (typeof service.getActivePublicPhotoSnapshot === 'function') {
      const rawSnapshot = await service.getActivePublicPhotoSnapshot();
      return buildPhotoPollSnapshot(rawSnapshot.activeIds, rawSnapshot.maxUpdatedAt, {
        hasMaxUpdatedAt: true,
      });
    }

    if (typeof service.getActivePublicPhotoIds === 'function') {
      const ids = await service.getActivePublicPhotoIds();
      return buildPhotoPollSnapshot(ids, undefined, { hasMaxUpdatedAt: false });
    }

    const allNodes = await contentService.getPublicPhotos();
    const ids = Array.isArray(allNodes)
      ? allNodes
        .filter((n) => Boolean((n.data as { url?: string } | undefined)?.url))
        .map((n) => n.id)
      : [];
    let maxMs = -Infinity;
    if (Array.isArray(allNodes)) {
      for (const n of allNodes) {
        const ts = n.updatedAt ?? n.createdAt;
        if (ts) {
          const ms = new Date(ts).getTime();
          if (!Number.isNaN(ms) && ms > maxMs) {
            maxMs = ms;
          }
        }
      }
    }
    return buildPhotoPollSnapshot(ids, maxMs > -Infinity ? new Date(maxMs) : null, {
      hasMaxUpdatedAt: true,
    });
  });
}

/**
 * @function GET
 * @description Fetches approved public photos for the gallery and live reception slideshow,
 * along with active QR upload URLs reflecting the current `guestPhotoQrTokenVersion`.
 * Backed by contentService.getPublicPhotos() which filters for approved and visible photos.
 *
 * @param {NextRequest} request - The incoming Next.js request.
 * @returns {Promise<NextResponse>} JSON response containing approved photos and active QR URLs, or 304 Not Modified.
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

  const tokenVersion = includeQr
    ? typeof config.guestPhotoQrTokenVersion === 'number' &&
      Number.isInteger(config.guestPhotoQrTokenVersion) &&
      config.guestPhotoQrTokenVersion >= 1
      ? config.guestPhotoQrTokenVersion
      : 1
    : undefined;
  const resolvedTokenVersion = includeQr ? (tokenVersion ?? 1) : undefined;
  const qrOriginKey = includeQr
    ? resolvePhotoQrOriginKey(request, config.baseUrl)
    : undefined;
  const ifNoneMatch = request.headers.get('if-none-match');

  let nodes: Awaited<ReturnType<typeof contentService.getPublicPhotos>>;
  let activeIds: string[] | undefined;
  let etag: string;

  if (sinceDate || ifNoneMatch) {
    const snapshot = await loadCachedPhotoPollSnapshot();
    etag = computePhotosEtag({
      activeIdsHash: snapshot.activeIdsHash,
      maxUpdatedAtIso: snapshot.maxUpdatedAtIso,
      includeQr,
      tokenVersion: resolvedTokenVersion,
      qrOriginKey,
    });

    if (ifNoneMatchMatches(ifNoneMatch, etag)) {
      return new NextResponse(null, {
        status: 304,
        headers: {
          ETag: etag,
          'Cache-Control': 'no-cache',
        },
      });
    }

    if (sinceDate) {
      const canSkipIncrementalFetch =
        snapshot.hasMaxUpdatedAt &&
        (snapshot.activeIds.length === 0 ||
          (snapshot.maxUpdatedAtMs !== null &&
            sinceDate.getTime() >= snapshot.maxUpdatedAtMs));

      nodes = canSkipIncrementalFetch
        ? []
        : await contentService.getPublicPhotos({ since: sinceDate });
      activeIds = [...snapshot.activeIds];
    } else {
      nodes = await contentService.getPublicPhotos();
      activeIds = undefined;
    }
  } else {
    nodes = await contentService.getPublicPhotos();
    activeIds = undefined;
    const nodeIds: string[] = [];
    let maxMs = -Infinity;
    for (const node of nodes) {
      const data = node.data as { url?: string } | undefined;
      if (!data?.url) continue;
      nodeIds.push(node.id);
      const ts = node.updatedAt ?? node.createdAt;
      if (ts) {
        const ms = new Date(ts).getTime();
        if (!Number.isNaN(ms) && ms > maxMs) {
          maxMs = ms;
        }
      }
    }
    const derivedSnapshot = buildPhotoPollSnapshot(
      nodeIds,
      maxMs > -Infinity ? new Date(maxMs) : null,
      { hasMaxUpdatedAt: true }
    );
    etag = computePhotosEtag({
      activeIdsHash: derivedSnapshot.activeIdsHash,
      maxUpdatedAtIso: derivedSnapshot.maxUpdatedAtIso,
      includeQr,
      tokenVersion: resolvedTokenVersion,
      qrOriginKey,
    });
  }

  const responseHeaders = {
    ETag: etag,
    'Cache-Control': 'no-cache',
  };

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
    return apiJson(
      {
        success: true,
        photos,
        ...(activeIds !== undefined ? { activeIds } : {}),
      },
      { headers: responseHeaders }
    );
  }

  const qrTokenVersion = resolvedTokenVersion ?? 1;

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
      qrTokenVersion,
      tenantClaims
    );
    uploadUrl = qrUrls.uploadUrl;
    activeUploadUrl = qrUrls.activeUploadUrl;
    configuredUploadUrl = qrUrls.configuredUploadUrl;
  } catch {
    uploadUrl = configuredUploadUrl ?? activeUploadUrl;
  }

  return apiJson(
    {
      success: true,
      photos,
      ...(activeIds !== undefined ? { activeIds } : {}),
      uploadUrl,
      activeUploadUrl,
      configuredUploadUrl,
      tokenVersion: qrTokenVersion,
    },
    { headers: responseHeaders }
  );
});
