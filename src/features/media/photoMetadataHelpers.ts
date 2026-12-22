import {
  applyPhotoMetadataOverrides,
  formatGuestPhotoFallbackLabel,
  type ModerationStatus,
  type PhotoMetadataOverrides,
} from '@/utils/photoMetadata';

export function isMockDelegateFn(fn: unknown): boolean {
  return Boolean(
    fn &&
      typeof fn === 'function' &&
      ('_isMockFunction' in fn || 'mock' in fn)
  );
}

export function buildGalleryPhotoData(
  media: { id: string; url: string; altText: string | null; isDecorative: boolean },
  existingData?: Record<string, unknown>,
  overrides?: PhotoMetadataOverrides
): Record<string, unknown> {
  const withMetadata = applyPhotoMetadataOverrides(existingData || {}, overrides);
  const effectiveLabel = !media.isDecorative && media.altText ? media.altText : undefined;
  const fallbackGuestLabel = formatGuestPhotoFallbackLabel(
    withMetadata.caption,
    withMetadata.uploaderName,
    undefined
  );

  const existingTitle =
    typeof withMetadata.title === 'string' && withMetadata.title.trim()
      ? withMetadata.title.trim()
      : undefined;

  return {
    ...withMetadata,
    url: media.url,
    title: media.isDecorative ? undefined : fallbackGuestLabel ?? existingTitle,
    altText: effectiveLabel ?? (media.isDecorative ? undefined : fallbackGuestLabel),
    status: 'APPROVED' as const,
    isVisible: true,
    mediaId: media.id,
    publishToGallery: true,
  };
}

export function isNodePublishedToGallery(nodeData: Record<string, unknown> | null | undefined): boolean {
  if (!nodeData) return false;
  if (nodeData.status === 'PENDING' || nodeData.status === 'REJECTED') {
    return false;
  }
  return nodeData.isVisible !== false;
}

export function resolveNodeModerationStatus(
  nodeData: Record<string, unknown> | null | undefined
): ModerationStatus | undefined {
  if (!nodeData || typeof nodeData !== 'object') return undefined;
  const raw = typeof nodeData.status === 'string' ? nodeData.status.toUpperCase() : undefined;
  if (raw === 'PENDING' || raw === 'APPROVED' || raw === 'REJECTED') {
    return raw;
  }
  return 'APPROVED';
}

interface NormalizedUrlPrefix {
  origin: string;
  basePath: string;
}

function readNormalizedS3Env(key: string): string | undefined {
  const raw = process.env[key];
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const unquoted =
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
      ? trimmed.slice(1, -1).trim()
      : trimmed;
  return unquoted.length > 0 ? unquoted : undefined;
}

function normalizeUrlPrefix(rawUrl: string): NormalizedUrlPrefix | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return {
      origin: parsed.origin,
      basePath: parsed.pathname.replace(/\/+$/, ''),
    };
  } catch {
    return null;
  }
}

function getConfiguredS3UrlPrefixes(): NormalizedUrlPrefix[] {
  const s3PublicUrl = readNormalizedS3Env('S3_PUBLIC_URL');
  const s3Endpoint = readNormalizedS3Env('S3_ENDPOINT');
  const s3Bucket = readNormalizedS3Env('S3_BUCKET');
  const s3Region = readNormalizedS3Env('S3_REGION');

  const candidates: string[] = [];
  if (s3PublicUrl) {
    candidates.push(s3PublicUrl);
  }
  if (s3Endpoint && s3Bucket) {
    candidates.push(`${s3Endpoint.replace(/\/+$/, '')}/${s3Bucket}`);
  }
  if (s3Bucket && s3Region) {
    candidates.push(`https://${s3Bucket}.s3.${s3Region}.amazonaws.com`);
  }

  const seen = new Set<string>();
  const prefixes: NormalizedUrlPrefix[] = [];
  for (const candidate of candidates) {
    const normalized = normalizeUrlPrefix(candidate);
    if (!normalized) {
      continue;
    }
    const dedupeKey = `${normalized.origin}${normalized.basePath}`;
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    prefixes.push(normalized);
  }

  prefixes.sort((a, b) => b.basePath.length - a.basePath.length);
  return prefixes;
}

function isStrictlyUnderUploadsPath(relativePath: string): boolean {
  if (
    relativePath.includes('\0') ||
    relativePath.includes('\\') ||
    /%(?:00|2e|2f|5c)/i.test(relativePath)
  ) {
    return false;
  }

  const normalized = relativePath.replace(/\/+$/, '');
  if (!normalized.startsWith('/uploads/') || normalized.length <= '/uploads/'.length) {
    return false;
  }
  if (normalized.includes('//')) {
    return false;
  }

  const segments = normalized.slice(1).split('/');
  return !segments.some((seg) => seg === '.' || seg === '..');
}

export function isManagedStorageAssetUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return false;
  }
  const trimmed = rawUrl.trim();
  if (
    !trimmed ||
    trimmed.startsWith('data:') ||
    trimmed.includes('\0') ||
    trimmed.includes('\\') ||
    /%(?:00|2e|2f|5c)/i.test(trimmed)
  ) {
    return false;
  }
  if (trimmed.startsWith('/uploads/') || trimmed.startsWith('uploads/')) {
    const withoutQuery = trimmed.split('?')[0].split('#')[0];
    const normalizedPath = withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`;
    return isStrictlyUnderUploadsPath(normalizedPath);
  }
  if (/^https?:\/\//i.test(trimmed)) {
    const schemeEnd = trimmed.indexOf('://');
    const pathStart = trimmed.indexOf('/', schemeEnd + 3);
    const rawPath = pathStart === -1 ? '' : trimmed.slice(pathStart).split('?')[0].split('#')[0];
    if (rawPath.split('/').some((seg) => seg === '.' || seg === '..')) {
      return false;
    }

    try {
      const parsed = new URL(trimmed);
      const prefixes = getConfiguredS3UrlPrefixes();
      for (const prefix of prefixes) {
        if (parsed.origin !== prefix.origin) {
          continue;
        }
        let remainingPath: string | null = null;
        if (!prefix.basePath) {
          remainingPath = parsed.pathname;
        } else if (parsed.pathname.startsWith(`${prefix.basePath}/`)) {
          remainingPath = parsed.pathname.slice(prefix.basePath.length);
        }
        if (remainingPath !== null && isStrictlyUnderUploadsPath(remainingPath)) {
          return true;
        }
      }
    } catch {
      return false;
    }
  }
  return false;
}
