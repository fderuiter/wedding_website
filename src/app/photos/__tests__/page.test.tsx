import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import PhotosPage from '../page';
import { PhotoGalleryClient } from '@/components/photos/PhotoGalleryClient';
import { getAppConfig } from '@/lib/config';
import { contentService } from '@/features/content';
import { isAdminRequest } from '@/core/auth/auth.server';
import { isGuestRequest } from '@/core/auth/guest.server';
import { notFound } from 'next/navigation';
import { isFeatureEnabled } from '@/lib/modules';
import {
  enforceActiveGuestPageSession,
  getActivePhotoUploadSession,
  getGuestInviteSession,
} from '@/core/auth/guestInviteSession';
import { getSignedPhotoUploadSession } from '@/core/auth/photoUploadToken';
import {
  buildPhotoPollSnapshot,
  getOrLoadPhotoPollSnapshot,
  invalidatePhotoPollSnapshotCache,
} from '@/lib/photoPollSnapshotCache';

const mockRedirect = jest.fn((url: string) => {
  throw new Error(`NEXT_REDIRECT:${url}`);
});

jest.mock('next/navigation', () => ({
  notFound: jest.fn(),
  redirect: (url: string) => mockRedirect(url),
}));

// Mock dependencies
jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({
    modules: { gallery: true },
    photoAlbumUrl: '',
    guestPhotoQrTokenVersion: 1,
  }),
}));

jest.mock('@/lib/modules', () => ({
  isFeatureEnabled: jest.fn().mockReturnValue(true),
}));

jest.mock('@/core/auth/auth.server', () => ({
  isAdminRequest: jest.fn().mockResolvedValue(false),
}));

jest.mock('@/core/auth/guest.server', () => ({
  isGuestRequest: jest.fn().mockResolvedValue(false),
}));

jest.mock('@/core/auth/guestInviteSession', () => ({
  enforceActiveGuestPageSession: jest.fn().mockResolvedValue(undefined),
  getActivePhotoUploadSession: jest.fn().mockResolvedValue(null),
  getGuestInviteSession: jest.fn().mockResolvedValue(null),
}));

jest.mock('@/core/auth/photoUploadToken', () => ({
  getSignedPhotoUploadSession: jest.fn().mockResolvedValue(null),
}));
jest.mock('@/features/content', () => ({
  contentService: {
    getPublicPhotos: jest.fn().mockResolvedValue([]),
  },
}));

jest.mock('@/lib/query-wrapper', () => ({
  withPageQuery: jest.fn().mockImplementation(async (fn) => fn()),
}));

jest.mock('@/components/photos/PhotoGalleryClient', () => ({
  PhotoGalleryClient: jest.fn(() => <div data-testid="photo-gallery-client" />),
}));

