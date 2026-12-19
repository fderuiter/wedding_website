'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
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

const LIGHTBOX_PREFETCH_THRESHOLD = 3;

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
  totalCount?: number;
  hasMore?: boolean;
  isLoadingMore?: boolean;
  loadMoreError?: string | null;
  onLoadMore?: () => Promise<boolean> | void;
  triggerButtonRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
}

export const PhotoLightbox = React.memo(function PhotoLightbox({
  store,
  visiblePhotos,
  totalCount,
  hasMore = false,
  isLoadingMore = false,
  loadMoreError = null,
  onLoadMore,
  triggerButtonRef,
  onClose,
}: PhotoLightboxProps) {
  const openPhotoAnchor = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot
  );
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const pendingAdvanceFromLengthRef = useRef<number | null>(null);
  const pendingAdvanceSawLoadingRef = useRef(false);
  const lastPrefetchedLengthRef = useRef<number | null>(null);
  const [isAdvancingToNextPage, setIsAdvancingToNextPage] = useState(false);

  const visiblePhotosCount = visiblePhotos.length;
  const effectiveTotalCount = Math.max(totalCount ?? visiblePhotosCount, visiblePhotosCount);
  const hasMultiplePhotos = visiblePhotosCount > 1 || (hasMore && Boolean(onLoadMore));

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

  const isLightboxOpen = Boolean(currentPhoto && selectedPhotoIndex !== null);
  const isAtLoadedBoundary =
    selectedPhotoIndex !== null && selectedPhotoIndex === visiblePhotosCount - 1;
  const isNextButtonBusy =
    isAtLoadedBoundary && hasMore && (isLoadingMore || isAdvancingToNextPage);

  const clearPendingAdvance = useCallback(() => {
    pendingAdvanceFromLengthRef.current = null;
    pendingAdvanceSawLoadingRef.current = false;
    setIsAdvancingToNextPage(false);
  }, []);

  const triggerLoadMore = useCallback(
    (advanceOnComplete: boolean) => {
      if (!onLoadMore) return;
      if (advanceOnComplete && pendingAdvanceFromLengthRef.current === visiblePhotosCount) {
        return;
      }
      if (advanceOnComplete) {
        pendingAdvanceFromLengthRef.current = visiblePhotosCount;
        pendingAdvanceSawLoadingRef.current = isLoadingMore;
        setIsAdvancingToNextPage(true);
      }
      if (!isLoadingMore) {
        lastPrefetchedLengthRef.current = visiblePhotosCount;
        const result = onLoadMore();
        if (advanceOnComplete && result && typeof (result as Promise<boolean>).then === 'function') {
          void (result as Promise<boolean>).then((succeeded) => {
            if (!succeeded && pendingAdvanceFromLengthRef.current === visiblePhotosCount) {
              clearPendingAdvance();
            }
          });
        }
      }
    },
    [clearPendingAdvance, isLoadingMore, onLoadMore, visiblePhotosCount]
  );

  // Reset pagination tracking when lightbox closes
  useEffect(() => {
    if (!isLightboxOpen) {
      clearPendingAdvance();
      lastPrefetchedLengthRef.current = null;
    }
  }, [clearPendingAdvance, isLightboxOpen]);

  // Clear prefetch guard when new photos arrive so the next boundary can prefetch
  useEffect(() => {
    if (
      lastPrefetchedLengthRef.current !== null &&
      visiblePhotosCount > lastPrefetchedLengthRef.current
    ) {
      lastPrefetchedLengthRef.current = null;
    }
  }, [visiblePhotosCount]);

  // Prefetch the next page when within 3 photos of the loaded boundary
  useEffect(() => {
    if (!isLightboxOpen || selectedPhotoIndex === null) return;
    if (!hasMore || isLoadingMore || loadMoreError || !onLoadMore) return;
    const distanceFromBoundary = visiblePhotosCount - 1 - selectedPhotoIndex;
    if (
      distanceFromBoundary <= LIGHTBOX_PREFETCH_THRESHOLD &&
      lastPrefetchedLengthRef.current !== visiblePhotosCount
    ) {
      lastPrefetchedLengthRef.current = visiblePhotosCount;
      void onLoadMore();
    }
  }, [
    hasMore,
    isLightboxOpen,
    isLoadingMore,
    loadMoreError,
    onLoadMore,
    selectedPhotoIndex,
    visiblePhotosCount,
  ]);

  // Advance automatically to the first newly appended photo once the page finishes loading
  useEffect(() => {
    const pendingLength = pendingAdvanceFromLengthRef.current;
    if (pendingLength === null) return;

    if (isLoadingMore) {
      pendingAdvanceSawLoadingRef.current = true;
    }

    if (visiblePhotosCount > pendingLength) {
      const nextTarget = visiblePhotos[pendingLength];
      clearPendingAdvance();
      if (nextTarget) {
        store.setAnchor({
          ...(nextTarget.id ? { id: nextTarget.id } : {}),
          url: nextTarget.url,
        });
      }
      return;
    }

    if (!isLoadingMore && (pendingAdvanceSawLoadingRef.current || Boolean(loadMoreError))) {
      clearPendingAdvance();
    }
  }, [clearPendingAdvance, isLoadingMore, loadMoreError, store, visiblePhotos, visiblePhotosCount]);

  const handlePrev = useCallback(() => {
    if (visiblePhotosCount <= 1 || selectedPhotoIndex === null) return;
    clearPendingAdvance();
    const prevIndex = selectedPhotoIndex === 0 ? visiblePhotosCount - 1 : selectedPhotoIndex - 1;
    const target = visiblePhotos[prevIndex];
    if (!target) return;
    store.setAnchor({
      ...(target.id ? { id: target.id } : {}),
      url: target.url,
    });
  }, [clearPendingAdvance, selectedPhotoIndex, store, visiblePhotos, visiblePhotosCount]);

  const handleNext = useCallback(() => {
    if (!hasMultiplePhotos || selectedPhotoIndex === null || isAdvancingToNextPage) return;
    if (selectedPhotoIndex === visiblePhotosCount - 1) {
      if (hasMore && onLoadMore) {
        triggerLoadMore(true);
        return;
      }
      if (visiblePhotosCount <= 1) return;
      const firstTarget = visiblePhotos[0];
      if (!firstTarget) return;
      store.setAnchor({
        ...(firstTarget.id ? { id: firstTarget.id } : {}),
        url: firstTarget.url,
      });
      return;
    }
    clearPendingAdvance();
    const nextTarget = visiblePhotos[selectedPhotoIndex + 1];
    if (!nextTarget) return;
    store.setAnchor({
      ...(nextTarget.id ? { id: nextTarget.id } : {}),
      url: nextTarget.url,
    });
  }, [
    clearPendingAdvance,
    hasMore,
    hasMultiplePhotos,
    isAdvancingToNextPage,
    onLoadMore,
    selectedPhotoIndex,
    store,
    triggerLoadMore,
    visiblePhotos,
    visiblePhotosCount,
  ]);

  const handleNextButtonClick = useCallback(() => {
    if (isNextButtonBusy) return;
    handleNext();
  }, [handleNext, isNextButtonBusy]);

  const handleRetryLoadMore = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      triggerLoadMore(isAtLoadedBoundary);
    },
    [isAtLoadedBoundary, triggerLoadMore]
  );

  useEffect(() => {
    if (!isLightboxOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) {
        return;
      }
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
                {selectedPhotoIndex + 1} / {effectiveTotalCount}
              </span>
              <span className="sr-only">
                {`Photo ${selectedPhotoIndex + 1} of ${effectiveTotalCount}: ${lightboxAccessibleLabel}`}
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

            {/* Inline Page Fetch Loading Status */}
            {isNextButtonBusy && (
              <div
                role="status"
                aria-live="polite"
                data-testid="lightbox-loading-more"
                onClick={(e) => e.stopPropagation()}
                className="absolute top-16 left-1/2 -translate-x-1/2 z-20 inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-stone-950/95 border border-white/15 text-white text-xs font-medium shadow-lg"
              >
                <Icon name="Loader2" className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                <span>Loading more photos...</span>
              </div>
            )}

            {/* Compact Inline Error Banner */}
            {loadMoreError && !isLoadingMore && (
              <div
                role="alert"
                data-testid="lightbox-load-more-error"
                onClick={(e) => e.stopPropagation()}
                className="absolute top-16 left-1/2 -translate-x-1/2 z-20 flex items-center gap-3 px-4 py-2 rounded-full bg-red-950/95 border border-red-400/50 text-white text-xs sm:text-sm shadow-lg max-w-[calc(100%-2rem)]"
              >
                <Icon name="AlertTriangle" className="w-4 h-4 shrink-0 text-red-300" aria-hidden="true" />
                <span className="truncate">{loadMoreError}</span>
                {onLoadMore && (
                  <button
                    type="button"
                    onClick={handleRetryLoadMore}
                    data-testid="lightbox-retry-btn"
                    className="shrink-0 inline-flex items-center gap-1 px-3 py-1 rounded-full bg-white text-red-950 hover:bg-red-50 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition"
                  >
                    <Icon name="RotateCw" className="w-3 h-3" aria-hidden="true" />
                    <span>Retry</span>
                  </button>
                )}
              </div>
            )}

            {/* Previous Navigation Button */}
            <button
              type="button"
              onClick={handlePrev}
              disabled={visiblePhotosCount <= 1}
              className="absolute left-2 sm:left-4 z-10 p-2 rounded-full bg-stone-950/90 text-white hover:bg-stone-900 disabled:opacity-30 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition"
              aria-label="Previous photo"
              data-testid="lightbox-prev-btn"
            >
              <Icon name="ChevronLeft" className="w-6 h-6" />
            </button>

            {/* Next Navigation Button */}
            <button
              type="button"
              onClick={handleNextButtonClick}
              disabled={!hasMultiplePhotos}
              aria-disabled={isNextButtonBusy || undefined}
              aria-busy={isNextButtonBusy || undefined}
              className="absolute right-2 sm:right-4 z-10 p-2 rounded-full bg-stone-950/90 text-white hover:bg-stone-900 disabled:opacity-30 disabled:cursor-not-allowed aria-disabled:opacity-30 aria-disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition"
              aria-label={isNextButtonBusy ? 'Loading next photo' : 'Next photo'}
              data-testid="lightbox-next-btn"
            >
              {isNextButtonBusy ? (
                <Icon name="Loader2" className="w-6 h-6 animate-spin" />
              ) : (
                <Icon name="ChevronRight" className="w-6 h-6" />
              )}
            </button>

            <MediaImage
              key={currentPhoto.id || currentPhoto.url}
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
