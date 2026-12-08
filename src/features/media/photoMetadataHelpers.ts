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

export function isManagedStorageAssetUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return false;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('data:')) {
    return false;
  }
  if (trimmed.startsWith('/uploads/') || trimmed.startsWith('uploads/')) {
    return true;
  }
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.pathname.startsWith('/uploads/')) {
        return true;
      }
      const s3PublicUrl = process.env.S3_PUBLIC_URL?.trim().replace(/\/$/, '');
      if (s3PublicUrl && (trimmed === s3PublicUrl || trimmed.startsWith(`${s3PublicUrl}/`))) {
        return true;
      }
      const s3Bucket = process.env.S3_BUCKET?.trim();
      if (s3Bucket) {
        if (
          parsed.hostname.toLowerCase().startsWith(`${s3Bucket.toLowerCase()}.`) ||
          parsed.pathname.startsWith(`/${s3Bucket}/`)
        ) {
          return true;
        }
      }
      const s3Endpoint = process.env.S3_ENDPOINT?.trim().replace(/\/$/, '');
      if (s3Endpoint && trimmed.startsWith(`${s3Endpoint}/`)) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}
