import { render, screen, act, fireEvent, createEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import type { DemoContextValue } from '@/components/demo/DemoContext';
import { ReceptionSlideshowClient } from '../ReceptionSlideshowClient';
import RootLayoutClient from '@/components/layout/RootLayoutClient';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { a11yConfig } from '@/a11y-config';
import type { PublicAppConfig } from '@/lib/config';

let mockSlideshowPathname = '/photos/slideshow';
jest.mock('next/navigation', () => ({
  usePathname: () => mockSlideshowPathname,
  useRouter: () => ({ push: jest.fn() }),
}));

expect.extend(toHaveNoViolations);

const mockUseOptionalDemo = jest.fn<DemoContextValue | null, []>(() => null);
jest.mock('@/components/demo/DemoContext', () => ({
  ...jest.requireActual('@/components/demo/DemoContext'),
  useOptionalDemo: () => mockUseOptionalDemo(),
}));

// Mock ThemedQRCode
jest.mock('@/components/ui/ThemedQRCode', () => ({
  ThemedQRCode: ({ value }: { value: string }) => (
    <div data-testid="themed-qr-code" data-value={value} />
  ),
}));

describe('ReceptionSlideshowClient', () => {
  const samplePhotos = [
    { id: '1', url: 'https://example.com/photo1.jpg', title: 'First Dance' },
    { id: '2', url: 'https://example.com/photo2.jpg', title: 'Cake Cutting' },
    { id: '3', url: 'https://example.com/photo3.jpg', title: 'Bouquet Toss' },
  ];

  beforeEach(() => {
    jest.useFakeTimers();
    global.fetch = jest.fn();
  });

  afterEach(() => {
    act(() => {
      jest.clearAllTimers();
    });
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it('renders initial photo presentation and QR code overlay with upload URL', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    // Initial image displayed
    const img = screen.getByTestId('slideshow-image');
    expect(img).toBeInTheDocument();
    expect(img).toHaveAttribute('src', 'https://example.com/photo1.jpg');
    expect(screen.getByText('First Dance')).toBeInTheDocument();

    // Slide presentation exposes descriptive h1 and sequential h2 QR overlay heading
    expect(
      screen.getByRole('heading', { level: 1, name: 'Live Reception Slideshow' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: /Upload Your Photos/i })
    ).toBeInTheDocument();

    // QR code overlay is prominently rendered by default
    const qrOverlay = screen.getByTestId('slideshow-qr-overlay');
    expect(qrOverlay).toBeInTheDocument();

    const qrCode = screen.getByTestId('themed-qr-code');
    expect(qrCode).toHaveAttribute('data-value', 'https://wedding.example.com/photos');
    expect(screen.getByTestId('slideshow-upload-url')).toHaveTextContent(
      'https://wedding.example.com/photos'
    );
  });

  it('cycles images automatically according to configured duration', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    // Default duration is 8 seconds
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo1.jpg'
    );

    act(() => {
      jest.advanceTimersByTime(8000);
    });

    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo2.jpg'
    );
    expect(screen.getByText('Cake Cutting')).toBeInTheDocument();

    act(() => {
      jest.advanceTimersByTime(8000);
    });

    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo3.jpg'
    );
    expect(screen.getByText('Bouquet Toss')).toBeInTheDocument();

    // Loops back to first
    act(() => {
      jest.advanceTimersByTime(8000);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo1.jpg'
    );
  });

  it('allows switching cycle duration to 5s, 8s, or 10s', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    // Click 5s button (accessible name begins with visible "5s")
    const btn5s = screen.getByRole('button', {
      name: '5s cycle photo every 5 seconds',
    });
    expect(
      screen.getByRole('button', { name: '8s cycle photo every 8 seconds' })
    ).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(btn5s);
    expect(btn5s).toHaveAttribute('aria-pressed', 'true');

    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo1.jpg'
    );

    // 5 seconds advance
    act(() => {
      jest.advanceTimersByTime(5000);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo2.jpg'
    );

    // Switch to 10s button
    const btn10s = screen.getByRole('button', {
      name: '10s cycle photo every 10 seconds',
    });
    fireEvent.click(btn10s);
    expect(btn10s).toHaveAttribute('aria-pressed', 'true');

    act(() => {
      jest.advanceTimersByTime(9000);
    });
    // Not yet advanced at 9s
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo2.jpg'
    );

    act(() => {
      jest.advanceTimersByTime(1000);
    });
    // Advanced at 10s
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo3.jpg'
    );
  });

  it('allows manual navigation with previous and next buttons', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    const nextBtn = screen.getByTestId('slideshow-next-btn');
    const prevBtn = screen.getByTestId('slideshow-prev-btn');

    fireEvent.click(nextBtn);
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo2.jpg'
    );

    fireEvent.click(prevBtn);
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo1.jpg'
    );

    // Previous from 0 wraps to end
    fireEvent.click(prevBtn);
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo3.jpg'
    );
  });

  it('toggles playback with play/pause button', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    const playPauseBtn = screen.getByTestId('slideshow-play-pause-btn');
    expect(playPauseBtn).toHaveAttribute('aria-label', 'Pause slideshow');

    // Pause
    fireEvent.click(playPauseBtn);
    expect(playPauseBtn).toHaveAttribute('aria-label', 'Play slideshow');

    // Time passes while paused; photo should not advance
    act(() => {
      jest.advanceTimersByTime(20000);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo1.jpg'
    );

    // Resume
    fireEvent.click(playPauseBtn);
    expect(playPauseBtn).toHaveAttribute('aria-label', 'Pause slideshow');

    act(() => {
      jest.advanceTimersByTime(8000);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo2.jpg'
    );
  });

  it('toggles QR code overlay visibility', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    expect(screen.getByTestId('slideshow-qr-overlay')).toBeInTheDocument();

    // Click close button on overlay
    const closeBtn = screen.getByTestId('slideshow-qr-close-btn');
    fireEvent.click(closeBtn);
    expect(screen.queryByTestId('slideshow-qr-overlay')).not.toBeInTheDocument();

    // Toggle back on with toolbar button
    const qrToggleBtn = screen.getByTestId('slideshow-qr-toggle-btn');
    fireEvent.click(qrToggleBtn);
    expect(screen.getByTestId('slideshow-qr-overlay')).toBeInTheDocument();
  });

  it('hides secondary controls, header, and stage cursor after 3 seconds of user inactivity while keeping pause accessible', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    const container = screen.getByTestId('slideshow-container');
    const header = screen.getByTestId('slideshow-top-header');
    const controls = screen.getByTestId('slideshow-controls');
    const secondaryControls = screen.getByTestId('slideshow-secondary-controls');
    const playPauseBtn = screen.getByTestId('slideshow-play-pause-btn');

    const expectPauseOutsideHiddenWrappers = () => {
      let current: HTMLElement | null = playPauseBtn;
      while (current) {
        expect(current).not.toHaveClass('opacity-0');
        expect(current).not.toHaveClass('pointer-events-none');
        current = current.parentElement;
      }
      expect(playPauseBtn).toHaveClass('cursor-pointer');
    };

    // Initially visible
    expect(container).toHaveClass('cursor-default');
    expect(header).toHaveClass('opacity-100');
    expect(secondaryControls).toHaveClass('opacity-100');
    expect(controls).not.toHaveClass('opacity-0');
    expectPauseOutsideHiddenWrappers();

    // Advance 3 seconds of inactivity during auto-play
    act(() => {
      jest.advanceTimersByTime(3000);
    });

    expect(container).toHaveClass('cursor-none');
    expect(header).toHaveClass('opacity-0', 'pointer-events-none');
    expect(secondaryControls).toHaveClass('opacity-0', 'pointer-events-none');
    expectPauseOutsideHiddenWrappers();

    // Mouse movement activity reveals header and secondary controls immediately
    act(() => {
      fireEvent.mouseMove(window);
    });

    expect(container).toHaveClass('cursor-default');
    expect(header).toHaveClass('opacity-100');
    expect(secondaryControls).toHaveClass('opacity-100');

    // Inactivity hides secondary controls again after 3 seconds while pause stays accessible
    act(() => {
      jest.advanceTimersByTime(3000);
    });

    expect(container).toHaveClass('cursor-none');
    expect(header).toHaveClass('opacity-0', 'pointer-events-none');
    expect(secondaryControls).toHaveClass('opacity-0', 'pointer-events-none');
    expectPauseOutsideHiddenWrappers();
  });

  it('periodically polls API and appends new approved photos to the presentation queue', async () => {
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        photos: [
          ...samplePhotos,
          {
            id: '4',
            url: 'https://example.com/photo4-guest.jpg',
            title: 'Guest Group Selfie',
            isGuestUpload: true,
          },
        ],
      }),
    });
    global.fetch = mockFetch;

    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    // Fast-forward 30 seconds for polling interval
    await act(async () => {
      jest.advanceTimersByTime(30000);
    });

    expect(mockFetch).toHaveBeenCalledWith('/api/photos');

    // Check that queue now has 4 photos
    expect(screen.getByText('4')).toBeInTheDocument();
  });

  it('passes ?since= in its 30-second polling requests when initialPhotos include createdAt timestamps', async () => {
    const photosWithTimestamps = [
      { id: '1', url: 'https://example.com/photo1.jpg', title: 'First Dance', createdAt: '2026-06-20T18:00:00.000Z' },
      { id: '2', url: 'https://example.com/photo2.jpg', title: 'Cake Cutting', createdAt: '2026-06-20T18:30:00.000Z' },
    ];

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        photos: [],
      }),
    });
    global.fetch = mockFetch;

    render(
      <ReceptionSlideshowClient
        initialPhotos={photosWithTimestamps}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    await act(async () => {
      jest.advanceTimersByTime(30000);
    });

    expect(mockFetch).toHaveBeenCalledWith(
      '/api/photos?since=2026-06-20T18%3A30%3A00.000Z'
    );
  });

  it('updates timestamp cursor upon receiving new incremental photos and queries with new cursor', async () => {
    const photosWithTimestamps = [
      { id: '1', url: 'https://example.com/photo1.jpg', title: 'First Dance', createdAt: '2026-06-20T18:00:00.000Z' },
    ];

    const mockFetch = jest
      .fn()
      // First poll returns a new photo with timestamp 18:45:00
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          photos: [
            {
              id: '2',
              url: 'https://example.com/photo2-guest.jpg',
              title: 'Guest Cheer',
              createdAt: '2026-06-20T18:45:00.000Z',
              isGuestUpload: true,
            },
          ],
        }),
      })
      // Second poll returns empty
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          photos: [],
        }),
      });
    global.fetch = mockFetch;

    render(
      <ReceptionSlideshowClient
        initialPhotos={photosWithTimestamps}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    // First 30s poll
    await act(async () => {
      jest.advanceTimersByTime(30000);
    });

    expect(mockFetch).toHaveBeenNthCalledWith(
      1,
      '/api/photos?since=2026-06-20T18%3A00%3A00.000Z'
    );

    // Second 30s poll uses the updated cursor
    await act(async () => {
      jest.advanceTimersByTime(30000);
    });

    expect(mockFetch).toHaveBeenNthCalledWith(
      2,
      '/api/photos?since=2026-06-20T18%3A45%3A00.000Z'
    );
  });

  it('handles empty incremental response without mutating photo queue', async () => {
    const photosWithTimestamps = [
      { id: '1', url: 'https://example.com/photo1.jpg', title: 'First Dance', createdAt: '2026-06-20T18:00:00.000Z' },
    ];

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        photos: [],
      }),
    });
    global.fetch = mockFetch;

    render(
      <ReceptionSlideshowClient
        initialPhotos={photosWithTimestamps}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    await act(async () => {
      jest.advanceTimersByTime(30000);
    });

    expect(mockFetch).toHaveBeenCalledWith(
      '/api/photos?since=2026-06-20T18%3A00%3A00.000Z'
    );
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo1.jpg'
    );
  });

  it('handles network disconnection gracefully by continuing to loop cached photos without crashing', async () => {
    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const mockFetch = jest.fn().mockRejectedValue(new Error('Network disconnected'));
    global.fetch = mockFetch;

    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    // Advance 30 seconds to trigger polling failure
    await act(async () => {
      jest.advanceTimersByTime(30000);
    });

    expect(mockFetch).toHaveBeenCalledWith('/api/photos');
    expect(consoleWarnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Unable to fetch latest photos'),
      expect.any(Error)
    );

    // Presentation is completely unblocked and continues cycling cached photos
    act(() => {
      jest.advanceTimersByTime(8000);
    });

    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo2.jpg'
    );

    consoleWarnSpy.mockRestore();
  });

  it('skips broken photos automatically and advances immediately to the next slide on image error', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    // Initial image is photo 1
    const img = screen.getByTestId('slideshow-image');
    expect(img).toHaveAttribute('src', 'https://example.com/photo1.jpg');
    expect(screen.getByText('First Dance')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();

    // Trigger image error on active slide
    fireEvent.error(img);

    // Immediately advances to photo 2 without waiting for duration timer
    const updatedImg = screen.getByTestId('slideshow-image');
    expect(updatedImg).toHaveAttribute('src', 'https://example.com/photo2.jpg');
    expect(screen.getByText('Cake Cutting')).toBeInTheDocument();

    // Broken photo is removed from the queue: total count is now 2
    expect(screen.getByText('2')).toBeInTheDocument();
  });

  it('renders empty state when initialPhotos is empty instead of third-party sample images', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={[]}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    expect(screen.getByTestId('slideshow-empty-state')).toBeInTheDocument();
    expect(screen.getByText('No photos published yet')).toBeInTheDocument();
    expect(screen.queryByTestId('slideshow-image')).not.toBeInTheDocument();
  });

  it('transitions cleanly to recoverable network-error state when all active photos fail to load without infinite loops', () => {
    const brokenPhotos = [
      { id: 'b1', url: 'https://broken.example.com/1.jpg', title: 'Broken Photo 1' },
      { id: 'b2', url: 'https://broken.example.com/2.jpg', title: 'Broken Photo 2' },
    ];

    render(
      <ReceptionSlideshowClient
        initialPhotos={brokenPhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://broken.example.com/1.jpg'
    );

    fireEvent.error(screen.getByTestId('slideshow-image'));
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://broken.example.com/2.jpg'
    );

    fireEvent.error(screen.getByTestId('slideshow-image'));

    expect(screen.queryByTestId('slideshow-image')).not.toBeInTheDocument();
    expect(screen.queryByTestId('slideshow-empty-state')).not.toBeInTheDocument();
    expect(screen.getByTestId('slideshow-network-error')).toBeInTheDocument();
    expect(screen.getByText('Connection interrupted')).toBeInTheDocument();
    expect(screen.getByTestId('slideshow-retry-btn')).toBeInTheDocument();
    // Top header, bottom control dock, and QR upload overlay remain intact
    expect(screen.getByTestId('slideshow-top-header')).toBeInTheDocument();
    expect(screen.getByTestId('slideshow-controls')).toBeInTheDocument();
    expect(screen.getByTestId('slideshow-qr-overlay')).toBeInTheDocument();
  });

  it('hides failed photo URLs during their active cooldown window across polling and restores them after cooldown expiry', async () => {
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        photos: [
          {
            id: '1',
            url: 'https://example.com/photo1.jpg',
            title: 'First Dance',
          },
          {
            id: '4',
            url: 'https://example.com/photo4-guest.jpg',
            title: 'Guest Group Selfie',
            isGuestUpload: true,
          },
        ],
      }),
    });
    global.fetch = mockFetch;

    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    // Pause auto-cycling so slide order is deterministic
    fireEvent.click(screen.getByTestId('slideshow-play-pause-btn'));

    // Initial image is photo 1
    const img = screen.getByTestId('slideshow-image');
    expect(img).toHaveAttribute('src', 'https://example.com/photo1.jpg');

    // First failure puts photo 1 into a 10s cooldown -> skips to photo 2 (playable count = 2)
    fireEvent.error(img);
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo2.jpg'
    );
    expect(screen.getByText('2')).toBeInTheDocument();

    // After 10s cooldown expires, photo 1 is retried; failing a 2nd time puts it into a 30s cooldown
    act(() => {
      jest.advanceTimersByTime(10000);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo1.jpg'
    );
    fireEvent.error(screen.getByTestId('slideshow-image'));
    expect(screen.getByText('2')).toBeInTheDocument();

    // 20s later (t = 30s total): periodic poll runs while photo 1 is still in its 30s cooldown
    await act(async () => {
      jest.advanceTimersByTime(20000);
    });

    expect(mockFetch).toHaveBeenCalledWith('/api/photos');

    // Playable queue now has 3 photos (photo2, photo3, photo4) while photo1 remains hidden in cooldown
    expect(screen.getByText('3')).toBeInTheDocument();

    // 10s later (t = 40s total): photo 1's 30s cooldown expires and it becomes playable again (total = 4)
    act(() => {
      jest.advanceTimersByTime(10000);
    });
    expect(screen.getByText('4')).toBeInTheDocument();
  });

  it('keeps controls visible after 3 seconds when a toolbar button holds keyboard focus', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    const container = screen.getByTestId('slideshow-container');
    const secondaryControls = screen.getByTestId('slideshow-secondary-controls');
    const header = screen.getByTestId('slideshow-top-header');
    const playPauseBtn = screen.getByTestId('slideshow-play-pause-btn');

    // Header and secondary controls have focus-within classes
    expect(header).toHaveClass('focus-within:opacity-100');
    expect(header).toHaveClass('focus-within:pointer-events-auto');
    expect(secondaryControls).toHaveClass('focus-within:opacity-100');
    expect(secondaryControls).toHaveClass('focus-within:pointer-events-auto');
    expect(secondaryControls).toHaveClass('group-focus-within:opacity-100');
    expect(secondaryControls).toHaveClass('group-focus-within:pointer-events-auto');

    // Focus play/pause button
    act(() => {
      playPauseBtn.focus();
    });

    // Advance 3 seconds of inactivity
    act(() => {
      jest.advanceTimersByTime(3000);
    });

    // Controls remain visible and cursor default
    expect(container).toHaveClass('cursor-default');
    expect(header).toHaveClass('opacity-100');
    expect(secondaryControls).toHaveClass('opacity-100');

    // Advance another 5 seconds
    act(() => {
      jest.advanceTimersByTime(5000);
    });

    expect(container).toHaveClass('cursor-default');
    expect(header).toHaveClass('opacity-100');
    expect(secondaryControls).toHaveClass('opacity-100');
  });

  it('hides secondary controls after 3 seconds only when focus moves outside the controls', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    const container = screen.getByTestId('slideshow-container');
    const secondaryControls = screen.getByTestId('slideshow-secondary-controls');
    const playPauseBtn = screen.getByTestId('slideshow-play-pause-btn');
    const prevBtn = screen.getByTestId('slideshow-prev-btn');

    // Focus previous button
    act(() => {
      prevBtn.focus();
    });

    // Advance 3 seconds - still visible because focus is retained
    act(() => {
      jest.advanceTimersByTime(3000);
    });
    expect(secondaryControls).toHaveClass('opacity-100');
    expect(container).toHaveClass('cursor-default');

    // Blur the button (focus moves outside)
    act(() => {
      prevBtn.blur();
    });

    // Controls are still visible immediately after blur
    expect(secondaryControls).toHaveClass('opacity-100');

    // Advance 3 seconds after focus left
    act(() => {
      jest.advanceTimersByTime(3000);
    });

    // Secondary controls and cursor hide while pause remains accessible
    expect(secondaryControls).toHaveClass('opacity-0', 'pointer-events-none');
    expect(container).toHaveClass('cursor-none');
    expect(playPauseBtn).not.toHaveClass('opacity-0');
    expect(playPauseBtn).not.toHaveClass('pointer-events-none');
  });

  it('restarts inactivity timer when tabbing outside the slideshow container', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    const container = screen.getByTestId('slideshow-container');
    const secondaryControls = screen.getByTestId('slideshow-secondary-controls');
    const playPauseBtn = screen.getByTestId('slideshow-play-pause-btn');
    const nextBtn = screen.getByTestId('slideshow-next-btn');

    const outsideButton = document.createElement('button');
    outsideButton.setAttribute('data-testid', 'outside-button');
    document.body.appendChild(outsideButton);

    try {
      // Focus toolbar button
      act(() => {
        nextBtn.focus();
      });

      act(() => {
        jest.advanceTimersByTime(3000);
      });
      expect(secondaryControls).toHaveClass('opacity-100');

      // Tab/focus outside container
      act(() => {
        outsideButton.focus();
      });

      // Still visible before timer elapses
      act(() => {
        jest.advanceTimersByTime(1500);
      });
      expect(secondaryControls).toHaveClass('opacity-100');

      // Hides secondary controls after full 3 seconds while pause stays accessible
      act(() => {
        jest.advanceTimersByTime(1500);
      });
      expect(secondaryControls).toHaveClass('opacity-0', 'pointer-events-none');
      expect(container).toHaveClass('cursor-none');
      expect(playPauseBtn).not.toHaveClass('opacity-0');
    } finally {
      outsideButton.remove();
    }
  });

  it('maintains focus and controls visibility during fullscreen toggle without premature fading', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    const container = screen.getByTestId('slideshow-container');
    const secondaryControls = screen.getByTestId('slideshow-secondary-controls');
    const fullscreenBtn = screen.getByTestId('slideshow-fullscreen-btn');

    // Focus fullscreen toggle
    act(() => {
      fullscreenBtn.focus();
    });

    // Click toggle to trigger fullscreen transition
    act(() => {
      fireEvent.click(fullscreenBtn);
    });

    // Verify focus is maintained and controls don't prematurely fade after 3 seconds
    act(() => {
      jest.advanceTimersByTime(3000);
    });

    expect(secondaryControls).toHaveClass('opacity-100');
    expect(container).toHaveClass('cursor-default');
  });

  it('maintains controls visibility when moving focus between toolbar buttons', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    const container = screen.getByTestId('slideshow-container');
    const secondaryControls = screen.getByTestId('slideshow-secondary-controls');
    const prevBtn = screen.getByTestId('slideshow-prev-btn');
    const nextBtn = screen.getByTestId('slideshow-next-btn');

    // Focus previous button
    act(() => {
      prevBtn.focus();
    });

    // Advance 2 seconds
    act(() => {
      jest.advanceTimersByTime(2000);
    });
    expect(secondaryControls).toHaveClass('opacity-100');

    // Focus next button
    act(() => {
      nextBtn.focus();
    });

    // Advance 2 more seconds (total 4 seconds since initial focus)
    act(() => {
      jest.advanceTimersByTime(2000);
    });

    // Controls remain visible
    expect(secondaryControls).toHaveClass('opacity-100');
    expect(container).toHaveClass('cursor-default');
  });

  it('reveals faded header and secondary toolbar controls when focus moves into a faded secondary button', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    const header = screen.getByTestId('slideshow-top-header');
    const secondaryControls = screen.getByTestId('slideshow-secondary-controls');
    const nextBtn = screen.getByTestId('slideshow-next-btn');

    act(() => {
      jest.advanceTimersByTime(3000);
    });
    expect(header).toHaveClass('opacity-0', 'pointer-events-none');
    expect(secondaryControls).toHaveClass('opacity-0', 'pointer-events-none');

    act(() => {
      nextBtn.focus();
    });

    expect(header).toHaveClass('opacity-100', 'pointer-events-auto');
    expect(secondaryControls).toHaveClass('opacity-100', 'pointer-events-auto');
  });

  it('keeps all toolbar controls and header visible whenever playback is paused', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    const container = screen.getByTestId('slideshow-container');
    const header = screen.getByTestId('slideshow-top-header');
    const secondaryControls = screen.getByTestId('slideshow-secondary-controls');
    const playPauseBtn = screen.getByTestId('slideshow-play-pause-btn');

    // Pause playback
    fireEvent.click(playPauseBtn);
    expect(playPauseBtn).toHaveAttribute('aria-label', 'Play slideshow');

    // Advance well past 3-second inactivity threshold while paused
    act(() => {
      jest.advanceTimersByTime(10000);
    });

    expect(container).toHaveClass('cursor-default');
    expect(header).toHaveClass('opacity-100', 'pointer-events-auto');
    expect(secondaryControls).toHaveClass('opacity-100', 'pointer-events-auto');

    // Resume playback -> controls remain visible initially, then fade after 3 seconds
    fireEvent.click(playPauseBtn);
    expect(playPauseBtn).toHaveAttribute('aria-label', 'Pause slideshow');
    expect(secondaryControls).toHaveClass('opacity-100');

    act(() => {
      jest.advanceTimersByTime(3000);
    });
    expect(secondaryControls).toHaveClass('opacity-0', 'pointer-events-none');
  });

  it('preserves native Space activation on focused buttons without double-toggling playback', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    const playPauseBtn = screen.getByTestId('slideshow-play-pause-btn');
    const nextBtn = screen.getByTestId('slideshow-next-btn');
    const backLink = screen.getByTestId('slideshow-back-link');

    // Pressing Space on focused play/pause button must not preventDefault or pre-toggle state
    act(() => {
      playPauseBtn.focus();
    });
    const spaceOnPlayPause = createEvent.keyDown(playPauseBtn, { key: ' ', code: 'Space' });
    fireEvent(playPauseBtn, spaceOnPlayPause);
    expect(spaceOnPlayPause.defaultPrevented).toBe(false);
    expect(playPauseBtn).toHaveAttribute('aria-label', 'Pause slideshow');

    // Native button click resulting from Space toggles playback once
    fireEvent.click(playPauseBtn);
    expect(playPauseBtn).toHaveAttribute('aria-label', 'Play slideshow');

    // Resume playback
    fireEvent.click(playPauseBtn);
    expect(playPauseBtn).toHaveAttribute('aria-label', 'Pause slideshow');

    // Pressing Space, f, or q on another focused button or link does not trigger global shortcuts
    act(() => {
      nextBtn.focus();
    });
    const spaceOnNext = createEvent.keyDown(nextBtn, { key: ' ', code: 'Space' });
    fireEvent(nextBtn, spaceOnNext);
    expect(spaceOnNext.defaultPrevented).toBe(false);
    expect(playPauseBtn).toHaveAttribute('aria-label', 'Pause slideshow');

    const qOnNext = createEvent.keyDown(nextBtn, { key: 'q' });
    fireEvent(nextBtn, qOnNext);
    expect(qOnNext.defaultPrevented).toBe(false);
    expect(screen.getByTestId('slideshow-qr-overlay')).toBeInTheDocument();

    act(() => {
      backLink.focus();
    });
    const qOnLink = createEvent.keyDown(backLink, { key: 'q' });
    fireEvent(backLink, qOnLink);
    expect(qOnLink.defaultPrevented).toBe(false);
    expect(screen.getByTestId('slideshow-qr-overlay')).toBeInTheDocument();

    // Editable elements also skip shortcuts
    const editableDiv = document.createElement('div');
    editableDiv.setAttribute('contenteditable', 'true');
    document.body.appendChild(editableDiv);
    try {
      const qOnEditable = createEvent.keyDown(editableDiv, { key: 'q' });
      fireEvent(editableDiv, qOnEditable);
      expect(qOnEditable.defaultPrevented).toBe(false);
      expect(screen.getByTestId('slideshow-qr-overlay')).toBeInTheDocument();
    } finally {
      editableDiv.remove();
    }
  });

  it('passes through modified key combinations such as Ctrl+F, Meta+F, Alt+Q, and Ctrl+Space', () => {
    const requestFullscreenMock = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(document.documentElement, 'requestFullscreen', {
      configurable: true,
      writable: true,
      value: requestFullscreenMock,
    });

    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    const playPauseBtn = screen.getByTestId('slideshow-play-pause-btn');

    const ctrlF = createEvent.keyDown(window, { key: 'f', ctrlKey: true });
    fireEvent(window, ctrlF);
    expect(ctrlF.defaultPrevented).toBe(false);
    expect(requestFullscreenMock).not.toHaveBeenCalled();

    const metaF = createEvent.keyDown(window, { key: 'f', metaKey: true });
    fireEvent(window, metaF);
    expect(metaF.defaultPrevented).toBe(false);
    expect(requestFullscreenMock).not.toHaveBeenCalled();

    const altQ = createEvent.keyDown(window, { key: 'q', altKey: true });
    fireEvent(window, altQ);
    expect(altQ.defaultPrevented).toBe(false);
    expect(screen.getByTestId('slideshow-qr-overlay')).toBeInTheDocument();

    const ctrlSpace = createEvent.keyDown(window, { key: ' ', code: 'Space', ctrlKey: true });
    fireEvent(window, ctrlSpace);
    expect(ctrlSpace.defaultPrevented).toBe(false);
    expect(playPauseBtn).toHaveAttribute('aria-label', 'Pause slideshow');
  });

  it('allows turning off Arrow, Space, f, and q shortcuts via the toolbar toggle while preserving Escape', () => {
    const requestFullscreenMock = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(document.documentElement, 'requestFullscreen', {
      configurable: true,
      writable: true,
      value: requestFullscreenMock,
    });

    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    const shortcutsBtn = screen.getByTestId('slideshow-shortcuts-toggle-btn');
    const playPauseBtn = screen.getByTestId('slideshow-play-pause-btn');
    const prevBtn = screen.getByTestId('slideshow-prev-btn');

    expect(shortcutsBtn.tagName).toBe('BUTTON');
    expect(shortcutsBtn).toHaveAttribute('type', 'button');
    expect(shortcutsBtn).toHaveAttribute('aria-pressed', 'true');
    expect(shortcutsBtn).toHaveAttribute(
      'aria-label',
      'Keyboard shortcuts (Arrow keys, Space, F, Q)'
    );

    // Arrow keys inside interactive controls do not trigger global slide jumps even when shortcuts are enabled
    act(() => {
      prevBtn.focus();
    });
    const arrowOnBtn = createEvent.keyDown(prevBtn, { key: 'ArrowRight' });
    fireEvent(prevBtn, arrowOnBtn);
    expect(arrowOnBtn.defaultPrevented).toBe(false);
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo1.jpg'
    );
    act(() => {
      prevBtn.blur();
    });

    // Turn off shortcuts
    fireEvent.click(shortcutsBtn);
    expect(shortcutsBtn).toHaveAttribute('aria-pressed', 'false');

    // Unmodified ArrowRight, ArrowLeft, Space, f, and q are all ignored when shortcuts are off
    const rightEvt = createEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent(window, rightEvt);
    expect(rightEvt.defaultPrevented).toBe(false);
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo1.jpg'
    );

    const leftEvt = createEvent.keyDown(window, { key: 'ArrowLeft' });
    fireEvent(window, leftEvt);
    expect(leftEvt.defaultPrevented).toBe(false);
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo1.jpg'
    );

    const spaceEvt = createEvent.keyDown(window, { key: ' ', code: 'Space' });
    fireEvent(window, spaceEvt);
    expect(spaceEvt.defaultPrevented).toBe(false);
    expect(playPauseBtn).toHaveAttribute('aria-label', 'Pause slideshow');

    const fEvt = createEvent.keyDown(window, { key: 'f' });
    fireEvent(window, fEvt);
    expect(fEvt.defaultPrevented).toBe(false);
    expect(requestFullscreenMock).not.toHaveBeenCalled();

    const qEvt = createEvent.keyDown(window, { key: 'q' });
    fireEvent(window, qEvt);
    expect(qEvt.defaultPrevented).toBe(false);
    expect(screen.getByTestId('slideshow-qr-overlay')).toBeInTheDocument();

    // Escape still dismisses the QR overlay when shortcuts are disabled
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('slideshow-qr-overlay')).not.toBeInTheDocument();

    // Re-enable shortcuts and verify ArrowRight, ArrowLeft, q, and Space work again outside controls
    fireEvent.click(shortcutsBtn);
    expect(shortcutsBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo2.jpg'
    );

    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo1.jpg'
    );

    fireEvent.keyDown(window, { key: 'q' });
    expect(screen.getByTestId('slideshow-qr-overlay')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    expect(playPauseBtn).toHaveAttribute('aria-label', 'Play slideshow');
  });

  it('starts paused under prefers-reduced-motion: reduce while keeping 30-second photo polling active', async () => {
    const originalMatchMedia = window.matchMedia;
    let changeHandler: ((_e: MediaQueryListEvent) => void) | null = null;
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addEventListener: (_evt: string, cb: (_e: MediaQueryListEvent) => void) => {
        if (query === '(prefers-reduced-motion: reduce)') {
          changeHandler = cb;
        }
      },
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        photos: [
          ...samplePhotos,
          { id: '4', url: 'https://example.com/photo4.jpg', title: 'Sparkler Send-off' },
        ],
      }),
    });
    global.fetch = mockFetch;

    try {
      render(
        <ReceptionSlideshowClient
          initialPhotos={samplePhotos}
          uploadUrl="https://wedding.example.com/photos"
        />
      );

      const playPauseBtn = screen.getByTestId('slideshow-play-pause-btn');
      expect(playPauseBtn).toHaveAttribute('aria-label', 'Play slideshow');
      expect(screen.getByTestId('slideshow-live-region')).toHaveAttribute('aria-live', 'polite');

      // Advance 30 seconds: slide does not auto-rotate, but background polling still runs
      await act(async () => {
        jest.advanceTimersByTime(30000);
      });
      expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
        'src',
        'https://example.com/photo1.jpg'
      );
      expect(mockFetch).toHaveBeenCalledWith('/api/photos');
      expect(screen.getByText('4')).toBeInTheDocument();

      // Guest can manually start playback
      fireEvent.click(playPauseBtn);
      expect(playPauseBtn).toHaveAttribute('aria-label', 'Pause slideshow');

      act(() => {
        jest.advanceTimersByTime(8000);
      });
      expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
        'src',
        'https://example.com/photo2.jpg'
      );

      // Re-enabling OS reduced motion pauses automatic cycling again
      act(() => {
        changeHandler?.({ matches: false } as MediaQueryListEvent);
      });
      act(() => {
        changeHandler?.({ matches: true } as MediaQueryListEvent);
      });
      expect(playPauseBtn).toHaveAttribute('aria-label', 'Play slideshow');
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        writable: true,
        configurable: true,
        value: originalMatchMedia,
      });
    }
  });

  it('pauses automatic slide rotation during pointer hover or focus inside header, toolbar, or QR card', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    const header = screen.getByTestId('slideshow-top-header');
    const toolbar = screen.getByTestId('slideshow-controls');
    const qrOverlay = screen.getByTestId('slideshow-qr-overlay');
    const backLink = screen.getByTestId('slideshow-back-link');

    // 1. Focus inside header pauses automatic slide rotation
    act(() => {
      backLink.focus();
    });
    act(() => {
      jest.advanceTimersByTime(16000);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo1.jpg'
    );

    // Leaving focus resumes slide rotation
    act(() => {
      backLink.blur();
    });
    act(() => {
      jest.advanceTimersByTime(8000);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo2.jpg'
    );

    // 2. Hovering toolbar or QR card pauses automatic slide rotation until pointer leaves all controls
    fireEvent.mouseEnter(toolbar);
    act(() => {
      jest.advanceTimersByTime(16000);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo2.jpg'
    );

    fireEvent.mouseEnter(qrOverlay);
    fireEvent.mouseLeave(toolbar);
    act(() => {
      jest.advanceTimersByTime(16000);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo2.jpg'
    );

    fireEvent.mouseLeave(qrOverlay);
    act(() => {
      jest.advanceTimersByTime(8000);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo3.jpg'
    );

    // 3. Hovering header also pauses until pointer leaves
    fireEvent.mouseEnter(header);
    act(() => {
      jest.advanceTimersByTime(16000);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo3.jpg'
    );

    fireEvent.mouseLeave(header);
    act(() => {
      jest.advanceTimersByTime(8000);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo1.jpg'
    );
  });

  it('collapses QR overlay into a compact Upload Photos chip below 768px width or 500px height and transfers focus on expand', async () => {
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 320 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 256 });

    try {
      const { container } = render(
        <ReceptionSlideshowClient
          initialPhotos={samplePhotos}
          uploadUrl="https://wedding.example.com/photos"
        />
      );

      // Compact chip rendered initially instead of full QR card
      const chipBtn = screen.getByTestId('slideshow-qr-chip-btn');
      expect(chipBtn).toBeInTheDocument();
      expect(chipBtn).toHaveTextContent('Upload Photos');
      expect(chipBtn).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByTestId('themed-qr-code')).not.toBeInTheDocument();

      // Expand QR card on click -> Dismiss QR code overlay button is reachable and receives focus
      act(() => {
        chipBtn.focus();
      });
      fireEvent.click(chipBtn);
      expect(screen.queryByTestId('slideshow-qr-chip-btn')).not.toBeInTheDocument();
      expect(screen.getByTestId('themed-qr-code')).toBeInTheDocument();
      const closeBtn = screen.getByTestId('slideshow-qr-close-btn');
      expect(closeBtn).toHaveAttribute('aria-label', 'Dismiss QR code overlay');
      expect(closeBtn).toHaveFocus();

      act(() => {
        jest.advanceTimersByTime(50);
      });
      jest.useRealTimers();
      const axeRules = {
        ...a11yConfig,
        rules: { ...a11yConfig.rules, 'label-content-name-mismatch': { enabled: true } },
      };
      expect(await axe(container, axeRules)).toHaveNoViolations();

      // Dismissing while focused inside QR card restores focus to toolbar QR toggle, and re-opening returns to compact chip state
      closeBtn.focus();
      fireEvent.click(closeBtn);
      expect(screen.queryByTestId('slideshow-qr-overlay')).not.toBeInTheDocument();
      const qrToggleBtn = screen.getByTestId('slideshow-qr-toggle-btn');
      expect(qrToggleBtn).toHaveFocus();

      fireEvent.click(qrToggleBtn);
      expect(screen.getByTestId('slideshow-qr-chip-btn')).toBeInTheDocument();
      expect(await axe(container, axeRules)).toHaveNoViolations();
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: originalInnerWidth,
      });
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        writable: true,
        value: originalInnerHeight,
      });
    }
  });

  it('sets aria-live to off during automatic playback and restores polite when paused', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    const liveRegion = screen.getByTestId('slideshow-live-region');
    const playPauseBtn = screen.getByTestId('slideshow-play-pause-btn');
    const nextBtn = screen.getByTestId('slideshow-next-btn');

    // Silenced during auto-play
    expect(liveRegion).toHaveAttribute('aria-live', 'off');
    expect(liveRegion).toHaveTextContent('Photo 1 of 3: First Dance');

    // Pause restores polite announcements for manual navigation
    fireEvent.click(playPauseBtn);
    expect(liveRegion).toHaveAttribute('aria-live', 'polite');

    fireEvent.click(nextBtn);
    expect(liveRegion).toHaveTextContent('Photo 2 of 3: Cake Cutting');

    // Resuming playback silences automatic live announcements again
    fireEvent.click(playPauseBtn);
    expect(liveRegion).toHaveAttribute('aria-live', 'off');
  });

  it('has no automated axe accessibility violations on slideshow controls in playing or paused states', async () => {
    const { container } = render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    act(() => {
      jest.advanceTimersByTime(50);
    });
    jest.useRealTimers();

    const secondaryControls = screen.getByTestId('slideshow-secondary-controls');
    const playPauseBtn = screen.getByTestId('slideshow-play-pause-btn');

    const axeRules = { rules: { 'label-content-name-mismatch': { enabled: true } } };
    expect(await axe(container, axeRules)).toHaveNoViolations();
    expect(await axe(secondaryControls, axeRules)).toHaveNoViolations();
    expect(await axe(playPauseBtn, axeRules)).toHaveNoViolations();

    fireEvent.click(playPauseBtn);
    expect(await axe(container, axeRules)).toHaveNoViolations();
    expect(await axe(secondaryControls, axeRules)).toHaveNoViolations();
    expect(await axe(playPauseBtn, axeRules)).toHaveNoViolations();
  });

  it('displays guest caption and uploaderName attribution on initial photos and newly polled photos', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        photos: [
          {
            id: 'polled-guest-1',
            url: 'https://example.com/polled-guest.jpg',
            title: 'Late Night Tacos',
            caption: 'Late Night Tacos',
            uploaderName: 'Cousin Leo',
            isGuestUpload: true,
            createdAt: '2026-06-20T22:00:00.000Z',
          },
        ],
      }),
    });

    render(
      <ReceptionSlideshowClient
        initialPhotos={[
          {
            id: 'guest-init-1',
            url: 'https://example.com/sparklers.jpg',
            title: 'Sparkler exit!',
            caption: 'Sparkler exit!',
            uploaderName: 'Aunt Clara',
            isGuestUpload: true,
            createdAt: '2026-06-20T21:00:00.000Z',
          },
        ]}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    expect(screen.getByTestId('slideshow-photo-title')).toHaveTextContent('Sparkler exit!');
    expect(screen.getByTestId('slideshow-photo-attribution')).toHaveTextContent('Shared by Aunt Clara');

    await act(async () => {
      jest.advanceTimersByTime(30000);
    });

    fireEvent.click(screen.getByTestId('slideshow-next-btn'));
    expect(screen.getByTestId('slideshow-photo-title')).toHaveTextContent('Late Night Tacos');
    expect(screen.getByTestId('slideshow-photo-attribution')).toHaveTextContent('Shared by Cousin Leo');
  });

  it('encodes the full signed QR upload URL into ThemedQRCode while displaying a readable short URL', () => {
    const signedUrl = 'https://wedding.example.com/photos?qr=eyJwdXJwb3NlIjoicGhvdG9fcXJfbGluayJ9.sig';
    render(<ReceptionSlideshowClient initialPhotos={samplePhotos} uploadUrl={signedUrl} />);

    expect(screen.getByTestId('themed-qr-code')).toHaveAttribute('data-value', signedUrl);
    expect(screen.getByTestId('slideshow-upload-url')).toHaveTextContent(
      'https://wedding.example.com/photos'
    );
  });

  it('resolves relative signed upload URLs against window.location.origin after mount without hydration mismatch', () => {
    const relativeSignedUrl = '/photos?qr=relative-signed-token';
    render(<ReceptionSlideshowClient initialPhotos={samplePhotos} uploadUrl={relativeSignedUrl} />);

    expect(screen.getByTestId('themed-qr-code')).toHaveAttribute(
      'data-value',
      `${window.location.origin}${relativeSignedUrl}`
    );
  });

  it('defaults QR code link to /photos?tab=guest when uploadUrl is omitted, advances cursor using updatedAt on out-of-order approvals, and refreshes existing slide captions in-place', async () => {
    const mockFetch = jest
      .fn()
      // First poll: returns an out-of-order approved photo (createdAt BEFORE initial updatedAt, updatedAt AFTER)
      // plus an updated caption on existing slide 'slide-1'
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          photos: [
            {
              id: 'slide-1',
              url: 'https://example.com/sparklers.jpg',
              title: 'Polished Sparkler Send-Off',
              caption: 'Polished Sparkler Send-Off',
              uploaderName: 'Clara & Joe',
              isGuestUpload: true,
              createdAt: '2026-06-20T20:00:00.000Z',
              updatedAt: '2026-06-20T21:10:00.000Z',
            },
            {
              id: 'slide-early-upload',
              url: 'https://example.com/early-upload.jpg',
              title: 'Cocktail Hour Candid',
              caption: 'Cocktail Hour Candid',
              uploaderName: 'Uncle Bob',
              isGuestUpload: true,
              createdAt: '2026-06-20T19:00:00.000Z',
              updatedAt: '2026-06-20T21:20:00.000Z',
            },
          ],
        }),
      })
      // Second poll: clears caption and uploaderName on slide-1
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          photos: [
            {
              id: 'slide-1',
              url: 'https://example.com/sparklers.jpg',
              title: 'Guest Photo',
              isGuestUpload: true,
              createdAt: '2026-06-20T20:00:00.000Z',
              updatedAt: '2026-06-20T21:25:00.000Z',
            },
          ],
        }),
      });
    global.fetch = mockFetch;

    render(
      <ReceptionSlideshowClient
        initialPhotos={[
          {
            id: 'slide-1',
            url: 'https://example.com/sparklers.jpg',
            title: 'Raw typo caption',
            caption: 'Raw typo caption',
            uploaderName: 'Aunt Clara',
            isGuestUpload: true,
            createdAt: '2026-06-20T20:00:00.000Z',
            updatedAt: '2026-06-20T21:00:00.000Z',
          },
        ]}
      />
    );

    // Pause slide rotation so slide-1 stays active while 30s polling intervals run
    fireEvent.click(screen.getByTestId('slideshow-play-pause-btn'));

    // Default fallback QR URL includes ?tab=guest
    expect(screen.getByTestId('themed-qr-code').getAttribute('data-value')).toMatch(
      /\/photos\?tab=guest$/
    );
    expect(screen.getByTestId('slideshow-photo-title')).toHaveTextContent('Raw typo caption');

    // First 30s poll uses initial updatedAt (21:00:00)
    await act(async () => {
      jest.advanceTimersByTime(30000);
    });
    expect(mockFetch).toHaveBeenNthCalledWith(
      1,
      '/api/photos?since=2026-06-20T21%3A00%3A00.000Z'
    );

    // Existing slide-1 refreshed in-place without duplicating, and out-of-order slide appended (total = 2)
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByTestId('slideshow-photo-title')).toHaveTextContent(
      'Polished Sparkler Send-Off'
    );
    expect(screen.getByTestId('slideshow-photo-attribution')).toHaveTextContent(
      'Shared by Clara & Joe'
    );

    // Second 30s poll uses advanced updatedAt cursor (21:20:00) and clears attribution in-place
    await act(async () => {
      jest.advanceTimersByTime(30000);
    });
    expect(mockFetch).toHaveBeenNthCalledWith(
      2,
      '/api/photos?since=2026-06-20T21%3A20%3A00.000Z'
    );
    expect(screen.getByTestId('slideshow-photo-title')).toHaveTextContent('Guest Photo');
    expect(screen.queryByTestId('slideshow-photo-attribution')).not.toBeInTheDocument();
  });

  it('prefixes default /photos?tab=guest QR link and /api/photos polling with NEXT_PUBLIC_BASE_PATH', async () => {
    const previousBasePath = process.env.NEXT_PUBLIC_BASE_PATH;
    process.env.NEXT_PUBLIC_BASE_PATH = '/wedding_website/demo';

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ photos: [] }),
    });
    global.fetch = mockFetch;

    try {
      render(<ReceptionSlideshowClient initialPhotos={samplePhotos} />);

      expect(screen.getByTestId('themed-qr-code').getAttribute('data-value')).toMatch(
        /\/wedding_website\/demo\/photos\?tab=guest$/
      );

      await act(async () => {
        jest.advanceTimersByTime(30000);
      });

      expect(mockFetch).toHaveBeenCalledWith('/wedding_website/demo/api/photos');
    } finally {
      if (previousBasePath === undefined) {
        delete process.env.NEXT_PUBLIC_BASE_PATH;
      } else {
        process.env.NEXT_PUBLIC_BASE_PATH = previousBasePath;
      }
    }
  });

  it('offsets bottom controls and QR overlay above DemoToolbar when demo mode is active', () => {
    mockUseOptionalDemo.mockReturnValue({
      isDemoMode: true,
      isToolbarCollapsed: false,
    } as DemoContextValue);

    try {
      const { rerender } = render(
        <ReceptionSlideshowClient
          initialPhotos={samplePhotos}
          uploadUrl="https://wedding.example.com/photos"
        />
      );

      expect(screen.getByTestId('slideshow-controls')).toHaveClass('bottom-20');
      expect(screen.getByTestId('slideshow-qr-overlay')).toHaveClass('bottom-36');

      mockUseOptionalDemo.mockReturnValue({
        isDemoMode: true,
        isToolbarCollapsed: true,
      } as DemoContextValue);

      rerender(
        <ReceptionSlideshowClient
          initialPhotos={samplePhotos}
          uploadUrl="https://wedding.example.com/photos"
        />
      );

      expect(screen.getByTestId('slideshow-controls')).toHaveClass('bottom-16');
      expect(screen.getByTestId('slideshow-qr-overlay')).toHaveClass('bottom-32');
    } finally {
      mockUseOptionalDemo.mockReturnValue(null);
    }
  });

  it('composes with RootLayoutClient on /photos/slideshow to expose one top-level main#main-content, one sibling complementary QR overlay, a toolbar control bar, and zero axe violations', async () => {
    mockSlideshowPathname = '/photos/slideshow';
    const mockPublicConfig = {
      partner1Name: 'Alex',
      partner2Name: 'Taylor',
      brideName: 'Alex',
      groomName: 'Taylor',
      weddingDate: new Date('2026-10-18T16:00:00Z'),
      baseUrl: 'https://wedding.example.com',
      modules: { gallery: true },
      features: [],
    } as unknown as PublicAppConfig;

    const { container } = render(
      <ToastProvider>
        <RootLayoutClient config={mockPublicConfig}>
          <ReceptionSlideshowClient
            initialPhotos={samplePhotos}
            uploadUrl="https://wedding.example.com/photos"
          />
        </RootLayoutClient>
      </ToastProvider>
    );

    act(() => {
      jest.advanceTimersByTime(50);
    });
    jest.useRealTimers();

    const mains = screen.getAllByRole('main');
    expect(mains).toHaveLength(1);
    const mainLandmark = mains[0]!;
    expect(mainLandmark).toHaveAttribute('id', 'main-content');
    expect(mainLandmark).toHaveAttribute('tabindex', '-1');
    expect(mainLandmark).toHaveAttribute('aria-label', 'Live Wedding Reception Slideshow');
    expect(container.querySelectorAll('main main')).toHaveLength(0);

    const qrComplementary = screen.getByRole('complementary', {
      name: 'Guest Photo Upload QR Code',
    });
    expect(qrComplementary).toBeInTheDocument();
    expect(mainLandmark.contains(qrComplementary)).toBe(false);

    const toolbar = screen.getByRole('toolbar', { name: 'Slideshow Controls' });
    expect(toolbar).toBeInTheDocument();
    expect(mainLandmark.contains(toolbar)).toBe(true);

    expect(await axe(container, a11yConfig)).toHaveNoViolations();

    fireEvent.click(screen.getByTestId('slideshow-qr-close-btn'));
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    expect(await axe(container, a11yConfig)).toHaveNoViolations();
  });

  it('evicts unpublished or rejected slides missing from activeIds on incremental ?since= polls and clamps currentIndex', async () => {
    const initialSlides = [
      {
        id: 'slide-keep-1',
        url: 'https://example.com/keep1.jpg',
        title: 'Ceremony Kiss',
        updatedAt: '2026-06-20T20:00:00.000Z',
      },
      {
        id: 'slide-keep-2',
        url: 'https://example.com/keep2.jpg',
        title: 'First Dance',
        updatedAt: '2026-06-20T20:05:00.000Z',
      },
      {
        id: 'slide-unpublished-3',
        url: 'https://example.com/removed3.jpg',
        title: 'Removed Guest Upload',
        updatedAt: '2026-06-20T20:10:00.000Z',
      },
    ];

    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        photos: [],
        activeIds: ['slide-keep-1', 'slide-keep-2'],
      }),
    });

    render(
      <ReceptionSlideshowClient
        initialPhotos={initialSlides}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    // Navigate to the 3rd slide (index 2) before it is unpublished
    fireEvent.click(screen.getByTestId('slideshow-next-btn'));
    fireEvent.click(screen.getByTestId('slideshow-next-btn'));
    expect(screen.getByTestId('slideshow-photo-title')).toHaveTextContent('Removed Guest Upload');

    // Trigger 30s incremental poll -> slide-unpublished-3 is omitted from activeIds
    await act(async () => {
      jest.advanceTimersByTime(30000);
    });

    // Slide count drops from 3 to 2, removed slide disappears, and currentIndex clamps to index 1 (First Dance)
    expect(screen.queryByText('Removed Guest Upload')).not.toBeInTheDocument();
    expect(screen.getByTestId('slideshow-photo-title')).toHaveTextContent('First Dance');
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/keep2.jpg'
    );
  });

  it('applies mobile reflow classes on top header, floating control bar, and QR overlay', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    expect(screen.getByTestId('slideshow-top-header')).toHaveClass('flex-wrap');
    expect(screen.getByTestId('slideshow-controls')).toHaveClass(
      'w-[calc(100vw-1.5rem)]',
      'max-w-md',
      'md:flex-wrap'
    );
    expect(screen.getByTestId('slideshow-secondary-controls')).toHaveClass(
      'flex-col',
      'md:flex-row',
      'md:flex-wrap'
    );
    expect(screen.getByTestId('slideshow-qr-overlay')).toHaveClass(
      'left-3',
      'right-3',
      'max-w-[290px]'
    );
    expect(screen.getByTestId('slideshow-upload-url')).toHaveClass('truncate');
  });

  it('refreshes SlideshowQrOverlay QR URL within 30 seconds when GET /api/photos returns rotated QR URLs', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        photos: [],
        activeIds: ['1', '2', '3'],
        uploadUrl: 'https://wedding.example.com/photos?qr=rotated-v2-token',
        activeUploadUrl: 'http://localhost/photos?qr=rotated-v2-token',
        configuredUploadUrl: 'https://wedding.example.com/photos?qr=rotated-v2-token',
        tokenVersion: 2,
      }),
    });

    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos?qr=initial-v1-token"
        activeUploadUrl="http://localhost/photos?qr=initial-v1-token"
        configuredUploadUrl="https://wedding.example.com/photos?qr=initial-v1-token"
      />
    );

    expect(screen.getByTestId('themed-qr-code')).toHaveAttribute(
      'data-value',
      'http://localhost/photos?qr=initial-v1-token'
    );

    await act(async () => {
      jest.advanceTimersByTime(30000);
    });

    expect(screen.getByTestId('themed-qr-code')).toHaveAttribute(
      'data-value',
      'http://localhost/photos?qr=rotated-v2-token'
    );
    expect(screen.getByTestId('slideshow-upload-url')).toHaveTextContent(
      'http://localhost/photos?qr=rotated-v2-token'
    );
  });

  it('aligns activeUploadUrl with window.location.origin on mismatches, renders origin toggle in SlideshowQrOverlay, and heals stale URLs at the same tokenVersion', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        photos: [],
        activeIds: ['1', '2', '3'],
        uploadUrl: 'https://updated-venue.example.com/photos?qr=healed-same-v1',
        activeUploadUrl: 'https://updated-venue.example.com/photos?qr=healed-same-v1',
        configuredUploadUrl: 'https://updated-venue.example.com/photos?qr=healed-same-v1',
        tokenVersion: 1,
      }),
    });

    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos?qr=stale-v1"
        activeUploadUrl="https://wedding.example.com/photos?qr=stale-v1"
        configuredUploadUrl="https://wedding.example.com/photos?qr=stale-v1"
      />
    );

    // Aligned to window.location.origin (http://localhost in JSDOM) by default
    expect(screen.getByTestId('themed-qr-code')).toHaveAttribute(
      'data-value',
      'http://localhost/photos?qr=stale-v1'
    );
    expect(screen.getByTestId('slideshow-qr-origin-mismatch')).toBeInTheDocument();

    // Toggle to Configured URL and back to Current Host
    fireEvent.click(screen.getByTestId('slideshow-qr-origin-configured-btn'));
    expect(screen.getByTestId('themed-qr-code')).toHaveAttribute(
      'data-value',
      'https://wedding.example.com/photos?qr=stale-v1'
    );

    fireEvent.click(screen.getByTestId('slideshow-qr-origin-active-btn'));
    expect(screen.getByTestId('themed-qr-code')).toHaveAttribute(
      'data-value',
      'http://localhost/photos?qr=stale-v1'
    );

    // Poll heals URL even when tokenVersion stays 1
    await act(async () => {
      jest.advanceTimersByTime(30000);
    });

    fireEvent.click(screen.getByTestId('slideshow-qr-origin-configured-btn'));
    expect(screen.getByTestId('themed-qr-code')).toHaveAttribute(
      'data-value',
      'https://updated-venue.example.com/photos?qr=healed-same-v1'
    );
  });

  it('sorts newly polled uploads by createdAt descending and keeps paused slide anchored to its id across insertions and evictions', async () => {
    const initial = [
      {
        id: 'slide-b',
        url: 'https://example.com/b.jpg',
        title: 'Slide B',
        createdAt: '2026-06-20T18:00:00.000Z',
        updatedAt: '2026-06-20T18:00:00.000Z',
      },
      {
        id: 'slide-a',
        url: 'https://example.com/a.jpg',
        title: 'Slide A',
        createdAt: '2026-06-20T17:00:00.000Z',
        updatedAt: '2026-06-20T17:00:00.000Z',
      },
    ];

    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        photos: [
          {
            id: 'slide-newest',
            url: 'https://example.com/newest.jpg',
            title: 'Newest Guest Photo',
            createdAt: '2026-06-20T19:00:00.000Z',
            updatedAt: '2026-06-20T19:00:00.000Z',
          },
        ],
        // Evict slide-b while prepending slide-newest; slide-a stays active
        activeIds: ['slide-newest', 'slide-a'],
      }),
    });

    render(
      <ReceptionSlideshowClient
        initialPhotos={initial}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    // Navigate to slide-a and pause
    fireEvent.click(screen.getByTestId('slideshow-next-btn'));
    expect(screen.getByTestId('slideshow-photo-title')).toHaveTextContent('Slide A');
    fireEvent.click(screen.getByTestId('slideshow-play-pause-btn'));

    await act(async () => {
      jest.advanceTimersByTime(30000);
    });

    // Paused slide remains anchored on slide-a
    expect(screen.getByTestId('slideshow-photo-title')).toHaveTextContent('Slide A');

    // Previous slide is now slide-newest (sorted by createdAt descending)
    fireEvent.click(screen.getByTestId('slideshow-prev-btn'));
    expect(screen.getByTestId('slideshow-photo-title')).toHaveTextContent('Newest Guest Photo');
  });

  it('omits altText from visible headline on uncaptioned curated slides', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={[
          {
            id: 'curated-uncaptioned',
            url: 'https://example.com/curated.jpg',
            altText: 'Close-up of white roses on wooden table',
            createdAt: '2026-06-20T18:00:00.000Z',
          },
        ]}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'alt',
      'Close-up of white roses on wooden table'
    );
    expect(screen.queryByTestId('slideshow-photo-title')).not.toBeInTheDocument();
  });

  it('sends If-None-Match on incremental polls and preserves slides on 304 Not Modified', async () => {
    const photosWithTimestamps = [
      {
        id: '1',
        url: 'https://example.com/photo1.jpg',
        title: 'First Dance',
        createdAt: '2026-06-20T18:00:00.000Z',
        updatedAt: '2026-06-20T18:00:00.000Z',
      },
    ];

    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ ETag: 'W/"slideshow-etag-1"' }),
        json: async () => ({
          success: true,
          photos: [],
          activeIds: ['1'],
        }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 304,
        headers: new Headers({ ETag: 'W/"slideshow-etag-1"' }),
        json: async () => {
          throw new Error('304 responses must not be JSON-parsed');
        },
      });
    global.fetch = mockFetch;

    render(
      <ReceptionSlideshowClient
        initialPhotos={photosWithTimestamps}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    // First 30s poll captures ETag
    await act(async () => {
      jest.advanceTimersByTime(30000);
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Second 30s poll sends If-None-Match and keeps existing slide on 304
    await act(async () => {
      jest.advanceTimersByTime(30000);
    });
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch).toHaveBeenNthCalledWith(
      2,
      '/api/photos?since=2026-06-20T18%3A00%3A00.000Z',
      { headers: { 'If-None-Match': 'W/"slideshow-etag-1"' } }
    );
    expect(screen.getByTestId('slideshow-photo-title')).toHaveTextContent('First Dance');
  });

  it('pauses polling while document is hidden and polls immediately when visible again', async () => {
    let visibilityState: DocumentVisibilityState = 'hidden';
    const visibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibilityState,
    });

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ ETag: 'W/"slideshow-vis-1"' }),
      json: async () => ({
        success: true,
        photos: [],
        activeIds: ['1'],
      }),
    });
    global.fetch = mockFetch;

    try {
      render(
        <ReceptionSlideshowClient
          initialPhotos={[
            {
              id: '1',
              url: 'https://example.com/photo1.jpg',
              title: 'First Dance',
              createdAt: '2026-06-20T18:00:00.000Z',
            },
          ]}
          uploadUrl="https://wedding.example.com/photos"
        />
      );

      // While hidden, 60s of interval ticks must not trigger any fetch
      await act(async () => {
        jest.advanceTimersByTime(60000);
      });
      expect(mockFetch).not.toHaveBeenCalled();

      // Returning to visible triggers an immediate poll
      visibilityState = 'visible';
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
    } finally {
      if (visibilityDescriptor) {
        Object.defineProperty(document, 'visibilityState', visibilityDescriptor);
      }
    }
  });

  it('applies exponential backoff (10s, 30s, capped at 60s) per failed URL and resets cooldown on image load', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, photos: [] }),
    });

    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    // Pause playback to observe exact per-URL cooldown timing
    fireEvent.click(screen.getByTestId('slideshow-play-pause-btn'));

    // 1st error -> 10s cooldown
    fireEvent.error(screen.getByTestId('slideshow-image'));
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo2.jpg'
    );
    await act(async () => {
      jest.advanceTimersByTime(9999);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo2.jpg'
    );
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo1.jpg'
    );

    // 2nd error -> 30s cooldown
    fireEvent.error(screen.getByTestId('slideshow-image'));
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo2.jpg'
    );
    await act(async () => {
      jest.advanceTimersByTime(29999);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo2.jpg'
    );
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo1.jpg'
    );

    // 3rd error -> 60s cooldown (cap)
    fireEvent.error(screen.getByTestId('slideshow-image'));
    await act(async () => {
      jest.advanceTimersByTime(59999);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo2.jpg'
    );
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo1.jpg'
    );

    // 4th error -> remains capped at 60s
    fireEvent.error(screen.getByTestId('slideshow-image'));
    await act(async () => {
      jest.advanceTimersByTime(60000);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo1.jpg'
    );

    // Successful load clears cooldown entry & failure count (next error starts back at 10s)
    fireEvent.load(screen.getByTestId('slideshow-image'));
    fireEvent.error(screen.getByTestId('slideshow-image'));
    await act(async () => {
      jest.advanceTimersByTime(10000);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo1.jpg'
    );
  });

  it('recovers automatically on window online event by clearing cooldowns and running forceFullSync without since or If-None-Match', async () => {
    const photosWithTimestamps = [
      {
        id: '1',
        url: 'https://example.com/photo1.jpg',
        title: 'First Dance',
        createdAt: '2026-06-20T18:00:00.000Z',
        updatedAt: '2026-06-20T18:00:00.000Z',
      },
      {
        id: '2',
        url: 'https://example.com/photo2.jpg',
        title: 'Cake Cutting',
        createdAt: '2026-06-20T17:00:00.000Z',
        updatedAt: '2026-06-20T17:00:00.000Z',
      },
    ];

    const mockFetch = jest
      .fn()
      // 1st poll: normal incremental poll captures ETag
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ ETag: 'W/"etag-before-drop"' }),
        json: async () => ({
          success: true,
          photos: [],
          activeIds: ['1', '2'],
        }),
      })
      // 2nd poll: online forceFullSync returns full photo list
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ ETag: 'W/"etag-after-recovery"' }),
        json: async () => ({
          success: true,
          photos: photosWithTimestamps,
        }),
      });
    global.fetch = mockFetch;

    render(
      <ReceptionSlideshowClient
        initialPhotos={photosWithTimestamps}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    // Pause auto-cycling so active slide stays deterministic across the 30s poll
    fireEvent.click(screen.getByTestId('slideshow-play-pause-btn'));

    // Run normal 30s poll to populate ETag
    await act(async () => {
      jest.advanceTimersByTime(30000);
    });
    expect(mockFetch).toHaveBeenNthCalledWith(
      1,
      '/api/photos?since=2026-06-20T18%3A00%3A00.000Z'
    );

    // Simulate network drop: both images fail
    fireEvent.error(screen.getByTestId('slideshow-image'));
    fireEvent.error(screen.getByTestId('slideshow-image'));
    expect(screen.getByTestId('slideshow-network-error')).toBeInTheDocument();

    // Browser fires window online event -> clears cooldowns and triggers forceFullSync
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    // forceFullSync omits ?since= and If-None-Match
    expect(mockFetch).toHaveBeenNthCalledWith(2, '/api/photos');
    expect(screen.queryByTestId('slideshow-network-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo1.jpg'
    );

    // Image load succeeds and resets recovery state
    fireEvent.load(screen.getByTestId('slideshow-image'));
    expect(screen.getByTestId('slideshow-image')).toBeInTheDocument();
  });

  it('recovers cleanly via manual Retry now button and merges full active photos beyond the 40-photo initial SSR slice', async () => {
    const initialSlice = Array.from({ length: 40 }, (_, index) => {
      const minute = String(59 - index).padStart(2, '0');
      return {
        id: `ssr-${index + 1}`,
        url: `https://example.com/ssr-${index + 1}.jpg`,
        title: `SSR Photo ${index + 1}`,
        createdAt: `2026-06-20T20:${minute}:00.000Z`,
        updatedAt: `2026-06-20T20:${minute}:00.000Z`,
      };
    });

    const olderPhotosBeyondSsrCap = Array.from({ length: 5 }, (_, index) => {
      const minute = String(15 - index).padStart(2, '0');
      return {
        id: `older-${index + 1}`,
        url: `https://example.com/older-${index + 1}.jpg`,
        title: `Older Photo ${index + 1}`,
        createdAt: `2026-06-20T19:${minute}:00.000Z`,
        updatedAt: `2026-06-20T19:${minute}:00.000Z`,
      };
    });

    const mockFetch = jest
      .fn()
      // 1st poll: normal incremental poll captures ETag
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ ETag: 'W/"ssr-40-etag"' }),
        json: async () => ({
          success: true,
          photos: [],
          activeIds: initialSlice.map((p) => p.id),
        }),
      })
      // 2nd poll: manual Retry now forceFullSync returns all 45 active photos
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ ETag: 'W/"full-45-etag"' }),
        json: async () => ({
          success: true,
          photos: [...initialSlice, ...olderPhotosBeyondSsrCap],
        }),
      });
    global.fetch = mockFetch;

    render(
      <ReceptionSlideshowClient
        initialPhotos={initialSlice}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    expect(screen.getByText('40')).toBeInTheDocument();

    // Pause auto-cycling so active slide stays deterministic across the 30s poll
    fireEvent.click(screen.getByTestId('slideshow-play-pause-btn'));

    // Capture ETag on normal incremental poll
    await act(async () => {
      jest.advanceTimersByTime(30000);
    });
    expect(mockFetch).toHaveBeenNthCalledWith(
      1,
      '/api/photos?since=2026-06-20T20%3A59%3A00.000Z'
    );

    // Fail all 40 slides to enter network-error state
    for (let i = 0; i < 40; i += 1) {
      fireEvent.error(screen.getByTestId('slideshow-image'));
    }
    expect(screen.getByTestId('slideshow-network-error')).toBeInTheDocument();

    // Click "Retry now" -> clears cooldowns, triggers forceFullSync (no since, no If-None-Match)
    await act(async () => {
      fireEvent.click(screen.getByTestId('slideshow-retry-btn'));
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch).toHaveBeenNthCalledWith(2, '/api/photos');
    expect(screen.queryByTestId('slideshow-network-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/ssr-1.jpg'
    );
    // All 45 active photos (40 initial + 5 older beyond SSR cap) are merged and playable
    expect(screen.getByText('45')).toBeInTheDocument();
  });

  it('schedules a single bounded recovery backoff timer (10s, 20s, 30s) when zero playable photos remain without duplicate timers or overlapping fetches', async () => {
    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    let resolvePendingFetch: ((value: unknown) => void) | null = null;
    const mockFetch = jest
      .fn()
      // Initial 30s poll fails on empty initialPhotos -> enters network-error state
      .mockRejectedValueOnce(new Error('Offline 1'))
      // 1st recovery backoff (10s) fails
      .mockRejectedValueOnce(new Error('Offline 2'))
      // 2nd recovery backoff (20s) fails
      .mockRejectedValueOnce(new Error('Offline 3'))
      // 3rd recovery backoff (30s) hangs to verify overlapping fetch prevention
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePendingFetch = resolve;
          })
      );
    global.fetch = mockFetch;

    try {
      render(
        <ReceptionSlideshowClient
          initialPhotos={[]}
          uploadUrl="https://wedding.example.com/photos"
        />
      );

      // Initially genuine empty state
      expect(screen.getByTestId('slideshow-empty-state')).toBeInTheDocument();
      expect(screen.queryByTestId('slideshow-network-error')).not.toBeInTheDocument();

      // 30s poll fails -> transitions to network-error state
      await act(async () => {
        jest.advanceTimersByTime(30000);
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('slideshow-network-error')).toBeInTheDocument();
      expect(screen.queryByTestId('slideshow-empty-state')).not.toBeInTheDocument();

      // 1st recovery backoff waits 10s
      await act(async () => {
        jest.advanceTimersByTime(9999);
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
      await act(async () => {
        jest.advanceTimersByTime(1);
      });
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(mockFetch).toHaveBeenNthCalledWith(2, '/api/photos');

      // 2nd recovery backoff waits 20s
      await act(async () => {
        jest.advanceTimersByTime(19999);
      });
      expect(mockFetch).toHaveBeenCalledTimes(2);
      await act(async () => {
        jest.advanceTimersByTime(1);
      });
      expect(mockFetch).toHaveBeenCalledTimes(3);

      // 3rd recovery backoff waits 30s (capped)
      await act(async () => {
        jest.advanceTimersByTime(29999);
      });
      expect(mockFetch).toHaveBeenCalledTimes(3);
      await act(async () => {
        jest.advanceTimersByTime(1);
      });
      expect(mockFetch).toHaveBeenCalledTimes(4);

      // While 4th fetch is still in flight, clicking Retry now and firing online must not overlap fetches
      await act(async () => {
        fireEvent.click(screen.getByTestId('slideshow-retry-btn'));
        window.dispatchEvent(new Event('online'));
      });
      expect(mockFetch).toHaveBeenCalledTimes(4);

      // Resolve in-flight fetch with empty photos list -> returns cleanly to genuine empty state
      await act(async () => {
        resolvePendingFetch?.({
          ok: true,
          status: 200,
          json: async () => ({ success: true, photos: [] }),
        });
      });
      expect(screen.queryByTestId('slideshow-network-error')).not.toBeInTheDocument();
      expect(screen.getByTestId('slideshow-empty-state')).toBeInTheDocument();
    } finally {
      consoleWarnSpy.mockRestore();
    }
  });

  it('keeps valid photos cycling smoothly while a single permanently broken URL stays in cooldown without rapid loops', () => {
    render(
      <ReceptionSlideshowClient
        initialPhotos={samplePhotos}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    // Photo 1 is permanently broken -> fails and immediately skips to photo 2
    fireEvent.error(screen.getByTestId('slideshow-image'));
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo2.jpg'
    );
    expect(screen.queryByTestId('slideshow-network-error')).not.toBeInTheDocument();

    // Valid photos continue cycling every 8s while photo 1 is in cooldown
    act(() => {
      jest.advanceTimersByTime(8000);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo3.jpg'
    );

    // After 10s total, photo 1 retries once, fails again -> enters 30s cooldown, valid photos keep cycling
    act(() => {
      jest.advanceTimersByTime(2000);
    });
    expect(screen.getByTestId('slideshow-image')).toHaveAttribute(
      'src',
      'https://example.com/photo2.jpg'
    );
  });

  it('has no automated axe accessibility violations in the recoverable network-error state', async () => {
    const { container } = render(
      <ReceptionSlideshowClient
        initialPhotos={[
          { id: 'b1', url: 'https://broken.example.com/1.jpg', title: 'Broken Photo 1' },
        ]}
        uploadUrl="https://wedding.example.com/photos"
      />
    );

    fireEvent.error(screen.getByTestId('slideshow-image'));
    expect(screen.getByTestId('slideshow-network-error')).toBeInTheDocument();

    act(() => {
      jest.advanceTimersByTime(50);
    });
    jest.useRealTimers();

    expect(await axe(container, a11yConfig)).toHaveNoViolations();
  });
});
