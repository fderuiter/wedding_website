'use client';

import React, { useSyncExternalStore } from 'react';
import type { GuestUploadQueueSummary } from './GuestPhotoDropzone';
import { Icon } from '@/components/ui/Icon';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { Button } from '@/components/ui/Button';
import type { PhotoCategory } from './photoGalleryHelpers';

const EMPTY_UPLOAD_QUEUE_SUMMARY: GuestUploadQueueSummary = {
  totalCount: 0,
  sessionTotalCount: 0,
  stagedCount: 0,
  stagedBatchCount: 0,
  stagedCaptionCount: 0,
  pendingCount: 0,
  uploadingCount: 0,
  activeCount: 0,
  completedCount: 0,
  sessionCompletedCount: 0,
  publishedLiveCount: 0,
  pendingReviewCount: 0,
  errorCount: 0,
  retryableFailedCount: 0,
  progressPercent: 0,
  uploaderName: '',
};

export interface UploadQueueStore {
  getSnapshot: () => GuestUploadQueueSummary;
  subscribe: (listener: () => void) => () => void;
  setSummary: (next: GuestUploadQueueSummary) => void;
}

export function createUploadQueueStore(): UploadQueueStore {
  let current: GuestUploadQueueSummary = EMPTY_UPLOAD_QUEUE_SUMMARY;
  const listeners = new Set<() => void>();

  return {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setSummary: (next) => {
      current = next;
      listeners.forEach((listener) => listener());
    },
  };
}

interface UploadQueueBannerProps {
  store: UploadQueueStore;
  activeTab: PhotoCategory;
  onReturnToUploads: () => void;
}

export const UploadQueueBanner = React.memo(function UploadQueueBanner({
  store,
  activeTab,
  onReturnToUploads,
}: UploadQueueBannerProps) {
  const uploadQueueSummary = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot
  );

  const hasCrossTabUploadActivity =
    uploadQueueSummary.activeCount > 0 ||
    uploadQueueSummary.stagedCount > 0 ||
    uploadQueueSummary.errorCount > 0 ||
    uploadQueueSummary.sessionCompletedCount > 0;

  const crossTabBannerHeadline = (() => {
    if (uploadQueueSummary.activeCount > 0) {
      const batchTotal =
        uploadQueueSummary.activeCount +
        uploadQueueSummary.sessionCompletedCount +
        uploadQueueSummary.errorCount;
      const inProgressIndex = Math.min(
        uploadQueueSummary.sessionCompletedCount + uploadQueueSummary.uploadingCount,
        batchTotal
      );
      return `Uploading ${inProgressIndex} of ${batchTotal} ${batchTotal === 1 ? 'photo' : 'photos'} in Guest Uploads`;
    }
    if (uploadQueueSummary.stagedCount > 0) {
      const photoWord = uploadQueueSummary.stagedCount === 1 ? 'photo' : 'photos';
      return `${uploadQueueSummary.stagedCount} ${photoWord} staged in Guest Uploads`;
    }
    if (uploadQueueSummary.sessionCompletedCount > 0 && uploadQueueSummary.errorCount > 0) {
      return `${uploadQueueSummary.sessionCompletedCount} uploaded, ${uploadQueueSummary.errorCount} failed in Guest Uploads`;
    }
    if (uploadQueueSummary.errorCount > 0) {
      const word = uploadQueueSummary.errorCount === 1 ? 'upload' : 'uploads';
      return `${uploadQueueSummary.errorCount} ${word} failed in Guest Uploads`;
    }
    if (uploadQueueSummary.sessionCompletedCount > 0) {
      const word = uploadQueueSummary.sessionCompletedCount === 1 ? 'photo' : 'photos';
      return `${uploadQueueSummary.sessionCompletedCount} ${word} uploaded in Guest Uploads`;
    }
    return '';
  })();

  const crossTabBannerDetail = (() => {
    const uploaderSuffix = uploadQueueSummary.uploaderName
      ? ` for ${uploadQueueSummary.uploaderName}`
      : '';
    if (uploadQueueSummary.stagedCaptionCount > 0) {
      const captionWord = uploadQueueSummary.stagedCaptionCount === 1 ? 'caption' : 'captions';
      return `${uploadQueueSummary.stagedCaptionCount} staged ${captionWord} saved${uploaderSuffix}`;
    }
    if (uploadQueueSummary.stagedCount > 0) {
      const batchWord = uploadQueueSummary.stagedBatchCount === 1 ? 'batch' : 'batches';
      return `Ready to upload in ${uploadQueueSummary.stagedBatchCount} ${batchWord}${uploaderSuffix}`;
    }
    if (uploadQueueSummary.activeCount > 0) {
      return uploadQueueSummary.uploaderName
        ? `Uploads continue in the background for ${uploadQueueSummary.uploaderName}`
        : 'Uploads continue in the background while you browse';
    }
    if (uploadQueueSummary.errorCount > 0) {
      return 'Return to Guest Uploads to review or retry failed photos.';
    }
    if (uploadQueueSummary.sessionCompletedCount > 0) {
      return uploadQueueSummary.pendingReviewCount > 0
        ? 'Saved for couple review in Guest Uploads.'
        : 'Your shared photos are ready in Guest Uploads.';
    }
    return '';
  })();

  const crossTabLiveAnnouncement =
    activeTab !== 'guest' && crossTabBannerHeadline ? `${crossTabBannerHeadline}.` : '';

  return (
    <>
      {/* Persistent Cross-Tab Upload Live Region (outside hidden panels for VoiceOver/NVDA) */}
      <LiveStatusRegion data-testid="gallery-upload-live-status">
        {crossTabLiveAnnouncement}
      </LiveStatusRegion>

      {/* Slim Cross-Tab Upload Status Banner */}
      {activeTab !== 'guest' && hasCrossTabUploadActivity && crossTabBannerHeadline && (
        <section
          aria-label="Guest upload status"
          data-testid="cross-tab-upload-banner"
          className="bg-stone-50 dark:bg-stone-900/80 border border-stone-200 dark:border-stone-700 rounded-xl px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm"
        >
          <div className="flex items-start gap-3.5 flex-1 min-w-0">
            <div className="mt-0.5 p-2 rounded-lg bg-primary/10 text-[var(--color-primary-text,var(--color-primary,#B91C1C))] shrink-0">
              <Icon name="Upload" className="w-4 h-4" aria-hidden="true" />
            </div>
            <div className="flex-1 min-w-0 space-y-1.5">
              <p className="text-sm font-semibold text-stone-900 dark:text-stone-100">
                {crossTabBannerHeadline}
              </p>
              {uploadQueueSummary.activeCount > 0 && (
                <div
                  role="progressbar"
                  aria-label="Guest photo upload progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={uploadQueueSummary.progressPercent}
                  data-testid="cross-tab-upload-progress"
                  className="w-full max-w-md h-1.5 bg-stone-200 dark:bg-stone-700 rounded-full overflow-hidden"
                >
                  <div
                    className="h-full bg-[var(--color-primary,#B91C1C)] rounded-full transition-all duration-300"
                    style={{ width: `${Math.max(5, Math.min(100, uploadQueueSummary.progressPercent))}%` }}
                  />
                </div>
              )}
              {crossTabBannerDetail && (
                <p className="text-xs text-[var(--color-muted-text,#4b5563)] dark:text-stone-300">
                  {crossTabBannerDetail}
                </p>
              )}
            </div>
          </div>
          <div className="shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onReturnToUploads}
              data-testid="return-to-uploads-btn"
              className="rounded-full"
            >
              Return to Uploads
            </Button>
          </div>
        </section>
      )}
    </>
  );
});
