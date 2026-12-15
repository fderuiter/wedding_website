'use client';

import React, { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { Icon } from '@/components/ui/Icon';
import { MediaImage } from '@/components/MediaImage';
import { Overlay } from '@/components/ui/Overlay';
import {
  buildSinglePhotoDownloadHref,
  doesPhotoMatchAnchor,
  formatPhotoAccessibleLabel,
  type NormalizedPhotoItem,
  type PhotoSlideAnchor,
} from './photoGalleryHelpers';

export interface PhotoLightboxStore {
  getSnapshot: () => PhotoSlideAnchor | null;
  subscribe: (listener: () => void) => () => void;
  setAnchor: (anchor: PhotoSlideAnchor | null) => void;
}

export function createPhotoLightboxStore(): PhotoLightboxStore {
  let current: PhotoSlideAnchor | null = null;
  const listeners = new Set<() => void>();

  return {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setAnchor: (next) => {
      if (current === next) return;
      current = next;
      listeners.forEach((listener) => listener());
    },
  };
}

interface PhotoLightboxProps {
  store: PhotoLightboxStore;
  visiblePhotos: readonly NormalizedPhotoItem[];
  triggerButtonRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
}

export const PhotoLightbox = React.memo(function PhotoLightbox({
  store,
  visiblePhotos,
  triggerButtonRef,
  onClose,
}: PhotoLightboxProps) {
  const openPhotoAnchor = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot
  );
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  const visiblePhotosCount = visiblePhotos.length;
  const hasMultiplePhotos = visiblePhotosCount > 1;

  const selectedPhotoIndex = useMemo(() => {
    if (!openPhotoAnchor) return null;
    const idx = visiblePhotos.findIndex((p) => doesPhotoMatchAnchor(p, openPhotoAnchor));
    return idx !== -1 ? idx : null;
  }, [openPhotoAnchor, visiblePhotos]);

  const currentPhoto =
    selectedPhotoIndex !== null &&
    selectedPhotoIndex >= 0 &&
    selectedPhotoIndex < visiblePhotosCount
      ? visiblePhotos[selectedPhotoIndex]
      : null;

  const handlePrev = useCallback(() => {
    if (!hasMultiplePhotos || selectedPhotoIndex === null) return;
    const prevIndex = selectedPhotoIndex === 0 ? visiblePhotosCount - 1 : selectedPhotoIndex - 1;
    const target = visiblePhotos[prevIndex];
    if (!target) return;
    store.setAnchor({
      ...(target.id ? { id: target.id } : {}),
      url: target.url,
    });
  }, [hasMultiplePhotos, selectedPhotoIndex, store, visiblePhotos, visiblePhotosCount]);

  const handleNext = useCallback(() => {
    if (!hasMultiplePhotos || selectedPhotoIndex === null) return;
    const nextIndex = selectedPhotoIndex === visiblePhotosCount - 1 ? 0 : selectedPhotoIndex + 1;
    const target = visiblePhotos[nextIndex];
    if (!target) return;
    store.setAnchor({
      ...(target.id ? { id: target.id } : {}),
      url: target.url,
    });
  }, [hasMultiplePhotos, selectedPhotoIndex, store, visiblePhotos, visiblePhotosCount]);

  const isLightboxOpen = Boolean(currentPhoto && selectedPhotoIndex !== null);

  useEffect(() => {
    if (!isLightboxOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handlePrev();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleNext();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isLightboxOpen, handlePrev, handleNext]);

  return (
    <Overlay
      isOpen={isLightboxOpen}
      onClose={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Photo Preview"
      modal={true}
      animationType="fade"
      triggerRef={triggerButtonRef}
      layoutClassName="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto select-none bg-black/80 backdrop-blur-sm"
      className="relative max-w-4xl max-h-[calc(100vh-2rem)] w-full h-full flex items-center justify-center"
    >
      {currentPhoto && selectedPhotoIndex !== null && (() => {
        const lightboxDownload = buildSinglePhotoDownloadHref(
          currentPhoto,
          selectedPhotoIndex
        );
        const lightboxAccessibleLabel = formatPhotoAccessibleLabel(
          currentPhoto,
          `photo ${selectedPhotoIndex + 1}`
        );
        const lightboxImageAlt =
          currentPhoto.altText || currentPhoto.title || 'Photo preview';
        const lightboxPrimaryCaption = currentPhoto.caption || currentPhoto.title;
        const lightboxUploaderLabel =
          currentPhoto.uploaderName &&
          (!lightboxPrimaryCaption ||
            !lightboxPrimaryCaption
              .toLowerCase()
              .includes(currentPhoto.uploaderName.toLowerCase()))
            ? `Shared by ${currentPhoto.uploaderName}`
            : undefined;

        return (
          <>
            {/* Position Counter Indicator */}
            <div
              role="status"
              aria-live="polite"
              aria-atomic="true"
              className="absolute top-4 left-4 z-10 px-3 py-1.5 rounded-full bg-stone-950/90 text-white text-sm font-medium tracking-wide"
              data-testid="lightbox-counter"
            >
              <span aria-hidden="true">
                {selectedPhotoIndex + 1} / {visiblePhotos.length}
              </span>
              <span className="sr-only">
                {`Photo ${selectedPhotoIndex + 1} of ${visiblePhotos.length}: ${lightboxAccessibleLabel}`}
              </span>
            </div>

            {/* Close Button */}
            <button
              ref={closeBtnRef}
              type="button"
              onClick={onClose}
              className="absolute top-4 right-4 z-10 p-2 rounded-full bg-stone-950/90 text-white hover:bg-stone-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition"
              aria-label="Close photo preview"
              data-testid="lightbox-close-btn"
            >
              <Icon name="X" className="w-6 h-6" />
            </button>

            {/* High-Resolution Single Photo Download Button */}
            <a
              href={lightboxDownload.href}
              download={lightboxDownload.filename}
              onClick={(e) => e.stopPropagation()}
              aria-label={`Save ${lightboxAccessibleLabel}`}
              data-testid="lightbox-download-btn"
              className="absolute top-4 right-16 z-10 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-stone-950/90 text-white hover:bg-stone-900 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition"
            >
              <Icon name="Download" className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Save</span>
            </a>

            {/* Previous Navigation Button */}
            <button
              type="button"
              onClick={handlePrev}
              disabled={!hasMultiplePhotos}
              className="absolute left-2 sm:left-4 z-10 p-2 rounded-full bg-stone-950/90 text-white hover:bg-stone-900 disabled:opacity-30 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition"
              aria-label="Previous photo"
              data-testid="lightbox-prev-btn"
            >
              <Icon name="ChevronLeft" className="w-6 h-6" />
            </button>

            {/* Next Navigation Button */}
            <button
              type="button"
              onClick={handleNext}
              disabled={!hasMultiplePhotos}
              className="absolute right-2 sm:right-4 z-10 p-2 rounded-full bg-stone-950/90 text-white hover:bg-stone-900 disabled:opacity-30 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition"
              aria-label="Next photo"
              data-testid="lightbox-next-btn"
            >
              <Icon name="ChevronRight" className="w-6 h-6" />
            </button>

            <MediaImage
              src={currentPhoto.url}
              alt={lightboxImageAlt}
              width={1200}
              height={800}
              className="max-h-[calc(100vh-3rem)] max-w-full object-contain rounded-lg"
              data-testid="lightbox-image"
            />

            {lightboxPrimaryCaption && (
              <div
                role="region"
                aria-label="Photo caption"
                tabIndex={0}
                className="absolute bottom-4 left-1/2 -translate-x-1/2 text-center bg-stone-950/90 border border-white/10 px-4 py-2 rounded-2xl max-w-2xl max-h-28 overflow-y-auto pointer-events-auto shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                data-testid="lightbox-caption"
              >
                <p className="text-white text-sm font-medium break-words">
                  {lightboxPrimaryCaption}
                </p>
                {lightboxUploaderLabel && (
                  <p
                    className="text-stone-200 text-xs mt-0.5 truncate"
                    data-testid="lightbox-uploader"
                  >
                    {lightboxUploaderLabel}
                  </p>
                )}
              </div>
            )}
          </>
        );
      })()}
    </Overlay>
  );
});
