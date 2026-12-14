import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import type { GuestUploadQueueSummary } from '../GuestPhotoDropzone';
import type { PhotoTileProps } from '../PhotoTile';

const tileRenderCounts = new Map<string, number>();
let capturedOnQueueSummaryChange: ((summary: GuestUploadQueueSummary) => void) | null = null;

jest.mock('../PhotoTile', () => {
  const actual = jest.requireActual<typeof import('../PhotoTile')>('../PhotoTile');
  const TrackedPhotoTile = React.memo(function TrackedPhotoTile(props: PhotoTileProps) {
    const key = props.photo.id || props.photo.url;
    tileRenderCounts.set(key, (tileRenderCounts.get(key) ?? 0) + 1);
    return <actual.PhotoTile {...props} />;
  });
  return {
    ...actual,
    PhotoTile: TrackedPhotoTile,
  };
});

jest.mock('../GuestPhotoDropzone', () => ({
  GuestPhotoDropzone: ({
    onQueueSummaryChange,
  }: {
    onQueueSummaryChange?: (summary: GuestUploadQueueSummary) => void;
  }) => {
    capturedOnQueueSummaryChange = onQueueSummaryChange ?? null;
    return <div data-testid="guest-photo-dropzone">Mock Dropzone</div>;
  },
}));

import { PhotoGalleryClient } from '../PhotoGalleryClient';

describe('PhotoTile memoization and state isolation', () => {
  beforeEach(() => {
    tileRenderCounts.clear();
    capturedOnQueueSummaryChange = null;
  });

  it('does not re-render unaffected PhotoTile components on checkbox toggle, lightbox navigation, or upload progress ticks', async () => {
    render(
      <PhotoGalleryClient
        defaultTab="curated"
        isAdmin={true}
        initialPhotos={[
          { id: 'p-1', url: '/uploads/p1.jpg', title: 'Photo 1', category: 'curated' },
          { id: 'p-2', url: '/uploads/p2.jpg', title: 'Photo 2', category: 'curated' },
          { id: 'p-3', url: '/uploads/p3.jpg', title: 'Photo 3', category: 'curated' },
        ]}
      />
    );

    expect(tileRenderCounts.get('p-1')).toBe(1);
    expect(tileRenderCounts.get('p-2')).toBe(1);
    expect(tileRenderCounts.get('p-3')).toBe(1);

    // 1. Toggling checkbox on p-1 only re-renders p-1; p-2 and p-3 stay at 1
    fireEvent.click(screen.getByTestId('photo-checkbox-0'));
    expect(tileRenderCounts.get('p-1')).toBe(2);
    expect(tileRenderCounts.get('p-2')).toBe(1);
    expect(tileRenderCounts.get('p-3')).toBe(1);

    // 2. Opening lightbox and stepping through slides re-renders zero PhotoTiles
    fireEvent.click(screen.getByTestId('photo-thumbnail-0'));
    expect(screen.getByRole('dialog', { name: 'Photo Preview' })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('lightbox-next-btn'));
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.click(screen.getByTestId('lightbox-close-btn'));
    expect(tileRenderCounts.get('p-1')).toBe(2);
    expect(tileRenderCounts.get('p-2')).toBe(1);
    expect(tileRenderCounts.get('p-3')).toBe(1);

    // 3. Activate guest tab to mount dropzone, switch back to curated, then emit upload progress ticks
    fireEvent.click(screen.getByTestId('tab-guest'));
    await screen.findByTestId('guest-photo-dropzone');
    fireEvent.click(screen.getByTestId('tab-curated'));
    const countsAfterSwitch = {
      p1: tileRenderCounts.get('p-1') ?? 0,
      p2: tileRenderCounts.get('p-2') ?? 0,
      p3: tileRenderCounts.get('p-3') ?? 0,
    };

    expect(capturedOnQueueSummaryChange).not.toBeNull();
    act(() => {
      capturedOnQueueSummaryChange?.({
        totalCount: 2,
        sessionTotalCount: 2,
        stagedCount: 0,
        stagedBatchCount: 0,
        stagedCaptionCount: 0,
        pendingCount: 1,
        uploadingCount: 1,
        activeCount: 2,
        completedCount: 0,
        sessionCompletedCount: 0,
        publishedLiveCount: 0,
        pendingReviewCount: 0,
        errorCount: 0,
        retryableFailedCount: 0,
        progressPercent: 45,
        uploaderName: 'Sam',
      });
    });

    expect(screen.getByTestId('cross-tab-upload-banner')).toBeInTheDocument();
    expect(screen.getByTestId('cross-tab-upload-progress')).toHaveAttribute('aria-valuenow', '45');
    expect(tileRenderCounts.get('p-1')).toBe(countsAfterSwitch.p1);
    expect(tileRenderCounts.get('p-2')).toBe(countsAfterSwitch.p2);
    expect(tileRenderCounts.get('p-3')).toBe(countsAfterSwitch.p3);
  });
});
