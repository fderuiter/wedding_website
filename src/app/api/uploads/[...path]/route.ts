import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { getStorageProvider, type LocalUploadStreamResult } from '@/utils/storage';
import { PathContainmentError } from '@/utils/pathContainment';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { isAdminRequest } from '@/core/auth/auth.server';
import { isGuestRequest } from '@/core/auth/guest.server';
import {
  getActivePhotoUploadSession,
  getGuestInviteSession,
} from '@/core/auth/guestInviteSession';
import {
  GUEST_PHOTO_COOKIE,
  clearPhotoUploadSessionCookie,
} from '@/core/auth/photoUploadToken';
import { readRequestCookie } from '@/core/auth/tokenCookieHelpers';
import { getAppConfig } from '@/lib/config';
import { prisma } from '@/lib/prisma';
import { qualifyPostgresTable } from '@/lib/postgres-url.js';
import {
  getCachedUploadAccess,
  normalizeCandidateAssetPath,
  setCachedUploadAccess,
} from '@/lib/uploadAccessCache';

export const runtime = 'nodejs';

const BASE_SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  Vary: 'Cookie',
};

const SAFE_INLINE_UPLOAD_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/x-icon',
]);

function createErrorResponse(status: number, message: string, headOnly: boolean): NextResponse {
  if (headOnly) {
    return new NextResponse(null, {
      status,
      headers: BASE_SECURITY_HEADERS,
    });
  }
  return NextResponse.json(
    { error: message },
    {
      status,
      headers: BASE_SECURITY_HEADERS,
    }
  );
}

function validateRawRequestPathname(rawUrl: string): void {
  const pathname = new URL(rawUrl).pathname;
  if (
    pathname.includes('\0') ||
    pathname.includes('\\') ||
    /%(?:00|2e|2f|5c)/i.test(pathname) ||
    pathname.includes('//')
  ) {
    throw new PathContainmentError('Upload path contains disallowed or encoded traversal sequences');
  }

  const rawSegments = pathname.split('/').filter(Boolean);
  for (const segment of rawSegments) {
    if (segment === '.' || segment === '..') {
      throw new PathContainmentError('Upload path traversal segment is forbidden');
    }
  }
}

function buildUploadKey(pathSegments: string[] | undefined): string {
  if (!Array.isArray(pathSegments) || pathSegments.length === 0) {
    throw new PathContainmentError('Upload asset path is required');
  }

  for (const segment of pathSegments) {
    if (
      typeof segment !== 'string' ||
      segment.length === 0 ||
      segment === '.' ||
      segment === '..' ||
      segment.includes('/') ||
      segment.includes('\\') ||
      segment.includes('\0')
    ) {
      throw new PathContainmentError('Invalid upload path segment');
    }
  }

  return `uploads/${pathSegments.join('/')}`;
}

const MIME_CANONICAL_EXTENSIONS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/x-icon': '.ico',
};

function buildSafeDownloadFilename(
  requestedFilename: string | null,
  storageKey: string,
  mimeType: string
): string {
  const fallbackName = storageKey.split('/').pop() || 'wedding-photo';
  const rawCandidate = (requestedFilename ?? '').trim() || fallbackName;
  const canonicalExt =
    MIME_CANONICAL_EXTENSIONS[mimeType] ??
    (fallbackName.match(/\.(jpe?g|png|webp|ico)$/i)?.[0].toLowerCase() || '.bin');

  const withoutExt = rawCandidate.replace(/\.[a-z0-9]{1,5}$/i, '');
  const sanitizedStem = withoutExt
    .replace(/[^a-zA-Z0-9._ -]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 80);

  return `${sanitizedStem || 'wedding-photo'}${canonicalExt}`;
}

function parseIfNoneMatchTags(headerValue: string): string[] {
  const tags: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < headerValue.length; i += 1) {
    const ch = headerValue[i];
    if (ch === '"' && headerValue[i - 1] !== '\\') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === ',' && !inQuotes) {
      const trimmed = current.trim();
      if (trimmed) {
        tags.push(trimmed);
      }
      current = '';
    } else {
      current += ch;
    }
  }

  const trailing = current.trim();
  if (trailing) {
    tags.push(trailing);
  }
  return tags;
}

function normalizeWeakEtag(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith('W/') ? trimmed.slice(2) : trimmed;
}

