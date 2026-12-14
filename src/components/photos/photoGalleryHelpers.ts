import { withBasePath } from '@/lib/basePath';

export type PhotoCategory = 'curated' | 'guest';

export interface PublicPhotoItem {
  id?: string;
  mediaId?: string;
  url: string;
  title?: string;
  altText?: string;
  caption?: string;
  uploaderName?: string;
  isGuestUpload?: boolean;
  category?: PhotoCategory;
  createdAt?: string;
  updatedAt?: string;
  displayOrder?: number;
}

export interface NormalizedPhotoItem extends PublicPhotoItem {
  category: PhotoCategory;
  downloadHref: string;
  downloadFilename: string;
}

export interface PhotoSlideAnchor {
  id?: string;
  url: string;
}

export interface PhotoTabPaginationState {
  nextCursor: string | null;
  hasMore: boolean;
  loaded: boolean;
}

export function doesPhotoMatchAnchor(photo: NormalizedPhotoItem, anchor: PhotoSlideAnchor): boolean {
  return anchor.id ? photo.id === anchor.id : photo.url === anchor.url;
}

export function formatPhotoAccessibleLabel(
  photo: Pick<NormalizedPhotoItem, 'caption' | 'title' | 'uploaderName'>,
  fallbackLabel: string
): string {
  const baseLabel = photo.caption || photo.title || fallbackLabel;
  const uploader = photo.uploaderName?.trim();
  if (!uploader) {
    return baseLabel;
  }
  if (baseLabel.toLowerCase().includes(uploader.toLowerCase())) {
    return baseLabel;
  }
  return `${baseLabel}, shared by ${uploader}`;
}

function derivePhotoDownloadFilename(
  photo: Pick<PublicPhotoItem, 'url' | 'caption' | 'title'>,
  fallbackIndex: number
): string {
  const urlPath = photo.url.split('?')[0]?.split('#')[0] || '';
  const extMatch = urlPath.match(/\.(jpe?g|png|webp|ico)$/i);
  const ext = extMatch ? extMatch[0].toLowerCase() : '.jpg';
  const rawLabel = (photo.caption || photo.title || `wedding-photo-${fallbackIndex + 1}`).trim();
  const safeStem = rawLabel
    .replace(/\.(jpe?g|png|webp|ico)$/i, '')
    .replace(/[^a-zA-Z0-9._ -]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 72);
  return `${safeStem || `wedding-photo-${fallbackIndex + 1}`}${ext}`;
}

export function buildSinglePhotoDownloadHref(
  photo: Pick<PublicPhotoItem, 'url' | 'caption' | 'title'>,
  fallbackIndex: number
): {
  href: string;
  filename: string;
} {
  const filename = derivePhotoDownloadFilename(photo, fallbackIndex);
  const rawUrl = photo.url.trim();
  if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) {
    return { href: rawUrl, filename };
  }
  const resolved = rawUrl.startsWith('/') ? withBasePath(rawUrl) : rawUrl;
  if (
    rawUrl.startsWith('/uploads/') ||
    rawUrl.startsWith('/api/uploads/') ||
    resolved.includes('/uploads/')
  ) {
    const separator = resolved.includes('?') ? '&' : '?';
    return {
      href: `${resolved}${separator}download=1&filename=${encodeURIComponent(filename)}`,
      filename,
    };
  }
  return { href: resolved, filename };
}