describe('PhotosPage', () => {
  const originalStaticExport = process.env.STATIC_EXPORT;

  beforeEach(() => {
    jest.clearAllMocks();
    invalidatePhotoPollSnapshotCache();
    delete process.env.STATIC_EXPORT;
    (getAppConfig as unknown as jest.Mock).mockResolvedValue({
      modules: { gallery: true },
      photoAlbumUrl: '',
      guestPhotoQrTokenVersion: 1,
    });
    (isFeatureEnabled as unknown as jest.Mock).mockReturnValue(true);
    (enforceActiveGuestPageSession as jest.Mock).mockResolvedValue(undefined);
    (contentService.getPublicPhotos as jest.Mock).mockResolvedValue([]);
    (isAdminRequest as jest.Mock).mockResolvedValue(false);
    (isGuestRequest as jest.Mock).mockResolvedValue(false);
    (getGuestInviteSession as jest.Mock).mockResolvedValue(null);
    (getSignedPhotoUploadSession as jest.Mock).mockResolvedValue(null);
    (getActivePhotoUploadSession as jest.Mock).mockResolvedValue(null);
  });

  afterAll(() => {
    if (originalStaticExport === undefined) {
      delete process.env.STATIC_EXPORT;
    } else {
      process.env.STATIC_EXPORT = originalStaticExport;
    }
  });

  it('passes empty initialPhotos and omits hardcoded Google Photos links when zero approved photos exist', async () => {
    const pageElement = await PhotosPage();
    const { container } = render(pageElement);

    expect(
      screen.getByRole('heading', { level: 1, name: /our wedding photos/i })
    ).toBeInTheDocument();

    expect(screen.getByTestId('photo-gallery-client')).toBeInTheDocument();

    expect(PhotoGalleryClient).toHaveBeenCalledWith(
      expect.objectContaining({
        initialPhotos: [],
        defaultTab: 'curated',
        isAdmin: false,
      }),
      undefined
    );

    const widgetContainer = container.querySelector('.pa-gallery-player-widget');
    expect(widgetContainer).not.toBeInTheDocument();
    expect(screen.queryByTestId('photos-fallback-indicator')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /view full album/i })
    ).not.toBeInTheDocument();
  });

  it('renders configured external album link when photoAlbumUrl is set', async () => {
    (getAppConfig as unknown as jest.Mock).mockResolvedValue({
      modules: { gallery: true },
      photoAlbumUrl: 'https://album.example.com/our-wedding',
    });

    const pageElement = await PhotosPage();
    render(pageElement);

    const albumLink = screen.getByRole('link', {
      name: /view full album \(opens in a new tab\)/i,
    });
    expect(albumLink).toBeInTheDocument();
    expect(albumLink).toHaveAttribute(
      'href',
      'https://album.example.com/our-wedding'
    );
  });

  it('preserves real UUIDs, captions, guest category, timestamps, displayOrder, and admin status when hydrating approved nodes', async () => {
    (isAdminRequest as jest.Mock).mockResolvedValue(true);
    const curatedCreatedAt = new Date('2026-06-20T18:00:00.000Z');
    const curatedUpdatedAt = new Date('2026-06-20T18:05:00.000Z');
    const guestCreatedAt = new Date('2026-06-20T19:00:00.000Z');
    const guestUpdatedAt = new Date('2026-06-20T19:10:00.000Z');
    (contentService.getPublicPhotos as jest.Mock).mockResolvedValue([
      {
        id: '11111111-1111-4111-8111-111111111111',
        type: 'Photo',
        tags: ['gallery', 'curated'],
        data: {
          url: '/uploads/curated-vows.jpg',
          title: 'First Kiss',
          displayOrder: 2,
          status: 'APPROVED',
          isVisible: true,
        },
        createdAt: curatedCreatedAt,
        updatedAt: curatedUpdatedAt,
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        type: 'Photo',
        tags: ['gallery', 'guest-upload'],
        data: {
          url: '/uploads/photos/dancefloor.jpg',
          title: 'Dance Floor Joy',
          status: 'APPROVED',
          isVisible: true,
        },
        createdAt: guestCreatedAt,
        updatedAt: guestUpdatedAt,
      },
    ]);

    const pageElement = await PhotosPage();
    render(pageElement);

    expect(PhotoGalleryClient).toHaveBeenCalledWith(
      expect.objectContaining({
        isAdmin: true,
        defaultTab: 'curated',
        initialPhotos: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            url: '/uploads/curated-vows.jpg',
            title: 'First Kiss',
            isGuestUpload: false,
            category: 'curated',
            createdAt: curatedCreatedAt.toISOString(),
            updatedAt: curatedUpdatedAt.toISOString(),
            displayOrder: 2,
          },
          {
            id: '22222222-2222-4222-8222-222222222222',
            url: '/uploads/photos/dancefloor.jpg',
            title: 'Dance Floor Joy',
            isGuestUpload: true,
            category: 'guest',
            createdAt: guestCreatedAt.toISOString(),
            updatedAt: guestUpdatedAt.toISOString(),
          },
        ],
      }),
      undefined
    );
  });

  it('maps mediaId, caption, uploaderName, and timestamps onto PublicPhotoItem objects and defaults to guest tab when only guest photos exist', async () => {
    const createdAt = new Date('2026-06-20T21:00:00.000Z');
    const updatedAt = new Date('2026-06-20T21:15:00.000Z');
    (contentService.getPublicPhotos as jest.Mock).mockResolvedValue([
      {
        id: '33333333-3333-4333-8333-333333333333',
        type: 'Photo',
        tags: ['gallery', 'guest-upload'],
        data: {
          mediaId: '44444444-4444-4444-8444-444444444444',
          url: '/uploads/photos/sparklers.jpg',
          title: 'Sparkler exit!',
          caption: 'Sparkler exit!',
          uploaderName: 'Aunt Clara',
          originalFilename: 'IMG_1234.HEIC',
          status: 'APPROVED',
          isVisible: true,
        },
        createdAt,
        updatedAt,
      },
    ]);

    const pageElement = await PhotosPage();
    render(pageElement);

    expect(PhotoGalleryClient).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultTab: 'guest',
        initialPhotos: [
          {
            id: '33333333-3333-4333-8333-333333333333',
            mediaId: '44444444-4444-4444-8444-444444444444',
            url: '/uploads/photos/sparklers.jpg',
            title: 'Sparkler exit!',
            caption: 'Sparkler exit!',
            uploaderName: 'Aunt Clara',
            isGuestUpload: true,
            category: 'guest',
            createdAt: createdAt.toISOString(),
            updatedAt: updatedAt.toISOString(),
          },
        ],
      }),
      undefined
    );
  });

  it('activates guest tab via searchParams.tab=guest, prefills defaultUploaderName from getGuestInviteSession, and prioritizes title over caption', async () => {
    (getGuestInviteSession as jest.Mock).mockResolvedValue({
      code: 'RIVERA26',
      guestName: 'The Rivera Household',
      guestIds: ['g1'],
    });
    (contentService.getPublicPhotos as jest.Mock).mockResolvedValue([
      {
        id: 'curated-node-1',
        type: 'Photo',
        tags: ['gallery', 'curated'],
        data: {
          url: '/uploads/curated-1.jpg',
          title: 'Admin Edited Title',
          caption: 'Old Caption',
          status: 'APPROVED',
          isVisible: true,
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    const pageElement = await PhotosPage({
      searchParams: Promise.resolve({ tab: 'guest' }),
    });
    render(pageElement);

    expect(PhotoGalleryClient).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultTab: 'guest',
        defaultUploaderName: 'The Rivera Household',
        initialPhotos: [
          expect.objectContaining({
            id: 'curated-node-1',
            title: 'Admin Edited Title',
            caption: 'Old Caption',
          }),
        ],
      }),
      undefined
    );
  });

  it('defaults photo-scoped visitors to the guest upload tab even without ?tab=guest', async () => {
    (getSignedPhotoUploadSession as jest.Mock).mockResolvedValue({
      purpose: 'photo_upload_session',
      v: 1,
      iat: 1000,
      exp: 9999999999999,
    });
    (getActivePhotoUploadSession as jest.Mock).mockResolvedValue({
      purpose: 'photo_upload_session',
      v: 1,
      iat: 1000,
      exp: 9999999999999,
    });

    const pageElement = await PhotosPage();
    render(pageElement);

    expect(getActivePhotoUploadSession).toHaveBeenCalledWith();
    expect(PhotoGalleryClient).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultTab: 'guest',
      }),
      undefined
    );
  });

  it('redirects photo-scoped visitors to /guest/login when QR token version was rotated', async () => {
    (getSignedPhotoUploadSession as jest.Mock).mockResolvedValue({
      purpose: 'photo_upload_session',
      v: 1,
      iat: 1000,
      exp: 9999999999999,
    });
    (getActivePhotoUploadSession as jest.Mock).mockResolvedValue(null);

    await expect(PhotosPage()).rejects.toThrow(
      'NEXT_REDIRECT:/guest/login?callbackUrl=%2Fphotos%3Ftab%3Dguest'
    );
  });

  it('skips searchParams, isAdminRequest, getGuestInviteSession, and getSignedPhotoUploadSession when STATIC_EXPORT=true', async () => {
    const prevStaticExport = process.env.STATIC_EXPORT;
    process.env.STATIC_EXPORT = 'true';
    const dynamicSearchParams = Promise.reject(
      new Error('searchParams should not be read during static export')
    );

    try {
      const pageElement = await PhotosPage({ searchParams: dynamicSearchParams });
      render(pageElement);

      expect(isAdminRequest).not.toHaveBeenCalled();
      expect(getGuestInviteSession).not.toHaveBeenCalled();
      expect(getSignedPhotoUploadSession).not.toHaveBeenCalled();
      expect(PhotoGalleryClient).toHaveBeenCalledWith(
        {
          initialPhotos: [],
          defaultTab: 'curated',
          isAdmin: false,
        },
        undefined
      );
    } finally {
      if (prevStaticExport === undefined) {
        delete process.env.STATIC_EXPORT;
      } else {
        process.env.STATIC_EXPORT = prevStaticExport;
      }
      // Prevent unhandled rejection warning on the unused rejected promise
      dynamicSearchParams.catch(() => {});
    }
  });

  it('fetches only the first page of the active tab and passes exact category counts when 500 approved photos exist', async () => {
    const mockGetPublicPhotoCounts = jest.fn().mockResolvedValue({ curated: 320, guest: 180 });
    (contentService as unknown as { getPublicPhotoCounts?: typeof mockGetPublicPhotoCounts }).getPublicPhotoCounts =
      mockGetPublicPhotoCounts;

    try {
      const twentyFiveCurated = Array.from({ length: 25 }, (_, i) => ({
        id: `curated-${i + 1}`,
        type: 'Photo',
        tags: ['gallery', 'curated'],
        data: {
          url: `/uploads/curated-${i + 1}.jpg`,
          title: `Curated ${i + 1}`,
          status: 'APPROVED',
          isVisible: true,
        },
        createdAt: new Date(Date.UTC(2026, 5, 20, 18, 0, 50 - i)),
        updatedAt: new Date(Date.UTC(2026, 5, 20, 18, 0, 50 - i)),
      }));
      (contentService.getPublicPhotos as jest.Mock).mockResolvedValueOnce(twentyFiveCurated);

      const pageElement = await PhotosPage();
      render(pageElement);

      expect(mockGetPublicPhotoCounts).toHaveBeenCalledTimes(1);
      expect(contentService.getPublicPhotos).toHaveBeenCalledWith({
        category: 'curated',
        limit: 24,
        peekNext: true,
      });

      const passedProps = (PhotoGalleryClient as jest.Mock).mock.calls[0][0];
      expect(passedProps.initialPhotos).toHaveLength(24);
      expect(passedProps.defaultTab).toBe('curated');
      expect(passedProps.initialCounts).toEqual({ curated: 320, guest: 180 });
      expect(passedProps.initialPagination).toEqual({
        curated: {
          nextCursor: expect.any(String),
          hasMore: true,
          loaded: true,
        },
        guest: {
          nextCursor: null,
          hasMore: true,
          loaded: false,
        },
      });
    } finally {
      delete (contentService as unknown as { getPublicPhotoCounts?: unknown }).getPublicPhotoCounts;
    }
  });

  it('marks otherTab as loaded when initialCounts[otherTab] is 0 and sets defaultTab hasMore to false when cursor cannot be encoded', async () => {
    const mockGetPublicPhotoCounts = jest.fn().mockResolvedValue({ curated: 25, guest: 0 });
    (contentService as unknown as { getPublicPhotoCounts?: typeof mockGetPublicPhotoCounts }).getPublicPhotoCounts =
      mockGetPublicPhotoCounts;

    try {
      const twentyFiveCurated = Array.from({ length: 25 }, (_, i) => ({
        id: `curated-${i + 1}`,
        type: 'Photo',
        tags: ['gallery', 'curated'],
        data: {
          url: `/uploads/curated-${i + 1}.jpg`,
          title: `Curated ${i + 1}`,
          status: 'APPROVED',
          isVisible: true,
        },
        // Make the 24th item (index 23) have an invalid createdAt so encodePhotoCursor returns null
        createdAt: i === 23 ? new Date('invalid') : new Date(Date.UTC(2026, 5, 20, 18, 0, 50 - i)),
        updatedAt: new Date(Date.UTC(2026, 5, 20, 18, 0, 50 - i)),
      }));
      (contentService.getPublicPhotos as jest.Mock).mockResolvedValueOnce(twentyFiveCurated);

      const pageElement = await PhotosPage();
      render(pageElement);

      const passedProps = (PhotoGalleryClient as jest.Mock).mock.calls[0][0];
      expect(passedProps.initialPagination).toEqual({
        curated: {
          nextCursor: null,
          hasMore: false,
          loaded: true,
        },
        guest: {
          nextCursor: null,
          hasMore: false,
          loaded: true,
        },
      });
    } finally {
      delete (contentService as unknown as { getPublicPhotoCounts?: unknown }).getPublicPhotoCounts;
    }
  });

  it('reuses warm cached counts from a polling snapshot or prior render and reloads after invalidation', async () => {
    const mockGetPublicPhotoCounts = jest
      .fn()
      .mockResolvedValue({ curated: 12, guest: 8 });
    (contentService as unknown as { getPublicPhotoCounts?: typeof mockGetPublicPhotoCounts }).getPublicPhotoCounts =
      mockGetPublicPhotoCounts;

    try {
      // Seed a warm polling snapshot with counts
      await getOrLoadPhotoPollSnapshot(async () =>
        buildPhotoPollSnapshot(['p1'], new Date('2026-06-20T18:00:00.000Z'), {
          counts: { curated: 5, guest: 3 },
        })
      );

      render(await PhotosPage());
      expect(mockGetPublicPhotoCounts).not.toHaveBeenCalled();
      expect((PhotoGalleryClient as jest.Mock).mock.calls[0][0].initialCounts).toEqual({
        curated: 5,
        guest: 3,
      });

      // After invalidation, SSR reloads counts once and reuses them on subsequent renders
      invalidatePhotoPollSnapshotCache();
      render(await PhotosPage());
      render(await PhotosPage());

      expect(mockGetPublicPhotoCounts).toHaveBeenCalledTimes(1);
      expect((PhotoGalleryClient as jest.Mock).mock.calls[1][0].initialCounts).toEqual({
        curated: 12,
        guest: 8,
      });
      expect((PhotoGalleryClient as jest.Mock).mock.calls[2][0].initialCounts).toEqual({
        curated: 12,
        guest: 8,
      });
    } finally {
      delete (contentService as unknown as { getPublicPhotoCounts?: unknown }).getPublicPhotoCounts;
    }
  });

  it('dispatches getPublicPhotoCounts and getPublicPhotos in parallel when ?tab=guest is set', async () => {
    let resolveCounts!: (value: { curated: number; guest: number }) => void;
    let resolvePhotos!: (value: unknown[]) => void;

    const mockGetPublicPhotoCounts = jest.fn(
      () =>
        new Promise<{ curated: number; guest: number }>((resolve) => {
          resolveCounts = resolve;
        })
    );
    (contentService as unknown as { getPublicPhotoCounts?: typeof mockGetPublicPhotoCounts }).getPublicPhotoCounts =
      mockGetPublicPhotoCounts;
    (contentService.getPublicPhotos as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePhotos = resolve;
        })
    );

    try {
      const pagePromise = PhotosPage({
        searchParams: Promise.resolve({ tab: 'guest' }),
      });

      // Flush microtasks up to Promise.all dispatch
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Both queries must be in-flight concurrently before either resolves
      expect(mockGetPublicPhotoCounts).toHaveBeenCalledTimes(1);
      expect(contentService.getPublicPhotos).toHaveBeenCalledTimes(1);
      expect(contentService.getPublicPhotos).toHaveBeenCalledWith({
        category: 'guest',
        limit: 24,
        peekNext: true,
      });

      resolveCounts({ curated: 10, guest: 4 });
      resolvePhotos([]);

      const pageElement = await pagePromise;
      render(pageElement);

      expect(PhotoGalleryClient).toHaveBeenCalledWith(
        expect.objectContaining({
          defaultTab: 'guest',
          initialCounts: { curated: 10, guest: 4 },
        }),
        undefined
      );
    } finally {
      delete (contentService as unknown as { getPublicPhotoCounts?: unknown }).getPublicPhotoCounts;
    }
  });

  it('dispatches getPublicPhotoCounts and getPublicPhotos in parallel for photo-scoped visitors', async () => {
    (getSignedPhotoUploadSession as jest.Mock).mockResolvedValue({
      purpose: 'photo_upload_session',
      v: 1,
      iat: 1000,
      exp: 9999999999999,
    });
    (getActivePhotoUploadSession as jest.Mock).mockResolvedValue({
      purpose: 'photo_upload_session',
      v: 1,
      iat: 1000,
      exp: 9999999999999,
    });

    let resolveCounts!: (value: { curated: number; guest: number }) => void;
    let resolvePhotos!: (value: unknown[]) => void;

    const mockGetPublicPhotoCounts = jest.fn(
      () =>
        new Promise<{ curated: number; guest: number }>((resolve) => {
          resolveCounts = resolve;
        })
    );
    (contentService as unknown as { getPublicPhotoCounts?: typeof mockGetPublicPhotoCounts }).getPublicPhotoCounts =
      mockGetPublicPhotoCounts;
    (contentService.getPublicPhotos as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePhotos = resolve;
        })
    );

    try {
      const pagePromise = PhotosPage();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(mockGetPublicPhotoCounts).toHaveBeenCalledTimes(1);
      expect(contentService.getPublicPhotos).toHaveBeenCalledTimes(1);
      expect(contentService.getPublicPhotos).toHaveBeenCalledWith({
        category: 'guest',
        limit: 24,
        peekNext: true,
      });

      resolveCounts({ curated: 10, guest: 4 });
      resolvePhotos([]);

      await pagePromise;
      expect(contentService.getPublicPhotos).toHaveBeenCalledTimes(1);
    } finally {
      delete (contentService as unknown as { getPublicPhotoCounts?: unknown }).getPublicPhotoCounts;
    }
  });

  it('optimistically queries curated in parallel and falls back to guest only when curated === 0 and guest > 0', async () => {
    const mockGetPublicPhotoCounts = jest.fn().mockResolvedValue({ curated: 0, guest: 2 });
    (contentService as unknown as { getPublicPhotoCounts?: typeof mockGetPublicPhotoCounts }).getPublicPhotoCounts =
      mockGetPublicPhotoCounts;

    try {
      const guestPhoto = {
        id: 'guest-only-1',
        type: 'Photo',
        tags: ['gallery', 'guest-upload'],
        data: {
          url: '/uploads/photos/guest-1.jpg',
          title: 'Guest Photo',
          status: 'APPROVED',
          isVisible: true,
        },
        createdAt: new Date('2026-06-20T18:00:00.000Z'),
        updatedAt: new Date('2026-06-20T18:00:00.000Z'),
      };

      (contentService.getPublicPhotos as jest.Mock)
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([guestPhoto]);

      const pageElement = await PhotosPage();
      render(pageElement);

      expect(contentService.getPublicPhotos).toHaveBeenNthCalledWith(1, {
        category: 'curated',
        limit: 24,
        peekNext: true,
      });
      expect(contentService.getPublicPhotos).toHaveBeenNthCalledWith(2, {
        category: 'guest',
        limit: 24,
        peekNext: true,
      });

      expect(PhotoGalleryClient).toHaveBeenCalledWith(
        expect.objectContaining({
          defaultTab: 'guest',
          initialCounts: { curated: 0, guest: 2 },
          initialPhotos: [expect.objectContaining({ id: 'guest-only-1', category: 'guest' })],
        }),
        undefined
      );
    } finally {
      delete (contentService as unknown as { getPublicPhotoCounts?: unknown }).getPublicPhotoCounts;
    }
  });

  it('starts getAppConfig and enforceActiveGuestPageSession concurrently while chaining isAdminRequest and getGuestInviteSession after session enforcement', async () => {
    let resolveConfig!: (value: Record<string, unknown>) => void;
    let resolveSession!: () => void;
    const stage1Started: string[] = [];

    (getAppConfig as unknown as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          stage1Started.push('getAppConfig');
          resolveConfig = resolve;
        })
    );
    (enforceActiveGuestPageSession as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          stage1Started.push('enforceActiveGuestPageSession');
          resolveSession = resolve;
        })
    );

    const pagePromise = PhotosPage({
      searchParams: Promise.resolve({ tab: 'curated' }),
    });

    // Both getAppConfig and enforceActiveGuestPageSession start in the same tick
    expect(stage1Started).toEqual(['getAppConfig', 'enforceActiveGuestPageSession']);
    // Chained auth lookups must not run while enforceActiveGuestPageSession is still pending
    expect(isAdminRequest).not.toHaveBeenCalled();
    expect(getGuestInviteSession).not.toHaveBeenCalled();
    expect(contentService.getPublicPhotos).not.toHaveBeenCalled();

    resolveSession();
    resolveConfig({
      modules: { gallery: true },
      photoAlbumUrl: '',
      guestPhotoQrTokenVersion: 1,
    });

    const pageElement = await pagePromise;
    render(pageElement);
    expect(isAdminRequest).toHaveBeenCalledTimes(1);
    expect(getGuestInviteSession).toHaveBeenCalledTimes(1);
    expect(contentService.getPublicPhotos).toHaveBeenCalledTimes(1);
  });

  it('propagates HTTP 303 NEXT_REDIRECT from enforceActiveGuestPageSession without running auth lookups or photo queries', async () => {
    const redirectError = Object.assign(new Error('NEXT_REDIRECT'), {
      digest: 'NEXT_REDIRECT;replace;/guest/login?callbackUrl=%2Fphotos;303;',
    });
    (enforceActiveGuestPageSession as jest.Mock).mockRejectedValueOnce(redirectError);
    const mockGetPublicPhotoCounts = jest.fn().mockResolvedValue({ curated: 5, guest: 2 });
    (contentService as unknown as { getPublicPhotoCounts?: typeof mockGetPublicPhotoCounts }).getPublicPhotoCounts =
      mockGetPublicPhotoCounts;

    try {
      await expect(PhotosPage()).rejects.toBe(redirectError);

      expect(isAdminRequest).not.toHaveBeenCalled();
      expect(getGuestInviteSession).not.toHaveBeenCalled();
      expect(getSignedPhotoUploadSession).not.toHaveBeenCalled();
      expect(mockGetPublicPhotoCounts).not.toHaveBeenCalled();
      expect(contentService.getPublicPhotos).not.toHaveBeenCalled();
    } finally {
      delete (contentService as unknown as { getPublicPhotoCounts?: unknown }).getPublicPhotoCounts;
    }
  });

  it('calls notFound without querying photos or counts when gallery feature module is disabled', async () => {
    (isFeatureEnabled as unknown as jest.Mock).mockReturnValueOnce(false);
    const mockGetPublicPhotoCounts = jest.fn().mockResolvedValue({ curated: 5, guest: 2 });
    (contentService as unknown as { getPublicPhotoCounts?: typeof mockGetPublicPhotoCounts }).getPublicPhotoCounts =
      mockGetPublicPhotoCounts;

    try {
      await PhotosPage();

      expect(notFound).toHaveBeenCalledTimes(1);
      expect(getSignedPhotoUploadSession).not.toHaveBeenCalled();
      expect(mockGetPublicPhotoCounts).not.toHaveBeenCalled();
      expect(contentService.getPublicPhotos).not.toHaveBeenCalled();
    } finally {
      delete (contentService as unknown as { getPublicPhotoCounts?: unknown }).getPublicPhotoCounts;
    }
  });
});
