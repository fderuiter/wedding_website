export interface PhotoMetadataOverrides {
  caption?: string;
  uploaderName?: string;
}

export type ModerationStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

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

export function formatGuestPhotoFallbackLabel(
  caption: unknown,
  uploaderName: unknown
): string;
export function formatGuestPhotoFallbackLabel(
  caption: unknown,
  uploaderName: unknown,
  fallbackLabel: string
): string;
export function formatGuestPhotoFallbackLabel(
  caption: unknown,
  uploaderName: unknown,
  fallbackLabel: null | undefined
): string | undefined;
export function formatGuestPhotoFallbackLabel(
  caption: unknown,
  uploaderName: unknown,
  ...fallbackArg: [string | null | undefined] | []
): string | undefined {
  const trimmedCaption =
    typeof caption === 'string' && caption.trim() ? caption.trim() : undefined;
  if (trimmedCaption) {
    return trimmedCaption;
  }
  const trimmedUploader =
    typeof uploaderName === 'string' && uploaderName.trim()
      ? uploaderName.trim()
      : undefined;
  if (trimmedUploader) {
    return `Photo by ${trimmedUploader}`;
  }
  if (fallbackArg.length === 0) {
    return 'Guest Photo';
  }
  return fallbackArg[0] ?? undefined;
}

export function buildApprovedPhotoNodeData(
  node: { tags?: readonly string[] | null; data?: unknown },
  overrides?: PhotoMetadataOverrides
): Record<string, unknown> {
  const currentData: Record<string, unknown> =
    node.data && typeof node.data === 'object' && !Array.isArray(node.data)
      ? (node.data as Record<string, unknown>)
      : {};

  const hasOverrides =
    overrides !== undefined &&
    (overrides.caption !== undefined || overrides.uploaderName !== undefined);

  const baseApproved: Record<string, unknown> = {
    ...currentData,
    status: 'APPROVED',
    isVisible: true,
  };

  if (!hasOverrides) {
    return baseApproved;
  }

  const updatedData = applyPhotoMetadataOverrides(baseApproved, overrides);
  const isGuestNode = Boolean(
    Array.isArray(node.tags) && node.tags.includes('guest-upload')
  );
  const previousAutoLabel = formatGuestPhotoFallbackLabel(
    currentData.caption,
    currentData.uploaderName
  );

  if (isGuestNode || !currentData.title || currentData.title === previousAutoLabel) {
    const nextTitle = formatGuestPhotoFallbackLabel(
      updatedData.caption,
      updatedData.uploaderName
    );
    updatedData.title = nextTitle;
    const currentAlt =
      typeof currentData.altText === 'string' ? currentData.altText.trim() : '';
    const altWasAutoDerived =
      !currentAlt ||
      currentAlt === previousAutoLabel ||
      (typeof currentData.title === 'string' &&
        currentAlt === currentData.title.trim() &&
        (isGuestNode || currentData.title === previousAutoLabel));
    if (altWasAutoDerived) {
      updatedData.altText = nextTitle;
    }
  }

  return updatedData;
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

export function normalizeRawRecordDates<T extends object>(record: T): T {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return record;
  }
  const candidate = record as Record<string, unknown>;
  return {
    ...record,
    ...('tags' in candidate && !Array.isArray(candidate.tags) ? { tags: [] } : {}),
    ...(candidate.createdAt !== undefined && !(candidate.createdAt instanceof Date)
      ? { createdAt: toNormalizedDate(candidate.createdAt) }
      : {}),
    ...(candidate.updatedAt !== undefined && !(candidate.updatedAt instanceof Date)
      ? { updatedAt: toNormalizedDate(candidate.updatedAt) }
      : {}),
  };
}
