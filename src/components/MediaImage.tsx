'use client';
import React, { useState } from 'react';
import { stripBasePath, withBasePath } from '@/lib/basePath';

interface MediaData {
  id: string;
  url: string;
  altText?: string | null;
  isDecorative?: boolean;
}

interface MediaImageProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  media?: MediaData | null;
  fallbackUrl?: string; // Optional fallback if media is not provided or missing URL
  fallbackAlt?: string; // Optional fallback alt if not decorative and no altText
}

export function extractFilenameAsAlt(url?: string): string | undefined {
  if (!url || typeof url !== 'string') return undefined;

  const trimmed = url.trim();
  if (trimmed.startsWith('data:')) return undefined;

  try {
    const unprefixed = stripBasePath(trimmed);
    const cleanUrl = unprefixed.split('?')[0].split('#')[0];
    const lastSegment = cleanUrl.split('/').pop();
    if (!lastSegment || lastSegment.trim() === '') return undefined;

    let decoded = lastSegment;
    try {
      decoded = decodeURIComponent(lastSegment);
    } catch {
      // ignore decode error
    }

    const dotIndex = decoded.lastIndexOf('.');
    let nameWithoutExt = decoded;
    if (dotIndex > 0) {
      nameWithoutExt = decoded.substring(0, dotIndex);
    }

    if (!nameWithoutExt || nameWithoutExt.trim() === '') return undefined;

    const humanized = nameWithoutExt.replace(/[-_]+/g, ' ').trim();
    return humanized || undefined;
  } catch {
    return undefined;
  }
}

export const MediaImage = React.memo(function MediaImage({
  media,
  fallbackUrl,
  fallbackAlt,
  alt,
  src,
  onError,
  ...props
}: MediaImageProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  const originalUrl = media?.url || fallbackUrl || (typeof src === 'string' ? src : undefined);

  let safeOriginalUrl: string | undefined = undefined;
  if (originalUrl) {
    const trimmed = originalUrl.trim();

    // Strict allowlist validation
    const isHttp = trimmed.startsWith('http://') || trimmed.startsWith('https://');
    const isSafeRelative = trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/\\');
    const isDataImage = trimmed.startsWith('data:image/');

    if (isHttp || isSafeRelative || isDataImage) {
      safeOriginalUrl = trimmed;
    }
  }

  const hasError = Boolean(safeOriginalUrl && failedUrl === safeOriginalUrl);
  const systemFallback = fallbackUrl || '/images/placeholder.png';
  const rawUrl = hasError ? systemFallback : (safeOriginalUrl || systemFallback);

  if (!rawUrl) {
    return null; // Nothing to render
  }
  const url = withBasePath(rawUrl);

  let finalAlt = '';
  if (media?.isDecorative) {
    finalAlt = '';
  } else if (media) {
    if (media.altText && media.altText.trim() !== '') {
      finalAlt = media.altText;
    } else if (alt !== undefined) {
      finalAlt = alt;
    } else if (fallbackAlt && fallbackAlt.trim() !== '') {
      finalAlt = fallbackAlt;
    } else {
      finalAlt = extractFilenameAsAlt(originalUrl) || 'Unlabelled image';
    }
  } else if (alt !== undefined) {
    finalAlt = alt;
  } else if (fallbackAlt && fallbackAlt.trim() !== '') {
    finalAlt = fallbackAlt;
  } else {
    finalAlt = extractFilenameAsAlt(originalUrl) || 'Unlabelled image';
  }

  const handleError = (e: React.SyntheticEvent<HTMLImageElement, Event>) => {
    if (safeOriginalUrl && failedUrl !== safeOriginalUrl) {
      setFailedUrl(safeOriginalUrl);
    }
    if (onError) {
      onError(e);
    }
  };

  return (
    <picture className="contents">
      <img src={url} alt={finalAlt} onError={handleError} {...props} />
    </picture>
  );
});
