'use client';

import React, { useCallback } from 'react';
import { Icon } from '@/components/ui/Icon';
import { MediaImage } from '@/components/MediaImage';
import {
  formatPhotoAccessibleLabel,
  type NormalizedPhotoItem,
  type PhotoCategory,
} from './photoGalleryHelpers';

export interface PhotoTileProps {
  photo: NormalizedPhotoItem;
  index: number;
  variant: PhotoCategory;
  isAdmin: boolean;
  isSelected: boolean;
  isPriority: boolean;
  onOpenLightbox: (photo: NormalizedPhotoItem, element: HTMLElement) => void;
  onToggleSelect: (url: string) => void;
}

export const PhotoTile = React.memo(function PhotoTile({
  photo,
  index,
  variant,
  isAdmin,
  isSelected,
  isPriority,
  onOpenLightbox,
  onToggleSelect,
}: PhotoTileProps) {
  const isGuest = variant === 'guest';
  const accessibleLabel = formatPhotoAccessibleLabel(
    photo,
    isGuest ? `guest photo ${index + 1}` : `curated photo ${index + 1}`
  );
  const imageAlt =
    photo.altText || photo.title || (isGuest ? `Guest photo ${index + 1}` : `Curated photo ${index + 1}`);

  const primaryLabel = photo.caption || photo.title || 'Guest Photo';
  const uploaderLabel =
    isGuest &&
    photo.uploaderName &&
    !primaryLabel.toLowerCase().includes(photo.uploaderName.toLowerCase())
      ? `Shared by ${photo.uploaderName}`
      : undefined;
  const hasCustomAttribution = Boolean(photo.caption || photo.uploaderName);

  const handleCheckboxChange = useCallback(() => {
    onToggleSelect(photo.url);
  }, [onToggleSelect, photo.url]);

  const handleOpenClick = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      onOpenLightbox(photo, e.currentTarget);
    },
    [photo, onOpenLightbox]
  );

  const handleOpenKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onOpenLightbox(photo, e.currentTarget);
      }
    },
    [photo, onOpenLightbox]
  );

  const stopPropagation = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
  }, []);

  return (
    <div
      data-category={photo.category}
      className={`group relative aspect-square rounded-2xl overflow-hidden cursor-pointer shadow-md border ${
        isSelected
          ? 'border-primary ring-2 ring-primary/50'
          : 'border-stone-200 dark:border-stone-800'
      } bg-stone-100 dark:bg-stone-900 transition-all hover:scale-[1.02]`}
    >
      {/* Selection Checkbox (Admin Only) */}
      {isAdmin && (
        <label
          className="absolute top-2 left-2 z-20 p-1 min-w-8 min-h-8 flex items-center justify-center bg-black/40 backdrop-blur-sm rounded-md cursor-pointer"
          onClick={stopPropagation}
        >
          <input
            type="checkbox"
            checked={isSelected}
            onChange={handleCheckboxChange}
            aria-label={`Select ${accessibleLabel}`}
            data-testid={`photo-checkbox-${index}`}
            className="w-6 h-6 rounded border-stone-300 text-primary focus:ring-primary cursor-pointer"
          />
        </label>
      )}

      <button
        type="button"
        data-category={photo.category}
        data-photo-index={index}
        onClick={handleOpenClick}
        onKeyDown={handleOpenKeyDown}
        className="w-full h-full cursor-pointer text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
        aria-label={`View ${accessibleLabel}`}
        data-testid={`photo-thumbnail-${index}`}
      >
        <MediaImage
          src={photo.url}
          alt={imageAlt}
          loading={isPriority ? undefined : 'lazy'}
          decoding={isPriority ? undefined : 'async'}
          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
        />
        {!isGuest && (
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex items-end p-3 pointer-events-none"
          >
            <span className="text-xs font-medium text-white truncate">
              {photo.title || `Curated photo ${index + 1}`}
            </span>
          </div>
        )}
      </button>

      <a
        href={photo.downloadHref}
        download={photo.downloadFilename}
        onClick={stopPropagation}
        aria-label={`Save ${accessibleLabel}`}
        data-testid={`download-photo-card-${index}`}
        className="absolute top-2.5 right-2.5 z-20 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-white/95 dark:bg-stone-950/90 backdrop-blur-md text-stone-800 dark:text-stone-100 hover:text-[var(--color-primary-text,var(--color-primary,#B91C1C))] shadow-sm text-xs font-semibold hover:bg-white dark:hover:bg-stone-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary transition"
      >
        <Icon name="Download" className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Save</span>
      </a>

      {isGuest && (
        <div
          aria-hidden="true"
          className={`absolute inset-x-0 bottom-0 z-10 bg-stone-950/90 px-3 py-2 pointer-events-none transition-opacity ${
            hasCustomAttribution
              ? 'opacity-100'
              : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
          }`}
        >
          <p className="text-xs font-medium text-white truncate">
            {primaryLabel}
          </p>
          {uploaderLabel && (
            <p
              className="text-[11px] text-stone-200 truncate"
              data-testid={`guest-photo-uploader-${index}`}
            >
              {uploaderLabel}
            </p>
          )}
        </div>
      )}
    </div>
  );
});