function isNotModified(
  ifNoneMatch: string | null,
  ifModifiedSince: string | null,
  etag: string | undefined,
  updatedAt: Date
): boolean {
  const trimmedIfNoneMatch = ifNoneMatch?.trim();
  if (trimmedIfNoneMatch) {
    // RFC 9110 §13.1.2 & §13.1.3: Evaluate If-None-Match first and ignore If-Modified-Since when present
    if (trimmedIfNoneMatch === '*') {
      return true;
    }
    if (!etag) {
      return false;
    }
    const normalizedCurrent = normalizeWeakEtag(etag);
    const candidateTags = parseIfNoneMatchTags(trimmedIfNoneMatch);
    return candidateTags.some(
      (candidate) => candidate === '*' || normalizeWeakEtag(candidate) === normalizedCurrent
    );
  }

  const trimmedIfModifiedSince = ifModifiedSince?.trim();
  if (!trimmedIfModifiedSince) {
    return false;
  }

  const imsMs = Date.parse(trimmedIfModifiedSince);
  const updatedMs = updatedAt.getTime();
  if (Number.isNaN(imsMs) || !Number.isFinite(updatedMs)) {
    return false;
  }

  return Math.floor(updatedMs / 1000) <= Math.floor(imsMs / 1000);
}

interface UploadAccessResolution {
  allowed: boolean;
  cacheControl: string;
}

async function resolveUploadAccessAndCachePolicy(options: {
  storageKey: string;
  normalizedUploadUrl: string;
  isPhotoUploadPath: boolean;
  isAdmin: boolean;
  isPhotoOnlySession: boolean;
  isPublicBrandingAsset: boolean;
  isConfiguredSiteAsset: boolean;
}): Promise<UploadAccessResolution> {
  const {
    storageKey,
    normalizedUploadUrl,
    isPhotoUploadPath,
    isAdmin,
    isPhotoOnlySession,
    isPublicBrandingAsset,
    isConfiguredSiteAsset,
  } = options;

  const cached = getCachedUploadAccess(normalizedUploadUrl);
  const needsPhotoQuery = !cached;
  const needsMediaQuery =
    !isAdmin &&
    !isPhotoOnlySession &&
    !isPhotoUploadPath &&
    cached?.hasMatchingMediaRow === undefined;

  let hasApprovedPhotoNode = cached?.hasApprovedPhotoNode ?? false;
  let hasPendingOrUnapprovedPhotoNode = cached?.hasPendingOrUnapprovedPhotoNode ?? false;
  let hasMatchingMediaRow = cached?.hasMatchingMediaRow;

  if (needsPhotoQuery || needsMediaQuery) {
    const fetchPhotoNodes = async (): Promise<Array<{ data: unknown }>> => {
      if (typeof prisma.$queryRaw === 'function') {
        const contentNodeTable = Prisma.raw(qualifyPostgresTable('ContentNode'));
        const exactRows = await prisma.$queryRaw<Array<{ data: unknown }>>(Prisma.sql`
          SELECT "data"
          FROM ${contentNodeTable}
          WHERE "type" = 'Photo'
            AND ("data"->>'url') IN (${normalizedUploadUrl}, ${storageKey})
        `);
        if (Array.isArray(exactRows) && exactRows.length > 0) {
          return exactRows;
        }
      } else {
        const exactNodes = await prisma.contentNode.findMany({
          where: {
            type: 'Photo',
            OR: [
              { data: { path: ['url'], equals: normalizedUploadUrl } },
              { data: { path: ['url'], equals: storageKey } },
            ],
          },
          select: { data: true },
        });
        if (exactNodes.length > 0) {
          return exactNodes;
        }
      }

      return prisma.contentNode.findMany({
        where: {
          type: 'Photo',
          data: { path: ['url'], string_ends_with: normalizedUploadUrl },
        },
        select: { data: true },
      });
    };

    const fetchMediaRows = async (): Promise<Array<{ id: string; url: string }>> => {
      const exactRows = await prisma.media.findMany({
        where: {
          url: { in: [normalizedUploadUrl, storageKey] },
        },
        select: { id: true, url: true },
      });
      if (exactRows.length > 0) {
        return exactRows;
      }

      return prisma.media.findMany({
        where: {
          url: { endsWith: normalizedUploadUrl },
        },
        select: { id: true, url: true },
      });
    };

    const [photoNodes, mediaRows] = await Promise.all([
      needsPhotoQuery ? fetchPhotoNodes() : Promise.resolve(null),
      needsMediaQuery ? fetchMediaRows() : Promise.resolve(null),
    ]);

    if (photoNodes !== null) {
      const matchingPhotoData = photoNodes
        .map((node) =>
          node.data && typeof node.data === 'object' && !Array.isArray(node.data)
            ? (node.data as Record<string, unknown>)
            : null
        )
        .filter(
          (data): data is Record<string, unknown> =>
            data !== null &&
            typeof data.url === 'string' &&
            normalizeCandidateAssetPath(data.url) === normalizedUploadUrl
        );

      hasApprovedPhotoNode = matchingPhotoData.some(
        (data) =>
          data.status !== 'PENDING' &&
          data.status !== 'REJECTED' &&
          data.isVisible !== false
      );
      hasPendingOrUnapprovedPhotoNode = matchingPhotoData.some(
        (data) =>
          data.status === 'PENDING' ||
          data.status === 'REJECTED' ||
          data.isVisible === false
      );
    }

    if (mediaRows !== null) {
      hasMatchingMediaRow = mediaRows.some(
        (row) => normalizeCandidateAssetPath(row.url) === normalizedUploadUrl
      );
    }

    setCachedUploadAccess(normalizedUploadUrl, {
      hasApprovedPhotoNode,
      hasPendingOrUnapprovedPhotoNode,
      ...(hasMatchingMediaRow !== undefined ? { hasMatchingMediaRow } : {}),
    });
  }

  if (isAdmin) {
    return {
      allowed: true,
      cacheControl:
        hasPendingOrUnapprovedPhotoNode && !hasApprovedPhotoNode
          ? 'private, no-store'
          : 'private, no-cache',
    };
  }

  // Non-admin callers must never receive PENDING, REJECTED, or hidden Photo assets
  if (hasPendingOrUnapprovedPhotoNode && !hasApprovedPhotoNode) {
    return { allowed: false, cacheControl: 'private, no-store' };
  }

  // /uploads/photos/* requires an approved, visible Photo ContentNode (rejects orphaned files)
  if (isPhotoUploadPath) {
    return {
      allowed: hasApprovedPhotoNode,
      cacheControl: 'private, no-cache',
    };
  }

  // QR photo sessions may only access public branding, brandLogoUrl, or approved Photo nodes
  const allowedByMediaRow = !isPhotoOnlySession && Boolean(hasMatchingMediaRow);

  const allowed =
    isPublicBrandingAsset ||
    isConfiguredSiteAsset ||
    hasApprovedPhotoNode ||
    allowedByMediaRow;

  return {
    allowed,
    cacheControl: 'private, no-cache',
  };
}

