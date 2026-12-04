export interface PhotoMetadataOverrides {
  caption?: string;
  uploaderName?: string;
}

export type ModerationStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export function isMockDelegateFn(fn: unknown): boolean {
  return Boolean(
    fn &&
      typeof fn === 'function' &&
      ('_isMockFunction' in fn || 'mock' in fn)
  );
}

export function applyPhotoMetadataOverrides(
  baseData: Record<string, unknown>,
  overrides?: PhotoMetadataOverrides
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...baseData };
  if (!overrides) {
    return next;
  }
  if (overrides.caption !== undefined) {
    const trimmed = overrides.caption.trim();
    if (trimmed) {
      next.caption = trimmed;
    } else {
      delete next.caption;
    }
  }
  if (overrides.uploaderName !== undefined) {
    const trimmed = overrides.uploaderName.trim();
    if (trimmed) {
      next.uploaderName = trimmed;
    } else {
      delete next.uploaderName;
    }
  }
  return next;
}

export function buildGalleryPhotoData(
  media: { id: string; url: string; altText: string | null; isDecorative: boolean },
  existingData?: Record<string, unknown>,
  overrides?: PhotoMetadataOverrides
): Record<string, unknown> {
  const withMetadata = applyPhotoMetadataOverrides(existingData || {}, overrides);
  const effectiveCaption =
    typeof withMetadata.caption === 'string' && withMetadata.caption.trim()
      ? withMetadata.caption.trim()
      : undefined;
  const effectiveUploader =
    typeof withMetadata.uploaderName === 'string' && withMetadata.uploaderName.trim()
      ? withMetadata.uploaderName.trim()
      : undefined;
  const effectiveLabel = !media.isDecorative && media.altText ? media.altText : undefined;
  const fallbackGuestLabel =
    effectiveCaption || (effectiveUploader ? `Photo by ${effectiveUploader}` : undefined);

  return {
    ...withMetadata,
    url: media.url,
    title:
      effectiveLabel ??
      (media.isDecorative ? undefined : fallbackGuestLabel ?? withMetadata.title),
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

function toNormalizedDate(value: unknown): Date {
  if (value instanceof Date) {
    return value;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    return new Date(value);
  }
  return new Date(String(value));
}

export function normalizeRawRecordDates<T extends Record<string, unknown>>(record: T): T {
  if (!record || typeof record !== 'object') {
    return record;
  }
  return {
    ...record,
    ...('tags' in record && !Array.isArray(record.tags) ? { tags: [] } : {}),
    ...(record.createdAt !== undefined && !(record.createdAt instanceof Date)
      ? { createdAt: toNormalizedDate(record.createdAt) }
      : {}),
    ...(record.updatedAt !== undefined && !(record.updatedAt instanceof Date)
      ? { updatedAt: toNormalizedDate(record.updatedAt) }
      : {}),
  };
}
