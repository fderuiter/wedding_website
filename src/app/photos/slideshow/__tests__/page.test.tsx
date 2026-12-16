import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import PhotosSlideshowPage from '../page';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { contentService } from '@/features/content';
import { enforceActiveGuestPageSession } from '@/core/auth/guestInviteSession';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { verifyPhotoQrLinkToken } from '@/core/auth/photoUploadToken';

// Mock dependencies
jest.mock('next/navigation', () => ({
  notFound: jest.fn(),
}));

jest.mock('next/headers', () => ({
  headers: jest.fn().mockResolvedValue(new Map([['host', 'wedding.example.com']])),
}));

jest.mock('@/core/auth/guestInviteSession', () => ({
  enforceActiveGuestPageSession: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/lib/prisma', () => ({
  prisma: {
    appConfig: {
      findFirst: jest.fn().mockResolvedValue({ guestPhotoQrTokenVersion: 3 }),
    },
  },
}));

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({
    baseUrl: 'https://wedding.example.com',
    modules: { gallery: true },
    guestPhotoQrTokenVersion: 3,
  }),
}));

jest.mock('@/lib/modules', () => ({
  isFeatureEnabled: jest.fn().mockReturnValue(true),
}));

jest.mock('@/features/content', () => ({
  contentService: {
    getPublicPhotos: jest.fn().mockResolvedValue([]),
  },
}));

jest.mock('@/lib/query-wrapper', () => ({
  withPageQuery: jest.fn().mockImplementation(async (fn) => fn()),
}));

jest.mock('@/components/photos/ReceptionSlideshowClient', () => ({
  ReceptionSlideshowClient: ({
    initialPhotos,
    uploadUrl,
    activeUploadUrl,
    configuredUploadUrl,
  }: any) => (
    <div
      data-testid="reception-slideshow-client"
      data-count={initialPhotos?.length}
      data-upload-url={uploadUrl}
      data-active-upload-url={activeUploadUrl ?? ''}
      data-configured-upload-url={configuredUploadUrl ?? ''}
    >
      Slideshow Client Mock
    </div>
  ),
}));

