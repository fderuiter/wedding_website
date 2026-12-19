import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import MediaDashboardPage from '../page';
import { apiClient } from '@/lib/apiClient';

expect.extend(toHaveNoViolations);

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
  }),
}));

jest.mock('@/lib/apiClient', () => ({
  apiClient: {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    patch: jest.fn(),
    delete: jest.fn(),
  },
}));

const mediaImageRenderCounts = new Map<string, number>();

jest.mock('@/components/MediaImage', () => {
  const actual = jest.requireActual<typeof import('@/components/MediaImage')>(
    '@/components/MediaImage'
  );
  const ActualMediaImage = actual.MediaImage;
  const TrackedMediaImage = (props: React.ComponentProps<typeof ActualMediaImage>) => {
    const id = props.media?.id;
    if (id) {
      mediaImageRenderCounts.set(id, (mediaImageRenderCounts.get(id) ?? 0) + 1);
    }
    return <ActualMediaImage {...props} />;
  };
  return {
    ...actual,
    MediaImage: TrackedMediaImage,
  };
});

describe('MediaDashboardPage', () => {
  const mockGet = apiClient.get as jest.MockedFunction<typeof apiClient.get>;
  const mockPost = apiClient.post as jest.MockedFunction<typeof apiClient.post>;
  const mockPut = apiClient.put as jest.MockedFunction<typeof apiClient.put>;
  const mockPatch = apiClient.patch as jest.MockedFunction<typeof apiClient.patch>;
  const mockDelete = apiClient.delete as jest.MockedFunction<typeof apiClient.delete>;

  beforeEach(() => {
    jest.clearAllMocks();
    mediaImageRenderCounts.clear();
  });

  it('renders EmptyState component with action button when media list is empty', async () => {
    mockGet.mockResolvedValueOnce([]);

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByText('No items found')).toBeInTheDocument();
      expect(screen.getByText('No media items available in the library.')).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'Add Media' })).toHaveLength(2);
    });
  });

  it('opens edit form when action button on EmptyState is clicked', async () => {
    mockGet.mockResolvedValueOnce([]);

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByText('No items found')).toBeInTheDocument();
    });

    const addButtons = screen.getAllByRole('button', { name: 'Add Media' });
    fireEvent.click(addButtons[0]);

    expect(screen.getByText('Create Media')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /drag and drop an image file here, or click to browse/i })
    ).toBeInTheDocument();
  });

  it('uploads dropped image, populates URL input and default alt text from filename', async () => {
    mockGet.mockResolvedValueOnce([]);
    mockPost.mockImplementation(async (url) => {
      if (url === '/api/admin/upload') {
        return { url: '/uploads/sample-photo.png' };
      }
      return { id: 'media-1', url: '/uploads/sample-photo.png', altText: 'sample-photo.png' };
    });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByText('No items found')).toBeInTheDocument();
    });

    const addButton = screen.getAllByRole('button', { name: 'Add Media' })[0];
    fireEvent.click(addButton);

    const dropzone = screen.getByRole('button', {
      name: /drag and drop an image file here, or click to browse/i,
    });
    const file = new File(['image bytes'], 'sample-photo.png', { type: 'image/png' });

    fireEvent.drop(dropzone, {
      dataTransfer: {
        files: [file],
      },
    });

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith('/api/admin/upload', expect.any(FormData));
    });

    const urlInput = screen.getByLabelText('Image URL') as HTMLInputElement;
    const altInput = screen.getByLabelText('Alternative Text') as HTMLInputElement;

    await waitFor(() => {
      expect(urlInput.value).toBe('/uploads/sample-photo.png');
      expect(altInput.value).toBe('sample-photo.png');
    });

    // Save the new media item
    const saveButton = screen.getByRole('button', { name: 'Save' });
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith('/api/media', {
        url: '/uploads/sample-photo.png',
        altText: 'sample-photo.png',
        isDecorative: false,
      });
    });
  });

  it('submits publishToGallery=true when saving a local upload marked for gallery display', async () => {
    let saved = false;
    mockGet.mockImplementation(async (url) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        return { data: [], counts: { PENDING: 0, APPROVED: 0, REJECTED: 0 } };
      }
      if (saved) {
        return [
          {
            id: 'media-pub-1',
            url: '/uploads/gallery-vows.jpg',
            altText: 'Ceremony Vows',
            isDecorative: false,
            publishToGallery: true,
          },
        ];
      }
      return [];
    });
    mockPost.mockImplementation(async (url) => {
      if (url === '/api/admin/upload') {
        return { url: '/uploads/gallery-vows.jpg' };
      }
      saved = true;
      return {
        id: 'media-pub-1',
        url: '/uploads/gallery-vows.jpg',
        altText: 'Ceremony Vows',
        isDecorative: false,
        publishToGallery: true,
      };
    });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByText('No items found')).toBeInTheDocument();
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Add Media' })[0]);

    const dropzone = screen.getByRole('button', {
      name: /drag and drop an image file here, or click to browse/i,
    });
    const file = new File(['image bytes'], 'gallery-vows.jpg', { type: 'image/jpeg' });
    fireEvent.drop(dropzone, { dataTransfer: { files: [file] } });

    await waitFor(() => {
      expect((screen.getByLabelText('Image URL') as HTMLInputElement).value).toBe('/uploads/gallery-vows.jpg');
    });

    fireEvent.change(screen.getByLabelText('Alternative Text'), {
      target: { value: 'Ceremony Vows' },
    });
    fireEvent.click(screen.getByTestId('publish-to-gallery-checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith('/api/media', {
        url: '/uploads/gallery-vows.jpg',
        altText: 'Ceremony Vows',
        isDecorative: false,
        publishToGallery: true,
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('gallery-published-badge-media-pub-1')).toBeInTheDocument();
    });
  });

  it('displays inline error message when dropping oversized file in Dropzone', async () => {
    mockGet.mockResolvedValueOnce([]);

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByText('No items found')).toBeInTheDocument();
    });

    const addButton = screen.getAllByRole('button', { name: 'Add Media' })[0];
    fireEvent.click(addButton);

    const dropzone = screen.getByRole('button', {
      name: /drag and drop an image file here, or click to browse/i,
    });
    const hugeFile = new File(['x'.repeat(6 * 1024 * 1024)], 'huge.png', { type: 'image/png' });

    fireEvent.drop(dropzone, {
      dataTransfer: {
        files: [hugeFile],
      },
    });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('File size exceeds 5MB limit');
    });

    expect(mockPost).not.toHaveBeenCalled();
  });

  it('renders media cards and handles editing existing media item', async () => {
    const existingMedia = [
      { id: '1', url: '/uploads/ring.jpg', altText: 'Wedding Ring', isDecorative: false },
    ];
    mockGet.mockResolvedValueOnce(existingMedia);

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByText('/uploads/ring.jpg')).toBeInTheDocument();
      expect(screen.getByText('Wedding Ring')).toBeInTheDocument();
    });

    const editButton = screen.getByRole('button', { name: 'Edit media: Wedding Ring' });
    fireEvent.click(editButton);

    expect(screen.getByText('Edit Media')).toBeInTheDocument();

    const altInput = screen.getByLabelText('Alternative Text') as HTMLInputElement;
    fireEvent.change(altInput, { target: { value: 'Updated Wedding Ring' } });

    mockPut.mockResolvedValueOnce({ ...existingMedia[0], altText: 'Updated Wedding Ring' });

    const saveButton = screen.getByRole('button', { name: 'Save' });
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(mockPut).toHaveBeenCalledWith('/api/media/1', expect.objectContaining({
        altText: 'Updated Wedding Ring',
      }));
    });
  });

  it('handles media deletion via accessible confirmation alertdialog without native confirm', async () => {
    const existingMedia = [
      { id: '1', url: '/uploads/ring.jpg', altText: 'Wedding Ring', isDecorative: false },
    ];
    mockGet.mockResolvedValueOnce(existingMedia);
    mockDelete.mockResolvedValueOnce({});

    const confirmSpy = jest.spyOn(window, 'confirm');

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByText('/uploads/ring.jpg')).toBeInTheDocument();
    });

    const deleteButton = screen.getByRole('button', { name: 'Delete media: Wedding Ring' });
    fireEvent.click(deleteButton);

    const alertDialog = await screen.findByRole('alertdialog');
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();

    // Cancel keeps item without calling delete
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(alertDialog).not.toBeInTheDocument();
    });
    expect(mockDelete).not.toHaveBeenCalled();

    // Trigger again and confirm
    fireEvent.click(deleteButton);
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      expect(mockDelete).toHaveBeenCalledWith('/api/media/1');
    });

    confirmSpy.mockRestore();
  });

  it('requires confirmation warning of permanent deletion before single or batch photo rejection', async () => {
    const pendingItems = [
      { id: 'p1', url: '/uploads/guest1.jpg', title: 'First Dance', createdAt: '2026-06-20T20:00:00Z' },
      { id: 'p2', url: '/uploads/guest2.jpg', title: 'Cake Cutting', createdAt: '2026-06-20T21:00:00Z' },
    ];
    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        return { data: pendingItems, counts: { PENDING: 2, APPROVED: 0, REJECTED: 0 } };
      }
      return [];
    });
    mockPatch.mockResolvedValue({ ok: true });
    mockPost.mockResolvedValue({ ok: true });

    const confirmSpy = jest.spyOn(window, 'confirm');

    render(<MediaDashboardPage />);

    const drawerBtn = await screen.findByTestId('toggle-moderation-drawer');
    await waitFor(() => {
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('2');
    });
    fireEvent.click(drawerBtn);

    // Single photo reject: Cancel aborts API call
    fireEvent.click(screen.getByTestId('reject-photo-p1'));
    const singleDialog = await screen.findByRole('alertdialog');
    expect(singleDialog).toHaveTextContent(/permanently delete/i);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(mockPatch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(mockPatch).not.toHaveBeenCalled();

    // Single photo reject: Confirm calls moderation endpoint
    fireEvent.click(screen.getByTestId('reject-photo-p1'));
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      expect(mockPatch).toHaveBeenCalledWith('/api/admin/photos/moderation', {
        id: 'p1',
        action: 'reject',
      });
    });

    mockPost.mockClear();

    // Batch photo reject: select remaining photo(s), verify Cancel aborts and Confirm executes
    fireEvent.click(screen.getByTestId('select-all-pending-btn'));
    fireEvent.click(screen.getByTestId('batch-reject-btn'));

    const batchDialog = await screen.findByRole('alertdialog');
    expect(batchDialog).toHaveTextContent(/permanently delete/i);
    expect(confirmSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(mockPost).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('batch-reject-btn'));
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith('/api/admin/photos/moderation/batch', {
        ids: ['p2'],
        action: 'reject',
      });
    });

    confirmSpy.mockRestore();
  });

  it('allows multi-selection and triggering native POST zip export without blob buffering', async () => {
    const existingMedia = [
      { id: '1', url: '/uploads/ring.jpg', altText: 'Wedding Ring', isDecorative: false },
      { id: '2', url: '/uploads/cake.jpg', altText: 'Wedding Cake', isDecorative: false },
    ];
    mockGet.mockResolvedValueOnce(existingMedia);

    const blobSpy = jest.fn();
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      blob: blobSpy,
    } as unknown as Response);

    window.URL.createObjectURL = jest.fn();
    let submittedFormFields: Array<{ name: string; value: string }> = [];
    let submittedFormAction = '';
    let submittedFormMethod = '';
    const formSubmitSpy = jest
      .spyOn(HTMLFormElement.prototype, 'submit')
      .mockImplementation(function (this: HTMLFormElement) {
        submittedFormAction = this.getAttribute('action') ?? '';
        submittedFormMethod = this.method.toUpperCase();
        submittedFormFields = Array.from(this.querySelectorAll('input')).map((input) => ({
          name: input.name,
          value: input.value,
        }));
      });

    try {
      render(<MediaDashboardPage />);

      await waitFor(() => {
        expect(screen.getByText('/uploads/ring.jpg')).toBeInTheDocument();
        expect(screen.getByText('/uploads/cake.jpg')).toBeInTheDocument();
      });

      const checkbox1 = screen.getByTestId('media-checkbox-1');
      fireEvent.click(checkbox1);

      await waitFor(() => {
        expect(screen.getByTestId('export-selected-admin-btn')).toBeInTheDocument();
        expect(screen.getByText('Export Eligible (1) (.zip)')).toBeInTheDocument();
      });

      const exportSelectedBtn = screen.getByTestId('export-selected-admin-btn');
      fireEvent.click(exportSelectedBtn);

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/media/export',
          expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({
              ids: ['1'],
              filename: 'selected-media.zip',
              preflight: true,
            }),
          })
        );
        expect(formSubmitSpy).toHaveBeenCalledTimes(1);
      });

      expect(submittedFormMethod).toBe('POST');
      expect(submittedFormAction).toBe('/api/media/export');
      expect(submittedFormFields).toEqual([
        { name: 'ids', value: '1' },
        { name: 'filename', value: 'selected-media.zip' },
      ]);
      expect(blobSpy).not.toHaveBeenCalled();
      expect(window.URL.createObjectURL).not.toHaveBeenCalled();
    } finally {
      formSubmitSpy.mockRestore();
    }
  });

  it('triggers native GET <a download> for Export All and surfaces accessible alerts on preflight failure', async () => {
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockGet.mockResolvedValue([
      { id: '1', url: '/uploads/ring.jpg', altText: 'Wedding Ring', isDecorative: false },
    ]);

    const blobSpy = jest.fn();
    let clickedDownloadHref = '';
    let clickedDownloadAttr = '';
    const origAnchorClick = HTMLAnchorElement.prototype.click;
    const anchorClickSpy = jest
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        if (this.hasAttribute('download')) {
          clickedDownloadHref = this.getAttribute('href') ?? '';
          clickedDownloadAttr = this.getAttribute('download') ?? '';
          return;
        }
        origAnchorClick.call(this);
      });

    try {
      global.fetch = jest.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        blob: blobSpy,
      } as unknown as Response);

      render(<MediaDashboardPage />);

      await waitFor(() => {
        expect(screen.getByText('/uploads/ring.jpg')).toBeInTheDocument();
      });

      const exportAllBtn = screen.getByTestId('export-all-admin-btn');
      fireEvent.click(exportAllBtn);

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/media/export?preflight=1&filename=media-export.zip'
        );
        expect(clickedDownloadHref).toBe('/api/media/export?filename=media-export.zip');
        expect(clickedDownloadAttr).toBe('media-export.zip');
        expect(exportAllBtn).not.toBeDisabled();
      });
      expect(blobSpy).not.toHaveBeenCalled();

      // Preflight HTTP 404 / 500 failure shows accessible error toast without navigating
      clickedDownloadHref = '';
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: false,
        status: 404,
      } as unknown as Response);

      fireEvent.click(exportAllBtn);

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(/failed to export media archive.*retry/i);
      expect(clickedDownloadHref).toBe('');
      await waitFor(() => {
        expect(exportAllBtn).not.toBeDisabled();
      });
    } finally {
      anchorClickSpy.mockRestore();
      consoleSpy.mockRestore();
    }
  });

  it('displays polite live region announcement and skeleton placeholders while media query is pending', () => {
    mockGet.mockReturnValue(new Promise(() => {}));

    render(<MediaDashboardPage />);

    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByText('Loading media library...')).toBeInTheDocument();
    expect(document.querySelector('.animate-pulse')).toBeInTheDocument();
    expect(screen.queryByText('No items found')).not.toBeInTheDocument();
  });

  it('captures API exceptions and renders AdminViewState error card instead of EmptyState, recovering on Retry', async () => {
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/media')) {
        throw new Error('Storage bucket unreachable');
      }
      return [];
    });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });

    expect(screen.getByText('Error: Storage bucket unreachable')).toBeInTheDocument();
    expect(screen.queryByText('No items found')).not.toBeInTheDocument();
    expect(screen.queryByText('No media items available in the library.')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /back to dashboard/i }));
    expect(mockPush).toHaveBeenCalledWith('/admin/dashboard');

    // Now allow retry to succeed
    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/media')) {
        return [{ id: 'recovered-1', url: '/uploads/recovered.jpg', altText: 'Recovered Photo', isDecorative: false }];
      }
      return [];
    });

    fireEvent.click(screen.getByRole('button', { name: /retry/i }));

    await waitFor(() => {
      expect(screen.getByText('/uploads/recovered.jpg')).toBeInTheDocument();
      expect(screen.getByText('Recovered Photo')).toBeInTheDocument();
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    consoleSpy.mockRestore();
  });

  it('displays guest caption and uploader attribution on pending moderation cards', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        return {
          photos: [
            {
              id: 'pending-node-1',
              createdAt: '2026-06-20T21:15:00.000Z',
              data: {
                url: '/uploads/photos/sparklers.jpg',
                title: 'Sparkler exit!',
                caption: 'Sparkler exit!',
                uploaderName: 'Aunt Clara',
                originalFilename: 'IMG_1234.HEIC',
                status: 'PENDING',
              },
            },
          ],
        };
      }
      return [];
    });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('1');
    });

    fireEvent.click(screen.getByTestId('toggle-moderation-drawer'));

    expect(screen.getByTestId('pending-photo-card-pending-node-1')).toBeInTheDocument();
    expect(screen.getByTestId('pending-photo-title-pending-node-1')).toHaveTextContent('Sparkler exit!');
    expect(screen.getByTestId('pending-photo-uploader-pending-node-1')).toHaveTextContent('Uploaded by Aunt Clara');
    expect(screen.queryByText('IMG_1234.HEIC')).not.toBeInTheDocument();
  });

  it('renders an accessible Live Slideshow link to /photos/slideshow in the media header', async () => {
    mockGet.mockResolvedValueOnce([]);

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByText('No items found')).toBeInTheDocument();
    });

    const slideshowLink = screen.getByRole('link', { name: /live slideshow/i });
    expect(slideshowLink).toBeInTheDocument();
    expect(slideshowLink).toHaveAttribute('href', '/photos/slideshow');
  });

  it('toggles autoApproveGuestPhotos switch and opens PhotoUploadQRModal from media dashboard header', async () => {
    mockGet.mockImplementation(async (url) => {
      if (url === '/api/admin/photos/qr') {
        return {
          success: true,
          uploadUrl: 'https://wedding.example.com/photos?qr=v1-signed',
          tokenVersion: 1,
          autoApproveGuestPhotos: false,
        };
      }
      if (url.startsWith('/api/admin/photos/moderation')) {
        return { photos: [], pendingCount: 0 };
      }
      return [];
    });

    mockPost.mockImplementation(async (url, body: any) => {
      if (url === '/api/admin/photos/qr' && body?.autoApproveGuestPhotos === true) {
        return {
          success: true,
          uploadUrl: 'https://wedding.example.com/photos?qr=v1-signed',
          tokenVersion: 1,
          autoApproveGuestPhotos: true,
        };
      }
      if (url === '/api/admin/photos/qr' && body?.action === 'rotate') {
        return {
          success: true,
          uploadUrl: 'https://wedding.example.com/photos?qr=v2-signed',
          tokenVersion: 2,
          autoApproveGuestPhotos: true,
        };
      }
      return {};
    });

    render(<MediaDashboardPage />);

    const toggle = await screen.findByTestId('auto-approve-guest-photos-toggle');
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith('/api/admin/photos/qr', {
        autoApproveGuestPhotos: true,
      });
      expect(toggle).toHaveAttribute('aria-checked', 'true');
    });

    fireEvent.click(screen.getByTestId('open-photo-qr-modal-btn'));

    await waitFor(() => {
      expect(screen.getByText('Guest Photo Upload QR & Printable Cards')).toBeInTheDocument();
      expect(screen.getByTestId('photo-qr-signed-url-input')).toHaveValue(
        'https://wedding.example.com/photos?qr=v1-signed'
      );
    });
  });

  it('allows editing inline caption and uploaderName on pending moderation cards before approving and in Media Edit form', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        return {
          photos: [
            {
              id: 'pending-edit-1',
              createdAt: '2026-06-20T21:15:00.000Z',
              data: {
                url: '/uploads/photos/sparklers.jpg',
                title: 'Sparkler exit!',
                caption: 'Raw guest caption',
                uploaderName: 'Aunt Clara',
                status: 'PENDING',
              },
            },
          ],
        };
      }
      return [
        {
          id: 'media-guest-1',
          url: '/uploads/photos/approved-dance.jpg',
          altText: 'Dance Floor',
          caption: 'Initial Dance Caption',
          uploaderName: 'Cousin Leo',
          isDecorative: false,
          publishToGallery: true,
        },
      ];
    });
    mockPatch.mockResolvedValue({ success: true });
    mockPut.mockResolvedValue({
      id: 'media-guest-1',
      url: '/uploads/photos/approved-dance.jpg',
      altText: 'Dance Floor',
      isDecorative: false,
      publishToGallery: true,
    });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('1');
    });

    fireEvent.click(screen.getByTestId('toggle-moderation-drawer'));

    const modCaptionInput = screen.getByTestId('pending-caption-input-pending-edit-1') as HTMLInputElement;
    const modUploaderInput = screen.getByTestId('pending-uploader-input-pending-edit-1') as HTMLInputElement;
    expect(modCaptionInput.value).toBe('Raw guest caption');
    expect(modUploaderInput.value).toBe('Aunt Clara');

    fireEvent.change(modCaptionInput, { target: { value: 'Edited Sparkler Send-Off' } });
    fireEvent.change(modUploaderInput, { target: { value: 'Clara & Joe' } });
    fireEvent.click(screen.getByTestId('approve-photo-pending-edit-1'));

    await waitFor(() => {
      expect(mockPatch).toHaveBeenCalledWith('/api/admin/photos/moderation', {
        id: 'pending-edit-1',
        action: 'approve',
        caption: 'Edited Sparkler Send-Off',
        uploaderName: 'Clara & Joe',
      });
    });

    // Also verify Media Edit form exposes and persists/clears Caption and Uploader Name
    fireEvent.click(screen.getByRole('button', { name: 'Edit media: Dance Floor' }));
    const mediaCaptionInput = screen.getByTestId('media-caption-input') as HTMLInputElement;
    const mediaUploaderInput = screen.getByTestId('media-uploader-input') as HTMLInputElement;
    expect(mediaCaptionInput.value).toBe('Initial Dance Caption');
    expect(mediaUploaderInput.value).toBe('Cousin Leo');

    fireEvent.change(mediaCaptionInput, { target: { value: '' } });
    fireEvent.change(mediaUploaderInput, { target: { value: 'Leo & Maya' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(mockPut).toHaveBeenCalledWith(
        '/api/media/media-guest-1',
        expect.objectContaining({
          caption: '',
          uploaderName: 'Leo & Maya',
        })
      );
    });
  });

  it('sends pendingEdits overrides when batch-approving multiple pending moderation cards', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        return {
          photos: [
            {
              id: 'batch-edit-1',
              createdAt: '2026-06-20T21:15:00.000Z',
              data: {
                url: '/uploads/photos/p1.jpg',
                title: 'Photo 1',
                caption: 'Original caption 1',
                uploaderName: 'Aunt Clara',
                status: 'PENDING',
              },
            },
            {
              id: 'batch-edit-2',
              createdAt: '2026-06-20T21:16:00.000Z',
              data: {
                url: '/uploads/photos/p2.jpg',
                title: 'Photo 2',
                caption: 'Original caption 2',
                uploaderName: 'Uncle Joe',
                status: 'PENDING',
              },
            },
          ],
        };
      }
      return [];
    });
    mockPost.mockResolvedValue({
      success: true,
      total: 2,
      succeededCount: 2,
      failedCount: 0,
      results: [
        { id: 'batch-edit-1', success: true, action: 'approve' },
        { id: 'batch-edit-2', success: true, action: 'approve' },
      ],
    });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('2');
    });

    fireEvent.click(screen.getByTestId('toggle-moderation-drawer'));

    fireEvent.change(screen.getByTestId('pending-caption-input-batch-edit-1'), {
      target: { value: 'Curated Sparkler Exit' },
    });
    fireEvent.change(screen.getByTestId('pending-caption-input-batch-edit-2'), {
      target: { value: 'Curated Cake Cutting' },
    });
    fireEvent.change(screen.getByTestId('pending-uploader-input-batch-edit-2'), {
      target: { value: 'Uncle Joe & Family' },
    });

    fireEvent.click(screen.getByTestId('select-all-pending-btn'));
    fireEvent.click(screen.getByTestId('batch-approve-btn'));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith('/api/admin/photos/moderation/batch', {
        ids: ['batch-edit-1', 'batch-edit-2'],
        action: 'approve',
        pendingEdits: {
          'batch-edit-1': {
            caption: 'Curated Sparkler Exit',
            uploaderName: 'Aunt Clara',
          },
          'batch-edit-2': {
            caption: 'Curated Cake Cutting',
            uploaderName: 'Uncle Joe & Family',
          },
        },
      });
    });
  });

  it('renders Pending Review, Hidden, In Gallery, and Sample badges and prunes deleted items from pending queue', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        return {
          pendingCount: 1,
          photos: [
            {
              id: 'node-pending-1',
              mediaId: 'm-pending',
              createdAt: '2026-06-20T20:00:00.000Z',
              data: {
                mediaId: 'm-pending',
                url: '/uploads/photos/pending1.jpg',
                caption: 'Pending Toast',
                status: 'PENDING',
              },
            },
          ],
          pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
        };
      }
      return [
        {
          id: 'm-gallery',
          url: '/uploads/gallery.jpg',
          altText: 'Published Shot',
          isDecorative: false,
          isSample: false,
          publishToGallery: true,
          moderationStatus: 'APPROVED',
        },
        {
          id: 'm-pending',
          url: '/uploads/photos/pending1.jpg',
          altText: 'Pending Upload',
          isDecorative: false,
          isSample: false,
          publishToGallery: false,
          moderationStatus: 'PENDING',
        },
        {
          id: 'm-hidden',
          url: '/uploads/hidden.jpg',
          altText: 'Hidden Shot',
          isDecorative: false,
          isSample: true,
          publishToGallery: false,
          moderationStatus: 'APPROVED',
        },
      ];
    });
    mockDelete.mockResolvedValue({ success: true });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByTestId('gallery-published-badge-m-gallery')).toHaveTextContent(
        'In Gallery'
      );
    });
    expect(screen.getByTestId('media-pending-badge-m-pending')).toHaveTextContent(
      'Pending Review'
    );
    expect(screen.getByTestId('media-hidden-badge-m-hidden')).toHaveTextContent('Hidden');
    expect(screen.getByTestId('media-sample-badge-m-hidden')).toHaveTextContent('Sample');

    fireEvent.click(screen.getByTestId('toggle-moderation-drawer'));
    const checkbox = screen.getByTestId('pending-checkbox-node-pending-1');
    fireEvent.click(checkbox);
    expect(screen.getByTestId('batch-approve-btn')).toHaveTextContent('Approve Selected (1)');

    // Delete the pending media item from Media Library and confirm dialog
    fireEvent.click(screen.getByRole('button', { name: 'Delete media: Pending Upload' }));
    const confirmDialogBtn = await screen.findByRole('button', { name: 'Confirm' });
    fireEvent.click(confirmDialogBtn);

    await waitFor(() => {
      expect(mockDelete).toHaveBeenCalledWith('/api/media/m-pending');
      expect(screen.getByTestId('empty-moderation-queue')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('pending-count-badge')).not.toBeInTheDocument();
  });

  it('announces HTTP 409 delete errors and partial batch moderation failures via assertive alert toast and polite status without moving focus', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        return {
          pendingCount: 2,
          photos: [
            {
              id: 'p-ok',
              url: '/uploads/photos/ok.jpg',
              caption: 'First Dance',
              uploaderName: 'Clara',
              createdAt: '2026-06-20T20:00:00.000Z',
              data: { url: '/uploads/photos/ok.jpg', status: 'PENDING' },
            },
            {
              id: 'p-fail',
              url: '/uploads/photos/fail.jpg',
              caption: 'Bouquet Toss',
              uploaderName: 'Leo',
              createdAt: '2026-06-20T20:01:00.000Z',
              data: { url: '/uploads/photos/fail.jpg', status: 'PENDING' },
            },
          ],
          pagination: { page: 1, limit: 50, total: 2, totalPages: 1 },
        };
      }
      return [
        {
          id: 'm-bound',
          url: '/uploads/kettle.jpg',
          altText: 'Bound Registry Photo',
          isDecorative: false,
          isSample: false,
        },
      ];
    });

    mockDelete.mockRejectedValue(
      Object.assign(
        new Error(
          'Cannot delete media asset because it is currently assigned to RegistryItem (Kettle).'
        ),
        { status: 409 }
      )
    );

    mockPost.mockResolvedValue({
      success: true,
      total: 2,
      succeededCount: 1,
      failedCount: 1,
      results: [
        { id: 'p-ok', success: true, action: 'approve' },
        { id: 'p-fail', success: false, action: 'approve', error: 'Database timeout' },
      ],
    });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Delete media: Bound Registry Photo' })
      ).toBeInTheDocument();
    });

    // 1. Trigger HTTP 409 entity-bound delete
    fireEvent.click(screen.getByRole('button', { name: 'Delete media: Bound Registry Photo' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('RegistryItem (Kettle)');
      expect(screen.getByTestId('moderation-announcer')).toHaveTextContent(
        'Media deletion blocked'
      );
    });
    expect(screen.getByText('Bound Registry Photo')).toBeInTheDocument();

    // 2. Open drawer, select all, focus batch approve button, and trigger partial failure
    fireEvent.click(screen.getByTestId('toggle-moderation-drawer'));
    fireEvent.click(screen.getByTestId('select-all-pending-btn'));

    const batchApproveBtn = screen.getByTestId('batch-approve-btn');
    batchApproveBtn.focus();
    expect(batchApproveBtn).toHaveFocus();
    fireEvent.click(batchApproveBtn);

    await waitFor(() => {
      expect(screen.queryByTestId('pending-photo-card-p-ok')).not.toBeInTheDocument();
      expect(screen.getByTestId('pending-photo-card-p-fail')).toBeInTheDocument();
      expect(screen.getByTestId('pending-error-badge-p-fail')).toHaveTextContent(
        'Pending · Save Error'
      );
      expect(screen.getByTestId('pending-item-error-p-fail')).toHaveTextContent(
        'Approval failed — retry below'
      );
    });

    // Failed item remains selected, focus did not jump, and both alert + polite status announced distinct messages
    expect(screen.getByTestId('pending-checkbox-p-fail')).toBeChecked();
    expect(batchApproveBtn).toHaveFocus();
    const alerts = screen.getAllByRole('alert');
    expect(
      alerts.some((el) =>
        el.textContent?.includes('1 photo in batch could not be approved. Failed item remains selected.')
      )
    ).toBe(true);
    expect(screen.getByTestId('moderation-announcer')).toHaveTextContent(
      'Batch approval finished with 1 approved and 1 failed.'
    );
  });

  it('paginates 55 pending uploads in the moderation drawer and refills remaining items after approving page 1', async () => {
    const allPending = Array.from({ length: 55 }, (_, i) => ({
      id: `pending-${i + 1}`,
      url: `/uploads/photos/p-${i + 1}.jpg`,
      caption: `Guest Photo ${i + 1}`,
      uploaderName: `Guest ${i + 1}`,
      createdAt: '2026-06-20T20:00:00.000Z',
      data: { url: `/uploads/photos/p-${i + 1}.jpg`, status: 'PENDING' },
    }));
    let remaining = [...allPending];

    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        const parsed = new URL(url, 'http://localhost');
        const reqPage = parseInt(parsed.searchParams.get('page') || '1', 10);
        const reqLimit = parseInt(parsed.searchParams.get('limit') || '50', 10);
        const total = remaining.length;
        const totalPages = Math.max(1, Math.ceil(total / reqLimit));
        const slice = remaining.slice((reqPage - 1) * reqLimit, reqPage * reqLimit);
        return {
          pendingCount: total,
          photos: slice,
          pagination: { page: reqPage, limit: reqLimit, total, totalPages },
        };
      }
      return [];
    });

    mockPost.mockImplementation(async (_url: string, body: unknown) => {
      const ids = (body as { ids: string[] }).ids;
      const removeSet = new Set(ids);
      remaining = remaining.filter((p) => !removeSet.has(p.id));
      return {
        success: true,
        total: ids.length,
        succeededCount: ids.length,
        failedCount: 0,
        results: ids.map((id) => ({ id, success: true, action: 'approve' })),
      };
    });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('55');
    });

    fireEvent.click(screen.getByTestId('toggle-moderation-drawer'));
    expect(screen.getByTestId('pending-photo-counter')).toHaveTextContent('55 Pending');
    expect(screen.getByTestId('moderation-pagination-summary')).toHaveTextContent(
      'Page 1 of 2 · Showing 1–50 of 55 pending'
    );

    // Navigate to Page 2 and back to Page 1
    fireEvent.click(screen.getByTestId('moderation-next-page-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('moderation-pagination-summary')).toHaveTextContent(
        'Page 2 of 2 · Showing 51–55 of 55 pending'
      );
      expect(screen.getByTestId('pending-photo-card-pending-55')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('moderation-prev-page-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('pending-photo-card-pending-1')).toBeInTheDocument();
    });

    // Approve all 50 items on Page 1 -> should automatically refill with the 5 remaining items instead of showing All caught up!
    fireEvent.click(screen.getByTestId('select-all-pending-btn'));
    fireEvent.click(screen.getByTestId('batch-approve-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('5');
      expect(screen.getByTestId('pending-photo-counter')).toHaveTextContent('5 Pending');
      expect(screen.getByTestId('pending-photo-card-pending-51')).toBeInTheDocument();
      expect(screen.getByTestId('pending-photo-card-pending-55')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('empty-moderation-queue')).not.toBeInTheDocument();
  });

  it('toggles only Publish to Photo Gallery when clicked and passes axe-core label checks on the edit form', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url.includes('/api/admin/photos/moderation')) {
        return Promise.resolve({ data: [], total: 0, page: 1, limit: 50, totalPages: 1 });
      }
      if (url.includes('/api/admin/settings')) {
        return Promise.resolve({ autoApproveGuestPhotos: false });
      }
      return Promise.resolve({ data: [], total: 0, page: 1, limit: 24, totalPages: 1 });
    });

    const { container } = render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getAllByText('Add Media').length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByText('Add Media')[0]);

    const decorativeCheckbox = screen.getByLabelText(/decorative/i) as HTMLInputElement;
    const publishCheckbox = screen.getByLabelText(/publish to photo gallery/i) as HTMLInputElement;

    expect(decorativeCheckbox.checked).toBe(false);
    expect(publishCheckbox.checked).toBe(false);

    fireEvent.click(screen.getByText('Publish to Photo Gallery'));
    expect(publishCheckbox.checked).toBe(true);
    expect(decorativeCheckbox.checked).toBe(false);

    const results = await axe(container, {
      rules: {
        label: { enabled: true },
      },
    });
    expect(results).toHaveNoViolations();
  });

  it('hands off keyboard focus to the next pending card action button on approve and to the empty queue when last card is moderated', async () => {
    let remaining = [
      {
        id: 'p-1',
        mediaId: 'm-1',
        url: '/uploads/p1.jpg',
        title: 'First Pending',
        createdAt: '2026-06-20T18:00:00.000Z',
        status: 'pending',
      },
      {
        id: 'p-2',
        mediaId: 'm-2',
        url: '/uploads/p2.jpg',
        title: 'Second Pending',
        createdAt: '2026-06-20T18:01:00.000Z',
        status: 'pending',
      },
    ];

    mockGet.mockImplementation((url: string) => {
      if (url.includes('/api/admin/photos/moderation')) {
        return Promise.resolve({
          data: [...remaining],
          total: remaining.length,
          page: 1,
          limit: 50,
          totalPages: 1,
        });
      }
      if (url.includes('/api/admin/settings')) {
        return Promise.resolve({ autoApproveGuestPhotos: false });
      }
      return Promise.resolve({ data: [], total: 0, page: 1, limit: 24, totalPages: 1 });
    });

    mockPatch.mockImplementation(async (url: string) => {
      const id = url.split('/').pop();
      remaining = remaining.filter((p) => p.id !== id);
      return { success: true };
    });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('2');
    });

    fireEvent.click(screen.getByTestId('toggle-moderation-drawer'));

    const firstApproveBtn = screen.getByTestId('approve-photo-p-1');
    firstApproveBtn.focus();
    fireEvent.click(firstApproveBtn);

    await waitFor(() => {
      expect(screen.getByTestId('approve-photo-p-2')).toHaveFocus();
    });

    const secondApproveBtn = screen.getByTestId('approve-photo-p-2');
    fireEvent.click(secondApproveBtn);

    await waitFor(() => {
      expect(screen.getByTestId('empty-moderation-queue')).toHaveFocus();
    });
  });

  it('preserves off-page pending selections across pages, offers Clear Off-Page, and opens an itemized Dialog before off-page rejection', async () => {
    const allPending = Array.from({ length: 52 }, (_, i) => ({
      id: `pending-${i + 1}`,
      mediaId: `media-${i + 1}`,
      url: `/uploads/guest-${i + 1}.jpg`,
      title: `Guest Shot ${i + 1}`,
      uploaderName: `Guest ${i + 1}`,
      createdAt: '2026-06-20T18:00:00.000Z',
      status: 'pending',
    }));

    mockGet.mockImplementation((url: string) => {
      if (url.includes('/api/admin/photos/moderation')) {
        const parsed = new URL(url, 'http://localhost');
        const pageNum = Number(parsed.searchParams.get('page') || '1');
        const limitNum = Number(parsed.searchParams.get('limit') || '50');
        const start = (pageNum - 1) * limitNum;
        return Promise.resolve({
          data: allPending.slice(start, start + limitNum),
          total: allPending.length,
          page: pageNum,
          limit: limitNum,
          totalPages: 2,
        });
      }
      if (url.includes('/api/admin/settings')) {
        return Promise.resolve({ autoApproveGuestPhotos: false });
      }
      return Promise.resolve({ data: [], total: 0, page: 1, limit: 24, totalPages: 1 });
    });

    mockPost.mockResolvedValue({
      success: true,
      total: 2,
      succeededCount: 2,
      failedCount: 0,
      results: [
        { id: 'pending-1', success: true, action: 'reject' },
        { id: 'pending-51', success: true, action: 'reject' },
      ],
    });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('52');
    });

    fireEvent.click(screen.getByTestId('toggle-moderation-drawer'));
    fireEvent.click(screen.getByTestId('pending-checkbox-pending-1'));

    // Navigate to Page 2 and select pending-51
    fireEvent.click(screen.getByTestId('moderation-next-page-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('pending-checkbox-pending-51')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('pending-checkbox-pending-51'));

    expect(screen.getByTestId('pending-selection-summary')).toHaveTextContent(
      /1 on Page 2 · 1 off-page/i
    );
    expect(screen.getByTestId('clear-off-page-pending-btn')).toBeInTheDocument();

    // Clicking Reject Selected opens itemized Dialog listing off-page photo
    fireEvent.click(screen.getByTestId('batch-reject-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('off-page-reject-dialog')).toBeInTheDocument();
    });
    expect(screen.getByTestId('off-page-reject-dialog')).toHaveTextContent('Guest Shot 1');

    // Cancel dialog and test Clear Off-Page button
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByTestId('off-page-reject-dialog')).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('clear-off-page-pending-btn'));
    expect(screen.queryByTestId('clear-off-page-pending-btn')).not.toBeInTheDocument();
    expect(screen.getByTestId('pending-checkbox-pending-51')).toBeChecked();
  });

  it('disables checkboxes with Excluded from ZIP badge on ineligible media cards and surfaces preflight 404 reasons', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url.includes('/api/admin/photos/moderation')) {
        return Promise.resolve({ data: [], total: 0, page: 1, limit: 50, totalPages: 1 });
      }
      if (url.includes('/api/admin/settings')) {
        return Promise.resolve({ autoApproveGuestPhotos: false });
      }
      return Promise.resolve({
        data: [
          {
            id: 'eligible-1',
            url: '/uploads/first-dance.jpg',
            altText: 'First Dance',
            exportEligible: true,
            exportBlockReason: null,
          },
          {
            id: 'sample-1',
            url: '/images/sample/hero-wedding.jpg',
            altText: 'Sample Hero',
            exportEligible: false,
            exportBlockReason: 'sample',
          },
          {
            id: 'pending-1',
            url: '/uploads/pending-guest.jpg',
            altText: 'Pending Upload',
            exportEligible: false,
            exportBlockReason: 'pending',
          },
        ],
        total: 3,
        page: 1,
        limit: 24,
        totalPages: 1,
      });
    });

    const originalFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: false,
      status: 404,
      headers: { get: () => 'application/json' },
      json: async () => ({
        error: 'No eligible wedding photos matched the export criteria.',
      }),
    }) as unknown as typeof fetch;

    try {
      render(<MediaDashboardPage />);

      await waitFor(() => {
        expect(screen.getByTestId('media-checkbox-eligible-1')).toBeInTheDocument();
      });

      expect(screen.getByTestId('media-checkbox-eligible-1')).not.toBeDisabled();
      expect(screen.getByTestId('media-checkbox-sample-1')).toBeDisabled();
      expect(screen.getByTestId('media-checkbox-pending-1')).toBeDisabled();
      expect(screen.getByTestId('media-export-excluded-badge-sample-1')).toHaveTextContent(
        'Excluded from ZIP'
      );
      expect(screen.getByTestId('media-export-excluded-badge-pending-1')).toHaveTextContent(
        'Excluded from ZIP'
      );
      expect(screen.getByTestId('media-export-eligibility-summary')).toHaveTextContent(
        '1 eligible item · 2 excluded from ZIP'
      );

      // Select Eligible Page Items selects only eligible-1
      fireEvent.click(screen.getByTestId('select-all-media-btn'));
      expect(screen.getByTestId('media-checkbox-eligible-1')).toBeChecked();
      expect(screen.getByTestId('media-checkbox-sample-1')).not.toBeChecked();
      expect(screen.getByTestId('export-selected-admin-btn')).toHaveTextContent(
        'Export Eligible (1) (.zip)'
      );

      // Trigger preflight 404 and verify clear text reason appears in alert
      fireEvent.click(screen.getByTestId('export-selected-admin-btn'));
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('No eligible wedding photos matched the export criteria.');
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('restores focus to toggle-moderation-drawer when closing the moderation drawer via its close button', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url.includes('/api/media/pending')) {
        return { photos: [], pendingCount: 0, page: 1, limit: 24, totalPages: 1 };
      }
      return { items: [], total: 0, page: 1, limit: 24, totalPages: 1 };
    });

    render(<MediaDashboardPage />);

    const trigger = await screen.findByTestId('toggle-moderation-drawer');
    fireEvent.click(trigger);

    expect(screen.getByTestId('moderation-drawer')).toBeInTheDocument();

    const closeBtn = screen.getByRole('button', { name: 'Close moderation drawer' });
    closeBtn.focus();
    expect(document.activeElement).toBe(closeBtn);

    fireEvent.click(closeBtn);

    await waitFor(() => {
      expect(screen.queryByTestId('moderation-drawer')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(trigger);
    });
  });

  it('refetches only /api/media on Next and Previous pagination without refetching moderation or QR endpoints', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        return {
          pendingCount: 1,
          photos: [
            {
              id: 'pending-1',
              url: '/uploads/photos/pending.jpg',
              caption: 'Pending Guest Photo',
              uploaderName: 'Guest One',
              createdAt: '2026-06-20T20:00:00.000Z',
              data: { url: '/uploads/photos/pending.jpg', status: 'PENDING' },
            },
          ],
          pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
        };
      }
      if (url === '/api/admin/photos/qr') {
        return {
          success: true,
          uploadUrl: 'https://wedding.example.com/photos?qr=v1-signed',
          tokenVersion: 1,
          autoApproveGuestPhotos: false,
        };
      }
      if (url.startsWith('/api/media')) {
        const parsed = new URL(url, 'http://localhost');
        const reqPage = Number(parsed.searchParams.get('page') || '1');
        return {
          data: [
            {
              id: `media-page-${reqPage}`,
              url: `/uploads/page-${reqPage}.jpg`,
              altText: `Page ${reqPage} Photo`,
              isDecorative: false,
            },
          ],
          total: 40,
          page: reqPage,
          limit: 20,
          totalPages: 2,
        };
      }
      return [];
    });

    render(<MediaDashboardPage />);

    // Initial mount: page 1 (P = 1 -> 1 + 2 = 3 total GET requests)
    await waitFor(() => {
      expect(screen.getByText('Page 1 Photo')).toBeInTheDocument();
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('1');
    });

    // Navigate Next -> page 2 (P = 2 -> 2 + 2 = 4 total GET requests)
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => {
      expect(screen.getByText('Page 2 Photo')).toBeInTheDocument();
    });

    // Navigate Previous -> page 1 (P = 3 -> 3 + 2 = 5 total GET requests)
    fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
    await waitFor(() => {
      expect(screen.getByText('Page 1 Photo')).toBeInTheDocument();
    });

    const requestedUrls = mockGet.mock.calls.map(([url]) => String(url));
    const mediaCalls = requestedUrls.filter((url) => url.startsWith('/api/media'));
    const moderationCalls = requestedUrls.filter((url) =>
      url.startsWith('/api/admin/photos/moderation')
    );
    const qrCalls = requestedUrls.filter((url) => url === '/api/admin/photos/qr');

    expect(mediaCalls).toEqual([
      '/api/media?page=1&limit=20',
      '/api/media?page=2&limit=20',
      '/api/media?page=1&limit=20',
    ]);
    expect(moderationCalls).toHaveLength(1);
    expect(qrCalls).toHaveLength(1);
    // P = 3 page loads => P + 2 = 5 requests (rather than 3 * P = 9)
    expect(requestedUrls).toHaveLength(mediaCalls.length + 2);
  });

  it('does not cancel in-flight initial moderation and QR fetches during rapid pagination', async () => {
    let resolveModeration!: (value: unknown) => void;
    let resolveQr!: (value: unknown) => void;
    let resolvePage2Media!: (value: unknown) => void;

    const moderationPromise = new Promise((resolve) => {
      resolveModeration = resolve;
    });
    const qrPromise = new Promise((resolve) => {
      resolveQr = resolve;
    });
    const page2MediaPromise = new Promise((resolve) => {
      resolvePage2Media = resolve;
    });

    mockGet.mockImplementation((url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        return moderationPromise;
      }
      if (url === '/api/admin/photos/qr') {
        return qrPromise;
      }
      if (url === '/api/media?page=1&limit=20') {
        return Promise.resolve({
          data: [
            {
              id: 'media-p1',
              url: '/uploads/p1.jpg',
              altText: 'Page 1 Shot',
              isDecorative: false,
            },
          ],
          total: 60,
          page: 1,
          limit: 20,
          totalPages: 3,
        });
      }
      if (url === '/api/media?page=2&limit=20') {
        return page2MediaPromise;
      }
      if (url === '/api/media?page=3&limit=20') {
        return Promise.resolve({
          data: [
            {
              id: 'media-p3',
              url: '/uploads/p3.jpg',
              altText: 'Page 3 Shot',
              isDecorative: false,
            },
          ],
          total: 60,
          page: 3,
          limit: 20,
          totalPages: 3,
        });
      }
      return Promise.resolve([]);
    });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByText('Page 1 Shot')).toBeInTheDocument();
    });

    // Moderation and QR are still in-flight while user navigates to page 2
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));

    // Resolve page 2 and immediately navigate to page 3 while moderation/QR remain pending
    resolvePage2Media({
      data: [
        {
          id: 'media-p2',
          url: '/uploads/p2.jpg',
          altText: 'Page 2 Shot',
          isDecorative: false,
        },
      ],
      total: 60,
      page: 2,
      limit: 20,
      totalPages: 3,
    });

    await waitFor(() => {
      expect(screen.getByText('Page 2 Shot')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => {
      expect(screen.getByText('Page 3 Shot')).toBeInTheDocument();
    });

    // Now resolve the initial mount moderation and QR promises; they must NOT have been cancelled
    resolveModeration({
      pendingCount: 4,
      photos: [
        {
          id: 'p-delayed',
          url: '/uploads/photos/delayed.jpg',
          caption: 'Delayed Guest Photo',
          createdAt: '2026-06-20T20:00:00.000Z',
          data: { url: '/uploads/photos/delayed.jpg', status: 'PENDING' },
        },
      ],
      pagination: { page: 1, limit: 50, total: 4, totalPages: 1 },
    });
    resolveQr({
      success: true,
      uploadUrl: 'https://wedding.example.com/photos?qr=v1-delayed',
      tokenVersion: 1,
      autoApproveGuestPhotos: true,
    });

    await waitFor(() => {
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('4');
      expect(screen.getByTestId('auto-approve-guest-photos-toggle')).toHaveAttribute(
        'aria-checked',
        'true'
      );
    });

    const requestedUrls = mockGet.mock.calls.map(([url]) => String(url));
    expect(requestedUrls.filter((u) => u.startsWith('/api/admin/photos/moderation'))).toHaveLength(1);
    expect(requestedUrls.filter((u) => u === '/api/admin/photos/qr')).toHaveLength(1);
  });

  it('cancels all in-flight media, moderation, and QR updates cleanly on unmount', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let rejectMedia!: (err: Error) => void;
    let rejectModeration!: (err: Error) => void;
    let rejectQr!: (err: Error) => void;

    mockGet.mockImplementation((url: string) => {
      if (url.startsWith('/api/media')) {
        return new Promise((_resolve, reject) => {
          rejectMedia = reject;
        });
      }
      if (url.startsWith('/api/admin/photos/moderation')) {
        return new Promise((_resolve, reject) => {
          rejectModeration = reject;
        });
      }
      if (url === '/api/admin/photos/qr') {
        return new Promise((_resolve, reject) => {
          rejectQr = reject;
        });
      }
      return Promise.resolve([]);
    });

    try {
      const { unmount } = render(<MediaDashboardPage />);

      expect(mockGet).toHaveBeenCalledWith('/api/media?page=1&limit=20');
      expect(mockGet).toHaveBeenCalledWith('/api/admin/photos/moderation');
      expect(mockGet).toHaveBeenCalledWith('/api/admin/photos/qr');

      unmount();

      // Rejecting all in-flight promises after unmount should be ignored by cancelled guards
      rejectMedia(new Error('media aborted'));
      rejectModeration(new Error('moderation aborted'));
      rejectQr(new Error('qr aborted'));

      await Promise.resolve();
      await Promise.resolve();

      expect(consoleErrorSpy).not.toHaveBeenCalled();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('resolves export eligibility and Pending Review badges from pendingMediaIdSet independently of server exportEligible and ignores empty mediaIds', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        return {
          pendingCount: 4,
          photos: [
            {
              id: 'p-top',
              mediaId: 'm-top-pending',
              url: '/uploads/top.jpg',
              createdAt: '2026-06-20T20:00:00.000Z',
            },
            {
              id: 'p-nested',
              url: '/uploads/nested.jpg',
              createdAt: '2026-06-20T20:01:00.000Z',
              data: { mediaId: 'm-nested-pending', url: '/uploads/nested.jpg' },
            },
            {
              id: 'p-server-eligible',
              mediaId: 'm-server-eligible',
              url: '/uploads/server-eligible.jpg',
              createdAt: '2026-06-20T20:02:00.000Z',
            },
            {
              id: 'p-empty-id',
              mediaId: '   ',
              url: '/uploads/empty.jpg',
              createdAt: '2026-06-20T20:03:00.000Z',
              data: { mediaId: '', url: '/uploads/empty.jpg' },
            },
          ],
          pagination: { page: 1, limit: 50, total: 4, totalPages: 1 },
        };
      }
      if (url === '/api/admin/photos/qr') {
        return {
          success: true,
          uploadUrl: 'https://wedding.example.com/photos?qr=v1',
          tokenVersion: 1,
          autoApproveGuestPhotos: false,
        };
      }
      return {
        data: [
          {
            id: 'm-top-pending',
            url: '/uploads/top.jpg',
            altText: 'Top Pending',
            isDecorative: false,
            publishToGallery: false,
          },
          {
            id: 'm-nested-pending',
            url: '/uploads/nested.jpg',
            altText: 'Nested Pending',
            isDecorative: false,
            publishToGallery: false,
          },
          {
            id: 'm-server-eligible',
            url: '/uploads/server-eligible.jpg',
            altText: 'Server Eligible Pending',
            isDecorative: false,
            publishToGallery: false,
            exportEligible: true,
            exportBlockReason: null,
          },
          {
            id: 'm-unrelated',
            url: '/uploads/unrelated.jpg',
            altText: 'Unrelated Eligible',
            isDecorative: false,
            publishToGallery: true,
            moderationStatus: 'APPROVED',
          },
        ],
        total: 4,
        page: 1,
        limit: 20,
        totalPages: 1,
      };
    });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByTestId('media-checkbox-m-unrelated')).toBeInTheDocument();
      expect(screen.getByTestId('media-pending-badge-m-top-pending')).toBeInTheDocument();
    });

    // Matched via top-level mediaId and nested data.mediaId -> excluded from ZIP & Pending Review badge
    expect(screen.getByTestId('media-checkbox-m-top-pending')).toBeDisabled();
    expect(screen.getByTestId('media-export-excluded-badge-m-top-pending')).toBeInTheDocument();
    expect(screen.getByTestId('media-pending-badge-m-top-pending')).toHaveTextContent(
      'Pending Review'
    );

    expect(screen.getByTestId('media-checkbox-m-nested-pending')).toBeDisabled();
    expect(screen.getByTestId('media-export-excluded-badge-m-nested-pending')).toBeInTheDocument();
    expect(screen.getByTestId('media-pending-badge-m-nested-pending')).toHaveTextContent(
      'Pending Review'
    );

    // Server-supplied exportEligible=true returns early in resolveMediaExportEligibility,
    // but Pending Review badge remains independent of m.exportEligible
    expect(screen.getByTestId('media-checkbox-m-server-eligible')).not.toBeDisabled();
    expect(
      screen.queryByTestId('media-export-excluded-badge-m-server-eligible')
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('media-pending-badge-m-server-eligible')).toHaveTextContent(
      'Pending Review'
    );

    // Empty/whitespace mediaId in pendingPhotos does not mark unrelated items as pending
    expect(screen.getByTestId('media-checkbox-m-unrelated')).not.toBeDisabled();
    expect(screen.queryByTestId('media-pending-badge-m-unrelated')).not.toBeInTheDocument();
    expect(screen.getByTestId('media-export-eligibility-summary')).toHaveTextContent(
      '2 eligible items · 2 excluded from ZIP'
    );
  });

  it('toggles media and pending select-all buttons cleanly and preserves cross-page pending selections', async () => {
    const allPending = [
      {
        id: 'pending-p1-1',
        url: '/uploads/p1-1.jpg',
        caption: 'Page 1 Pending 1',
        createdAt: '2026-06-20T20:00:00.000Z',
      },
      {
        id: 'pending-p1-2',
        url: '/uploads/p1-2.jpg',
        caption: 'Page 1 Pending 2',
        createdAt: '2026-06-20T20:01:00.000Z',
      },
      {
        id: 'pending-p2-1',
        url: '/uploads/p2-1.jpg',
        caption: 'Page 2 Pending 1',
        createdAt: '2026-06-20T20:02:00.000Z',
      },
    ];

    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        const parsed = new URL(url, 'http://localhost');
        const reqPage = Number(parsed.searchParams.get('page') || '1');
        return {
          photos: reqPage === 1 ? allPending.slice(0, 2) : allPending.slice(2),
          pendingCount: 3,
          pagination: { page: reqPage, limit: 2, total: 3, totalPages: 2 },
        };
      }
      if (url === '/api/admin/photos/qr') {
        return {
          success: true,
          uploadUrl: 'https://wedding.example.com/photos?qr=v1',
          tokenVersion: 1,
          autoApproveGuestPhotos: false,
        };
      }
      return {
        data: [
          { id: 'm-p1-a', url: '/uploads/a.jpg', altText: 'Page 1 A', isDecorative: false, publishToGallery: true },
          { id: 'm-p1-b', url: '/uploads/b.jpg', altText: 'Page 1 B', isDecorative: false, isSample: true },
          { id: 'm-p1-c', url: '/uploads/c.jpg', altText: 'Page 1 C', isDecorative: false, publishToGallery: true },
        ],
        total: 3,
        page: 1,
        limit: 20,
        totalPages: 1,
      };
    });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByTestId('media-checkbox-m-p1-a')).toBeInTheDocument();
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('3');
    });

    // Media select-all selects only eligible items and updates button label
    const selectAllMediaBtn = screen.getByTestId('select-all-media-btn');
    expect(selectAllMediaBtn).toHaveTextContent('Select Eligible Page Items');

    fireEvent.click(selectAllMediaBtn);
    expect(selectAllMediaBtn).toHaveTextContent('Deselect Eligible Page Items');
    expect(screen.getByTestId('media-checkbox-m-p1-a')).toBeChecked();
    expect(screen.getByTestId('media-checkbox-m-p1-b')).not.toBeChecked();
    expect(screen.getByTestId('media-checkbox-m-p1-c')).toBeChecked();
    expect(screen.getByTestId('export-selected-admin-btn')).toHaveTextContent(
      'Export Eligible (2) (.zip)'
    );

    // Unchecking one eligible item flips label back to Select Eligible Page Items
    fireEvent.click(screen.getByTestId('media-checkbox-m-p1-a'));
    expect(selectAllMediaBtn).toHaveTextContent('Select Eligible Page Items');
    expect(screen.getByTestId('export-selected-admin-btn')).toHaveTextContent(
      'Export Eligible (1) (.zip)'
    );

    // Clicking select-all again selects remaining eligible item, then deselects all eligible items
    fireEvent.click(selectAllMediaBtn);
    expect(selectAllMediaBtn).toHaveTextContent('Deselect Eligible Page Items');
    fireEvent.click(selectAllMediaBtn);
    expect(selectAllMediaBtn).toHaveTextContent('Select Eligible Page Items');
    expect(screen.queryByTestId('export-selected-admin-btn')).not.toBeInTheDocument();

    // Pending moderation drawer select-all preserves cross-page selections
    fireEvent.click(screen.getByTestId('toggle-moderation-drawer'));
    const selectAllPendingBtn = screen.getByTestId('select-all-pending-btn');
    expect(selectAllPendingBtn).toHaveTextContent('Select Page Pending');

    fireEvent.click(selectAllPendingBtn);
    expect(selectAllPendingBtn).toHaveTextContent('Deselect Page Pending');
    expect(screen.getByTestId('batch-approve-btn')).toHaveTextContent('Approve Selected (2)');

    // Paginate to page 2 -> page 1 selections remain off-page, page 2 select-all starts unselected
    fireEvent.click(screen.getByTestId('moderation-next-page-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('pending-checkbox-pending-p2-1')).toBeInTheDocument();
    });

    expect(screen.getByTestId('select-all-pending-btn')).toHaveTextContent('Select Page Pending');
    expect(screen.getByTestId('pending-selection-summary')).toHaveTextContent(
      '0 on Page 2 · 2 off-page'
    );

    // Select page 2 -> total becomes 3 (1 on page 2 + 2 off-page)
    fireEvent.click(screen.getByTestId('select-all-pending-btn'));
    expect(screen.getByTestId('select-all-pending-btn')).toHaveTextContent(
      'Deselect Page Pending'
    );
    expect(screen.getByTestId('batch-approve-btn')).toHaveTextContent('Approve Selected (3)');
    expect(screen.getByTestId('pending-selection-summary')).toHaveTextContent(
      '1 on Page 2 · 2 off-page'
    );

    // Deselect page 2 -> keeps the 2 off-page selections intact
    fireEvent.click(screen.getByTestId('select-all-pending-btn'));
    expect(screen.getByTestId('select-all-pending-btn')).toHaveTextContent('Select Page Pending');
    expect(screen.getByTestId('batch-approve-btn')).toHaveTextContent('Approve Selected (2)');
    expect(screen.getByTestId('pending-selection-summary')).toHaveTextContent(
      '0 on Page 2 · 2 off-page'
    );
  });

  it('does not re-render untouched media or pending cards while typing in caption/edit inputs and approves latest draft via pendingEditsRef', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        return {
          pendingCount: 3,
          photos: [
            {
              id: 'pending-1',
              mediaId: 'media-2',
              url: '/uploads/p1.jpg',
              caption: 'Initial 1',
              uploaderName: 'Alice',
              createdAt: '2026-06-20T20:00:00.000Z',
              data: { mediaId: 'media-2', url: '/uploads/p1.jpg', status: 'PENDING' },
            },
            {
              id: 'pending-2',
              url: '/uploads/p2.jpg',
              caption: 'Initial 2',
              uploaderName: 'Bob',
              createdAt: '2026-06-20T20:01:00.000Z',
              data: { url: '/uploads/p2.jpg', status: 'PENDING' },
            },
            {
              id: 'pending-3',
              url: '/uploads/p3.jpg',
              caption: 'Initial 3',
              uploaderName: 'Cara',
              createdAt: '2026-06-20T20:02:00.000Z',
              data: { url: '/uploads/p3.jpg', status: 'PENDING' },
            },
          ],
          pagination: { page: 1, limit: 50, total: 3, totalPages: 1 },
        };
      }
      if (url === '/api/admin/photos/qr') {
        return {
          success: true,
          uploadUrl: 'https://wedding.example.com/photos?qr=v1',
          tokenVersion: 1,
          autoApproveGuestPhotos: false,
        };
      }
      return {
        data: [
          { id: 'media-1', url: '/uploads/m1.jpg', altText: 'Media One', isDecorative: false, publishToGallery: true },
          { id: 'media-2', url: '/uploads/m2.jpg', altText: 'Media Two', isDecorative: false, publishToGallery: false },
          { id: 'media-3', url: '/uploads/m3.jpg', altText: 'Media Three', isDecorative: false, publishToGallery: true },
        ],
        total: 3,
        page: 1,
        limit: 20,
        totalPages: 1,
      };
    });
    mockPatch.mockResolvedValue({ success: true });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('3');
      expect(screen.getByTestId('media-checkbox-media-3')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('toggle-moderation-drawer'));
    expect(screen.getByTestId('pending-photo-card-pending-3')).toBeInTheDocument();

    // Snapshot render counts after initial mount and drawer open
    const beforePendingTyping = {
      'pending-1': mediaImageRenderCounts.get('pending-1') ?? 0,
      'pending-2': mediaImageRenderCounts.get('pending-2') ?? 0,
      'pending-3': mediaImageRenderCounts.get('pending-3') ?? 0,
      'media-1': mediaImageRenderCounts.get('media-1') ?? 0,
      'media-2': mediaImageRenderCounts.get('media-2') ?? 0,
      'media-3': mediaImageRenderCounts.get('media-3') ?? 0,
    };

    // Type multiple keystrokes in pending-1 caption and uploader inputs
    const pendingCaptionInput = screen.getByTestId('pending-caption-input-pending-1');
    const pendingUploaderInput = screen.getByTestId('pending-uploader-input-pending-1');
    for (let i = 1; i <= 5; i += 1) {
      fireEvent.change(pendingCaptionInput, { target: { value: `Draft caption ${i}` } });
    }
    fireEvent.change(pendingUploaderInput, { target: { value: 'Alice & Sam' } });

    // Only pending-1 should have re-rendered; all untouched pending and media cards stay unchanged
    expect(mediaImageRenderCounts.get('pending-1')).toBeGreaterThan(
      beforePendingTyping['pending-1']
    );
    expect(mediaImageRenderCounts.get('pending-2')).toBe(beforePendingTyping['pending-2']);
    expect(mediaImageRenderCounts.get('pending-3')).toBe(beforePendingTyping['pending-3']);
    expect(mediaImageRenderCounts.get('media-1')).toBe(beforePendingTyping['media-1']);
    expect(mediaImageRenderCounts.get('media-2')).toBe(beforePendingTyping['media-2']);
    expect(mediaImageRenderCounts.get('media-3')).toBe(beforePendingTyping['media-3']);

    // Open Media Edit form and type in caption & uploader inputs -> zero card re-renders
    fireEvent.click(screen.getByRole('button', { name: 'Edit media: Media One' }));
    const beforeEditTyping = {
      'pending-1': mediaImageRenderCounts.get('pending-1') ?? 0,
      'pending-2': mediaImageRenderCounts.get('pending-2') ?? 0,
      'pending-3': mediaImageRenderCounts.get('pending-3') ?? 0,
      'media-1': mediaImageRenderCounts.get('media-1') ?? 0,
      'media-2': mediaImageRenderCounts.get('media-2') ?? 0,
      'media-3': mediaImageRenderCounts.get('media-3') ?? 0,
    };

    const mediaCaptionInput = screen.getByTestId('media-caption-input');
    const mediaUploaderInput = screen.getByTestId('media-uploader-input');
    for (let i = 1; i <= 5; i += 1) {
      fireEvent.change(mediaCaptionInput, { target: { value: `Edited media caption ${i}` } });
    }
    fireEvent.change(mediaUploaderInput, { target: { value: 'Photographer' } });

    expect(mediaImageRenderCounts.get('pending-1')).toBe(beforeEditTyping['pending-1']);
    expect(mediaImageRenderCounts.get('pending-2')).toBe(beforeEditTyping['pending-2']);
    expect(mediaImageRenderCounts.get('pending-3')).toBe(beforeEditTyping['pending-3']);
    expect(mediaImageRenderCounts.get('media-1')).toBe(beforeEditTyping['media-1']);
    expect(mediaImageRenderCounts.get('media-2')).toBe(beforeEditTyping['media-2']);
    expect(mediaImageRenderCounts.get('media-3')).toBe(beforeEditTyping['media-3']);

    // Approve pending-1 immediately after typing -> handleApprove reads latest draft via pendingEditsRef
    fireEvent.click(screen.getByTestId('approve-photo-pending-1'));
    await waitFor(() => {
      expect(mockPatch).toHaveBeenCalledWith('/api/admin/photos/moderation', {
        id: 'pending-1',
        action: 'approve',
        caption: 'Draft caption 5',
        uploaderName: 'Alice & Sam',
      });
    });
  });

  it('renders header error indicator and inline role=alert Retry card in moderation drawer when moderation fetch fails, never showing All caught up, and passes jest-axe', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let shouldFailModeration = true;

    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        if (shouldFailModeration) {
          throw new Error('ECONNREFUSED 127.0.0.1:5432\n    at TCPConnectWrap.afterConnect');
        }
        return {
          photos: [
            {
              id: 'pending-recovered-1',
              url: '/uploads/photos/recovered.jpg',
              caption: 'Recovered Guest Photo',
              uploaderName: 'Elena',
              createdAt: '2026-06-20T22:00:00.000Z',
            },
          ],
          pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
        };
      }
      if (url === '/api/admin/photos/qr') {
        return {
          success: true,
          uploadUrl: 'https://wedding.example.com/photos?qr=signed-v1',
          tokenVersion: 1,
          autoApproveGuestPhotos: false,
        };
      }
      return [];
    });

    try {
      const { container } = render(<MediaDashboardPage />);

      await waitFor(() => {
        expect(screen.getByTestId('pending-error-indicator')).toBeInTheDocument();
      });
      expect(screen.queryByTestId('pending-count-badge')).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId('toggle-moderation-drawer'));

      const errorCard = await screen.findByTestId('moderation-queue-error');
      expect(errorCard).toHaveAttribute('role', 'alert');
      expect(errorCard).toHaveTextContent('Unable to load guest photos waiting for review.');
      expect(errorCard).not.toHaveTextContent('ECONNREFUSED');
      expect(screen.getByTestId('pending-photo-counter')).toHaveTextContent('Unavailable');
      expect(
        screen.queryByText('All caught up! No guest photos waiting for review.')
      ).not.toBeInTheDocument();
      expect(screen.queryByTestId('empty-moderation-queue')).not.toBeInTheDocument();

      const errorAxeResults = await axe(container);
      expect(errorAxeResults).toHaveNoViolations();

      // Recover on Retry
      shouldFailModeration = false;
      fireEvent.click(screen.getByTestId('retry-moderation-queue-btn'));

      await waitFor(() => {
        expect(screen.getByTestId('pending-photo-card-pending-recovered-1')).toBeInTheDocument();
        expect(screen.queryByTestId('moderation-queue-error')).not.toBeInTheDocument();
        expect(screen.queryByTestId('pending-error-indicator')).not.toBeInTheDocument();
        expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('1');
      });
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('shows inline role=alert error card in PhotoUploadQRModal when QR fetch rejects or returns unsigned URL, disables copy/print, recovers on Retry Loading QR, and passes jest-axe', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let qrMode: 'reject' | 'unsigned' | 'signed' = 'reject';

    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        return { photos: [], pendingCount: 0 };
      }
      if (url === '/api/admin/photos/qr') {
        if (qrMode === 'reject') {
          throw new Error('PrismaClientKnownRequestError\n    at query');
        }
        if (qrMode === 'unsigned') {
          return {
            success: true,
            uploadUrl: 'https://wedding.example.com/photos?tab=guest',
            tokenVersion: 1,
            autoApproveGuestPhotos: false,
          };
        }
        return {
          success: true,
          uploadUrl: 'https://wedding.example.com/photos?qr=recovered-signed-v3',
          tokenVersion: 3,
          autoApproveGuestPhotos: false,
        };
      }
      return [];
    });

    try {
      const { container } = render(<MediaDashboardPage />);

      await waitFor(() => {
        expect(screen.getByTestId('media-error-announcer')).toHaveTextContent(
          'Failed to load signed photo QR settings. Please retry.'
        );
      });
      expect(screen.getByTestId('media-error-announcer')).toHaveAttribute('role', 'alert');
      expect(screen.getByTestId('media-error-announcer')).toHaveAttribute('aria-live', 'assertive');
      expect(
        screen.getAllByText('Failed to load signed photo QR settings. Please retry.').length
      ).toBeGreaterThanOrEqual(2);

      // Open QR modal while errored -> blocks canvas & controls
      fireEvent.click(screen.getByTestId('open-photo-qr-modal-btn'));

      const qrErrorPanel = await screen.findByTestId('photo-qr-error-panel');
      expect(qrErrorPanel).toHaveAttribute('role', 'alert');
      expect(qrErrorPanel).toHaveTextContent('Signed Photo Upload Link Unavailable');
      expect(screen.queryByLabelText('Guest photo upload QR code')).not.toBeInTheDocument();
      expect(screen.getByTestId('copy-photo-qr-link-btn')).toBeDisabled();
      expect(screen.getByTestId('download-photo-qr-png-btn')).toBeDisabled();
      expect(screen.getByTestId('switch-photo-qr-print-view-btn')).toBeDisabled();
      expect(screen.getByTestId('rotate-photo-qr-token-btn')).toBeDisabled();

      const modalErrorAxe = await axe(container);
      expect(modalErrorAxe).toHaveNoViolations();

      // Retry returns unsigned URL -> stays blocked
      qrMode = 'unsigned';
      fireEvent.click(screen.getByTestId('retry-load-photo-qr-btn'));

      await waitFor(() => {
        expect(screen.getByTestId('photo-qr-error-panel')).toBeInTheDocument();
        expect(screen.getByTestId('copy-photo-qr-link-btn')).toBeDisabled();
        expect(screen.getByTestId('switch-photo-qr-print-view-btn')).toBeDisabled();
      });

      // Retry returns signed URL -> recovers cleanly
      qrMode = 'signed';
      fireEvent.click(screen.getByTestId('retry-load-photo-qr-btn'));

      await waitFor(() => {
        expect(screen.queryByTestId('photo-qr-error-panel')).not.toBeInTheDocument();
        expect(screen.getByTestId('photo-qr-signed-url-input')).toHaveValue(
          'https://wedding.example.com/photos?qr=recovered-signed-v3'
        );
        expect(screen.getByLabelText('Guest photo upload QR code')).toBeInTheDocument();
        expect(screen.getByTestId('copy-photo-qr-link-btn')).not.toBeDisabled();
        expect(screen.getByTestId('download-photo-qr-png-btn')).not.toBeDisabled();
        expect(screen.getByTestId('switch-photo-qr-print-view-btn')).not.toBeDisabled();
      });
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('emits visible error toast and assertive LiveStatusRegion alert on auto-approve and QR token rotation failures while keeping UI state synced to server', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        return { photos: [], pendingCount: 0 };
      }
      if (url === '/api/admin/photos/qr') {
        return {
          success: true,
          uploadUrl: 'https://wedding.example.com/photos?qr=signed-v1',
          tokenVersion: 1,
          autoApproveGuestPhotos: false,
        };
      }
      return [];
    });

    mockPost.mockRejectedValue(
      new Error('TypeError: Cannot read properties of undefined\n    at rotateQr (route.ts:42)')
    );

    try {
      const { container } = render(<MediaDashboardPage />);

      const toggle = await screen.findByTestId('auto-approve-guest-photos-toggle');
      expect(toggle).toHaveAttribute('aria-checked', 'false');

      // Auto-approve toggle failure
      fireEvent.click(toggle);

      await waitFor(() => {
        expect(screen.getByTestId('media-error-announcer')).toHaveTextContent(
          'Unable to update auto-approval setting. Please try again.'
        );
      });
      expect(toggle).toHaveAttribute('aria-checked', 'false');
      expect(
        screen.getAllByText('Unable to update auto-approval setting. Please try again.').length
      ).toBeGreaterThanOrEqual(2);
      expect(container).not.toHaveTextContent('TypeError:');

      // QR token rotation failure
      fireEvent.click(screen.getByTestId('open-photo-qr-modal-btn'));
      await waitFor(() => {
        expect(screen.getByTestId('photo-qr-version-badge')).toHaveTextContent('Token v1');
      });

      fireEvent.click(screen.getByTestId('rotate-photo-qr-token-btn'));
      const confirmBtn = await screen.findByRole('button', { name: 'Confirm' });
      fireEvent.click(confirmBtn);

      await waitFor(() => {
        expect(screen.getByTestId('media-error-announcer')).toHaveTextContent(
          'Unable to rotate the guest photo QR link. Please try again.'
        );
      });
      expect(screen.getByTestId('photo-qr-version-badge')).toHaveTextContent('Token v1');
      expect(
        screen.getAllByText('Unable to rotate the guest photo QR link. Please try again.').length
      ).toBeGreaterThanOrEqual(2);

      const results = await axe(container);
      expect(results).toHaveNoViolations();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('reconciles off-page batch approvals by updating counts and clamping directly to the highest valid page', async () => {
    let remainingPending = Array.from({ length: 5 }, (_, idx) => ({
      id: `offpage-p-${idx + 1}`,
      url: `/uploads/offpage-${idx + 1}.jpg`,
      caption: `Guest Shot ${idx + 1}`,
      createdAt: `2026-06-20T20:0${idx}:00.000Z`,
    }));
    const requestedModerationPages: number[] = [];

    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        const parsed = new URL(url, 'http://localhost');
        const reqPage = Number(parsed.searchParams.get('page') || '1');
        requestedModerationPages.push(reqPage);
        const limit = 2;
        const total = remainingPending.length;
        const totalPages = total > 0 ? Math.ceil(total / limit) : 0;
        const clampedPage = total > 0 ? Math.min(reqPage, totalPages) : 1;
        const slice = remainingPending.slice((clampedPage - 1) * limit, clampedPage * limit);
        return {
          photos: slice,
          pendingCount: total,
          pagination: { page: clampedPage, limit, total, totalPages },
        };
      }
      if (url === '/api/admin/photos/qr') {
        return {
          success: true,
          uploadUrl: 'https://wedding.example.com/photos?qr=v1',
          tokenVersion: 1,
          autoApproveGuestPhotos: false,
        };
      }
      return [];
    });

    mockPost.mockImplementation(async (url: string, body: any) => {
      if (url === '/api/admin/photos/moderation/batch') {
        const ids: string[] = body.ids || [];
        remainingPending = remainingPending.filter((p) => !ids.includes(p.id));
        return {
          success: true,
          results: ids.map((id) => ({ id, success: true, action: body.action })),
        };
      }
      return { success: true };
    });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('5');
    });

    fireEvent.click(screen.getByTestId('toggle-moderation-drawer'));

    // Select both items on Page 1
    fireEvent.click(screen.getByTestId('select-all-pending-btn'));
    expect(screen.getByTestId('batch-approve-btn')).toHaveTextContent('Approve Selected (2)');

    // Navigate to Page 2, then Page 3
    fireEvent.click(screen.getByTestId('moderation-next-page-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('pending-photo-card-offpage-p-3')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('moderation-next-page-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('pending-photo-card-offpage-p-5')).toBeInTheDocument();
    });
    expect(screen.getByTestId('pending-selection-summary')).toHaveTextContent(
      '0 on Page 3 · 2 off-page'
    );

    // Approve the 2 off-page selections while standing on Page 3
    fireEvent.click(screen.getByTestId('batch-approve-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('3');
      expect(screen.getByTestId('pending-photo-counter')).toHaveTextContent('3 Pending');
      expect(screen.getByTestId('moderation-pagination-summary')).toHaveTextContent(
        'Page 2 of 2 · Showing 3–3 of 3 pending'
      );
      expect(screen.getByTestId('pending-photo-card-offpage-p-5')).toBeInTheDocument();
    });

    expect(requestedModerationPages[requestedModerationPages.length - 1]).toBe(2);
    expect(screen.queryByTestId('empty-moderation-queue')).not.toBeInTheDocument();
  });

  it('clamps multi-page mixed cross-page rejection directly from page 4 to page 2 without rendering All caught up', async () => {
    let remainingPending = Array.from({ length: 7 }, (_, idx) => ({
      id: `multi-p-${idx + 1}`,
      url: `/uploads/multi-${idx + 1}.jpg`,
      caption: `Multi Shot ${idx + 1}`,
      createdAt: `2026-06-20T21:0${idx}:00.000Z`,
    }));
    const requestedModerationPages: number[] = [];

    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        const parsed = new URL(url, 'http://localhost');
        const reqPage = Number(parsed.searchParams.get('page') || '1');
        requestedModerationPages.push(reqPage);
        const limit = 2;
        const total = remainingPending.length;
        const totalPages = total > 0 ? Math.ceil(total / limit) : 0;
        const clampedPage = total > 0 ? Math.min(reqPage, totalPages) : 1;
        const slice = remainingPending.slice((clampedPage - 1) * limit, clampedPage * limit);
        return {
          photos: slice,
          pendingCount: total,
          pagination: { page: clampedPage, limit, total, totalPages },
        };
      }
      if (url === '/api/admin/photos/qr') {
        return {
          success: true,
          uploadUrl: 'https://wedding.example.com/photos?qr=v1',
          tokenVersion: 1,
          autoApproveGuestPhotos: false,
        };
      }
      return [];
    });

    mockPost.mockImplementation(async (url: string, body: any) => {
      if (url === '/api/admin/photos/moderation/batch') {
        const ids: string[] = body.ids || [];
        remainingPending = remainingPending.filter((p) => !ids.includes(p.id));
        return {
          success: true,
          results: ids.map((id) => ({ id, success: true, action: body.action })),
        };
      }
      return { success: true };
    });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('7');
    });

    fireEvent.click(screen.getByTestId('toggle-moderation-drawer'));

    // Navigate to Page 3 and select both items on Page 3
    fireEvent.click(screen.getByTestId('moderation-next-page-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('pending-photo-card-multi-p-3')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('moderation-next-page-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('pending-photo-card-multi-p-5')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('select-all-pending-btn'));

    // Navigate to Page 4 and also select the 1 item on Page 4 (3 selected across pages 3 and 4)
    fireEvent.click(screen.getByTestId('moderation-next-page-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('pending-photo-card-multi-p-7')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('select-all-pending-btn'));

    // Trigger cross-page reject dialog and confirm
    fireEvent.click(screen.getByTestId('batch-reject-btn'));
    const confirmBtn = await screen.findByTestId('confirm-off-page-reject-btn');
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('4');
      expect(screen.getByTestId('pending-photo-counter')).toHaveTextContent('4 Pending');
      expect(screen.getByTestId('moderation-pagination-summary')).toHaveTextContent(
        'Page 2 of 2 · Showing 3–4 of 4 pending'
      );
      expect(screen.getByTestId('pending-photo-card-multi-p-3')).toBeInTheDocument();
      expect(screen.getByTestId('pending-photo-card-multi-p-4')).toBeInTheDocument();
    });

    expect(requestedModerationPages[requestedModerationPages.length - 1]).toBe(2);
    expect(screen.queryByTestId('empty-moderation-queue')).not.toBeInTheDocument();
  });

  it('guards All caught up empty state when pendingPhotos is empty while effectivePendingTotal > 0, keeping page recovery and pagination controls visible and accessible', async () => {
    let returnStrandedPage = true;
    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        const parsed = new URL(url, 'http://localhost');
        const reqPage = Number(parsed.searchParams.get('page') || '1');
        if (returnStrandedPage) {
          return {
            photos: [],
            pendingCount: 5,
            pagination: { page: 4, limit: 2, total: 5, totalPages: 3 },
          };
        }
        return {
          photos: [
            {
              id: 'recovered-p-5',
              url: '/uploads/recovered-5.jpg',
              caption: 'Recovered Page 3 Photo',
              createdAt: '2026-06-20T22:00:00.000Z',
            },
          ],
          pendingCount: 5,
          pagination: { page: reqPage, limit: 2, total: 5, totalPages: 3 },
        };
      }
      if (url === '/api/admin/photos/qr') {
        return {
          success: true,
          uploadUrl: 'https://wedding.example.com/photos?qr=v1',
          tokenVersion: 1,
          autoApproveGuestPhotos: false,
        };
      }
      return [];
    });

    const { container } = render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('5');
    });

    fireEvent.click(screen.getByTestId('toggle-moderation-drawer'));

    expect(screen.queryByTestId('empty-moderation-queue')).not.toBeInTheDocument();
    expect(
      screen.queryByText('All caught up! No guest photos waiting for review.')
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('empty-moderation-page-recovery')).toBeInTheDocument();
    expect(screen.getByTestId('moderation-pagination-controls')).toBeInTheDocument();
    expect(screen.getByTestId('moderation-pagination-summary')).toHaveTextContent(
      'Page 4 of 3 · Showing 0 of 5 pending'
    );

    const recoveryAxe = await axe(container);
    expect(recoveryAxe).toHaveNoViolations();

    returnStrandedPage = false;
    fireEvent.click(screen.getByTestId('moderation-recover-page-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('pending-photo-card-recovered-p-5')).toBeInTheDocument();
      expect(screen.queryByTestId('empty-moderation-page-recovery')).not.toBeInTheDocument();
      expect(screen.getByTestId('moderation-pagination-summary')).toHaveTextContent(
        'Page 3 of 3 · Showing 5–5 of 5 pending'
      );
    });
  });

  it('prevents duplicate per-card and batch moderation submissions with busy disabled submit locks and releases locks on failure for retry', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        return {
          photos: [
            {
              id: 'lock-p-1',
              url: '/uploads/lock-1.jpg',
              caption: 'Lock Photo 1',
              createdAt: '2026-06-20T22:00:00.000Z',
            },
            {
              id: 'lock-p-2',
              url: '/uploads/lock-2.jpg',
              caption: 'Lock Photo 2',
              createdAt: '2026-06-20T22:01:00.000Z',
            },
          ],
          pendingCount: 2,
          pagination: { page: 1, limit: 50, total: 2, totalPages: 1 },
        };
      }
      if (url === '/api/admin/photos/qr') {
        return {
          success: true,
          uploadUrl: 'https://wedding.example.com/photos?qr=v1',
          tokenVersion: 1,
          autoApproveGuestPhotos: false,
        };
      }
      return [];
    });

    let rejectFirstPatch!: (err: Error) => void;
    mockPatch.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirstPatch = reject;
        })
    );

    try {
      render(<MediaDashboardPage />);

      await waitFor(() => {
        expect(screen.getByTestId('pending-count-badge')).toHaveTextContent('2');
      });

      fireEvent.click(screen.getByTestId('toggle-moderation-drawer'));

      const approveP1 = screen.getByTestId('approve-photo-lock-p-1');
      const rejectP1 = screen.getByTestId('reject-photo-lock-p-1');

      // Rapid double-click on per-card Approve sends only one PATCH
      fireEvent.click(approveP1);
      fireEvent.click(approveP1);
      expect(mockPatch).toHaveBeenCalledTimes(1);

      await waitFor(() => {
        expect(approveP1).toBeDisabled();
        expect(approveP1).toHaveAttribute('aria-busy', 'true');
        expect(rejectP1).toBeDisabled();
        expect(rejectP1).toHaveAttribute('aria-busy', 'true');
      });

      // Fail first attempt -> lock releases in finally so item stays retryable
      rejectFirstPatch(new Error('Temporary network hiccup'));

      await waitFor(() => {
        expect(screen.getByTestId('pending-error-badge-lock-p-1')).toBeInTheDocument();
        expect(approveP1).not.toBeDisabled();
        expect(approveP1).not.toHaveAttribute('aria-busy');
        expect(rejectP1).not.toBeDisabled();
      });

      // Now select both items and rapid double-click Approve Selected
      fireEvent.click(screen.getByTestId('select-all-pending-btn'));
      let resolveBatch!: (value: unknown) => void;
      mockPost.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveBatch = resolve;
          })
      );

      const batchApproveBtn = screen.getByTestId('batch-approve-btn');
      const batchRejectBtn = screen.getByTestId('batch-reject-btn');

      fireEvent.click(batchApproveBtn);
      fireEvent.click(batchApproveBtn);
      expect(mockPost).toHaveBeenCalledTimes(1);

      await waitFor(() => {
        expect(batchApproveBtn).toBeDisabled();
        expect(batchApproveBtn).toHaveAttribute('aria-busy', 'true');
        expect(batchRejectBtn).toBeDisabled();
        expect(batchRejectBtn).toHaveAttribute('aria-busy', 'true');
        expect(approveP1).toBeDisabled();
        expect(approveP1).toHaveAttribute('aria-busy', 'true');
      });

      resolveBatch({
        success: true,
        results: [
          { id: 'lock-p-1', success: true, action: 'approve' },
          { id: 'lock-p-2', success: true, action: 'approve' },
        ],
      });

      await waitFor(() => {
        expect(screen.getByTestId('empty-moderation-queue')).toBeInTheDocument();
      });
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('preserves cross-page ZIP selections, moderation drafts, open editor form, and focus during pagination refresh', async () => {
    let resolvePage2!: (value: unknown) => void;
    let page2CallCount = 0;

    mockGet.mockImplementation((url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        return Promise.resolve({
          photos: [
            {
              id: 'pending-keep-1',
              url: '/uploads/pending-keep-1.jpg',
              caption: 'Original pending caption',
              createdAt: '2026-06-20T22:00:00.000Z',
            },
          ],
          pendingCount: 1,
          pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
        });
      }
      if (url === '/api/admin/photos/qr') {
        return Promise.resolve({
          success: true,
          uploadUrl: 'https://wedding.example.com/photos?qr=v1',
          tokenVersion: 1,
          autoApproveGuestPhotos: false,
        });
      }
      if (url.includes('page=2')) {
        page2CallCount += 1;
        return new Promise((resolve) => {
          resolvePage2 = resolve;
        });
      }
      return Promise.resolve({
        data: [
          {
            id: 'media-p1-1',
            url: '/uploads/p1-1.jpg',
            altText: 'Page 1 Photo',
            isDecorative: false,
            publishToGallery: true,
            moderationStatus: 'APPROVED',
          },
        ],
        total: 3,
        totalPages: 3,
        page: 1,
      });
    });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByTestId('media-checkbox-media-p1-1')).toBeInTheDocument();
    });

    // 1. Select an item for ZIP export
    fireEvent.click(screen.getByTestId('media-checkbox-media-p1-1'));
    expect(screen.getByTestId('export-selected-admin-btn')).toHaveTextContent(
      'Export Eligible (1) (.zip)'
    );

    // 2. Open moderation drawer and create a draft edit
    fireEvent.click(screen.getByTestId('toggle-moderation-drawer'));
    const pendingCaptionInput = screen.getByTestId(
      'pending-caption-input-pending-keep-1'
    ) as HTMLInputElement;
    fireEvent.change(pendingCaptionInput, { target: { value: 'Unsaved moderation draft' } });
    expect(pendingCaptionInput.value).toBe('Unsaved moderation draft');

    // 3. Open inline editor and enter unsaved text
    fireEvent.click(screen.getByTestId('edit-media-btn-media-p1-1'));
    const captionInput = screen.getByTestId('media-caption-input') as HTMLInputElement;
    fireEvent.change(captionInput, { target: { value: 'Unsaved inline editor caption' } });

    // 4. Focus Next and click to start Page 2 refresh
    const nextBtn = screen.getByRole('button', { name: 'Next page' });
    nextBtn.focus();
    expect(document.activeElement).toBe(nextBtn);

    fireEvent.click(nextBtn);

    // While refreshing: AdminViewState keeps children mounted, shows aria-busy + polite status, and Next keeps focus via aria-disabled
    await waitFor(() => {
      const status = screen.getByTestId('admin-view-refreshing-status');
      expect(status).toHaveAttribute('role', 'status');
      expect(status).toHaveAttribute('aria-live', 'polite');
      expect(status).toHaveTextContent('Loading media page...');
      expect(status.parentElement).toHaveAttribute('aria-busy', 'true');
    });

    expect(nextBtn).not.toBeDisabled();
    expect(nextBtn).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement).toBe(nextBtn);

    // Clicking Next again while loading is ignored
    fireEvent.click(nextBtn);
    expect(page2CallCount).toBe(1);

    // Selections, moderation draft, and open editor stay mounted during refresh
    expect(screen.getByTestId('export-selected-admin-btn')).toHaveTextContent(
      'Export Eligible (1) (.zip)'
    );
    expect(
      (screen.getByTestId('pending-caption-input-pending-keep-1') as HTMLInputElement).value
    ).toBe('Unsaved moderation draft');
    expect((screen.getByTestId('media-caption-input') as HTMLInputElement).value).toBe(
      'Unsaved inline editor caption'
    );

    // Resolve Page 2
    resolvePage2({
      data: [
        {
          id: 'media-p2-1',
          url: '/uploads/p2-1.jpg',
          altText: 'Page 2 Photo',
          isDecorative: false,
          publishToGallery: true,
          moderationStatus: 'APPROVED',
        },
      ],
      total: 3,
      totalPages: 3,
      page: 2,
    });

    await waitFor(() => {
      expect(screen.getByTestId('media-checkbox-media-p2-1')).toBeInTheDocument();
      expect(screen.queryByTestId('admin-view-refreshing-status')).not.toBeInTheDocument();
    });

    // Everything is still intact and Next still has focus on Page 2 of 3
    expect(screen.getByTestId('export-selected-admin-btn')).toHaveTextContent(
      'Export Eligible (1) (.zip)'
    );
    expect(
      (screen.getByTestId('pending-caption-input-pending-keep-1') as HTMLInputElement).value
    ).toBe('Unsaved moderation draft');
    expect((screen.getByTestId('media-caption-input') as HTMLInputElement).value).toBe(
      'Unsaved inline editor caption'
    );
    expect(document.activeElement).toBe(nextBtn);
  });

  it('hands off focus to the opposite pagination button when reaching boundary pages', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        return Promise.resolve({ photos: [], pendingCount: 0, pagination: { page: 1, limit: 50, total: 0, totalPages: 0 } });
      }
      if (url === '/api/admin/photos/qr') {
        return Promise.resolve({
          success: true,
          uploadUrl: 'https://wedding.example.com/photos?qr=v1',
          tokenVersion: 1,
          autoApproveGuestPhotos: false,
        });
      }
      if (url.includes('page=2')) {
        return Promise.resolve({
          data: [{ id: 'b-2', url: '/uploads/b2.jpg', altText: 'Boundary 2', isDecorative: false }],
          total: 2,
          totalPages: 2,
          page: 2,
        });
      }
      return Promise.resolve({
        data: [{ id: 'b-1', url: '/uploads/b1.jpg', altText: 'Boundary 1', isDecorative: false }],
        total: 2,
        totalPages: 2,
        page: 1,
      });
    });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByTestId('edit-media-btn-b-1')).toBeInTheDocument();
    });

    const prevBtn = screen.getByRole('button', { name: 'Previous page' });
    const nextBtn = screen.getByRole('button', { name: 'Next page' });

    expect(prevBtn).toBeDisabled();
    expect(nextBtn).not.toBeDisabled();

    // Focus Next and advance to Page 2 (last page) -> focus hands off to Previous
    nextBtn.focus();
    fireEvent.click(nextBtn);

    await waitFor(() => {
      expect(screen.getByTestId('edit-media-btn-b-2')).toBeInTheDocument();
      expect(nextBtn).toBeDisabled();
      expect(document.activeElement).toBe(prevBtn);
    });

    // Now click Previous to return to Page 1 (first page) -> focus hands off to Next
    fireEvent.click(prevBtn);

    await waitFor(() => {
      expect(screen.getByTestId('edit-media-btn-b-1')).toBeInTheDocument();
      expect(prevBtn).toBeDisabled();
      expect(document.activeElement).toBe(nextBtn);
    });
  });

  it('preserves previous page and selections when a pagination refresh fails after initial load', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let failPage2 = true;

    mockGet.mockImplementation((url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        return Promise.resolve({ photos: [], pendingCount: 0, pagination: { page: 1, limit: 50, total: 0, totalPages: 0 } });
      }
      if (url === '/api/admin/photos/qr') {
        return Promise.resolve({
          success: true,
          uploadUrl: 'https://wedding.example.com/photos?qr=v1',
          tokenVersion: 1,
          autoApproveGuestPhotos: false,
        });
      }
      if (url.includes('page=2')) {
        if (failPage2) {
          return Promise.reject(new Error('Page 2 network timeout'));
        }
        return Promise.resolve({
          data: [{ id: 'fail-p2', url: '/uploads/fail-p2.jpg', altText: 'Recovered Page 2', isDecorative: false }],
          total: 2,
          totalPages: 2,
          page: 2,
        });
      }
      return Promise.resolve({
        data: [
          {
            id: 'fail-p1',
            url: '/uploads/fail-p1.jpg',
            altText: 'Page 1 Stay Mounted',
            isDecorative: false,
            publishToGallery: true,
            moderationStatus: 'APPROVED',
          },
        ],
        total: 2,
        totalPages: 2,
        page: 1,
      });
    });

    try {
      render(<MediaDashboardPage />);

      await waitFor(() => {
        expect(screen.getByTestId('media-checkbox-fail-p1')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByTestId('media-checkbox-fail-p1'));
      expect(screen.getByTestId('export-selected-admin-btn')).toHaveTextContent(
        'Export Eligible (1) (.zip)'
      );

      const nextBtn = screen.getByRole('button', { name: 'Next page' });
      fireEvent.click(nextBtn);

      await waitFor(() => {
        expect(screen.getByTestId('media-error-announcer')).toHaveTextContent(
          'Failed to load media page: Page 2 network timeout'
        );
      });

      // Previous page and selections remain mounted (no AdminErrorCard)
      expect(screen.queryByRole('heading', { name: 'Something went wrong' })).not.toBeInTheDocument();
      expect(screen.getByTestId('media-checkbox-fail-p1')).toBeChecked();
      expect(screen.getByTestId('media-pagination-controls')).toHaveTextContent('Page 1 of 2');

      // Retrying Next succeeds
      failPage2 = false;
      fireEvent.click(nextBtn);

      await waitFor(() => {
        expect(screen.getByTestId('edit-media-btn-fail-p2')).toBeInTheDocument();
        expect(screen.getByTestId('media-pagination-controls')).toHaveTextContent('Page 2 of 2');
      });
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('locks Save and Cancel during in-flight save, prevents duplicates, and unlocks on error', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    mockGet.mockImplementation((url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        return Promise.resolve({ photos: [], pendingCount: 0, pagination: { page: 1, limit: 50, total: 0, totalPages: 0 } });
      }
      if (url === '/api/admin/photos/qr') {
        return Promise.resolve({
          success: true,
          uploadUrl: 'https://wedding.example.com/photos?qr=v1',
          tokenVersion: 1,
          autoApproveGuestPhotos: false,
        });
      }
      return Promise.resolve({
        data: [
          {
            id: 'save-lock-1',
            url: '/uploads/save-lock-1.jpg',
            altText: 'Save Lock Photo',
            isDecorative: false,
          },
        ],
        total: 1,
        totalPages: 1,
        page: 1,
      });
    });

    let rejectFirstPut!: (err: Error) => void;
    mockPut
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectFirstPut = reject;
          })
      )
      .mockResolvedValueOnce({ id: 'save-lock-1' });

    try {
      render(<MediaDashboardPage />);

      await waitFor(() => {
        expect(screen.getByTestId('edit-media-btn-save-lock-1')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByTestId('edit-media-btn-save-lock-1'));
      const saveBtn = screen.getByTestId('media-editor-save-btn');
      const cancelBtn = screen.getByTestId('media-editor-cancel-btn');

      // Double-click Save rapidly -> only one PUT fired
      fireEvent.click(saveBtn);
      fireEvent.click(saveBtn);
      expect(mockPut).toHaveBeenCalledTimes(1);

      await waitFor(() => {
        expect(saveBtn).toBeDisabled();
        expect(saveBtn).toHaveAttribute('aria-busy', 'true');
        expect(saveBtn).toHaveTextContent('Saving...');
        expect(cancelBtn).toBeDisabled();
      });

      // Reject first save -> lock releases and editor remains open
      rejectFirstPut(new Error('Database busy'));

      await waitFor(() => {
        expect(saveBtn).not.toBeDisabled();
        expect(saveBtn).toHaveTextContent('Save');
        expect(cancelBtn).not.toBeDisabled();
      });

      // Retry succeeds -> editor closes and focus returns to originating Edit button
      fireEvent.click(saveBtn);

      await waitFor(() => {
        expect(screen.queryByTestId('media-editor-save-btn')).not.toBeInTheDocument();
        expect(document.activeElement).toBe(screen.getByTestId('edit-media-btn-save-lock-1'));
      });
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('guards unsaved inline editor changes with confirm and handles focus handoff including off-page fallback', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url.startsWith('/api/admin/photos/moderation')) {
        return Promise.resolve({ photos: [], pendingCount: 0, pagination: { page: 1, limit: 50, total: 0, totalPages: 0 } });
      }
      if (url === '/api/admin/photos/qr') {
        return Promise.resolve({
          success: true,
          uploadUrl: 'https://wedding.example.com/photos?qr=v1',
          tokenVersion: 1,
          autoApproveGuestPhotos: false,
        });
      }
      if (url.includes('page=2')) {
        return Promise.resolve({
          data: [
            { id: 'focus-p2-1', url: '/uploads/focus-p2-1.jpg', altText: 'Page 2 Card', isDecorative: false },
          ],
          total: 3,
          totalPages: 2,
          page: 2,
        });
      }
      return Promise.resolve({
        data: [
          { id: 'focus-p1-1', url: '/uploads/focus-p1-1.jpg', altText: 'Card One', isDecorative: false },
          { id: 'focus-p1-2', url: '/uploads/focus-p1-2.jpg', altText: 'Card Two', isDecorative: false },
        ],
        total: 3,
        totalPages: 2,
        page: 1,
      });
    });

    render(<MediaDashboardPage />);

    await waitFor(() => {
      expect(screen.getByTestId('edit-media-btn-focus-p1-1')).toBeInTheDocument();
    });

    // Opening Edit moves focus into Image URL input
    fireEvent.click(screen.getByTestId('edit-media-btn-focus-p1-1'));
    const urlInput = screen.getByLabelText('Image URL') as HTMLInputElement;
    expect(document.activeElement).toBe(urlInput);

    // Clean cancel closes immediately without confirmation and restores focus to Card One Edit button
    fireEvent.click(screen.getByTestId('media-editor-cancel-btn'));
    expect(screen.queryByText('Edit Media')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByTestId('edit-media-btn-focus-p1-1'));

    // Dirty edit -> Cancel triggers confirm; rejecting confirm keeps unsaved text
    fireEvent.click(screen.getByTestId('edit-media-btn-focus-p1-1'));
    fireEvent.change(screen.getByTestId('media-caption-input'), {
      target: { value: 'Dirty unsaved caption' },
    });
    fireEvent.click(screen.getByTestId('media-editor-cancel-btn'));

    await waitFor(() => {
      expect(screen.getByText('Discard unsaved media changes?')).toBeInTheDocument();
    });

    // Click Cancel in confirmation dialog (keep editing)
    const dialogCancelButtons = screen.getAllByRole('button', { name: 'Cancel' });
    fireEvent.click(dialogCancelButtons[dialogCancelButtons.length - 1]);

    await waitFor(() => {
      expect(screen.queryByText('Discard unsaved media changes?')).not.toBeInTheDocument();
    });
    expect((screen.getByTestId('media-caption-input') as HTMLInputElement).value).toBe(
      'Dirty unsaved caption'
    );

    // Switching to Card Two while dirty triggers confirm; confirming loads Card Two and focuses URL input
    fireEvent.click(screen.getByTestId('edit-media-btn-focus-p1-2'));
    await waitFor(() => {
      expect(screen.getByText('Discard unsaved media changes?')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      expect((screen.getByLabelText('Image URL') as HTMLInputElement).value).toBe(
        '/uploads/focus-p1-2.jpg'
      );
      expect(document.activeElement).toBe(screen.getByLabelText('Image URL'));
    });

    // Paginate to Page 2 while editing Card Two (Card Two is no longer on Page 2)
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => {
      expect(screen.getByTestId('edit-media-btn-focus-p2-1')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('edit-media-btn-focus-p1-2')).not.toBeInTheDocument();

    // Closing editor falls back focus to Add Media button since originating card is off-page
    fireEvent.click(screen.getByTestId('media-editor-cancel-btn'));
    await waitFor(() => {
      expect(screen.queryByText('Edit Media')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(screen.getByTestId('add-media-btn'));
    });
  });
});
