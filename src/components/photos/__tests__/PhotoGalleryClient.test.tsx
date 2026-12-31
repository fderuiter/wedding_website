import fs from 'node:fs';
import path from 'node:path';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import { PhotoGalleryClient } from '../PhotoGalleryClient';
import { ToastProvider } from '@/components/ui/ToastProvider';

expect.extend(toHaveNoViolations);

const originalFetch = global.fetch;

describe('PhotoGalleryClient', () => {
  let formSubmitSpy: jest.SpyInstance;
  let anchorClickSpy: jest.SpyInstance;
  let blobSpy: jest.Mock;
  let lastDownloadHref = '';
  let lastDownloadName = '';
  let lastSubmittedFormFields: Array<{ name: string; value: string }> = [];

  beforeEach(() => {
    jest.clearAllMocks();
    window.localStorage.clear();
    lastDownloadHref = '';
    lastDownloadName = '';
    lastSubmittedFormFields = [];
    blobSpy = jest.fn();
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      blob: blobSpy,
    } as unknown as Response);

    const origAnchorClick = HTMLAnchorElement.prototype.click;
    anchorClickSpy = jest
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        if (this.hasAttribute('download')) {
          lastDownloadHref = this.getAttribute('href') ?? '';
          lastDownloadName = this.getAttribute('download') ?? '';
          return;
        }
        origAnchorClick.call(this);
      });

    formSubmitSpy = jest
      .spyOn(HTMLFormElement.prototype, 'submit')
      .mockImplementation(function (this: HTMLFormElement) {
        lastSubmittedFormFields = Array.from(this.querySelectorAll('input')).map((input) => ({
          name: input.name,
          value: input.value,
        }));
      });

    if (typeof window !== 'undefined' && window.URL) {
      window.URL.createObjectURL = jest.fn().mockReturnValue('blob:http://localhost/test');
      window.URL.revokeObjectURL = jest.fn();
    }
  });

  afterEach(() => {
    anchorClickSpy.mockRestore();
    formSubmitSpy.mockRestore();
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('hides export toolbar and selection checkboxes from public guests by default', () => {
    render(
      <PhotoGalleryClient
        initialPhotos={[
          {
            id: '11111111-1111-4111-8111-111111111111',
            url: '/uploads/photo1.jpg',
            title: 'Curated Photo',
            category: 'curated',
          },
        ]}
      />
    );

    expect(screen.queryByTestId('gallery-export-toolbar')).not.toBeInTheDocument();
    expect(screen.queryByTestId('export-all-guest-photos-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('export-selected-photos-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('toggle-select-all-photos-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('photo-checkbox-0')).not.toBeInTheDocument();
  });

  it('renders export toolbar and export all guest photos button for administrators', () => {
    render(<PhotoGalleryClient initialPhotos={['/uploads/photo1.jpg']} isAdmin={true} />);

    expect(screen.getByTestId('export-all-guest-photos-btn')).toBeInTheDocument();
    expect(screen.getByText('Export All Guest Photos (.zip)')).toBeInTheDocument();
  });

  it('triggers preflight check and native <a download> zip export for all guest photos without blob buffering', async () => {
    render(<PhotoGalleryClient initialPhotos={['/uploads/photo1.jpg']} isAdmin={true} />);

    const exportBtn = screen.getByTestId('export-all-guest-photos-btn');
    fireEvent.click(exportBtn);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/media/export?tag=guest-upload&preflight=1&filename=guest-photos.zip'
      );
      expect(lastDownloadHref).toBe('/api/media/export?tag=guest-upload&filename=guest-photos.zip');
      expect(lastDownloadName).toBe('guest-photos.zip');
    });
    expect(blobSpy).not.toHaveBeenCalled();
    expect(window.URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('allows administrators to multi-select curated and guest photos and submit native hidden form export using real UUIDs', async () => {
    render(
      <PhotoGalleryClient
        isAdmin={true}
        initialPhotos={[
          {
            id: '550e8400-e29b-41d4-a716-446655440000',
            url: '/uploads/photos/approved-guest.jpg',
            title: 'Approved Guest Toast',
            isGuestUpload: true,
            category: 'guest',
          },
        ]}
      />
    );

    expect(screen.getByTestId('guest-photos-section')).toBeInTheDocument();
    expect(screen.getByText('Approved Guest Toast')).toBeInTheDocument();

    const checkbox = screen.getByTestId('photo-checkbox-0');
    fireEvent.click(checkbox);

    await waitFor(() => {
      expect(screen.getByTestId('export-selected-photos-btn')).toBeInTheDocument();
      expect(screen.getByText('Export Selected (1) (.zip)')).toBeInTheDocument();
    });

    const exportSelectedBtn = screen.getByTestId('export-selected-photos-btn');
    fireEvent.click(exportSelectedBtn);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/media/export',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            ids: ['550e8400-e29b-41d4-a716-446655440000'],
            filename: 'selected-photos.zip',
            preflight: true,
          }),
        })
      );
      expect(formSubmitSpy).toHaveBeenCalledTimes(1);
    });
    expect(lastSubmittedFormFields).toEqual([
      { name: 'ids', value: '550e8400-e29b-41d4-a716-446655440000' },
      { name: 'filename', value: 'selected-photos.zip' },
    ]);
    expect(blobSpy).not.toHaveBeenCalled();
    expect(window.URL.createObjectURL).not.toHaveBeenCalled();
  });

  describe('Photo Export Failure Notifications', () => {
    let consoleErrorSpy: jest.SpyInstance;

    beforeEach(() => {
      consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      consoleErrorSpy.mockRestore();
    });

    it('displays an error toast and resets export loading state when network request rejects', async () => {
      (global.fetch as jest.Mock).mockRejectedValueOnce(new Error('Network offline'));

      render(
        <ToastProvider>
          <PhotoGalleryClient initialPhotos={['/uploads/photo1.jpg']} isAdmin={true} />
        </ToastProvider>
      );

      const exportBtn = screen.getByTestId('export-all-guest-photos-btn');
      fireEvent.click(exportBtn);

      const alertToast = await screen.findByRole('alert');
      expect(alertToast).toHaveTextContent(/failed to export photos.*retry/i);

      await waitFor(() => {
        expect(exportBtn).not.toBeDisabled();
        expect(exportBtn).toHaveTextContent('Export All Guest Photos (.zip)');
      });
      expect(lastDownloadHref).toBe('');
      expect(window.URL.createObjectURL).not.toHaveBeenCalled();
    });

    it.each([401, 404, 500])(
      'displays an error toast and resets export spinner when server preflight returns HTTP %i',
      async (statusCode) => {
        (global.fetch as jest.Mock).mockResolvedValueOnce({
          ok: false,
          status: statusCode,
        } as unknown as Response);

        render(
          <ToastProvider>
            <PhotoGalleryClient initialPhotos={['/uploads/photo1.jpg']} isAdmin={true} />
          </ToastProvider>
        );

        const exportBtn = screen.getByTestId('export-all-guest-photos-btn');
        fireEvent.click(exportBtn);

        const alertToast = await screen.findByRole('alert');
        expect(alertToast).toHaveTextContent(/failed to export photos.*retry/i);

        await waitFor(() => {
          expect(exportBtn).not.toBeDisabled();
          expect(exportBtn).toHaveTextContent('Export All Guest Photos (.zip)');
        });
        expect(lastDownloadHref).toBe('');
        expect(window.URL.createObjectURL).not.toHaveBeenCalled();
      }
    );

    it('displays an error toast and preserves selection when exporting selected photos fails', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: false,
        status: 500,
      } as unknown as Response);

      render(
        <ToastProvider>
          <PhotoGalleryClient initialPhotos={['/curated/photo1.jpg', '/curated/photo2.jpg']} isAdmin={true} />
        </ToastProvider>
      );

      fireEvent.click(screen.getByTestId('photo-checkbox-0'));
      const exportSelectedBtn = screen.getByTestId('export-selected-photos-btn');
      fireEvent.click(exportSelectedBtn);

      const alertToast = await screen.findByRole('alert');
      expect(alertToast).toHaveTextContent(/failed to export photos.*retry/i);

      await waitFor(() => {
        expect(exportSelectedBtn).not.toBeDisabled();
        expect(exportSelectedBtn).toHaveTextContent('Export Selected (1) (.zip)');
      });
      expect(formSubmitSpy).not.toHaveBeenCalled();
    });

    it('handles export failure safely without crashing when rendered outside ToastProvider', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: false,
        status: 500,
      } as unknown as Response);

      render(<PhotoGalleryClient initialPhotos={['/uploads/photo1.jpg']} isAdmin={true} />);

      const exportBtn = screen.getByTestId('export-all-guest-photos-btn');
      fireEvent.click(exportBtn);

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/media/export?tag=guest-upload&preflight=1&filename=guest-photos.zip'
        );
        expect(exportBtn).not.toBeDisabled();
        expect(exportBtn).toHaveTextContent('Export All Guest Photos (.zip)');
      });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('renders curated photos in default tab and zero-state empty state when switching to guest tab with no guest photos', () => {
    render(<PhotoGalleryClient initialPhotos={['/album/photo1.jpg', '/album/photo2.jpg']} />);

    // Default tab is curated photos and displays the curated photo grid
    expect(screen.getByTestId('curated-photos-section')).toBeInTheDocument();
    expect(screen.getByTestId('curated-photos-grid')).toBeInTheDocument();
    expect(screen.getByTestId('tab-curated')).toHaveAttribute('aria-selected', 'true');

    // Switch to guest tab
    fireEvent.click(screen.getByTestId('tab-guest'));

    // Guest tab displays empty state when no guest photos exist
    expect(screen.getByTestId('guest-photos-section')).toBeInTheDocument();
    expect(screen.getByTestId('guest-photos-empty-state')).toBeInTheDocument();
    expect(screen.getByText('No guest photos yet')).toBeInTheDocument();
    expect(screen.queryByTestId('guest-photos-grid')).not.toBeInTheDocument();
  });

  describe('Tabbed Gallery Architecture and Scoped Views', () => {
    const sampleCuratedUrls = Array.from({ length: 16 }, (_, i) => `/curated/photo-${i + 1}.jpg`);

    it('displays all 16 curated wedding photos when guests load the page', () => {
      render(<PhotoGalleryClient initialPhotos={sampleCuratedUrls} />);

      // Verify Curated tab is active by default
      const curatedTab = screen.getByTestId('tab-curated');
      expect(curatedTab).toHaveAttribute('aria-selected', 'true');

      // Verify all 16 curated photos are rendered
      const curatedGrid = screen.getByTestId('curated-photos-grid');
      expect(curatedGrid).toBeInTheDocument();

      for (let i = 0; i < 16; i++) {
        const thumb = screen.getByTestId(`photo-thumbnail-${i}`);
        expect(thumb).toBeInTheDocument();
        expect(thumb).toHaveAttribute('data-category', 'curated');
      }
    });

    it('renders accessible tab bar with curated album and guest upload tabs and supports keyboard navigation', () => {
      render(<PhotoGalleryClient initialPhotos={sampleCuratedUrls} />);

      const tablist = screen.getByRole('tablist', { name: /photo gallery views/i });
      expect(tablist).toBeInTheDocument();

      const curatedTab = screen.getByTestId('tab-curated');
      const guestTab = screen.getByTestId('tab-guest');

      expect(curatedTab).toHaveAttribute('role', 'tab');
      expect(guestTab).toHaveAttribute('role', 'tab');
      expect(curatedTab).toHaveAttribute('aria-controls', 'tabpanel-curated');
      expect(guestTab).toHaveAttribute('aria-controls', 'tabpanel-guest');

      // Curated tab starts selected
      expect(curatedTab).toHaveAttribute('aria-selected', 'true');
      expect(curatedTab).toHaveAttribute('tabindex', '0');
      expect(guestTab).toHaveAttribute('aria-selected', 'false');
      expect(guestTab).toHaveAttribute('tabindex', '-1');

      // ArrowRight navigates to Guest tab
      curatedTab.focus();
      fireEvent.keyDown(curatedTab, { key: 'ArrowRight' });
      expect(guestTab).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByTestId('guest-photos-section')).toBeInTheDocument();

      // ArrowLeft navigates back to Curated tab
      fireEvent.keyDown(guestTab, { key: 'ArrowLeft' });
      expect(curatedTab).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByTestId('curated-photos-section')).toBeInTheDocument();
    });

    it('switches tabs between curated photos and guest uploads without unmounting the upload panel', async () => {
      render(<PhotoGalleryClient initialPhotos={sampleCuratedUrls} />);

      const curatedPanel = document.getElementById('tabpanel-curated');
      const guestPanel = document.getElementById('tabpanel-guest');

      // Initially on curated tab; guest tabpanel stays mounted with HTML hidden
      expect(screen.getByTestId('curated-photos-grid')).toBeVisible();
      expect(curatedPanel).not.toHaveAttribute('hidden');
      expect(guestPanel).toHaveAttribute('hidden');
      expect(screen.getByTestId('guest-photos-section')).not.toBeVisible();

      // Click guest tab
      fireEvent.click(screen.getByTestId('tab-guest'));
      expect(curatedPanel).toHaveAttribute('hidden');
      expect(guestPanel).not.toHaveAttribute('hidden');
      expect(screen.queryByTestId('curated-photos-grid')).not.toBeInTheDocument();
      expect(screen.getByTestId('guest-photos-section')).toBeVisible();
      expect(screen.getByTestId('guest-photo-file-input')).toBeInTheDocument();

      // Click curated tab
      fireEvent.click(screen.getByTestId('tab-curated'));
      expect(curatedPanel).not.toHaveAttribute('hidden');
      expect(guestPanel).toHaveAttribute('hidden');
      expect(screen.getByTestId('curated-photos-grid')).toBeVisible();
      expect(screen.getByTestId('guest-photos-section')).not.toBeVisible();
    });

    it('counts only visible photos in the active view and selects only items in active tab', () => {
      render(<PhotoGalleryClient initialPhotos={['/c1.jpg', '/c2.jpg', '/c3.jpg']} isAdmin={true} />);

      // Curated tab has 3 photos
      expect(screen.getByText('Select All Photos')).toBeInTheDocument();

      // Select one photo in curated tab
      fireEvent.click(screen.getByTestId('photo-checkbox-0'));
      expect(screen.getByText('(1 of 3 selected)')).toBeInTheDocument();
      expect(screen.getByText('Export Selected (1) (.zip)')).toBeInTheDocument();

      // Click Select All Photos in curated tab
      fireEvent.click(screen.getByTestId('toggle-select-all-photos-btn'));
      expect(screen.getByText('(3 of 3 selected)')).toBeInTheDocument();
      expect(screen.getByText('Deselect All')).toBeInTheDocument();
      expect(screen.getByText('Export Selected (3) (.zip)')).toBeInTheDocument();

      // Switch to Guest tab (0 photos)
      fireEvent.click(screen.getByTestId('tab-guest'));
      // Toolbar counter is hidden for empty guest tab
      expect(screen.queryByTestId('toggle-select-all-photos-btn')).not.toBeInTheDocument();
      expect(screen.queryByTestId('export-selected-photos-btn')).not.toBeInTheDocument();
    });

    it('navigates through curated photos within the lightbox viewer and displays correct position indices', () => {
      render(<PhotoGalleryClient initialPhotos={['/c1.jpg', '/c2.jpg', '/c3.jpg']} />);

      // Open second curated photo
      fireEvent.click(screen.getByTestId('photo-thumbnail-1'));

      expect(screen.getByRole('dialog', { name: 'Photo Preview' })).toBeInTheDocument();
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('2 / 3');
      expect(screen.getByTestId('lightbox-image')).toHaveAttribute('src', '/c2.jpg');

      // Next button navigates to 3 of 3
      fireEvent.click(screen.getByTestId('lightbox-next-btn'));
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('3 / 3');
      expect(screen.getByTestId('lightbox-image')).toHaveAttribute('src', '/c3.jpg');

      // Next wraps to 1 of 3
      fireEvent.click(screen.getByTestId('lightbox-next-btn'));
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('1 / 3');
      expect(screen.getByTestId('lightbox-image')).toHaveAttribute('src', '/c1.jpg');
    });
  });

  it('keeps newly uploaded pending guest photos out of public gallery tabs until moderation approval', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: [
          {
            id: 'guest-1',
            nodeId: 'node-guest-1',
            url: '/uploads/guest-photo.jpg',
            altText: 'Guest Memory',
            status: 'PENDING',
            isVisible: false,
          },
        ],
      }),
    });

    render(<PhotoGalleryClient initialPhotos={[]} />);

    expect(screen.getByTestId('guest-photos-empty-state')).toBeInTheDocument();

    const fileInput = screen.getByTestId('guest-photo-file-input');
    const validFile = new File(['guest image bytes'], 'guest.jpg', { type: 'image/jpeg' });

    fireEvent.change(fileInput, { target: { files: [validFile] } });
    fireEvent.click(screen.getByTestId('confirm-upload-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('upload-pending-notice')).toBeInTheDocument();
    });

    expect(screen.getByTestId('guest-photos-empty-state')).toBeInTheDocument();
    expect(screen.queryByTestId('guest-photos-grid')).not.toBeInTheDocument();
    expect(screen.getByTestId('tab-guest')).toHaveTextContent('0');
  });

  describe('Lightbox Carousel Modal', () => {
    const uploadHelper = async (id: string, url: string, altText: string) => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: { id, url, altText, status: 'APPROVED', isVisible: true },
        }),
      });

      const fileInput = screen.getByTestId('guest-photo-file-input');
      const file = new File(['image content'], `${id}.jpg`, { type: 'image/jpeg' });
      fireEvent.change(fileInput, { target: { files: [file] } });
      fireEvent.click(screen.getByTestId('confirm-upload-btn'));

      await waitFor(() => {
        expect(screen.getByAltText(altText)).toBeInTheDocument();
      });
    };

    it('opens lightbox modal when thumbnail is clicked by index and displays counter', async () => {
      render(<PhotoGalleryClient initialPhotos={[]} />);
      await uploadHelper('photo-1', '/uploads/photo1.jpg', 'First Photo');
      await uploadHelper('photo-2', '/uploads/photo2.jpg', 'Second Photo');

      // Click second thumbnail (index 1, which corresponds to First Photo since Second Photo was prepended)
      const thumbnail = screen.getByTestId('photo-thumbnail-1');
      fireEvent.click(thumbnail);

      expect(screen.getByRole('dialog', { name: 'Photo Preview' })).toBeInTheDocument();
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('2 / 2');
      const lightboxImg = screen.getByTestId('lightbox-image');
      expect(lightboxImg).toHaveAttribute('src', '/uploads/photo1.jpg');
    });

    it('renders thumbnails as accessible native buttons with descriptive aria-label and visible focus styles', async () => {
      render(<PhotoGalleryClient initialPhotos={[]} />);
      await uploadHelper('photo-1', '/uploads/photo1.jpg', 'First Photo');
      await uploadHelper('photo-2', '/uploads/photo2.jpg', 'Second Photo');

      const thumbnail0 = screen.getByTestId('photo-thumbnail-0');
      const thumbnail1 = screen.getByTestId('photo-thumbnail-1');

      expect(thumbnail0.tagName).toBe('BUTTON');
      expect(thumbnail0).toHaveAttribute('type', 'button');
      expect(thumbnail0).toHaveAttribute('aria-label', 'View Second Photo');
      expect(thumbnail0).toHaveClass('focus-visible:ring-2');
      expect(thumbnail0).toHaveClass('focus-visible:ring-primary');

      expect(thumbnail1.tagName).toBe('BUTTON');
      expect(thumbnail1).toHaveAttribute('type', 'button');
      expect(thumbnail1).toHaveAttribute('aria-label', 'View First Photo');
    });

    it('supports Tab focus navigation and Enter key activation to open preview modal', async () => {
      render(<PhotoGalleryClient initialPhotos={[]} />);
      await uploadHelper('photo-1', '/uploads/photo1.jpg', 'First Photo');
      await uploadHelper('photo-2', '/uploads/photo2.jpg', 'Second Photo');

      const thumbnail0 = screen.getByTestId('photo-thumbnail-0');
      thumbnail0.focus();
      expect(thumbnail0).toHaveFocus();

      // Enter key opens lightbox
      fireEvent.keyDown(thumbnail0, { key: 'Enter' });
      expect(screen.getByRole('dialog', { name: 'Photo Preview' })).toBeInTheDocument();
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('1 / 2');
      expect(screen.getByTestId('lightbox-close-btn')).toHaveFocus();
    });

    it('restores focus to originating thumbnail when lightbox dialog is closed', async () => {
      render(<PhotoGalleryClient initialPhotos={[]} />);
      await uploadHelper('photo-1', '/uploads/photo1.jpg', 'First Photo');
      await uploadHelper('photo-2', '/uploads/photo2.jpg', 'Second Photo');

      const thumbnail1 = screen.getByTestId('photo-thumbnail-1');
      thumbnail1.focus();
      fireEvent.click(thumbnail1);
      expect(screen.getByRole('dialog')).toBeInTheDocument();

      // Close via Escape
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
      expect(thumbnail1).toHaveFocus();

      // Close via Close Button
      fireEvent.click(thumbnail1);
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('lightbox-close-btn'));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
      expect(thumbnail1).toHaveFocus();

      // Close via Backdrop
      fireEvent.click(thumbnail1);
      const dialog = screen.getByRole('dialog');
      fireEvent.click(dialog);
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
      expect(thumbnail1).toHaveFocus();
    });

    it('restores focus to shifted originating thumbnail index when a new photo is uploaded while lightbox is open', async () => {
      render(<PhotoGalleryClient initialPhotos={[]} />);
      await uploadHelper('photo-1', '/uploads/photo1.jpg', 'First Photo');
      await uploadHelper('photo-2', '/uploads/photo2.jpg', 'Second Photo');

      // Open lightbox on index 0 (Second Photo)
      const thumbnail0 = screen.getByTestId('photo-thumbnail-0');
      thumbnail0.focus();
      fireEvent.click(thumbnail0);
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('1 / 2');

      // Upload a new photo while modal is open (shifts Second Photo to index 1)
      await uploadHelper('photo-3', '/uploads/photo3.jpg', 'Third Photo');
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('2 / 3');

      // Close modal
      fireEvent.click(screen.getByTestId('lightbox-close-btn'));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });

      // Originating photo (Second Photo) is now at index 1
      const shiftedThumbnail = screen.getByTestId('photo-thumbnail-1');
      expect(shiftedThumbnail).toHaveFocus();
      expect(shiftedThumbnail).toHaveAttribute('aria-label', 'View Second Photo');
    });

    it('returns focus safely to the gallery container if the originating thumbnail button unmounts', async () => {
      render(<PhotoGalleryClient initialPhotos={[]} />);
      await uploadHelper('photo-1', '/uploads/photo1.jpg', 'First Photo');

      const thumbnail = screen.getByTestId('photo-thumbnail-0');
      thumbnail.focus();
      fireEvent.click(thumbnail);
      expect(screen.getByRole('dialog')).toBeInTheDocument();

      // Remove the thumbnail button from DOM to simulate unmounting
      thumbnail.remove();

      // Close dialog
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });

      const galleryGrid = screen.getByTestId('guest-photos-grid');
      expect(galleryGrid).toHaveFocus();
    });

    it('traps focus navigation with Tab and Shift+Tab within the lightbox dialog', async () => {
      render(<PhotoGalleryClient initialPhotos={[]} />);
      await uploadHelper('photo-1', '/uploads/photo1.jpg', 'First Photo');
      await uploadHelper('photo-2', '/uploads/photo2.jpg', 'Second Photo');

      fireEvent.click(screen.getByTestId('photo-thumbnail-0'));
      expect(screen.getByRole('dialog')).toBeInTheDocument();

      const closeBtn = screen.getByTestId('lightbox-close-btn');
      const captionRegion = screen.getByTestId('lightbox-caption');

      // Tabbing from last focusable element (scrollable caption region) wraps to first
      captionRegion.focus();
      expect(captionRegion).toHaveFocus();
      fireEvent.keyDown(document, { key: 'Tab' });
      expect(closeBtn).toHaveFocus();

      // Shift+Tab from first focusable element wraps to last
      fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
      expect(captionRegion).toHaveFocus();
    });

    it('navigates via chevron clicks and wraps continuously around edges', async () => {
      render(<PhotoGalleryClient initialPhotos={[]} />);
      await uploadHelper('p1', '/uploads/photo1.jpg', 'Photo One');
      await uploadHelper('p2', '/uploads/photo2.jpg', 'Photo Two');
      await uploadHelper('p3', '/uploads/photo3.jpg', 'Photo Three');

      // Grid order: index 0 = Photo Three, index 1 = Photo Two, index 2 = Photo One
      // Click index 0
      fireEvent.click(screen.getByTestId('photo-thumbnail-0'));

      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('1 / 3');
      expect(screen.getByTestId('lightbox-image')).toHaveAttribute('src', '/uploads/photo3.jpg');

      const nextBtn = screen.getByTestId('lightbox-next-btn');
      const prevBtn = screen.getByTestId('lightbox-prev-btn');

      // Forward navigation
      fireEvent.click(nextBtn);
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('2 / 3');
      expect(screen.getByTestId('lightbox-image')).toHaveAttribute('src', '/uploads/photo2.jpg');

      fireEvent.click(nextBtn);
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('3 / 3');
      expect(screen.getByTestId('lightbox-image')).toHaveAttribute('src', '/uploads/photo1.jpg');

      // Continuous wrap forward (last -> first)
      fireEvent.click(nextBtn);
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('1 / 3');
      expect(screen.getByTestId('lightbox-image')).toHaveAttribute('src', '/uploads/photo3.jpg');

      // Continuous wrap backward (first -> last)
      fireEvent.click(prevBtn);
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('3 / 3');
      expect(screen.getByTestId('lightbox-image')).toHaveAttribute('src', '/uploads/photo1.jpg');
    });

    it('navigates through photos via ArrowLeft and ArrowRight keyboard keys', async () => {
      render(<PhotoGalleryClient initialPhotos={[]} />);
      await uploadHelper('p1', '/uploads/photo1.jpg', 'Photo One');
      await uploadHelper('p2', '/uploads/photo2.jpg', 'Photo Two');

      fireEvent.click(screen.getByTestId('photo-thumbnail-0'));
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('1 / 2');

      // ArrowRight -> next photo
      fireEvent.keyDown(window, { key: 'ArrowRight' });
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('2 / 2');

      // ArrowLeft -> previous photo
      fireEvent.keyDown(window, { key: 'ArrowLeft' });
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('1 / 2');
    });

    it('passes through modified ArrowLeft/ArrowRight shortcuts and defaultPrevented key events without changing slides', () => {
      render(
        <PhotoGalleryClient
          initialPhotos={[
            { id: 'p1', url: '/uploads/photo1.jpg', title: 'Photo One', category: 'curated' },
            { id: 'p2', url: '/uploads/photo2.jpg', title: 'Photo Two', category: 'curated' },
          ]}
        />
      );

      fireEvent.click(screen.getByTestId('photo-thumbnail-0'));
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('1 / 2');

      const modifierEvents = [
        new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true }),
        new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true }),
        new KeyboardEvent('keydown', { key: 'ArrowRight', ctrlKey: true, bubbles: true, cancelable: true }),
        new KeyboardEvent('keydown', { key: 'ArrowRight', metaKey: true, bubbles: true, cancelable: true }),
        new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }),
      ];

      for (const evt of modifierEvents) {
        fireEvent(window, evt);
        expect(evt.defaultPrevented).toBe(false);
        expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('1 / 2');
      }

      const prePreventedEvent = new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        bubbles: true,
        cancelable: true,
      });
      prePreventedEvent.preventDefault();
      fireEvent(window, prePreventedEvent);
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('1 / 2');
    });

    it('recovers lightbox image rendering on subsequent slides after one slide fails to load', () => {
      render(
        <PhotoGalleryClient
          initialPhotos={[
            { id: 'broken-slide', url: '/uploads/broken.jpg', title: 'Broken Slide', category: 'curated' },
            { id: 'healthy-slide', url: '/uploads/healthy.jpg', title: 'Healthy Slide', category: 'curated' },
          ]}
        />
      );

      fireEvent.click(screen.getByTestId('photo-thumbnail-0'));
      const firstImg = screen.getByTestId('lightbox-image');
      expect(firstImg).toHaveAttribute('src', '/uploads/broken.jpg');

      fireEvent.error(firstImg);
      expect(screen.getByTestId('lightbox-image')).toHaveAttribute('src', '/images/placeholder.png');

      fireEvent.click(screen.getByTestId('lightbox-next-btn'));
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('2 / 2');
      expect(screen.getByTestId('lightbox-image')).toHaveAttribute('src', '/uploads/healthy.jpg');
    });

    it('keeps focus on lightbox-next-btn using aria-disabled during pagination fetch and ignores duplicate activations', async () => {
      const firstPagePhotos = Array.from({ length: 24 }, (_, idx) => ({
        id: `curated-${idx + 1}`,
        url: `/uploads/curated-${idx + 1}.jpg`,
        title: `Curated Photo ${idx + 1}`,
        category: 'curated' as const,
      }));
      const secondPagePhotos = [
        {
          id: 'curated-25',
          url: '/uploads/curated-25.jpg',
          title: 'Curated Photo 25',
          category: 'curated' as const,
        },
      ];

      let resolvePage2!: (value: Response) => void;
      const page2Promise = new Promise<Response>((resolve) => {
        resolvePage2 = resolve;
      });
      const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(() => page2Promise);

      try {
        render(
          <PhotoGalleryClient
            defaultTab="curated"
            initialPhotos={firstPagePhotos}
            initialCounts={{ curated: 25, guest: 0 }}
            initialPagination={{
              curated: { nextCursor: 'cursor-page-2', hasMore: true, loaded: true },
              guest: { nextCursor: null, hasMore: false, loaded: true },
            }}
          />
        );

        // Open photo 24 directly (triggers boundary fetch so lightbox-next-btn is busy)
        fireEvent.click(screen.getByTestId('photo-thumbnail-23'));
        const nextBtn = screen.getByTestId('lightbox-next-btn');

        expect(nextBtn).not.toBeDisabled();
        expect(nextBtn).toHaveAttribute('aria-disabled', 'true');
        expect(nextBtn).toHaveAttribute('aria-busy', 'true');

        // Focus stays on lightbox-next-btn while busy and repeated clicks do not duplicate fetch
        nextBtn.focus();
        expect(nextBtn).toHaveFocus();
        fireEvent.click(nextBtn);
        fireEvent.click(nextBtn);
        expect(nextBtn).toHaveFocus();
        expect(fetchSpy).toHaveBeenCalledTimes(1);

        // Resolve page 2 -> button clears busy/aria-disabled state and stays usable
        await act(async () => {
          resolvePage2({
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              success: true,
              photos: secondPagePhotos,
              nextCursor: null,
              hasMore: false,
              counts: { curated: 25, guest: 0 },
            }),
          } as unknown as Response);
        });

        await waitFor(() => {
          expect(nextBtn).not.toHaveAttribute('aria-disabled');
          expect(nextBtn).not.toHaveAttribute('aria-busy');
        });
        expect(nextBtn).toHaveFocus();
        expect(fetchSpy).toHaveBeenCalledTimes(1);
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('closes lightbox modal on Escape key press, close button click, and backdrop click', async () => {
      render(<PhotoGalleryClient initialPhotos={[]} />);
      await uploadHelper('p1', '/uploads/photo1.jpg', 'Photo One');

      // 1. Escape key
      fireEvent.click(screen.getByTestId('photo-thumbnail-0'));
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });

      // 2. Close button
      fireEvent.click(screen.getByTestId('photo-thumbnail-0'));
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('lightbox-close-btn'));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });

      // 3. Backdrop click
      fireEvent.click(screen.getByTestId('photo-thumbnail-0'));
      const dialog = screen.getByRole('dialog');
      fireEvent.click(dialog);
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
    });

    it('disables navigation controls in a single photo gallery', async () => {
      render(<PhotoGalleryClient initialPhotos={[]} />);
      await uploadHelper('solo', '/uploads/solo.jpg', 'Solo Photo');

      fireEvent.click(screen.getByTestId('photo-thumbnail-0'));
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('1 / 1');

      const prevBtn = screen.getByTestId('lightbox-prev-btn');
      const nextBtn = screen.getByTestId('lightbox-next-btn');
      expect(prevBtn).toBeDisabled();
      expect(nextBtn).toBeDisabled();

      // Arrow keys do nothing in single photo mode
      fireEvent.keyDown(window, { key: 'ArrowRight' });
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('1 / 1');
      fireEvent.keyDown(window, { key: 'ArrowLeft' });
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('1 / 1');
    });

    it('keeps active modal index synchronized when a new photo is uploaded while modal is open', async () => {
      render(<PhotoGalleryClient initialPhotos={[]} />);
      await uploadHelper('orig-1', '/uploads/orig1.jpg', 'Original 1');
      await uploadHelper('orig-2', '/uploads/orig2.jpg', 'Original 2');

      // Open lightbox on index 0 (Original 2)
      fireEvent.click(screen.getByTestId('photo-thumbnail-0'));
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('1 / 2');
      expect(screen.getByTestId('lightbox-image')).toHaveAttribute('src', '/uploads/orig2.jpg');

      // Upload a new photo while modal is open
      await uploadHelper('new-3', '/uploads/new3.jpg', 'New Photo 3');

      // The modal should remain displaying Original 2, but its index is now shifted to 2 of 3
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('2 / 3');
      expect(screen.getByTestId('lightbox-image')).toHaveAttribute('src', '/uploads/orig2.jpg');
    });
  });

  describe('Guest Attribution and PublicPhotoItem Hydration', () => {
    it('hydrates PublicPhotoItem guest uploads into the Guest Uploads tab and renders caption + uploaderName in grid and lightbox', () => {
      render(
        <PhotoGalleryClient
          initialPhotos={[
            {
              id: 'curated-1',
              url: '/uploads/curated-1.jpg',
              title: 'Ceremony Vows',
              isGuestUpload: false,
            },
            {
              id: 'guest-1',
              mediaId: 'media-guest-1',
              url: '/uploads/photos/sparklers.jpg',
              caption: 'Sparkler send-off!',
              uploaderName: 'Aunt Clara',
              isGuestUpload: true,
            },
          ]}
        />
      );

      expect(screen.getByTestId('tab-curated')).toHaveTextContent('1');
      expect(screen.getByTestId('tab-guest')).toHaveTextContent('1');

      // Switch to Guest Uploads tab
      fireEvent.click(screen.getByTestId('tab-guest'));
      expect(screen.getByTestId('guest-photos-grid')).toBeInTheDocument();
      expect(screen.getByText('Sparkler send-off!')).toBeInTheDocument();
      expect(screen.getByTestId('guest-photo-uploader-0')).toHaveTextContent('Shared by Aunt Clara');

      // Open lightbox and verify both caption and uploader attribution are shown
      fireEvent.click(screen.getByTestId('photo-thumbnail-0'));
      expect(screen.getByTestId('lightbox-caption')).toHaveTextContent('Sparkler send-off!');
      expect(screen.getByTestId('lightbox-uploader')).toHaveTextContent('Shared by Aunt Clara');
    });

    it('avoids duplicate attribution text when guest photo has uploaderName without a custom caption', () => {
      render(
        <PhotoGalleryClient
          initialPhotos={[
            {
              id: 'guest-2',
              url: '/uploads/photos/toast.jpg',
              uploaderName: 'Uncle Bob',
              isGuestUpload: true,
            },
          ]}
        />
      );

      expect(screen.getByTestId('guest-photos-grid')).toBeInTheDocument();
      expect(screen.getByText('Photo by Uncle Bob')).toBeInTheDocument();
      expect(screen.queryByTestId('guest-photo-uploader-0')).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId('photo-thumbnail-0'));
      expect(screen.getByTestId('lightbox-caption')).toHaveTextContent('Photo by Uncle Bob');
      expect(screen.queryByTestId('lightbox-uploader')).not.toBeInTheDocument();
    });
  });

  it('renders an accessible Live Slideshow link to /photos/slideshow outside the tablist', () => {
    render(<PhotoGalleryClient initialPhotos={['/uploads/photo1.jpg']} />);

    const slideshowLink = screen.getByRole('link', { name: /live slideshow/i });
    expect(slideshowLink).toBeInTheDocument();
    expect(slideshowLink).toHaveAttribute('href', '/photos/slideshow');

    const tablist = screen.getByRole('tablist', { name: /photo gallery views/i });
    expect(tablist.contains(slideshowLink)).toBe(false);
  });

  it('honors ?tab=guest in window.location.search on client mount and exposes GuestPhotoDropzone', async () => {
    window.history.pushState({}, '', '/photos?tab=guest');

    try {
      render(
        <PhotoGalleryClient
          defaultTab="curated"
          initialPhotos={[
            {
              id: 'curated-1',
              url: '/uploads/curated1.jpg',
              title: 'Curated Vows',
              category: 'curated',
            },
          ]}
        />
      );

      await waitFor(() => {
        expect(screen.getByTestId('tab-guest')).toHaveAttribute('aria-selected', 'true');
        expect(screen.getByTestId('guest-photo-dropzone')).toBeInTheDocument();
      });
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  it('immediately renders auto-approved guest uploads in the gallery grid without page reload', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          id: 'media-live-1',
          nodeId: 'node-live-1',
          url: '/uploads/photos/live-dance.jpg',
          title: 'Dance Floor Encore',
          caption: 'Dance Floor Encore',
          uploaderName: 'DJ Maya',
          status: 'APPROVED',
          isVisible: true,
          createdAt: new Date().toISOString(),
        },
      }),
    });

    render(<PhotoGalleryClient defaultTab="guest" initialPhotos={[]} />);

    const fileInput = screen.getByTestId('guest-photo-file-input');
    const validFile = new File(['jpeg bytes'], 'dance.jpg', { type: 'image/jpeg' });
    fireEvent.change(fileInput, { target: { files: [validFile] } });
    fireEvent.click(screen.getByTestId('confirm-upload-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('guest-photos-grid')).toBeInTheDocument();
      expect(screen.getByText('Dance Floor Encore')).toBeInTheDocument();
      expect(screen.getByTestId('upload-live-notice')).toBeInTheDocument();
    });
  });

  it('renders Upload Guest Photos CTA on curated tab that activates guest tab, focuses GuestPhotoDropzone, and forwards defaultUploaderName', async () => {
    render(
      <PhotoGalleryClient
        initialPhotos={['/uploads/curated1.jpg']}
        defaultUploaderName="The Chen Household"
      />
    );

    expect(screen.getByTestId('tab-curated')).toHaveAttribute('aria-selected', 'true');
    const ctaBtn = screen.getByTestId('curated-upload-cta');
    expect(ctaBtn).toBeInTheDocument();

    fireEvent.click(ctaBtn);

    await waitFor(() => {
      expect(screen.getByTestId('tab-guest')).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByTestId('guest-photo-dropzone')).toHaveFocus();
    });

    expect(screen.getByTestId('guest-photo-uploader-name')).toHaveValue('The Chen Household');
  });

  it('updates gallery photos live via same-origin DRAFT_UPDATE postMessage and ignores cross-origin messages', async () => {
    const originalParent = window.parent;
    Object.defineProperty(window, 'parent', {
      configurable: true,
      value: {} as Window,
    });

    try {
      render(<PhotoGalleryClient initialPhotos={['/uploads/curated1.jpg']} />);
      expect(screen.getByTestId('tab-curated')).toHaveTextContent('1');

      // Cross-origin message is ignored
      fireEvent(
        window,
        new MessageEvent('message', {
          origin: 'https://evil.example.com',
          data: {
            type: 'DRAFT_UPDATE',
            draftType: 'content',
            draftData: [
              {
                id: 'spoof-photo',
                type: 'Photo',
                tags: ['gallery'],
                data: {
                  url: '/uploads/spoof.jpg',
                  title: 'Spoofed Photo',
                  status: 'APPROVED',
                  isVisible: true,
                },
              },
            ],
          },
        })
      );
      expect(screen.queryByAltText('Spoofed Photo')).not.toBeInTheDocument();

      // Same-origin message updates gallery live and prioritizes title over caption
      fireEvent(
        window,
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: 'DRAFT_UPDATE',
            draftType: 'content',
            draftData: [
              {
                id: 'draft-curated-1',
                type: 'Photo',
                tags: ['gallery'],
                data: {
                  url: '/uploads/draft-sunset.jpg',
                  title: 'Draft Sunset Portrait',
                  caption: 'Original Guest Caption',
                  status: 'APPROVED',
                  isVisible: true,
                },
              },
              {
                id: 'draft-hidden-1',
                type: 'Photo',
                tags: ['gallery'],
                data: {
                  url: '/uploads/hidden.jpg',
                  title: 'Hidden Draft Photo',
                  status: 'APPROVED',
                  isVisible: false,
                },
              },
            ],
          },
        })
      );

      await waitFor(() => {
        expect(screen.getByAltText('Draft Sunset Portrait')).toBeInTheDocument();
      });
      expect(screen.queryByAltText('Hidden Draft Photo')).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'parent', {
        configurable: true,
        value: originalParent,
      });
    }
  });
  it('eliminates redundant thumbnail/lightbox captions and generic aria-label violations under jest-axe', async () => {
    const { container } = render(
      <main>
        <h1>Photo Gallery</h1>
        <PhotoGalleryClient
          initialPhotos={[
            {
              id: 'curated-a11y-1',
              url: '/uploads/curated-vows.jpg',
              title: 'Garden Vows',
              isGuestUpload: false,
            },
            {
              id: 'guest-a11y-1',
              url: '/uploads/guest-toast.jpg',
              caption: 'Champagne Toast',
              uploaderName: 'Cousin Leo',
              isGuestUpload: true,
            },
          ]}
        />
      </main>
    );

    // Curated view: thumbnail button keeps View <title> accessible name and MediaImage alt, while visual overlay is aria-hidden
    const curatedThumb = screen.getByTestId('photo-thumbnail-0');
    expect(curatedThumb).toHaveAttribute('aria-label', 'View Garden Vows');
    expect(screen.getByAltText('Garden Vows')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    // Open lightbox on curated photo: counter is polite role="status" without prohibited generic aria-label, caption is an accessible focusable region
    fireEvent.click(curatedThumb);
    const counter = screen.getByTestId('lightbox-counter');
    expect(counter).toHaveAttribute('role', 'status');
    expect(counter).toHaveAttribute('aria-live', 'polite');
    expect(counter).toHaveAttribute('aria-atomic', 'true');
    expect(counter).not.toHaveAttribute('aria-label');
    expect(counter).toHaveTextContent('Photo 1 of 1: Garden Vows');
    const captionRegion = screen.getByTestId('lightbox-caption');
    expect(captionRegion).not.toHaveAttribute('aria-hidden');
    expect(captionRegion).toHaveAttribute('role', 'region');
    expect(captionRegion).toHaveAttribute('aria-label', 'Photo caption');
    expect(captionRegion).toHaveAttribute('tabIndex', '0');
    expect(captionRegion).toHaveClass('focus-visible:ring-2');
    expect(await axe(container)).toHaveNoViolations();

    // Close lightbox and switch to Guest Uploads tab
    fireEvent.click(screen.getByTestId('lightbox-close-btn'));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('tab-guest'));
    const guestThumb = screen.getByTestId('photo-thumbnail-0');
    expect(guestThumb).toHaveAttribute('aria-label', 'View Champagne Toast, shared by Cousin Leo');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('isolates background landmarks with inert and pulls outside focus back into lightbox on Tab', () => {
    render(
      <main>
        <h1>Gallery</h1>
        <PhotoGalleryClient
          initialPhotos={[
            { id: 'p-1', url: '/uploads/1.jpg', title: 'Photo One' },
            { id: 'p-2', url: '/uploads/2.jpg', title: 'Photo Two' },
          ]}
        />
      </main>
    );

    const mainEl = screen.getByRole('main');
    fireEvent.click(screen.getByTestId('photo-thumbnail-0'));

    expect(mainEl.closest('[inert]')).not.toBeNull();
    expect(Array.from(document.body.children).some((el) => el.hasAttribute('inert'))).toBe(true);
    const closeBtn = screen.getByTestId('lightbox-close-btn');
    const captionRegion = screen.getByTestId('lightbox-caption');
    expect(closeBtn).toHaveFocus();

    // Simulate focus dropping outside the modal onto document.body, then press Tab
    closeBtn.blur();
    expect(document.activeElement).toBe(document.body);

    fireEvent.keyDown(document, { key: 'Tab' });
    expect(closeBtn).toHaveFocus();

    closeBtn.blur();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(captionRegion).toHaveFocus();

    // ArrowLeft and ArrowRight call preventDefault() so the page does not scroll while switching photos
    const rightEvent = new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true });
    fireEvent(window, rightEvent);
    expect(rightEvent.defaultPrevented).toBe(true);
    expect(screen.getByTestId('lightbox-caption')).toHaveTextContent('Photo Two');

    const leftEvent = new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true });
    fireEvent(window, leftEvent);
    expect(leftEvent.defaultPrevented).toBe(true);
    expect(screen.getByTestId('lightbox-caption')).toHaveTextContent('Photo One');
  });

  describe('Single-photo Save downloads and 30-second gallery sync polling', () => {
    afterEach(() => {
      window.localStorage.clear();
      jest.useRealTimers();
    });

    it('renders single-photo Save download links on gallery cards and inside the lightbox with ?download=1 URLs and zero axe violations', async () => {
      window.localStorage.clear();
      const { container } = render(
        <PhotoGalleryClient
          initialPhotos={[
            {
              id: 'curated-dl-1',
              url: '/uploads/photos/first-dance.jpg',
              title: 'First Dance',
              isGuestUpload: false,
            },
          ]}
        />
      );

      const cardDownload = screen.getByTestId('download-photo-card-0');
      expect(cardDownload).toHaveAttribute('download');
      expect(cardDownload.getAttribute('href')).toContain(
        '/uploads/photos/first-dance.jpg?download=1&filename=First-Dance.jpg'
      );
      expect(await axe(container)).toHaveNoViolations();

      fireEvent.click(screen.getByTestId('photo-thumbnail-0'));
      const lightboxDownload = screen.getByTestId('lightbox-download-btn');
      expect(lightboxDownload).toHaveAttribute('download');
      expect(lightboxDownload.getAttribute('href')).toContain(
        '/uploads/photos/first-dance.jpg?download=1&filename=First-Dance.jpg'
      );
      expect(await axe(container)).toHaveNoViolations();
    });

    it('polls GET /api/photos every 30s to sync newly approved photos and reconcile pending localStorage receipts', async () => {
      jest.useFakeTimers();
      window.localStorage.setItem(
        'wedding_guest_pending_uploads_v1',
        JSON.stringify([
          {
            id: 'receipt-1',
            nodeId: 'moderated-node-42',
            mediaId: 'moderated-media-42',
            filename: 'table-toast.jpg',
            size: 2048,
            caption: 'Table 5 Toast',
            uploaderName: 'Uncle Leo',
            formatLabel: 'JPEG',
            isHeic: false,
            createdAt: '2026-06-20T21:00:00.000Z',
          },
        ])
      );

      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          photos: [
            {
              id: 'moderated-node-42',
              mediaId: 'moderated-media-42',
              url: '/uploads/photos/table-toast.jpg',
              title: 'Table 5 Toast',
              caption: 'Table 5 Toast',
              uploaderName: 'Uncle Leo',
              isGuestUpload: true,
              createdAt: '2026-06-20T21:00:00.000Z',
              updatedAt: '2026-06-20T21:02:00.000Z',
            },
          ],
          activeIds: ['moderated-node-42'],
        }),
      } as unknown as Response);

      render(<PhotoGalleryClient initialPhotos={[]} defaultTab="guest" />);

      await waitFor(() => {
        expect(screen.getByTestId('upload-pending-notice')).toBeInTheDocument();
      });

      // Advance 30s poll -> moderated-node-42 appears in Guest Uploads grid and clears pending receipt
      await act(async () => {
        await jest.advanceTimersByTimeAsync(30000);
      });

      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/photos?includeQr=false',
        expect.objectContaining({ credentials: 'same-origin' })
      );

      await waitFor(() => {
        expect(screen.getByTestId('photo-thumbnail-0')).toHaveAttribute(
          'aria-label',
          'View Table 5 Toast, shared by Uncle Leo'
        );
        expect(screen.queryByTestId('upload-pending-notice')).not.toBeInTheDocument();
      });

      fetchSpy.mockRestore();
    });

    it('polls with ?since=<cursor>&includeQr=false, pauses while hidden, and runs one catch-up poll on visibilitychange after 30s', async () => {
      jest.useFakeTimers();
      let visibilityState: DocumentVisibilityState = 'visible';
      const visibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => visibilityState,
      });

      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            success: true,
            photos: [
              {
                id: 'p-2',
                url: '/uploads/p2.jpg',
                title: 'New Photo',
                createdAt: '2026-06-20T19:00:00.000Z',
                updatedAt: '2026-06-20T19:05:00.000Z',
              },
            ],
            activeIds: ['p-2', 'p-1'],
          }),
        } as unknown as Response)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            success: true,
            photos: [],
            activeIds: ['p-2', 'p-1'],
          }),
        } as unknown as Response);

      try {
        render(
          <PhotoGalleryClient
            defaultTab="curated"
            initialPhotos={[
              {
                id: 'p-1',
                url: '/uploads/p1.jpg',
                title: 'Initial Photo',
                category: 'curated',
                createdAt: '2026-06-20T18:00:00.000Z',
                updatedAt: '2026-06-20T18:10:00.000Z',
              },
            ]}
          />
        );

        // Hide tab before first 30s tick -> 0 requests while hidden
        visibilityState = 'hidden';
        await act(async () => {
          await jest.advanceTimersByTimeAsync(60_000);
        });
        expect(fetchSpy).not.toHaveBeenCalled();

        // Restore visibility after >=30s -> immediate catch-up poll with cursor + includeQr=false
        visibilityState = 'visible';
        await act(async () => {
          document.dispatchEvent(new Event('visibilitychange'));
        });

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(fetchSpy).toHaveBeenNthCalledWith(
          1,
          `/api/photos?since=${encodeURIComponent('2026-06-20T18:10:00.000Z')}&includeQr=false`,
          expect.objectContaining({ credentials: 'same-origin' })
        );

        await waitFor(() => {
          expect(screen.getByTestId('photo-thumbnail-0')).toHaveAttribute(
            'aria-label',
            'View New Photo'
          );
        });

        // Timer was reset on catch-up: 29s later -> still 1 call
        await act(async () => {
          await jest.advanceTimersByTimeAsync(29_000);
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);

        // 1s later (30s after catch-up) -> next poll uses updated server cursor
        await act(async () => {
          await jest.advanceTimersByTimeAsync(1_000);
        });
        expect(fetchSpy).toHaveBeenCalledTimes(2);
        expect(fetchSpy).toHaveBeenNthCalledWith(
          2,
          `/api/photos?since=${encodeURIComponent('2026-06-20T19:05:00.000Z')}&includeQr=false`,
          expect.objectContaining({ credentials: 'same-origin' })
        );
      } finally {
        fetchSpy.mockRestore();
        if (visibilityDescriptor) {
          Object.defineProperty(document, 'visibilityState', visibilityDescriptor);
        }
      }
    });

    it('reconciles out-of-order approvals, displayOrder updates, caption edits, deletions, unknown activeIds resync, selection pruning, and lightbox anchoring', async () => {
      jest.useFakeTimers();

      const fetchSpy = jest
        .spyOn(global, 'fetch')
        // Poll 1: out-of-order approval + caption edit + deletion of p-1
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            success: true,
            photos: [
              {
                id: 'p-2',
                url: '/uploads/p2.jpg',
                title: 'Edited Second Photo',
                caption: 'Edited Second Photo',
                createdAt: '2026-06-20T18:05:00.000Z',
                updatedAt: '2026-06-20T18:20:00.000Z',
              },
              {
                id: 'p-0',
                url: '/uploads/p0.jpg',
                title: 'Older Approved Photo',
                createdAt: '2026-06-20T17:00:00.000Z',
                updatedAt: '2026-06-20T18:21:00.000Z',
              },
            ],
            activeIds: ['p-0', 'p-2', 'p-3'],
          }),
        } as unknown as Response)
        // Poll 2: displayOrder update moves p-3 ahead of p-0 and p-2
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            success: true,
            photos: [
              {
                id: 'p-3',
                url: '/uploads/p3.jpg',
                title: 'Third Photo',
                displayOrder: 0,
                createdAt: '2026-06-20T18:10:00.000Z',
                updatedAt: '2026-06-20T18:30:00.000Z',
              },
              {
                id: 'p-0',
                url: '/uploads/p0.jpg',
                title: 'Older Approved Photo',
                displayOrder: 1,
                createdAt: '2026-06-20T17:00:00.000Z',
                updatedAt: '2026-06-20T18:30:00.000Z',
              },
            ],
            activeIds: ['p-0', 'p-2', 'p-3'],
          }),
        } as unknown as Response)
        // Poll 3: delta reports unknown activeId 'p-unknown' -> triggers one un-cursored resync
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            success: true,
            photos: [],
            activeIds: ['p-unknown', 'p-3', 'p-0', 'p-2'],
          }),
        } as unknown as Response)
        // Poll 3 resync response: full catalog including p-unknown
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            success: true,
            photos: [
              {
                id: 'p-unknown',
                url: '/uploads/p-unknown.jpg',
                title: 'Resynced Photo',
                displayOrder: 0,
                createdAt: '2026-06-20T16:00:00.000Z',
                updatedAt: '2026-06-20T18:35:00.000Z',
              },
              {
                id: 'p-3',
                url: '/uploads/p3.jpg',
                title: 'Third Photo',
                displayOrder: 1,
                createdAt: '2026-06-20T18:10:00.000Z',
                updatedAt: '2026-06-20T18:30:00.000Z',
              },
              {
                id: 'p-0',
                url: '/uploads/p0.jpg',
                title: 'Older Approved Photo',
                displayOrder: 2,
                createdAt: '2026-06-20T17:00:00.000Z',
                updatedAt: '2026-06-20T18:30:00.000Z',
              },
              {
                id: 'p-2',
                url: '/uploads/p2.jpg',
                title: 'Edited Second Photo',
                caption: 'Edited Second Photo',
                createdAt: '2026-06-20T18:05:00.000Z',
                updatedAt: '2026-06-20T18:20:00.000Z',
              },
            ],
          }),
        } as unknown as Response);

      try {
        render(
          <PhotoGalleryClient
            isAdmin={true}
            defaultTab="curated"
            initialPhotos={[
              {
                id: 'p-1',
                url: '/uploads/p1.jpg',
                title: 'First Photo',
                category: 'curated',
                createdAt: '2026-06-20T18:00:00.000Z',
                updatedAt: '2026-06-20T18:00:00.000Z',
              },
              {
                id: 'p-2',
                url: '/uploads/p2.jpg',
                title: 'Second Photo',
                category: 'curated',
                createdAt: '2026-06-20T18:05:00.000Z',
                updatedAt: '2026-06-20T18:05:00.000Z',
              },
              {
                id: 'p-3',
                url: '/uploads/p3.jpg',
                title: 'Third Photo',
                category: 'curated',
                createdAt: '2026-06-20T18:10:00.000Z',
                updatedAt: '2026-06-20T18:10:00.000Z',
              },
            ]}
          />
        );

        // Admin selects p-1 (will be evicted) and p-2 (will stay)
        fireEvent.click(screen.getByTestId('photo-checkbox-0'));
        fireEvent.click(screen.getByTestId('photo-checkbox-1'));
        expect(screen.getByTestId('export-selected-photos-btn')).toHaveTextContent('(2)');

        // Open lightbox on p-3 (index 2)
        fireEvent.click(screen.getByTestId('photo-thumbnail-2'));
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(screen.getByRole('dialog')).toHaveTextContent('Third Photo');

        // Poll 1: p-1 evicted, p-0 inserted at index 0, p-2 caption edited at index 1, p-3 remains at index 2
        await act(async () => {
          await jest.advanceTimersByTimeAsync(30_000);
        });

        await waitFor(() => {
          expect(screen.getByTestId('photo-thumbnail-0')).toHaveAttribute(
            'aria-label',
            'View Older Approved Photo'
          );
          expect(screen.getByTestId('photo-thumbnail-1')).toHaveAttribute(
            'aria-label',
            'View Edited Second Photo'
          );
          expect(screen.getByTestId('photo-thumbnail-2')).toHaveAttribute(
            'aria-label',
            'View Third Photo'
          );
          // Evicted p-1 URL pruned from selectedUrls -> count drops from 2 to 1
          expect(screen.getByTestId('export-selected-photos-btn')).toHaveTextContent('(1)');
          // Lightbox stays anchored on Third Photo
          expect(screen.getByRole('dialog')).toHaveTextContent('Third Photo');
        });

        // Poll 2: displayOrder moves p-3 to index 0 -> lightbox index shifts to 0 while staying anchored on Third Photo
        await act(async () => {
          await jest.advanceTimersByTimeAsync(30_000);
        });

        await waitFor(() => {
          expect(screen.getByTestId('photo-thumbnail-0')).toHaveAttribute(
            'aria-label',
            'View Third Photo'
          );
          expect(screen.getByTestId('photo-thumbnail-1')).toHaveAttribute(
            'aria-label',
            'View Older Approved Photo'
          );
          expect(screen.getByTestId('photo-thumbnail-2')).toHaveAttribute(
            'aria-label',
            'View Edited Second Photo'
          );
          expect(screen.getByRole('dialog')).toHaveTextContent('Third Photo');
        });

        // Poll 3: unknown activeId triggers one un-cursored /api/photos?includeQr=false resync
        await act(async () => {
          await jest.advanceTimersByTimeAsync(30_000);
        });

        await waitFor(() => {
          expect(fetchSpy).toHaveBeenCalledTimes(4);
          expect(fetchSpy).toHaveBeenNthCalledWith(
            4,
            '/api/photos?includeQr=false',
            expect.objectContaining({ credentials: 'same-origin' })
          );
          expect(screen.getByTestId('photo-thumbnail-0')).toHaveAttribute(
            'aria-label',
            'View Resynced Photo'
          );
          expect(screen.getByTestId('photo-thumbnail-1')).toHaveAttribute(
            'aria-label',
            'View Third Photo'
          );
          // Lightbox stays anchored on Third Photo (now at index 1)
          expect(screen.getByRole('dialog')).toHaveTextContent('Third Photo');
        });

        // Close lightbox -> restore real timers so framer-motion's module-captured rAF exit
        // transition completes deterministically and focus returns to Third Photo's updated thumbnail (index 1)
        jest.useRealTimers();
        fireEvent.keyDown(document, { key: 'Escape' });
        await waitFor(() => {
          expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
          expect(document.activeElement).toBe(screen.getByTestId('photo-thumbnail-1'));
        });
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('guards concurrent fetches, skips immediate catch-up when hidden under 30s, and closes lightbox if the open photo is evicted', async () => {
      jest.useFakeTimers();
      let visibilityState: DocumentVisibilityState = 'visible';
      const visibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => visibilityState,
      });

      let resolvePendingFetch: ((value: Response) => void) | null = null;
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockImplementationOnce(
          () =>
            new Promise<Response>((resolve) => {
              resolvePendingFetch = resolve;
            })
        );

      try {
        render(
          <PhotoGalleryClient
            defaultTab="curated"
            initialPhotos={[
              {
                id: 'p-1',
                url: '/uploads/p1.jpg',
                title: 'First Photo',
                category: 'curated',
                createdAt: '2026-06-20T18:00:00.000Z',
                updatedAt: '2026-06-20T18:00:00.000Z',
              },
              {
                id: 'p-2',
                url: '/uploads/p2.jpg',
                title: 'Second Photo',
                category: 'curated',
                createdAt: '2026-06-20T18:05:00.000Z',
                updatedAt: '2026-06-20T18:05:00.000Z',
              },
            ]}
          />
        );

        // Hide and restore after only 10s (<30s) -> no immediate catch-up poll
        visibilityState = 'hidden';
        await act(async () => {
          await jest.advanceTimersByTimeAsync(10_000);
        });
        visibilityState = 'visible';
        await act(async () => {
          document.dispatchEvent(new Event('visibilitychange'));
        });
        expect(fetchSpy).not.toHaveBeenCalled();

        // Open lightbox on p-2 (index 1)
        fireEvent.click(screen.getByTestId('photo-thumbnail-1'));
        expect(screen.getByRole('dialog')).toHaveTextContent('Second Photo');

        // Advance 20s more (total 30s) -> starts first fetch (remains pending)
        await act(async () => {
          await jest.advanceTimersByTimeAsync(20_000);
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);

        // Advance another 30s while first fetch is still in-flight -> concurrent fetch is skipped
        await act(async () => {
          await jest.advanceTimersByTimeAsync(30_000);
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);

        // Restore real timers before resolving the eviction fetch so framer-motion's
        // module-captured rAF exit transition progresses in sync with performance.now()
        jest.useRealTimers();

        // Resolve first fetch with p-2 evicted -> await eviction state commit, then verify lightbox closes cleanly
        await act(async () => {
          resolvePendingFetch?.({
            ok: true,
            json: async () => ({
              success: true,
              photos: [],
              activeIds: ['p-1'],
            }),
          } as unknown as Response);
        });

        await waitFor(() => {
          expect(screen.queryByTestId('photo-thumbnail-1')).not.toBeInTheDocument();
        });

        await waitFor(() => {
          expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        });
      } finally {
        fetchSpy.mockRestore();
        jest.useRealTimers();
        if (visibilityDescriptor) {
          Object.defineProperty(document, 'visibilityState', visibilityDescriptor);
        }
      }
    });
  });

  it('sends fallback urls alongside ids when exporting mixed ID-backed and URL-only photos', async () => {
    render(
      <PhotoGalleryClient
        isAdmin={true}
        initialPhotos={[
          '/uploads/url-only-curated.jpg',
          {
            id: 'curated-node-1',
            url: '/uploads/id-backed-curated.jpg',
            title: 'Ceremony Kiss',
            category: 'curated',
          },
        ]}
      />
    );

    // Select both the URL-only photo and the ID-backed photo and click Export Selected
    fireEvent.click(screen.getByTestId('photo-checkbox-0'));
    fireEvent.click(screen.getByTestId('photo-checkbox-1'));
    fireEvent.click(screen.getByTestId('export-selected-photos-btn'));

    await waitFor(() => {
      expect(formSubmitSpy).toHaveBeenCalledTimes(1);
    });

    expect(global.fetch).toHaveBeenCalledWith(
      '/api/media/export',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          ids: ['curated-node-1'],
          urls: ['/uploads/url-only-curated.jpg'],
          filename: 'selected-photos.zip',
          preflight: true,
        }),
      })
    );
    expect(lastSubmittedFormFields).toEqual([
      { name: 'ids', value: 'curated-node-1' },
      { name: 'urls', value: '/uploads/url-only-curated.jpg' },
      { name: 'filename', value: 'selected-photos.zip' },
    ]);
  });

  describe('Mounted Upload Tabpanel, Cross-Tab Banner, Attribution & Overlay Focus Handoff', () => {
    it('keeps in-flight uploads, typed captions, and uploaderName alive across tab switches, renders the cross-tab banner with outer LiveStatusRegion, and restores focus via Return to Uploads', async () => {
      let resolveUpload: ((_value: unknown) => void) | undefined;
      const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation((input) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
        if (url.includes('/api/guest/photos/upload')) {
          return new Promise<Response>((resolve) => {
            resolveUpload = (value) => resolve(value as Response);
          });
        }
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, photos: [], activeIds: [] }),
        } as unknown as Response);
      });

      try {
        render(
          <PhotoGalleryClient
            defaultTab="guest"
            initialPhotos={[
              {
                id: 'curated-1',
                url: '/uploads/curated-1.jpg',
                title: 'First Dance',
                altText: 'Bride and groom twirling beneath string lights',
                category: 'curated',
              },
            ]}
          />
        );

        const uploaderInput = screen.getByTestId('guest-photo-uploader-name') as HTMLInputElement;
        fireEvent.change(uploaderInput, { target: { value: 'Uncle Leo' } });

        const fileInput = screen.getByTestId('guest-photo-file-input');
        const photo1 = new File(['bytes-1'], 'toast.jpg', { type: 'image/jpeg' });
        const photo2 = new File(['bytes-2'], 'cake.jpg', { type: 'image/jpeg' });
        fireEvent.change(fileInput, { target: { files: [photo1, photo2] } });

        const caption1 = screen.getByLabelText('Caption for toast.jpg') as HTMLInputElement;
        fireEvent.change(caption1, { target: { value: 'Champagne toast at table 5' } });

        // Start upload (remains in-flight)
        fireEvent.click(screen.getByTestId('confirm-upload-btn'));
        await waitFor(() => {
          expect(fetchSpy).toHaveBeenCalledWith(
            '/api/guest/photos/upload',
            expect.objectContaining({ method: 'POST' })
          );
        });

        // Switch to Curated Album while upload is in-flight
        fireEvent.click(screen.getByTestId('tab-curated'));

        // Guest tabpanel remains mounted in DOM with hidden attribute (not unmounted)
        const guestPanel = document.getElementById('tabpanel-guest');
        expect(guestPanel).toBeInTheDocument();
        expect(guestPanel).toHaveAttribute('hidden');
        expect(uploaderInput.value).toBe('Uncle Leo');

        // Cross-tab status banner is visible above Curated Album with progress bar and Return to Uploads button
        const banner = screen.getByTestId('cross-tab-upload-banner');
        expect(banner).toBeVisible();
        expect(screen.getByTestId('cross-tab-upload-progress')).toBeInTheDocument();
        expect(banner).toHaveTextContent(/Uploading 2 of 2 photos in Guest Uploads/i);

        // Outer LiveStatusRegion lives outside the hidden #tabpanel-guest so SR announces cross-tab progress
        const outerLiveRegion = screen.getByTestId('gallery-upload-live-status');
        expect(guestPanel?.contains(outerLiveRegion)).toBe(false);
        expect(outerLiveRegion).toHaveAttribute('role', 'status');

        // Complete the upload while still on Curated Album -> should NOT yank the user away from Curated Album
        await act(async () => {
          resolveUpload?.({
            ok: true,
            json: async () => ({
              success: true,
              data: [
                {
                  id: 'media-toast-1',
                  nodeId: 'node-toast-1',
                  url: '/uploads/toast.jpg',
                  caption: 'Champagne toast at table 5',
                  uploaderName: 'Uncle Leo',
                  status: 'APPROVED',
                  isVisible: true,
                },
                {
                  id: 'media-cake-2',
                  nodeId: 'node-cake-2',
                  url: '/uploads/cake.jpg',
                  uploaderName: 'Uncle Leo',
                  status: 'APPROVED',
                  isVisible: true,
                },
              ],
            }),
          });
        });

        await waitFor(() => {
          expect(outerLiveRegion).toHaveTextContent(/2 photos uploaded in Guest Uploads/i);
        });
        expect(screen.getByTestId('tab-curated')).toHaveAttribute('aria-selected', 'true');

        // Clicking Return to Uploads switches back to Guest Uploads and moves focus inside #tabpanel-guest
        fireEvent.click(screen.getByTestId('return-to-uploads-btn'));

        await waitFor(() => {
          expect(screen.getByTestId('tab-guest')).toHaveAttribute('aria-selected', 'true');
          expect(guestPanel).not.toHaveAttribute('hidden');
        });
        expect(uploaderInput.value).toBe('Uncle Leo');
        await waitFor(() => {
          expect(guestPanel?.contains(document.activeElement)).toBe(true);
        });
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('preserves distinct authored altText on curated and guest images while announcing uploaderName on cards, Save links, and lightbox counters', () => {
      render(
        <PhotoGalleryClient
          defaultTab="curated"
          initialPhotos={[
            {
              id: 'curated-alt-1',
              url: '/uploads/curated-alt.jpg',
              title: 'Golden Hour Portraits',
              altText: 'Couple walking along a sunlit vineyard path at dusk',
              category: 'curated',
            },
            {
              id: 'guest-alt-1',
              url: '/uploads/guest-alt.jpg',
              title: 'Sparkler Exit',
              caption: 'Sparkler Exit',
              altText: 'Guests holding lit sparklers forming a glowing arch',
              uploaderName: 'Aunt Clara',
              isGuestUpload: true,
              category: 'guest',
            },
          ]}
        />
      );

      // Curated tab image keeps distinct authored altText
      const curatedImg = screen.getByTestId('photo-thumbnail-0').querySelector('img');
      expect(curatedImg).toHaveAttribute('alt', 'Couple walking along a sunlit vineyard path at dusk');

      // Switch to Guest Uploads tab
      fireEvent.click(screen.getByTestId('tab-guest'));

      const guestThumb = screen.getByTestId('photo-thumbnail-0');
      const guestImg = guestThumb.querySelector('img');
      expect(guestImg).toHaveAttribute('alt', 'Guests holding lit sparklers forming a glowing arch');
      expect(guestThumb).toHaveAttribute('aria-label', 'View Sparkler Exit, shared by Aunt Clara');
      expect(screen.getByTestId('download-photo-card-0')).toHaveAttribute(
        'aria-label',
        'Save Sparkler Exit, shared by Aunt Clara'
      );
      expect(screen.getByText('Shared by Aunt Clara')).toBeInTheDocument();

      // Open Overlay lightbox and verify distinct altText + uploaderName in counter and Save link
      fireEvent.click(guestThumb);
      const dialog = screen.getByRole('dialog');
      expect(dialog.querySelector('img')).toHaveAttribute(
        'alt',
        'Guests holding lit sparklers forming a glowing arch'
      );
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent(
        /1 \/ 1.*Sparkler Exit, shared by Aunt Clara/i
      );
      expect(screen.getByTestId('lightbox-download-btn')).toHaveAttribute(
        'aria-label',
        'Save Sparkler Exit, shared by Aunt Clara'
      );
    });

    it('keeps Overlay lightbox anchored on the same photo URL when a 30s poll prepends photos, and closes with inert cleanup and focus handoff when the active slide is removed', async () => {
      jest.useFakeTimers();
      let resolveEvictionFetch: ((value: Response) => void) | null = null;
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        // Poll 1: prepend a newer approved guest photo
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            success: true,
            photos: [
              {
                id: 'guest-new',
                url: '/uploads/guest-new.jpg',
                title: 'Bouquet Toss',
                uploaderName: 'Sam',
                isGuestUpload: true,
                createdAt: '2026-06-20T22:05:00.000Z',
                updatedAt: '2026-06-20T22:05:00.000Z',
              },
            ],
            activeIds: ['guest-new', 'guest-1', 'guest-2'],
          }),
        } as unknown as Response)
        // Poll 2: controllable fetch removing the currently open slide ('guest-1')
        .mockImplementationOnce(
          () =>
            new Promise<Response>((resolve) => {
              resolveEvictionFetch = resolve;
            })
        );

      try {
        render(
          <PhotoGalleryClient
            defaultTab="guest"
            initialPhotos={[
              {
                id: 'guest-1',
                url: '/uploads/guest-1.jpg',
                title: 'Cake Cutting',
                uploaderName: 'Maya',
                isGuestUpload: true,
                category: 'guest',
                createdAt: '2026-06-20T22:00:00.000Z',
                updatedAt: '2026-06-20T22:00:00.000Z',
              },
              {
                id: 'guest-2',
                url: '/uploads/guest-2.jpg',
                title: 'Dance Floor',
                uploaderName: 'Leo',
                isGuestUpload: true,
                category: 'guest',
                createdAt: '2026-06-20T21:55:00.000Z',
                updatedAt: '2026-06-20T21:55:00.000Z',
              },
            ]}
          />
        );

        // Open lightbox on guest-1 (slide 1 / 2)
        fireEvent.click(screen.getByTestId('photo-thumbnail-0'));
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('1 / 2');
        expect(screen.getByRole('dialog').querySelector('img')).toHaveAttribute(
          'src',
          '/uploads/guest-1.jpg'
        );

        // Poll 1 (30s): guest-new prepended -> slide stays on guest-1 and counter updates to 2 / 3
        await act(async () => {
          await jest.advanceTimersByTimeAsync(30_000);
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(fetchSpy).toHaveBeenNthCalledWith(
          1,
          expect.stringContaining('/api/photos?since='),
          expect.objectContaining({ cache: 'no-store', credentials: 'same-origin' })
        );
        await waitFor(() => {
          expect(screen.getByTestId('photo-thumbnail-0')).toHaveAttribute(
            'aria-label',
            'View Bouquet Toss, shared by Sam'
          );
          expect(screen.getByTestId('photo-thumbnail-1')).toHaveAttribute(
            'aria-label',
            'View Cake Cutting, shared by Maya'
          );
          expect(screen.getByTestId('photo-thumbnail-2')).toHaveAttribute(
            'aria-label',
            'View Dance Floor, shared by Leo'
          );
          expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('2 / 3');
        });
        expect(screen.getByRole('dialog').querySelector('img')).toHaveAttribute(
          'src',
          '/uploads/guest-1.jpg'
        );

        // Poll 2 (30s): trigger second poll, restore real timers before resolving eviction so
        // framer-motion's rAF exit transition completes deterministically, then verify Overlay closes,
        // inert clears, and focus hands off
        await act(async () => {
          await jest.advanceTimersByTimeAsync(30_000);
        });
        expect(fetchSpy).toHaveBeenCalledTimes(2);
        expect(fetchSpy).toHaveBeenNthCalledWith(
          2,
          expect.stringContaining('/api/photos?since='),
          expect.objectContaining({ cache: 'no-store', credentials: 'same-origin' })
        );

        jest.useRealTimers();

        await act(async () => {
          resolveEvictionFetch?.({
            ok: true,
            json: async () => ({
              success: true,
              photos: [],
              activeIds: ['guest-new', 'guest-2'],
            }),
          } as unknown as Response);
        });

        await waitFor(() => {
          expect(screen.getByTestId('photo-thumbnail-0')).toHaveAttribute(
            'aria-label',
            'View Bouquet Toss, shared by Sam'
          );
          expect(screen.getByTestId('photo-thumbnail-1')).toHaveAttribute(
            'aria-label',
            'View Dance Floor, shared by Leo'
          );
          expect(screen.queryByTestId('photo-thumbnail-2')).not.toBeInTheDocument();
        });

        await waitFor(() => {
          expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        });
        expect(document.querySelector('[inert]')).toBeNull();
        expect(document.activeElement).not.toBe(document.body);
        expect(document.activeElement?.isConnected).toBe(true);
      } finally {
        fetchSpy.mockRestore();
        jest.useRealTimers();
      }
    });
  });

  it('renders 24x24px label-wrapped admin checkboxes in curated and guest grids that toggle selection without opening the lightbox', async () => {
    const { container } = render(
      <PhotoGalleryClient
        isAdmin={true}
        initialPhotos={[
          {
            id: '11111111-1111-4111-8111-111111111111',
            url: '/uploads/curated-1.jpg',
            title: 'Ceremony Vows',
            category: 'curated',
          },
          {
            id: '22222222-2222-4222-8222-222222222222',
            url: '/uploads/guest-1.jpg',
            title: 'Reception Toast',
            isGuestUpload: true,
            category: 'guest',
          },
        ]}
      />
    );

    const curatedCheckbox = screen.getByTestId('photo-checkbox-0');
    expect(curatedCheckbox).toHaveClass('w-6', 'h-6');
    expect(curatedCheckbox).toHaveAttribute('aria-label', 'Select Ceremony Vows');

    const curatedLabel = curatedCheckbox.closest('label');
    expect(curatedLabel).not.toBeNull();
    expect(curatedLabel).toHaveClass('p-1', 'min-w-8', 'min-h-8');

    fireEvent.click(curatedLabel!);
    expect(curatedCheckbox).toBeChecked();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Guest/i }));

    const guestCheckbox = screen.getByTestId('photo-checkbox-0');
    expect(guestCheckbox).toHaveClass('w-6', 'h-6');
    expect(guestCheckbox).toHaveAttribute('aria-label', 'Select Reception Toast');

    const guestLabel = guestCheckbox.closest('label');
    expect(guestLabel).not.toBeNull();
    expect(guestLabel).toHaveClass('p-1', 'min-w-8', 'min-h-8');

    fireEvent.click(guestLabel!);
    expect(guestCheckbox).toBeChecked();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    expect(await axe(container)).toHaveNoViolations();
  });

  describe('Dynamic split, sticky guest-tab gating, and intent prefetch', () => {
    it('loads GuestPhotoDropzone behind next/dynamic with ssr: false, type-only static imports, accessible loading status, and idempotent preload helpers', () => {
      const clientSource = fs.readFileSync(
        path.join(process.cwd(), 'src/components/photos/PhotoGalleryClient.tsx'),
        'utf8'
      );

      expect(clientSource).toContain("import dynamic from 'next/dynamic'");
      expect(clientSource).toContain("import('./GuestPhotoDropzone')");
      expect(clientSource).toMatch(/ssr:\s*false/);
      expect(clientSource).toContain('role="status"');
      expect(clientSource).toContain('aria-live="polite"');

      const staticRuntimeImportSpecifiers = Array.from(
        clientSource.matchAll(/^\s*import\s+(?!type\b)[\s\S]*?\sfrom\s+['"]([^'"]+)['"]/gm),
        (match) => match[1]
      );
      for (const specifier of staticRuntimeImportSpecifiers) {
        expect(specifier).not.toContain('GuestPhotoDropzone');
        expect(specifier).not.toContain('UploadStatus');
      }

      expect(clientSource).toContain('function preloadGuestPhotoDropzone()');
      expect(clientSource).toMatch(
        /\.catch\(\(\) => \{\s*hasPrefetchedGuestPhotoDropzone = false;\s*\}\)/
      );
      expect(clientSource).toContain('onPointerEnter: preloadGuestPhotoDropzone');
      expect(clientSource).toContain('onMouseEnter: preloadGuestPhotoDropzone');
      expect(clientSource).toContain('onFocus: preloadGuestPhotoDropzone');
      expect(clientSource).toContain('onPointerEnter={preloadGuestPhotoDropzone}');
      expect(clientSource).toContain('onMouseEnter={preloadGuestPhotoDropzone}');
      expect(clientSource).toContain('onFocus={preloadGuestPhotoDropzone}');
    });

    it('defers mounting GuestPhotoDropzone and skips localStorage pending receipt reads on default curated tab until Guest Uploads is activated, then keeps it mounted across tab switches', async () => {
      window.localStorage.setItem(
        'wedding_guest_pending_uploads_v1',
        JSON.stringify([
          {
            id: 'deferred-receipt-1',
            nodeId: 'deferred-node-1',
            mediaId: 'deferred-media-1',
            filename: 'deferred.jpg',
            size: 1024,
            formatLabel: 'JPEG',
            isHeic: false,
            createdAt: '2026-06-20T21:00:00.000Z',
          },
        ])
      );

      const getItemSpy = jest.spyOn(Storage.prototype, 'getItem');
      try {
        render(
          <PhotoGalleryClient
            defaultTab="curated"
            initialPhotos={[
              {
                id: 'curated-1',
                url: '/uploads/curated-1.jpg',
                title: 'Curated Shot',
                category: 'curated',
              },
            ]}
          />
        );

        // #tabpanel-guest stays in the DOM with hidden attribute for aria-controls integrity
        const guestPanel = document.getElementById('tabpanel-guest');
        expect(guestPanel).toBeInTheDocument();
        expect(guestPanel).toHaveAttribute('role', 'tabpanel');
        expect(guestPanel).toHaveAttribute('aria-labelledby', 'tab-guest');
        expect(guestPanel).toHaveAttribute('hidden');

        // GuestPhotoDropzone is NOT mounted and did NOT read pending receipts from localStorage
        expect(screen.queryByTestId('guest-photo-dropzone')).not.toBeInTheDocument();
        expect(
          getItemSpy.mock.calls.some(([key]) => key === 'wedding_guest_pending_uploads_v1')
        ).toBe(false);

        // Hover/focus preloading does not switch tabs or mount the dropzone prematurely
        const curatedCta = screen.getByTestId('curated-upload-cta');
        const guestTab = screen.getByTestId('tab-guest');
        fireEvent.pointerEnter(curatedCta);
        fireEvent.mouseEnter(curatedCta);
        fireEvent.focus(curatedCta);
        fireEvent.pointerEnter(guestTab);
        fireEvent.mouseEnter(guestTab);
        fireEvent.focus(guestTab);
        expect(screen.getByTestId('tab-curated')).toHaveAttribute('aria-selected', 'true');
        expect(screen.queryByTestId('guest-photo-dropzone')).not.toBeInTheDocument();

        // Activating Guest Uploads mounts GuestPhotoDropzone and runs its localStorage receipt hydration
        fireEvent.click(guestTab);

        expect(await screen.findByTestId('guest-photo-dropzone')).toBeInTheDocument();
        await waitFor(() => {
          expect(
            getItemSpy.mock.calls.some(([key]) => key === 'wedding_guest_pending_uploads_v1')
          ).toBe(true);
        });

        // Switching back to Curated keeps GuestPhotoDropzone mounted inside hidden #tabpanel-guest
        fireEvent.click(screen.getByTestId('tab-curated'));
        expect(guestPanel).toHaveAttribute('hidden');
        expect(screen.getByTestId('guest-photo-dropzone')).toBeInTheDocument();
      } finally {
        getItemSpy.mockRestore();
      }
    });

    it('sends If-None-Match on incremental polls and preserves existing photos on 304 Not Modified', async () => {
      jest.useFakeTimers();
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: new Headers({ ETag: 'W/"gallery-etag-1"' }),
          json: async () => ({
            success: true,
            photos: [],
            activeIds: ['curated-1'],
          }),
        } as unknown as Response)
        .mockResolvedValueOnce({
          ok: false,
          status: 304,
          headers: new Headers({ ETag: 'W/"gallery-etag-1"' }),
          json: async () => {
            throw new Error('304 responses must not be JSON-parsed');
          },
        } as unknown as Response);

      try {
        render(
          <PhotoGalleryClient
            initialPhotos={[
              {
                id: 'curated-1',
                url: 'https://example.com/curated-1.jpg',
                title: 'Ceremony Kiss',
                createdAt: '2026-06-20T18:00:00.000Z',
                updatedAt: '2026-06-20T18:00:00.000Z',
              },
            ]}
          />
        );

        // First 30s poll receives 200 OK with ETag
        await act(async () => {
          await jest.advanceTimersByTimeAsync(30_000);
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);

        // Second 30s poll sends If-None-Match and handles 304 without clearing photos
        await act(async () => {
          await jest.advanceTimersByTimeAsync(30_000);
        });
        expect(fetchSpy).toHaveBeenCalledTimes(2);
        expect(fetchSpy).toHaveBeenNthCalledWith(
          2,
          `/api/photos?since=${encodeURIComponent('2026-06-20T18:00:00.000Z')}&includeQr=false`,
          expect.objectContaining({
            credentials: 'same-origin',
            headers: { 'If-None-Match': 'W/"gallery-etag-1"' },
          })
        );
        expect(screen.getByTestId('photo-thumbnail-0')).toHaveAttribute(
          'aria-label',
          'View Ceremony Kiss'
        );
      } finally {
        fetchSpy.mockRestore();
        jest.useRealTimers();
      }
    });
  });

  it('wraps 500-character guest captions inside a wider scrollable lightbox overlay without single-line truncation', () => {
    const longCaption =
      'What an unforgettable celebration under the garden string lights! '.repeat(7) +
      'Wishing you both a lifetime of joy, laughter, and adventures together.';
    expect(longCaption.length).toBeGreaterThanOrEqual(450);
    expect(longCaption.length).toBeLessThanOrEqual(550);

    render(
      <PhotoGalleryClient
        initialPhotos={[
          {
            id: 'guest-long-caption-1',
            url: '/uploads/photos/garden-lights.jpg',
            caption: longCaption,
            uploaderName: 'Aunt Clara',
            isGuestUpload: true,
          },
        ]}
      />
    );

    fireEvent.click(screen.getByTestId('photo-thumbnail-0'));

    const captionContainer = screen.getByTestId('lightbox-caption');
    expect(captionContainer).toHaveClass('max-w-2xl');
    expect(captionContainer).toHaveClass('max-h-28');
    expect(captionContainer).toHaveClass('overflow-y-auto');
    expect(captionContainer).toHaveClass('pointer-events-auto');
    expect(captionContainer).not.toHaveClass('max-w-md');
    expect(captionContainer).not.toHaveClass('pointer-events-none');

    const primaryCaptionEl = captionContainer.querySelector('p');
    expect(primaryCaptionEl).not.toBeNull();
    expect(primaryCaptionEl).toHaveTextContent(longCaption);
    expect(primaryCaptionEl).toHaveClass('break-words');
    expect(primaryCaptionEl).not.toHaveClass('truncate');
    expect(screen.getByTestId('lightbox-uploader')).toHaveTextContent('Shared by Aunt Clara');
  });

  describe('Progressive cursor pagination, lazy images, and paginated polling', () => {
    it('loads subsequent pages via Load More button and VisibilitySentinel without duplicates, and fetches unloaded tab on switch', async () => {
      const observers: Array<{ callback: IntersectionObserverCallback }> = [];
      const originalIO = global.IntersectionObserver;
      global.IntersectionObserver = jest.fn((callback: IntersectionObserverCallback) => {
        observers.push({ callback });
        return {
          observe: jest.fn(),
          unobserve: jest.fn(),
          disconnect: jest.fn(),
          root: null,
          rootMargin: '0px',
          thresholds: [],
          takeRecords: () => [],
        };
      }) as unknown as typeof IntersectionObserver;

      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            success: true,
            photos: [
              // Duplicate of curated-2 should be deduplicated
              {
                id: 'curated-2',
                url: '/uploads/c2.jpg',
                title: 'Curated 2',
                createdAt: '2026-06-20T18:02:00.000Z',
              },
              {
                id: 'curated-3',
                url: '/uploads/c3.jpg',
                title: 'Curated 3',
                createdAt: '2026-06-20T18:01:00.000Z',
              },
            ],
            nextCursor: 'cursor-page-2',
            hasMore: true,
            counts: { curated: 4, guest: 2 },
          }),
        } as unknown as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            success: true,
            photos: [
              {
                id: 'curated-4',
                url: '/uploads/c4.jpg',
                title: 'Curated 4',
                createdAt: '2026-06-20T18:00:00.000Z',
              },
            ],
            nextCursor: null,
            hasMore: false,
            counts: { curated: 4, guest: 2 },
          }),
        } as unknown as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            success: true,
            photos: [
              {
                id: 'guest-1',
                url: '/uploads/g1.jpg',
                title: 'Guest 1',
                isGuestUpload: true,
                createdAt: '2026-06-20T19:00:00.000Z',
              },
              {
                id: 'guest-2',
                url: '/uploads/g2.jpg',
                title: 'Guest 2',
                isGuestUpload: true,
                createdAt: '2026-06-20T18:59:00.000Z',
              },
            ],
            nextCursor: null,
            hasMore: false,
            counts: { curated: 4, guest: 2 },
          }),
        } as unknown as Response);

      try {
        render(
          <PhotoGalleryClient
            defaultTab="curated"
            initialPhotos={[
              {
                id: 'curated-1',
                url: '/uploads/c1.jpg',
                title: 'Curated 1',
                category: 'curated',
                createdAt: '2026-06-20T18:03:00.000Z',
              },
              {
                id: 'curated-2',
                url: '/uploads/c2.jpg',
                title: 'Curated 2',
                category: 'curated',
                createdAt: '2026-06-20T18:02:00.000Z',
              },
            ]}
            initialCounts={{ curated: 4, guest: 2 }}
            initialPagination={{
              curated: { nextCursor: 'cursor-page-1', hasMore: true, loaded: true },
              guest: { nextCursor: null, hasMore: true, loaded: false },
            }}
          />
        );

        // Exact tab badge counts reflect totals even when only first page is loaded
        expect(screen.getByTestId('tab-curated')).toHaveTextContent('4');
        expect(screen.getByTestId('tab-guest')).toHaveTextContent('2');

        // Click Load More button -> fetches page 2 with cursor and deduplicates curated-2
        fireEvent.click(screen.getByTestId('load-more-photos-btn'));

        await waitFor(() => {
          expect(screen.getByTestId('photo-thumbnail-2')).toBeInTheDocument();
        });
        expect(screen.queryByTestId('photo-thumbnail-3')).not.toBeInTheDocument();
        expect(fetchSpy).toHaveBeenNthCalledWith(
          1,
          '/api/photos?category=curated&limit=24&includeQr=false&cursor=cursor-page-1',
          expect.objectContaining({ cache: 'no-store' })
        );

        // Trigger VisibilitySentinel intersection -> fetches final page
        const latestObserver = observers[observers.length - 1];
        act(() => {
          latestObserver.callback(
            [{ isIntersecting: true } as IntersectionObserverEntry],
            {} as IntersectionObserver
          );
        });

        await waitFor(() => {
          expect(screen.getByTestId('photo-thumbnail-3')).toBeInTheDocument();
        });
        expect(screen.queryByTestId('load-more-photos-btn')).not.toBeInTheDocument();

        // Switch to unloaded guest tab -> unmounts curated grid and fetches guest first page
        fireEvent.click(screen.getByTestId('tab-guest'));
        expect(screen.queryByTestId('curated-photos-grid')).not.toBeInTheDocument();

        await waitFor(() => {
          expect(screen.getByTestId('guest-photos-grid')).toBeInTheDocument();
        });
        expect(fetchSpy).toHaveBeenNthCalledWith(
          3,
          '/api/photos?category=guest&limit=24&includeQr=false',
          expect.objectContaining({ cache: 'no-store' })
        );
        expect(screen.getByTestId('photo-thumbnail-0')).toBeInTheDocument();
        expect(screen.getByTestId('photo-thumbnail-1')).toBeInTheDocument();
      } finally {
        fetchSpy.mockRestore();
        global.IntersectionObserver = originalIO;
      }
    });

    it('sets loading="lazy" and decoding="async" on non-priority tiles while keeping initial priority tiles eager', () => {
      const sixPhotos = Array.from({ length: 6 }, (_, i) => ({
        id: `curated-${i + 1}`,
        url: `/uploads/c-${i + 1}.jpg`,
        title: `Curated ${i + 1}`,
        category: 'curated' as const,
      }));

      render(<PhotoGalleryClient initialPhotos={sixPhotos} defaultTab="curated" />);

      const firstImg = screen.getByTestId('photo-thumbnail-0').querySelector('img');
      const fifthImg = screen.getByTestId('photo-thumbnail-4').querySelector('img');
      expect(firstImg).not.toHaveAttribute('loading', 'lazy');
      expect(fifthImg).toHaveAttribute('loading', 'lazy');
      expect(fifthImg).toHaveAttribute('decoding', 'async');
    });

    it('reconciles paginated since polls without dropping loaded pages or triggering an unbounded resync', async () => {
      jest.useFakeTimers();
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ ETag: 'W/"paginated-etag-1"' }),
        json: async () => ({
          success: true,
          photos: [
            {
              id: 'curated-new',
              url: '/uploads/c-new.jpg',
              title: 'Newly Approved',
              createdAt: '2026-06-20T18:10:00.000Z',
              updatedAt: '2026-06-20T18:10:00.000Z',
            },
          ],
          // activeIds includes curated-unloaded-99 from a later page and drops curated-2 (moderated)
          activeIds: ['curated-new', 'curated-1', 'curated-unloaded-99'],
          counts: { curated: 3, guest: 0 },
        }),
      } as unknown as Response);

      try {
        render(
          <PhotoGalleryClient
            defaultTab="curated"
            initialPhotos={[
              {
                id: 'curated-1',
                url: '/uploads/c1.jpg',
                title: 'Curated 1',
                category: 'curated',
                createdAt: '2026-06-20T18:05:00.000Z',
                updatedAt: '2026-06-20T18:05:00.000Z',
              },
              {
                id: 'curated-2',
                url: '/uploads/c2.jpg',
                title: 'Curated 2',
                category: 'curated',
                createdAt: '2026-06-20T18:04:00.000Z',
                updatedAt: '2026-06-20T18:04:00.000Z',
              },
            ]}
            initialCounts={{ curated: 3, guest: 0 }}
            initialPagination={{
              curated: { nextCursor: 'cursor-1', hasMore: true, loaded: true },
              guest: { nextCursor: null, hasMore: false, loaded: true },
            }}
          />
        );

        await act(async () => {
          jest.advanceTimersByTime(30_000);
        });

        await waitFor(() => {
          expect(screen.getByRole('button', { name: /View Newly Approved/i })).toBeInTheDocument();
        });
        expect(screen.getByRole('button', { name: /View Curated 1/i })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /View Curated 2/i })).not.toBeInTheDocument();
        // Crucially, only 1 poll request was made (no unbounded resync for curated-unloaded-99)
        expect(fetchSpy).toHaveBeenCalledTimes(1);
      } finally {
        fetchSpy.mockRestore();
        jest.useRealTimers();
      }
    });

    it('increments serverCounts.guest on auto-approved upload and deduplicates repeat uploads', async () => {
      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            success: true,
            data: [
              {
                id: 'media-auto-1',
                nodeId: 'node-auto-1',
                url: '/uploads/guest-auto-1.jpg',
                altText: 'Sparkler Dance',
                status: 'APPROVED',
                isVisible: true,
              },
            ],
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            success: true,
            data: [
              {
                id: 'media-auto-1',
                nodeId: 'node-auto-1',
                url: '/uploads/guest-auto-1.jpg',
                altText: 'Sparkler Dance',
                status: 'APPROVED',
                isVisible: true,
              },
            ],
          }),
        });

      render(
        <PhotoGalleryClient
          defaultTab="guest"
          initialPhotos={[
            {
              id: 'guest-existing-1',
              url: '/uploads/guest-existing-1.jpg',
              title: 'Existing Guest',
              category: 'guest',
              isGuestUpload: true,
            },
          ]}
          initialCounts={{ curated: 2, guest: 5 }}
          initialPagination={{
            curated: { nextCursor: null, hasMore: true, loaded: false },
            guest: { nextCursor: 'guest-cursor-1', hasMore: true, loaded: true },
          }}
        />
      );

      expect(screen.getByTestId('tab-guest')).toHaveTextContent('5');

      const fileInput = screen.getByTestId('guest-photo-file-input');
      fireEvent.change(fileInput, {
        target: { files: [new File(['img1'], 'sparkler.jpg', { type: 'image/jpeg' })] },
      });
      fireEvent.click(screen.getByTestId('confirm-upload-btn'));

      await waitFor(() => {
        expect(screen.getByTestId('tab-guest')).toHaveTextContent('6');
      });

      // Duplicate upload with same nodeId/url must not double-increment serverCounts.guest
      fireEvent.change(fileInput, {
        target: { files: [new File(['img1-dup'], 'sparkler-dup.jpg', { type: 'image/jpeg' })] },
      });
      fireEvent.click(screen.getByTestId('confirm-upload-btn'));

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledTimes(2);
      });
      expect(screen.getByTestId('tab-guest')).toHaveTextContent('6');
    });

    it('tracks in-flight pagination per tab so switching to an unloaded tab while another tab is loading does not strand it empty', async () => {
      let resolveCuratedLoadMore!: (value: Response) => void;
      const curatedDeferred = new Promise<Response>((resolve) => {
        resolveCuratedLoadMore = resolve;
      });

      const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation((input) => {
        const url = String(input);
        if (url.includes('category=curated')) {
          return curatedDeferred;
        }
        if (url.includes('category=guest')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              success: true,
              photos: [
                {
                  id: 'guest-1',
                  url: '/uploads/g1.jpg',
                  title: 'Guest One',
                  isGuestUpload: true,
                  createdAt: '2026-06-20T19:00:00.000Z',
                },
              ],
              nextCursor: null,
              hasMore: false,
              counts: { curated: 4, guest: 1 },
            }),
          } as unknown as Response);
        }
        return Promise.reject(new Error(`Unexpected fetch URL: ${url}`));
      });

      try {
        render(
          <PhotoGalleryClient
            defaultTab="curated"
            initialPhotos={[
              {
                id: 'curated-1',
                url: '/uploads/c1.jpg',
                title: 'Curated 1',
                category: 'curated',
                createdAt: '2026-06-20T18:03:00.000Z',
              },
            ]}
            initialCounts={{ curated: 4, guest: 1 }}
            initialPagination={{
              curated: { nextCursor: 'cursor-c1', hasMore: true, loaded: true },
              guest: { nextCursor: null, hasMore: true, loaded: false },
            }}
          />
        );

        // Trigger load-more on curated (remains in-flight)
        fireEvent.click(screen.getByTestId('load-more-photos-btn'));
        expect(fetchSpy).toHaveBeenCalledWith(
          '/api/photos?category=curated&limit=24&includeQr=false&cursor=cursor-c1',
          expect.objectContaining({ cache: 'no-store' })
        );

        // Immediately switch to unloaded guest tab while curated fetch is still pending
        fireEvent.click(screen.getByTestId('tab-guest'));

        // Guest tab must fetch and render immediately without waiting for or being blocked by curated
        await waitFor(() => {
          expect(screen.getByTestId('guest-photos-grid')).toBeInTheDocument();
        });
        expect(screen.getByRole('button', { name: /View Guest One/i })).toBeInTheDocument();
        expect(fetchSpy).toHaveBeenCalledWith(
          '/api/photos?category=guest&limit=24&includeQr=false',
          expect.objectContaining({ cache: 'no-store' })
        );

        // Resolve the in-flight curated request cleanly
        await act(async () => {
          resolveCuratedLoadMore({
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              success: true,
              photos: [
                {
                  id: 'curated-2',
                  url: '/uploads/c2.jpg',
                  title: 'Curated 2',
                  createdAt: '2026-06-20T18:02:00.000Z',
                },
              ],
              nextCursor: null,
              hasMore: false,
              counts: { curated: 2, guest: 1 },
            }),
          } as unknown as Response);
        });
      } finally {
        fetchSpy.mockRestore();
      }
    });
  });

  describe('Tab Error Recovery and Progressive Lightbox Pagination', () => {
    it.each([
      {
        label: 'HTTP 500 response',
        setupFailure: (spy: jest.SpyInstance) => {
          spy.mockResolvedValueOnce({
            ok: false,
            status: 500,
            headers: new Headers(),
            json: async () => ({ error: 'Internal Server Error' }),
          } as unknown as Response);
        },
      },
      {
        label: 'malformed JSON payload',
        setupFailure: (spy: jest.SpyInstance) => {
          spy.mockResolvedValueOnce({
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ success: true, unexpected: 'shape' }),
          } as unknown as Response);
        },
      },
      {
        label: 'thrown network error',
        setupFailure: (spy: jest.SpyInstance) => {
          spy.mockRejectedValueOnce(new Error('Network offline'));
        },
      },
    ])(
      'shows accessible inline error panel with Try Again button and error toast on initial guest tab $label, then recovers on retry',
      async ({ setupFailure }) => {
        const fetchSpy = jest.spyOn(global, 'fetch');
        setupFailure(fetchSpy);
        fetchSpy.mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            success: true,
            photos: [
              {
                id: 'guest-1',
                url: '/uploads/guest-1.jpg',
                title: 'Guest Toast',
                isGuestUpload: true,
                createdAt: '2026-06-20T20:00:00.000Z',
              },
            ],
            nextCursor: null,
            hasMore: false,
            counts: { curated: 1, guest: 1 },
          }),
        } as unknown as Response);

        try {
          const { container } = render(
            <ToastProvider>
              <PhotoGalleryClient
                defaultTab="curated"
                initialPhotos={[
                  {
                    id: 'curated-1',
                    url: '/uploads/curated-1.jpg',
                    title: 'Curated Photo 1',
                    category: 'curated',
                  },
                ]}
                initialCounts={{ curated: 1, guest: 48 }}
                initialPagination={{
                  curated: { nextCursor: null, hasMore: false, loaded: true },
                  guest: { nextCursor: null, hasMore: true, loaded: false },
                }}
              />
            </ToastProvider>
          );

          fireEvent.click(screen.getByTestId('tab-guest'));

          const errorPanel = await screen.findByTestId('guest-photos-error-state');
          expect(errorPanel).toHaveAttribute('role', 'alert');
          expect(errorPanel).toHaveTextContent('Could not load guest photos');
          expect(screen.queryByTestId('guest-photos-empty-state')).not.toBeInTheDocument();
          expect(screen.queryByText('No guest photos yet')).not.toBeInTheDocument();

          // Error toast is also triggered
          const alerts = screen.getAllByRole('alert');
          expect(alerts.some((el) => /could not load guest photos/i.test(el.textContent || ''))).toBe(
            true
          );

          // Switching away and back does not auto-retry in a loop
          fireEvent.click(screen.getByTestId('tab-curated'));
          fireEvent.click(screen.getByTestId('tab-guest'));
          expect(fetchSpy).toHaveBeenCalledTimes(1);

          // Accessibility check on the inline error state
          const results = await axe(container);
          expect(results).toHaveNoViolations();

          // Clicking Try Again clears the error and loads the guest grid
          fireEvent.click(screen.getByTestId('retry-tab-load-btn'));

          await waitFor(() => {
            expect(screen.getByTestId('guest-photos-grid')).toBeInTheDocument();
          });
          expect(screen.queryByTestId('guest-photos-error-state')).not.toBeInTheDocument();
          expect(screen.getByRole('button', { name: /View Guest Toast/i })).toBeInTheDocument();
          expect(fetchSpy).toHaveBeenCalledTimes(2);
        } finally {
          fetchSpy.mockRestore();
        }
      }
    );

    it('renders curated tab inline error recovery panel instead of empty state when initial curated tab load fails', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce({
          ok: false,
          status: 500,
          headers: new Headers(),
          json: async () => ({ error: 'Server error' }),
        } as unknown as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            success: true,
            photos: [
              {
                id: 'curated-1',
                url: '/uploads/curated-1.jpg',
                title: 'First Dance',
                category: 'curated',
              },
            ],
            nextCursor: null,
            hasMore: false,
            counts: { curated: 1, guest: 1 },
          }),
        } as unknown as Response);

      try {
        render(
          <PhotoGalleryClient
            defaultTab="guest"
            initialPhotos={[
              {
                id: 'guest-1',
                url: '/uploads/guest-1.jpg',
                title: 'Guest 1',
                category: 'guest',
                isGuestUpload: true,
              },
            ]}
            initialCounts={{ curated: 12, guest: 1 }}
            initialPagination={{
              curated: { nextCursor: null, hasMore: true, loaded: false },
              guest: { nextCursor: null, hasMore: false, loaded: true },
            }}
          />
        );

        fireEvent.click(screen.getByTestId('tab-curated'));

        const errorPanel = await screen.findByTestId('curated-photos-error-state');
        expect(errorPanel).toHaveAttribute('role', 'alert');
        expect(errorPanel).toHaveTextContent('Could not load curated photos');
        expect(screen.queryByTestId('curated-photos-empty-state')).not.toBeInTheDocument();

        fireEvent.click(screen.getByTestId('retry-tab-load-btn'));
        await waitFor(() => {
          expect(screen.getByTestId('curated-photos-grid')).toBeInTheDocument();
        });
        expect(screen.getByRole('button', { name: /View First Dance/i })).toBeInTheDocument();
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('keeps loaded tiles visible, pauses VisibilitySentinel, and shows Retry Loading More when an append fetch fails', async () => {
      const observers: Array<{
        callback: IntersectionObserverCallback;
        disconnect: jest.Mock;
        options?: IntersectionObserverInit;
      }> = [];
      const originalIO = global.IntersectionObserver;
      global.IntersectionObserver = jest.fn(
        (callback: IntersectionObserverCallback, options?: IntersectionObserverInit) => {
          const disconnect = jest.fn();
          observers.push({ callback, disconnect, options });
          return {
            observe: jest.fn(),
            unobserve: jest.fn(),
            disconnect,
            root: null,
            rootMargin: options?.rootMargin ?? '0px',
            thresholds: [],
            takeRecords: () => [],
          };
        }
      ) as unknown as typeof IntersectionObserver;

      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce({
          ok: false,
          status: 503,
          headers: new Headers(),
          json: async () => ({ error: 'Unavailable' }),
        } as unknown as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            success: true,
            photos: [
              {
                id: 'curated-3',
                url: '/uploads/c3.jpg',
                title: 'Curated 3',
                category: 'curated',
              },
            ],
            nextCursor: null,
            hasMore: false,
            counts: { curated: 3, guest: 0 },
          }),
        } as unknown as Response);

      try {
        const { container } = render(
          <ToastProvider>
            <PhotoGalleryClient
              defaultTab="curated"
              initialPhotos={[
                { id: 'curated-1', url: '/uploads/c1.jpg', title: 'Curated 1', category: 'curated' },
                { id: 'curated-2', url: '/uploads/c2.jpg', title: 'Curated 2', category: 'curated' },
              ]}
              initialCounts={{ curated: 3, guest: 0 }}
              initialPagination={{
                curated: { nextCursor: 'cursor-1', hasMore: true, loaded: true },
                guest: { nextCursor: null, hasMore: false, loaded: true },
              }}
            />
          </ToastProvider>
        );

        expect(screen.getByTestId('photos-load-more-sentinel')).toBeInTheDocument();

        // Click Load More Photos -> fails with HTTP 503
        fireEvent.click(screen.getByTestId('load-more-photos-btn'));

        const errorBanner = await screen.findByTestId('photos-load-more-error');
        expect(errorBanner).toHaveAttribute('role', 'alert');
        expect(screen.getByTestId('retry-load-more-btn')).toHaveTextContent('Retry Loading More');

        // Existing tiles remain visible and VisibilitySentinel is unmounted/disconnected
        expect(screen.getByTestId('photo-thumbnail-0')).toBeInTheDocument();
        expect(screen.getByTestId('photo-thumbnail-1')).toBeInTheDocument();
        expect(screen.queryByTestId('photos-load-more-sentinel')).not.toBeInTheDocument();
        const sentinelObserver = observers.find((obs) => obs.options?.rootMargin === '200px');
        expect(sentinelObserver).toBeDefined();
        await waitFor(() => {
          expect(sentinelObserver?.disconnect).toHaveBeenCalled();
        });

        // Accessibility check on populated append error state
        const results = await axe(container);
        expect(results).toHaveNoViolations();

        // Explicit retry succeeds and appends the next page
        fireEvent.click(screen.getByTestId('retry-load-more-btn'));
        await waitFor(() => {
          expect(screen.getByTestId('photo-thumbnail-2')).toBeInTheDocument();
        });
        expect(screen.queryByTestId('photos-load-more-error')).not.toBeInTheDocument();
        expect(fetchSpy).toHaveBeenCalledTimes(2);
      } finally {
        fetchSpy.mockRestore();
        global.IntersectionObserver = originalIO;
      }
    });

    it('displays full 48-photo album count in PhotoLightbox, prefetches near boundary, and auto-advances from photo 24 to photo 25', async () => {
      const firstPagePhotos = Array.from({ length: 24 }, (_, idx) => ({
        id: `curated-${idx + 1}`,
        url: `/uploads/curated-${idx + 1}.jpg`,
        title: `Curated Photo ${idx + 1}`,
        category: 'curated' as const,
      }));
      const secondPagePhotos = Array.from({ length: 24 }, (_, idx) => ({
        id: `curated-${idx + 25}`,
        url: `/uploads/curated-${idx + 25}.jpg`,
        title: `Curated Photo ${idx + 25}`,
        category: 'curated' as const,
      }));

      let resolvePage2!: (value: Response) => void;
      const page2Promise = new Promise<Response>((resolve) => {
        resolvePage2 = resolve;
      });

      const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(() => page2Promise);

      try {
        render(
          <PhotoGalleryClient
            defaultTab="curated"
            initialPhotos={firstPagePhotos}
            initialCounts={{ curated: 48, guest: 0 }}
            initialPagination={{
              curated: { nextCursor: 'cursor-page-2', hasMore: true, loaded: true },
              guest: { nextCursor: null, hasMore: false, loaded: true },
            }}
          />
        );

        // Open photo 1 of 48
        fireEvent.click(screen.getByTestId('photo-thumbnail-0'));
        const counter = screen.getByTestId('lightbox-counter');
        expect(counter).toHaveTextContent('1 / 48');
        expect(counter).toHaveTextContent('Photo 1 of 48: Curated Photo 1');
        expect(fetchSpy).not.toHaveBeenCalled();

        // Preserve PR #1664 accessible lightbox caption region
        const captionRegion = screen.getByTestId('lightbox-caption');
        expect(captionRegion).toHaveAttribute('role', 'region');
        expect(captionRegion).toHaveAttribute('aria-label', 'Photo caption');
        expect(captionRegion).toHaveAttribute('tabindex', '0');
        expect(captionRegion).not.toHaveAttribute('aria-hidden');

        // Close and jump to photo 21 (index 20 -> 3 away from loaded boundary) to trigger prefetch
        fireEvent.click(screen.getByTestId('lightbox-close-btn'));
        fireEvent.click(screen.getByTestId('photo-thumbnail-20'));
        expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('21 / 48');

        await waitFor(() => {
          expect(fetchSpy).toHaveBeenCalledTimes(1);
          expect(fetchSpy).toHaveBeenCalledWith(
            '/api/photos?category=curated&limit=24&includeQr=false&cursor=cursor-page-2',
            expect.objectContaining({ cache: 'no-store' })
          );
        });

        // Advance to photo 24 while page 2 is still in-flight
        const arrowRightEvent = new KeyboardEvent('keydown', {
          key: 'ArrowRight',
          bubbles: true,
          cancelable: true,
        });
        fireEvent(window, arrowRightEvent);
        expect(arrowRightEvent.defaultPrevented).toBe(true);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('24 / 48');

        // Pressing ArrowRight on photo 24 requests auto-advance instead of wrapping to photo 1
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('24 / 48');
        expect(screen.getByTestId('lightbox-loading-more')).toBeInTheDocument();

        // Resolve page 2 -> automatically advances to photo 25 of 48
        await act(async () => {
          resolvePage2({
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              success: true,
              photos: secondPagePhotos,
              nextCursor: null,
              hasMore: false,
              counts: { curated: 48, guest: 0 },
            }),
          } as unknown as Response);
        });

        await waitFor(() => {
          expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('25 / 48');
        });
        expect(screen.getByTestId('lightbox-counter')).toHaveTextContent(
          'Photo 25 of 48: Curated Photo 25'
        );
        expect(screen.getByTestId('lightbox-image')).toHaveAttribute(
          'src',
          '/uploads/curated-25.jpg'
        );
        expect(fetchSpy).toHaveBeenCalledTimes(1);
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('stays on photo 24 and displays an accessible inline Retry banner inside PhotoLightbox when on-demand fetch fails', async () => {
      const firstPagePhotos = Array.from({ length: 24 }, (_, idx) => ({
        id: `curated-${idx + 1}`,
        url: `/uploads/curated-${idx + 1}.jpg`,
        title: `Curated Photo ${idx + 1}`,
        category: 'curated' as const,
      }));

      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce({
          ok: false,
          status: 500,
          headers: new Headers(),
          json: async () => ({ error: 'Database timeout' }),
        } as unknown as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            success: true,
            photos: [
              {
                id: 'curated-25',
                url: '/uploads/curated-25.jpg',
                title: 'Curated Photo 25',
                category: 'curated',
              },
            ],
            nextCursor: null,
            hasMore: false,
            counts: { curated: 25, guest: 0 },
          }),
        } as unknown as Response);

      try {
        const { container } = render(
          <PhotoGalleryClient
            defaultTab="curated"
            initialPhotos={firstPagePhotos}
            initialCounts={{ curated: 25, guest: 0 }}
            initialPagination={{
              curated: { nextCursor: 'cursor-page-2', hasMore: true, loaded: true },
              guest: { nextCursor: null, hasMore: false, loaded: true },
            }}
          />
        );

        // Open photo 24 (index 23) directly -> triggers fetch which fails with HTTP 500
        fireEvent.click(screen.getByTestId('photo-thumbnail-23'));
        expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('24 / 25');

        const errorBanner = await screen.findByTestId('lightbox-load-more-error');
        expect(errorBanner).toHaveAttribute('role', 'alert');
        expect(screen.getByTestId('lightbox-retry-btn')).toHaveTextContent('Retry');
        // Remains on photo 24 and keeps dialog open
        expect(screen.getByRole('dialog', { name: 'Photo Preview' })).toBeInTheDocument();
        expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('24 / 25');

        // Zero axe violations on lightbox with inline error banner
        const results = await axe(container);
        expect(results).toHaveNoViolations();

        // Clicking Retry fetches page 2 and advances directly to photo 25
        fireEvent.click(screen.getByTestId('lightbox-retry-btn'));

        await waitFor(() => {
          expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('25 / 25');
        });
        expect(screen.getByTestId('lightbox-image')).toHaveAttribute(
          'src',
          '/uploads/curated-25.jpg'
        );
        expect(screen.queryByTestId('lightbox-load-more-error')).not.toBeInTheDocument();
        expect(fetchSpy).toHaveBeenCalledTimes(2);
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('deduplicates in-flight prefetch and preserves pending auto-advance across rapid ArrowRight presses at the loaded boundary', async () => {
      const firstPagePhotos = Array.from({ length: 24 }, (_, idx) => ({
        id: `curated-${idx + 1}`,
        url: `/uploads/curated-${idx + 1}.jpg`,
        title: `Curated Photo ${idx + 1}`,
        category: 'curated' as const,
      }));
      const secondPagePhotos = Array.from({ length: 4 }, (_, idx) => ({
        id: `curated-${idx + 25}`,
        url: `/uploads/curated-${idx + 25}.jpg`,
        title: `Curated Photo ${idx + 25}`,
        category: 'curated' as const,
      }));

      let resolvePage2!: (value: Response) => void;
      const page2Promise = new Promise<Response>((resolve) => {
        resolvePage2 = resolve;
      });

      const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(() => page2Promise);

      try {
        render(
          <PhotoGalleryClient
            defaultTab="curated"
            initialPhotos={firstPagePhotos}
            initialCounts={{ curated: 28, guest: 0 }}
            initialPagination={{
              curated: { nextCursor: 'cursor-page-2', hasMore: true, loaded: true },
              guest: { nextCursor: null, hasMore: false, loaded: true },
            }}
          />
        );

        // Open photo 24 directly (triggers boundary prefetch) and immediately fire rapid ArrowRight
        // repeats before page 2 resolves
        fireEvent.click(screen.getByTestId('photo-thumbnail-23'));
        expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('24 / 28');

        fireEvent.keyDown(window, { key: 'ArrowRight' });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        fireEvent.keyDown(window, { key: 'ArrowRight' });

        // Wait a microtask tick to ensure any deduplicated promise handlers settle without clearing pending advance
        await act(async () => {
          await Promise.resolve();
        });

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('24 / 28');
        expect(screen.getByTestId('lightbox-loading-more')).toBeInTheDocument();

        // Resolve the single in-flight page 2 fetch -> auto-advances cleanly to photo 25
        await act(async () => {
          resolvePage2({
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              success: true,
              photos: secondPagePhotos,
              nextCursor: null,
              hasMore: false,
              counts: { curated: 28, guest: 0 },
            }),
          } as unknown as Response);
        });

        await waitFor(() => {
          expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('25 / 28');
        });
        expect(screen.getByTestId('lightbox-image')).toHaveAttribute(
          'src',
          '/uploads/curated-25.jpg'
        );
        expect(fetchSpy).toHaveBeenCalledTimes(1);
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('disables the lightbox Next button when only 1 photo is loaded and hasMore is false even if totalCount > 1', () => {
      render(
        <PhotoGalleryClient
          defaultTab="curated"
          initialPhotos={[
            {
              id: 'curated-only-1',
              url: '/uploads/curated-only-1.jpg',
              title: 'Solo Curated Photo',
              category: 'curated',
            },
          ]}
          initialCounts={{ curated: 5, guest: 0 }}
          initialPagination={{
            curated: { nextCursor: null, hasMore: false, loaded: true },
            guest: { nextCursor: null, hasMore: false, loaded: true },
          }}
        />
      );

      fireEvent.click(screen.getByTestId('photo-thumbnail-0'));
      expect(screen.getByTestId('lightbox-counter')).toHaveTextContent('1 / 5');
      expect(screen.getByTestId('lightbox-next-btn')).toBeDisabled();
      expect(screen.getByTestId('lightbox-prev-btn')).toBeDisabled();
    });

    it('shows loading status instead of flashing an error alert when initially opening an unloaded tab via ?tab=guest', async () => {
      const originalPath = window.location.pathname + window.location.search;
      window.history.pushState({}, '', '/photos?tab=guest');

      let resolveGuestFetch!: (value: Response) => void;
      const guestFetchPromise = new Promise<Response>((resolve) => {
        resolveGuestFetch = resolve;
      });
      const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(() => guestFetchPromise);

      try {
        render(
          <PhotoGalleryClient
            defaultTab="curated"
            initialPhotos={[
              {
                id: 'curated-1',
                url: '/uploads/curated-1.jpg',
                title: 'Curated 1',
                category: 'curated',
              },
            ]}
            initialCounts={{ curated: 1, guest: 3 }}
            initialPagination={{
              curated: { nextCursor: null, hasMore: false, loaded: true },
              guest: { nextCursor: null, hasMore: true, loaded: false },
            }}
          />
        );

        expect(screen.getByTestId('photos-tab-loading')).toHaveAttribute('role', 'status');
        expect(screen.queryByTestId('guest-photos-error-state')).not.toBeInTheDocument();

        await act(async () => {
          resolveGuestFetch({
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              success: true,
              photos: [
                {
                  id: 'guest-1',
                  url: '/uploads/guest-1.jpg',
                  title: 'Guest 1',
                  isGuestUpload: true,
                  category: 'guest',
                },
              ],
              nextCursor: null,
              hasMore: false,
              counts: { curated: 1, guest: 1 },
            }),
          } as unknown as Response);
        });

        await waitFor(() => {
          expect(screen.getByTestId('guest-photos-grid')).toBeInTheDocument();
        });
        expect(screen.queryByTestId('guest-photos-error-state')).not.toBeInTheDocument();
      } finally {
        fetchSpy.mockRestore();
        window.history.pushState({}, '', originalPath || '/');
      }
    });
  });
});