async function handleUploadRequest(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> | { path: string[] } },
  headOnly: boolean
): Promise<NextResponse> {
  try {
    validateRawRequestPathname(request.url);
    const resolvedParams = await Promise.resolve(context.params);
    const storageKey = buildUploadKey(resolvedParams?.path);
    const normalizedUploadUrl = `/${storageKey}`;
    const isPhotoUploadPath =
      storageKey === 'uploads/photos' || storageKey.startsWith('uploads/photos/');
    const downloadParam = request.nextUrl.searchParams.get('download');
    const requestedFilename = request.nextUrl.searchParams.get('filename');
    const isExplicitDownload = downloadParam === '1' || downloadParam === 'true';

    const isAdmin = await isAdminRequest(request);
    const isPasscodeGuest = !isAdmin && (await isGuestRequest(request));
    const activeInviteSession =
      !isAdmin && !isPasscodeGuest ? await getGuestInviteSession(request) : null;
    const activePhotoSession =
      !isAdmin && !isPasscodeGuest && !activeInviteSession
        ? await getActivePhotoUploadSession(request)
        : null;
    const isPhotoOnlySession = Boolean(
      activePhotoSession && !isAdmin && !isPasscodeGuest && !activeInviteSession
    );
    const hasAuthorizedSession = Boolean(
      isAdmin || isPasscodeGuest || activeInviteSession || activePhotoSession
    );

    let isPublicBrandingAsset = false;
    let isConfiguredSiteAsset = false;

    if (!isAdmin && !isPhotoUploadPath) {
      const appConfig = await getAppConfig();
      const publicBrandingPaths = [appConfig.ogImageUrl, appConfig.faviconUrl]
        .map((candidate) => normalizeCandidateAssetPath(candidate))
        .filter((candidate): candidate is string => candidate !== null);
      isPublicBrandingAsset = publicBrandingPaths.includes(normalizedUploadUrl);

      if (hasAuthorizedSession) {
        const siteAssetCandidates = isPhotoOnlySession
          ? [appConfig.brandLogoUrl]
          : [
            appConfig.brandLogoUrl,
            appConfig.heroImageUrl,
            appConfig.brandWatermarkUrl,
            appConfig.badgeGraphicUrl,
          ];
        const siteAssetPaths = siteAssetCandidates
          .map((candidate) => normalizeCandidateAssetPath(candidate))
          .filter((candidate): candidate is string => candidate !== null);
        isConfiguredSiteAsset = siteAssetPaths.includes(normalizedUploadUrl);
      }
    }

    if (!hasAuthorizedSession && (isPhotoUploadPath || !isPublicBrandingAsset)) {
      const unauthorizedResponse = createErrorResponse(401, 'Unauthorized', headOnly);
      const rawPhotoCookie = await readRequestCookie(GUEST_PHOTO_COOKIE, request, {
        suppressErrors: true,
      });
      if (rawPhotoCookie) {
        clearPhotoUploadSessionCookie(unauthorizedResponse, request);
      }
      return unauthorizedResponse;
    }

    const access = await resolveUploadAccessAndCachePolicy({
      storageKey,
      normalizedUploadUrl,
      isPhotoUploadPath,
      isAdmin,
      isPhotoOnlySession,
      isPublicBrandingAsset,
      isConfiguredSiteAsset,
    });

    if (!access.allowed) {
      return createErrorResponse(404, 'Not Found', headOnly);
    }

    const provider = getStorageProvider();
    const ifNoneMatch = request.headers.get('if-none-match');
    const ifModifiedSince = request.headers.get('if-modified-since');
    const hasConditionalHeaders = Boolean(
      (ifNoneMatch && ifNoneMatch.trim()) || (ifModifiedSince && ifModifiedSince.trim())
    );
    const canRevalidate = access.cacheControl !== 'private, no-store' && hasConditionalHeaders;

    let asset: LocalUploadStreamResult | null = null;

    if (canRevalidate) {
      const metadata = await provider.openReadStream(storageKey, { headOnly: true });
      if (!metadata) {
        return createErrorResponse(404, 'Not Found', headOnly);
      }

      if (isNotModified(ifNoneMatch, ifModifiedSince, metadata.etag, metadata.updatedAt)) {
        const notModifiedHeaders: Record<string, string> = {
          ...BASE_SECURITY_HEADERS,
          'Last-Modified': metadata.updatedAt.toUTCString(),
          'Cache-Control': access.cacheControl,
          Vary: 'Cookie',
          ...(metadata.etag ? { ETag: metadata.etag } : {}),
        };
        return new NextResponse(null, { status: 304, headers: notModifiedHeaders });
      }

      asset = headOnly ? metadata : await provider.openReadStream(storageKey, { headOnly: false });
    } else {
      asset = await provider.openReadStream(storageKey, { headOnly });
    }

    if (!asset) {
      return createErrorResponse(404, 'Not Found', headOnly);
    }

    const headers: Record<string, string> = {
      ...BASE_SECURITY_HEADERS,
      'Content-Type': asset.mimeType,
      'Content-Length': String(asset.size),
      'Last-Modified': asset.updatedAt.toUTCString(),
      'Cache-Control': access.cacheControl,
      Vary: 'Cookie',
      ...(asset.etag ? { ETag: asset.etag } : {}),
    };

    if (isExplicitDownload) {
      const safeFilename = buildSafeDownloadFilename(
        requestedFilename,
        storageKey,
        asset.mimeType
      );
      headers['Content-Disposition'] = `attachment; filename="${safeFilename}"`;
    } else if (!SAFE_INLINE_UPLOAD_MIME_TYPES.has(asset.mimeType)) {
      headers['Content-Disposition'] = 'attachment';
    }

    if (headOnly || !asset.stream) {
      return new NextResponse(null, { status: 200, headers });
    }

    return new NextResponse(asset.stream, { status: 200, headers });
  } catch (error: unknown) {
    if (error instanceof PathContainmentError) {
      return createErrorResponse(400, 'Invalid upload path', headOnly);
    }
    return createErrorResponse(500, 'Internal Server Error', headOnly);
  }
}

const UPLOAD_MIDDLEWARE_OPTIONS = {
  preserveResponseBody: true,
  defaultHeaders: BASE_SECURITY_HEADERS,
};

/**
 * Streams authorized local or S3-backed uploaded files dynamically at /uploads/*.
 */
export const GET = withApiMiddleware(
  async (
    request: NextRequest,
    context: { params: Promise<{ path: string[] }> | { path: string[] } }
  ): Promise<NextResponse> => handleUploadRequest(request, context, false),
  UPLOAD_MIDDLEWARE_OPTIONS
);

/**
 * Returns upload metadata headers without body payload for authorized /uploads/* requests.
 */
export const HEAD = withApiMiddleware(
  async (
    request: NextRequest,
    context: { params: Promise<{ path: string[] }> | { path: string[] } }
  ): Promise<NextResponse> => handleUploadRequest(request, context, true),
  UPLOAD_MIDDLEWARE_OPTIONS
);