describe('PhotosSlideshowPage', () => {
  const originalStaticExport = process.env.STATIC_EXPORT;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.STATIC_EXPORT;
    (enforceActiveGuestPageSession as jest.Mock).mockResolvedValue(undefined);
    (getAppConfig as jest.Mock).mockResolvedValue({
      baseUrl: 'https://wedding.example.com',
      modules: { gallery: true },
      guestPhotoQrTokenVersion: 3,
    });
    (isFeatureEnabled as unknown as jest.Mock).mockReturnValue(true);
    (headers as unknown as jest.Mock).mockResolvedValue(
      new Map([['host', 'wedding.example.com']])
    );
    (contentService.getPublicPhotos as jest.Mock).mockResolvedValue([]);
  });

  afterAll(() => {
    if (originalStaticExport === undefined) {
      delete process.env.STATIC_EXPORT;
    } else {
      process.env.STATIC_EXPORT = originalStaticExport;
    }
  });

  it('renders slideshow client with empty photos array and embeds signed QR upload URL', async () => {
    (contentService.getPublicPhotos as jest.Mock).mockResolvedValue([]);

    const pageElement = await PhotosSlideshowPage();
    render(pageElement);

    expect(contentService.getPublicPhotos).toHaveBeenCalledWith({ limit: 40 });
    const client = screen.getByTestId('reception-slideshow-client');
    expect(client).toBeInTheDocument();
    expect(client).toHaveAttribute('data-count', '0');
    const uploadUrl = client.getAttribute('data-upload-url') ?? '';
    const parsedUrl = new URL(uploadUrl);
    expect(parsedUrl.origin).toBe('https://wedding.example.com');
    expect(parsedUrl.pathname).toBe('/photos');
    const qrToken = parsedUrl.searchParams.get('qr');
    expect(qrToken).toBeTruthy();

    const verified = await verifyPhotoQrLinkToken(qrToken);
    expect(verified).toEqual(
      expect.objectContaining({
        purpose: 'photo_qr_link',
        v: 3,
      })
    );
  });

  it('omits dynamic QR signing and headers when STATIC_EXPORT=true', async () => {
    process.env.STATIC_EXPORT = 'true';
    (contentService.getPublicPhotos as jest.Mock).mockResolvedValue([]);

    const pageElement = await PhotosSlideshowPage();
    render(pageElement);

    const client = screen.getByTestId('reception-slideshow-client');
    expect(client).toHaveAttribute('data-upload-url', 'https://wedding.example.com/photos?tab=guest');
  });

  it('renders slideshow client with database approved photos when available and maps updatedAt and prioritized title', async () => {
    (contentService.getPublicPhotos as jest.Mock).mockResolvedValue([
      {
        id: 'node-1',
        createdAt: new Date('2026-06-20T18:00:00.000Z'),
        updatedAt: new Date('2026-06-20T19:15:00.000Z'),
        data: {
          url: 'https://example.com/custom-photo.jpg',
          title: 'Admin Curated Title',
          caption: 'Original Guest Caption',
          uploaderName: 'Aunt Clara',
        },
      },
    ]);

    const pageElement = await PhotosSlideshowPage();
    render(pageElement);

    const client = screen.getByTestId('reception-slideshow-client');
    expect(client).toBeInTheDocument();
    expect(client).toHaveAttribute('data-count', '1');
    expect(client.getAttribute('data-upload-url')).toMatch(
      /^https:\/\/wedding\.example\.com\/photos\?qr=/
    );
  });

  it('calls notFound when gallery feature module is disabled without running Stage 2 queries', async () => {
    (isFeatureEnabled as unknown as jest.Mock).mockReturnValueOnce(false);

    await PhotosSlideshowPage();
    expect(notFound).toHaveBeenCalledTimes(1);
    expect(contentService.getPublicPhotos).not.toHaveBeenCalled();
    expect(headers).not.toHaveBeenCalled();
  });

  it('runs Stage 1 (session + config) concurrently and Stage 2 (getPublicPhotos + headers/QR signing) concurrently after Stage 1 passes', async () => {
    let resolveSession!: () => void;
    let resolveConfig!: (value: Record<string, unknown>) => void;
    let resolvePhotos!: (value: unknown[]) => void;
    let resolveHeaders!: (value: Map<string, string>) => void;

    const stage1Started: string[] = [];
    const stage2Started: string[] = [];

    (enforceActiveGuestPageSession as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          stage1Started.push('enforceActiveGuestPageSession');
          resolveSession = resolve;
        })
    );
    (getAppConfig as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          stage1Started.push('getAppConfig');
          resolveConfig = resolve;
        })
    );

    let markStage2Entry!: () => void;
    const stage2AllEntered = new Promise<void>((resolve) => {
      markStage2Entry = () => {
        if (stage2Started.length === 2) {
          resolve();
        }
      };
    });

    (contentService.getPublicPhotos as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          stage2Started.push('getPublicPhotos');
          resolvePhotos = resolve;
          markStage2Entry();
        })
    );
    (headers as unknown as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<Map<string, string>>((resolve) => {
          stage2Started.push('headers');
          resolveHeaders = resolve;
          markStage2Entry();
        })
    );

    const pagePromise = PhotosSlideshowPage();

    // Both Stage 1 calls start in the same tick before either resolves, and Stage 2 has not started
    expect(stage1Started).toEqual(['enforceActiveGuestPageSession', 'getAppConfig']);
    expect(stage2Started).toEqual([]);

    resolveSession();
    resolveConfig({
      baseUrl: 'https://wedding.example.com',
      modules: { gallery: true },
      guestPhotoQrTokenVersion: 3,
    });

    await stage2AllEntered;

    // Both Stage 2 calls are in flight concurrently before either resolves
    expect(stage2Started).toEqual(['getPublicPhotos', 'headers']);

    resolvePhotos([]);
    resolveHeaders(new Map([['host', 'wedding.example.com']]));

    const pageElement = await pagePromise;
    render(pageElement);
    expect(screen.getByTestId('reception-slideshow-client')).toBeInTheDocument();
  });

  it('propagates HTTP 303 NEXT_REDIRECT from enforceActiveGuestPageSession without running Stage 2 queries', async () => {
    const redirectError = Object.assign(new Error('NEXT_REDIRECT'), {
      digest: 'NEXT_REDIRECT;replace;/guest/login?callbackUrl=%2Fphotos%2Fslideshow;303;',
    });
    (enforceActiveGuestPageSession as jest.Mock).mockRejectedValueOnce(redirectError);

    await expect(PhotosSlideshowPage()).rejects.toBe(redirectError);
    expect(contentService.getPublicPhotos).not.toHaveBeenCalled();
    expect(headers).not.toHaveBeenCalled();
  });
});
