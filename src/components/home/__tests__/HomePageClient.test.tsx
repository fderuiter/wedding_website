import fs from 'node:fs';
import path from 'node:path';
import { render, screen, fireEvent, within, act, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe } from 'jest-axe';
import HomePageClient from '../HomePageClient';
import RootLayoutClient from '@/components/layout/RootLayoutClient';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { a11yConfig } from '@/a11y-config';
import type { PublicAppConfig } from '@/lib/config';

jest.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: jest.fn() }),
}));

// Mock framer-motion
jest.mock('framer-motion', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  const stripMotionProps = ({
    variants: _variants,
    initial: _initial,
    animate: _animate,
    whileInView: _whileInView,
    viewport: _viewport,
    custom: _custom,
    style,
    ...domProps
  }: any) => {
    if (!style) return domProps;
    const {
      transformPerspective: _tp,
      rotateX: _rx,
      rotateY: _ry,
      ...restStyle
    } = style;
    return { ...domProps, style: restStyle };
  };

  const createTag = (Tag: any) => {
    function MockedMotionTag({ children, ref, ...props }: any) {
      return ReactActual.createElement(Tag, { ref, ...stripMotionProps(props) }, children);
    }
    return MockedMotionTag;
  };

  const motionTags = {
    create: createTag,
    div: createTag('div'),
    article: createTag('article'),
    h1: createTag('h1'),
    p: createTag('p'),
    nav: createTag('nav'),
    section: createTag('section'),
  };

  return {
    m: motionTags,
    motion: motionTags,
    LazyMotion: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
    domAnimation: {},
    AnimatePresence: ({ children }: any) => <>{children}</>,
    useMotionValue: (initial: number) => ({
      get: () => initial,
      set: jest.fn(),
    }),
    useSpring: (val: any) => val,
    useTransform: () => '0deg',
  };
});

// Mock ThemeProvider
const mockUseTheme = jest.fn<Record<string, unknown>, []>(() => ({
  themePreset: 'classic',
}));
jest.mock('@/components/ThemeProvider', () => ({
  useTheme: () => mockUseTheme(),
}));

const mockConfig: PublicAppConfig = {
  heroTitle: 'Test Wedding',
  heroSubtitle: 'Welcome to our wedding',
  weddingDate: '2026-12-31T18:00:00Z',
  timezone: 'UTC',
  venueName: 'The Grand Hall',
  venueAddress: '123 Main St',
  venueCity: 'New York',
  venueState: 'NY',
  venueDescription: 'A beautiful venue.',
  storyText: 'Our story began...',
  brideName: 'Alice',
  groomName: 'Bob',
  partner1Name: 'Alice',
  partner2Name: 'Bob',
  showCountdown: false,
  showAddToCalendar: false,
  modules: { countdown: true, gallery: true },
  features: [],
  heroImageUrl: '/images/hero.jpg',
  heroImageAlt: 'Hero image',
  brandWatermarkUrl: '/images/watermark.png',
  brandWatermarkAlt: 'Watermark',
  badgeGraphicUrl: '/images/badge.png',
  badgeGraphicAlt: 'Badge',
} as any;

describe('HomePageClient', () => {
  test('renders safe brand media URLs correctly', () => {
    render(<HomePageClient config={mockConfig} />);

    const watermark = screen.getByAltText('Watermark');
    expect(watermark).toBeInTheDocument();
    expect(watermark).toHaveAttribute('src', '/images/watermark.png');

    const badge = screen.getByAltText('Badge');
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveAttribute('src', '/images/badge.png');
  });

  test('filters out unsafe brand media URLs (e.g., javascript: URIs)', () => {
    const maliciousConfig: PublicAppConfig = {
      ...mockConfig,
      brandWatermarkUrl: 'javascript:alert(1)',
      badgeGraphicUrl: 'javascript:alert(2)',
      heroImageUrl: 'javascript:alert(3)',
    };

    render(<HomePageClient config={maliciousConfig} />);

    expect(screen.queryByAltText('Watermark')).not.toBeInTheDocument();
    expect(screen.queryByAltText('Badge')).not.toBeInTheDocument();
  });

  test('renders public SubEvent schedule timeline when zero Logistics ContentNodes exist', () => {
    const publicSubEventNodes = [
      {
        id: 'se-pub-1',
        type: 'Schedule' as const,
        tags: ['Homepage', 'Schedule'],
        data: {
          title: 'Public Garden Ceremony',
          startTime: '2026-06-20T15:00:00.000Z',
          endTime: '2026-06-20T16:00:00.000Z',
          locationName: 'Estate Lawn',
          categoryTags: ['Ceremony'],
          isPrivate: false,
          isReadOnly: false,
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ];

    render(<HomePageClient config={mockConfig} contentNodes={publicSubEventNodes} />);

    expect(screen.getByText('Public Garden Ceremony')).toBeInTheDocument();
    expect(screen.getByText('Estate Lawn')).toBeInTheDocument();
    expect(screen.queryByText('Details coming soon...')).not.toBeInTheDocument();
    expect(screen.queryByTestId('rsvp-card-se-pub-1')).not.toBeInTheDocument();
  });

  test('heals legacy T00:00:00.000Z weddingDate rows to 16:00 in venue timezone and exports zoned Hero calendar invites across Google, Outlook, Yahoo, and .ics', async () => {
    const openSpy = jest.spyOn(window, 'open').mockImplementation(() => null);
    let capturedBlobText = '';
    const originalBlob = global.Blob;
    const blobSpy = jest
      .spyOn(global, 'Blob')
      .mockImplementation((parts?: BlobPart[], options?: BlobPropertyBag) => {
        if (options?.type?.includes('text/calendar') && Array.isArray(parts)) {
          capturedBlobText = parts.map((p) => String(p)).join('');
        }
        return new originalBlob(parts, options);
      });
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = jest.fn(() => 'blob:mock-ics');
    URL.revokeObjectURL = jest.fn();
    const anchorClickSpy = jest
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    for (const tz of ['America/New_York', 'America/Chicago', 'America/Los_Angeles']) {
      const { unmount } = render(
        <HomePageClient
          config={
            {
              ...mockConfig,
              heroSubtitle: '',
              weddingDate: '2027-06-20T00:00:00.000Z',
              timezone: tz,
              showAddToCalendar: false,
              modules: { countdown: false, gallery: true, addToCalendar: false },
            } as any
          }
        />
      );
      expect(screen.getByText(/June 20, 2027/)).toBeInTheDocument();
      unmount();
    }

    const chicagoConfig: PublicAppConfig = {
      ...mockConfig,
      heroSubtitle: '',
      weddingDate: '2027-06-20T00:00:00.000Z',
      timezone: 'America/Chicago',
      showAddToCalendar: true,
      modules: { countdown: true, gallery: true, addToCalendar: true },
    } as any;

    const { unmount: unmountChicago } = render(<HomePageClient config={chicagoConfig} />);

    expect(screen.getByText(/June 20, 2027/)).toBeInTheDocument();

    // Google Calendar
    fireEvent.click(screen.getByRole('button', { name: /^Add to Calendar:/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Google' }));
    const googleUrl = new URL(openSpy.mock.calls[0][0] as string);
    expect(googleUrl.searchParams.get('dates')).toBe('20270620T160000/20270620T220000');
    expect(googleUrl.searchParams.get('ctz')).toBe('America/Chicago');

    // Outlook Calendar (16:00 CDT = 21:00 UTC)
    fireEvent.click(screen.getByRole('button', { name: /^Add to Calendar:/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Outlook.com' }));
    const outlookUrl = new URL(openSpy.mock.calls[1][0] as string);
    expect(outlookUrl.searchParams.get('startdt')).toBe('2027-06-20T16:00:00-05:00');
    expect(outlookUrl.searchParams.get('enddt')).toBe('2027-06-20T22:00:00-05:00');

    // Yahoo Calendar (16:00 CDT = 20270620T210000Z)
    fireEvent.click(screen.getByRole('button', { name: /^Add to Calendar:/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Yahoo' }));
    const yahooUrl = new URL(openSpy.mock.calls[2][0] as string);
    expect(yahooUrl.searchParams.get('st')).toBe('20270620T210000Z');
    expect(yahooUrl.searchParams.get('et')).toBe('20270621T030000Z');

    // Apple / .ics download
    fireEvent.click(screen.getByRole('button', { name: /^Add to Calendar:/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Apple/i }));
    await waitFor(() => {
      expect(capturedBlobText).toContain('DTSTART;TZID=America/Chicago:20270620T160000');
      expect(capturedBlobText).toContain('DTEND;TZID=America/Chicago:20270620T220000');
    });
    unmountChicago();

    // Explicit evening ceremony in America/Los_Angeles (19:30 PDT = 2027-06-21T02:30:00.000Z)
    openSpy.mockClear();
    render(
      <HomePageClient
        config={
          {
            ...mockConfig,
            heroSubtitle: '',
            weddingDate: '2027-06-21T02:30:00.000Z',
            timezone: 'America/Los_Angeles',
            showAddToCalendar: true,
            modules: { countdown: false, gallery: true, addToCalendar: true },
          } as any
        }
      />
    );
    expect(screen.getByText(/June 20, 2027/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Add to Calendar:/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Google' }));
    const laGoogleUrl = new URL(openSpy.mock.calls[0][0] as string);
    expect(laGoogleUrl.searchParams.get('dates')).toBe('20270620T193000/20270621T013000');
    expect(laGoogleUrl.searchParams.get('ctz')).toBe('America/Los_Angeles');

    anchorClickSpy.mockRestore();
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    blobSpy.mockRestore();
    openSpy.mockRestore();
  });

  test('renders travel cards as native article containers exposing h3 headings and descriptions without button roles and passes axe', async () => {
    const travelContentNodes = [
      {
        id: 'travel-1',
        type: 'Logistics' as const,
        tags: ['Homepage', 'Logistics'],
        data: {
          title: 'Airport & Shuttle',
          description: 'Fly into JFK or LGA; complimentary shuttles depart every 30 minutes.',
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
      {
        id: 'travel-2',
        type: 'Logistics' as const,
        tags: ['Homepage', 'Logistics'],
        data: {
          title: 'Local Sightseeing',
          description: 'Explore Central Park and Brooklyn Bridge before the ceremony.',
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ];

    const { container } = render(
      <HomePageClient config={mockConfig} contentNodes={travelContentNodes as any} />
    );

    const travelSection = container.querySelector('#travel') as HTMLElement;
    expect(travelSection).toBeInTheDocument();

    const articles = within(travelSection).getAllByRole('article');
    expect(articles).toHaveLength(2);
    for (const article of articles) {
      expect(article).not.toHaveAttribute('tabIndex');
      expect(article).not.toHaveAttribute('aria-label');
      expect(article).not.toHaveAttribute('aria-describedby');
      expect(article).not.toHaveAttribute('role');
      for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
        expect(fireEvent.keyDown(article, { key })).toBe(true);
      }
    }

    expect(within(travelSection).queryAllByRole('button')).toHaveLength(0);
    expect(within(travelSection).getByRole('heading', { level: 3, name: 'Airport & Shuttle' })).toBeInTheDocument();
    expect(within(travelSection).getByRole('heading', { level: 3, name: 'Local Sightseeing' })).toBeInTheDocument();
    expect(within(travelSection).getByText(/complimentary shuttles depart every 30 minutes/i)).toBeInTheDocument();
    expect(within(travelSection).getByText(/Explore Central Park and Brooklyn Bridge/i)).toBeInTheDocument();

    const results = await axe(travelSection);
    expect(results).toHaveNoViolations();
  });

  test('updates travel guidance and module-gated links live via DRAFT_UPDATE postMessage inside an iframe', () => {
    const originalParent = window.parent;
    Object.defineProperty(window, 'parent', {
      configurable: true,
      value: {} as Window,
    });

    try {
      const { container } = render(
        <HomePageClient
          config={{ ...mockConfig, travelAdvice: 'Initial airport shuttle note.' } as any}
          attractions={[
            {
              id: 'hotel-live-1',
              name: 'Preview Hotel Block',
              description: 'Group block near venue.',
              category: 'Stay',
              website: 'https://example.com/hotel',
              directions: '',
              latitude: 40.7128,
              longitude: -74.006,
              isVisible: true,
              promoCode: 'LIVE2026',
              roomRate: '$199/night',
              cutoffDate: null,
              shuttleInfo: null,
              bookingUrl: 'https://example.com/book',
              image: null,
              isSample: true,
              createdAt: new Date('2026-01-01T00:00:00.000Z'),
              updatedAt: new Date('2026-01-01T00:00:00.000Z'),
            },
          ]}
        />
      );

      const travelSection = container.querySelector('#travel') as HTMLElement;
      expect(within(travelSection).getByText('Initial airport shuttle note.')).toBeInTheDocument();
      expect(screen.getByText('Preview Hotel Block')).toBeInTheDocument();
      expect(within(travelSection).getByRole('link', { name: /explore local guide & things to do/i })).toBeInTheDocument();

      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: window.location.origin,
            data: {
              type: 'DRAFT_UPDATE',
              draftType: 'config',
              draftData: {
                travelAdvice: 'Updated draft directions from Newark.\n\nGarage validation included.',
                modules: { attractions: false },
              },
            },
          })
        );
      });

      expect(within(travelSection).queryByText('Initial airport shuttle note.')).not.toBeInTheDocument();
      expect(within(travelSection).getByText('Updated draft directions from Newark.')).toBeInTheDocument();
      expect(within(travelSection).getByText('Garage validation included.')).toBeInTheDocument();
      expect(within(travelSection).queryByRole('link', { name: /explore local guide & things to do/i })).not.toBeInTheDocument();
      expect(screen.queryByText('Preview Hotel Block')).not.toBeInTheDocument();

      // Cross-origin DRAFT_UPDATE messages are rejected
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: 'https://malicious.example.com',
            data: {
              type: 'DRAFT_UPDATE',
              draftType: 'config',
              draftData: {
                travelAdvice: 'Spoofed cross-origin travel advice',
              },
            },
          })
        );
      });
      expect(screen.queryByText('Spoofed cross-origin travel advice')).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'parent', {
        configurable: true,
        value: originalParent,
      });
    }
  });

  test('binds #schedule anchor without duplicating #details or #schedule-timeline and renders live Schedule DRAFT_UPDATE nodes', () => {
    const originalParent = window.parent;
    Object.defineProperty(window, 'parent', {
      configurable: true,
      value: {} as Window,
    });

    try {
      const { container } = render(<HomePageClient config={mockConfig} contentNodes={[]} />);

      expect(container.querySelectorAll('#schedule')).toHaveLength(1);
      expect(container.querySelectorAll('#details')).toHaveLength(1);

      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: window.location.origin,
            data: {
              type: 'DRAFT_UPDATE',
              draftType: 'content',
              draftData: [
                {
                  id: 'draft-sched-1',
                  type: 'Schedule',
                  tags: ['Schedule'],
                  data: {
                    title: 'Live Preview Rooftop Reception',
                    startTime: '2026-12-31T20:00:00.000Z',
                    endTime: '2026-12-31T23:00:00.000Z',
                    locationName: 'Skyline Terrace',
                    categoryTags: ['Reception'],
                  },
                },
              ],
            },
          })
        );
      });

      expect(screen.getByText('Live Preview Rooftop Reception')).toBeInTheDocument();
      expect(screen.getByText('Skyline Terrace')).toBeInTheDocument();
      expect(container.querySelectorAll('#schedule-timeline')).toHaveLength(1);
    } finally {
      Object.defineProperty(window, 'parent', {
        configurable: true,
        value: originalParent,
      });
    }
  });

  test('renders hotel block cards in accommodations section, sanitizes unsafe booking URLs, and passes axe', async () => {
    const { container } = render(
      <HomePageClient
        config={{ ...mockConfig, travelAdvice: 'Take the metro north line.' } as any}
        attractions={[
          {
            id: 'hotel-safe-1',
            name: 'Midtown Suites',
            description: 'Spacious suites with breakfast.',
            category: 'hotel',
            website: 'javascript:alert(1)',
            directions: 'https://maps.google.com/?q=Midtown+Suites',
            latitude: 40.75,
            longitude: -73.98,
            isVisible: true,
            promoCode: 'MIDTOWN26',
            roomRate: '$210/night',
            cutoffDate: 'November 1, 2026',
            shuttleInfo: 'Courtesy van at 4:00 PM',
            bookingUrl: 'javascript:alert(2)',
            image: null,
            isSample: false,
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
            updatedAt: new Date('2026-01-01T00:00:00.000Z'),
          },
        ]}
      />
    );

    const accommodationsSection = container.querySelector('#accommodations') as HTMLElement;
    expect(accommodationsSection).toBeInTheDocument();
    expect(within(accommodationsSection).getByText('Midtown Suites')).toBeInTheDocument();
    expect(within(accommodationsSection).getByText('$210/night')).toBeInTheDocument();
    expect(within(accommodationsSection).getByText('MIDTOWN26')).toBeInTheDocument();
    expect(within(accommodationsSection).queryByText('Book Hotel Block')).not.toBeInTheDocument();
    expect(within(accommodationsSection).queryByText('Website')).not.toBeInTheDocument();

    const results = await axe(accommodationsSection);
    expect(results).toHaveNoViolations();
  });

  test('renders subtle accessible Admin Login link in top-level SiteFooter outside main#main-content and passes axe', async () => {
    const { container } = render(
      <ToastProvider>
        <RootLayoutClient config={mockConfig}>
          <HomePageClient config={mockConfig} />
        </RootLayoutClient>
      </ToastProvider>
    );

    const main = screen.getByRole('main');
    expect(main).toHaveAttribute('id', 'main-content');
    expect(main).toHaveAttribute('tabindex', '-1');
    expect(within(main).queryByRole('contentinfo')).not.toBeInTheDocument();

    const footer = screen.getByRole('contentinfo');
    expect(main.contains(footer)).toBe(false);
    const loginLink = within(footer).getByRole('link', { name: /admin login/i });
    expect(loginLink).toBeInTheDocument();
    expect(loginLink).toHaveAttribute('href', '/admin/login');

    const results = await axe(container, a11yConfig);
    expect(results).toHaveNoViolations();
  });

  test('hides "Questions You Probably Have" publicly when zero visible FAQs exist or all FAQs are hidden', () => {
    const hiddenOnlyFaqs = [
      {
        id: 'faq-hidden-1',
        type: 'FAQ' as const,
        tags: ['Homepage', 'FAQ'],
        data: {
          question: 'Unpublished draft FAQ?',
          answer: 'Hidden until ready.',
          isVisible: false,
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ];

    const { container, rerender } = render(<HomePageClient config={mockConfig} contentNodes={[]} />);
    expect(screen.queryByText('Questions You Probably Have')).not.toBeInTheDocument();
    expect(screen.queryByText('More FAQs coming soon!')).not.toBeInTheDocument();
    expect(container.querySelector('#faq')).toBeNull();

    rerender(<HomePageClient config={mockConfig} contentNodes={hiddenOnlyFaqs as any} />);
    expect(screen.queryByText('Questions You Probably Have')).not.toBeInTheDocument();
    expect(container.querySelector('#faq')).toBeNull();
  });

  test('renders preview-only empty FAQ guidance inside an admin preview iframe when zero visible FAQs exist', () => {
    const originalParent = window.parent;
    Object.defineProperty(window, 'parent', {
      configurable: true,
      value: {} as Window,
    });

    try {
      render(<HomePageClient config={mockConfig} contentNodes={[]} />);
      expect(screen.getByText('Questions You Probably Have')).toBeInTheDocument();
      expect(screen.getByTestId('faq-admin-preview-empty')).toHaveTextContent(
        /Add at least one visible FAQ in the Content Hub to publish this section on your live homepage/i
      );
    } finally {
      Object.defineProperty(window, 'parent', {
        configurable: true,
        value: originalParent,
      });
    }
  });

  test('renders visible FAQs sorted by JSONB displayOrder regardless of Homepage tag and passes axe', async () => {
    const faqNodes = [
      {
        id: 'faq-second',
        type: 'FAQ' as const,
        tags: ['FAQ'],
        data: {
          question: 'Second Ordered Question?',
          answer: 'Visit [Wedding Registry](/registry) for details.',
          category: 'Registry',
          displayOrder: 2,
          isVisible: true,
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
      {
        id: 'faq-first',
        type: 'FAQ' as const,
        tags: [],
        data: {
          question: 'First Ordered Question?',
          answer: 'Shuttle details at https://shuttle.example.com.',
          category: 'Travel',
          displayOrder: 0,
          isVisible: true,
        },
        createdAt: new Date('2026-01-05T00:00:00.000Z'),
        updatedAt: new Date('2026-01-05T00:00:00.000Z'),
      },
    ];

    const { container } = render(
      <HomePageClient config={mockConfig} contentNodes={faqNodes as any} />
    );

    const faqSection = container.querySelector('#faq') as HTMLElement;
    expect(faqSection).toBeInTheDocument();
    expect(within(faqSection).getByText('Questions You Probably Have')).toBeInTheDocument();

    const triggers = [
      within(faqSection).getByRole('button', { name: /First Ordered Question\?/i }),
      within(faqSection).getByRole('button', { name: /Second Ordered Question\?/i }),
    ];
    expect(
      triggers[0].compareDocumentPosition(triggers[1]) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    fireEvent.click(triggers[1]);
    expect(within(faqSection).getByRole('link', { name: 'Wedding Registry' })).toHaveAttribute(
      'href',
      '/registry'
    );

    const results = await axe(faqSection);
    expect(results).toHaveNoViolations();
  });

  test('renders upcoming wedding copy and hides TBD or dangling venue punctuation when optional setup fields are blank', async () => {
    const blankOptionalConfig: PublicAppConfig = {
      ...mockConfig,
      heroTitle: '',
      heroSubtitle: '',
      storyText: '',
      venueName: '',
      venueAddress: '',
      venueCity: '',
      venueState: '',
      venueDescription: '',
      travelAdvice: '',
      weddingDate: new Date('2028-09-18T18:00:00.000Z'),
      partner1Name: 'Clara',
      partner2Name: 'Devon',
      brideName: 'Clara',
      groomName: 'Devon',
    };

    const { container } = render(
      <ToastProvider>
        <RootLayoutClient config={blankOptionalConfig}>
          <HomePageClient config={blankOptionalConfig} />
        </RootLayoutClient>
      </ToastProvider>
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Clara & Devon' })).toBeInTheDocument();
    expect(screen.queryByText(/We Tied the Knot!/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/TBD/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Venue description\.\.\./i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Our story\.\.\./i)).not.toBeInTheDocument();

    const footer = screen.getByRole('contentinfo');
    expect(footer.textContent).toContain('Clara & Devon');
    expect(footer.textContent).not.toContain(' in .');
    expect(footer.textContent).not.toContain('TBD');

    const results = await axe(container, a11yConfig);
    expect(results).toHaveNoViolations();
  });

  test('preserves configured past-wedding copy when weddingDate is in the past while upgrading legacy We Tied the Knot! for upcoming dates', () => {
    const pastSavedConfig: PublicAppConfig = {
      ...mockConfig,
      heroTitle: 'We Tied the Knot!',
      heroSubtitle: '',
      storyText: '',
      weddingDate: new Date('2024-05-12T18:00:00.000Z'),
      partner1Name: 'Clara',
      partner2Name: 'Devon',
      brideName: 'Clara',
      groomName: 'Devon',
    };

    const { unmount } = render(<HomePageClient config={pastSavedConfig} />);

    expect(screen.getByRole('heading', { level: 1, name: 'We Tied the Knot!' })).toBeInTheDocument();
    expect(screen.getByText(/Thank you for celebrating with us on May 12, 2024/i)).toBeInTheDocument();

    unmount();

    render(
      <HomePageClient
        config={{
          ...pastSavedConfig,
          weddingDate: new Date('2028-05-12T18:00:00.000Z'),
        }}
      />
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Clara & Devon' })).toBeInTheDocument();
    expect(screen.queryByText(/We Tied the Knot!/i)).not.toBeInTheDocument();
  });

  test('renders venue name, street address, directions link, hero calendar full location, and hotel distance even when structured schedule events replace detailsNode', async () => {
    const configWithVenueCoords: PublicAppConfig = {
      ...mockConfig,
      venueName: 'Botanic Conservatory',
      venueAddress: '500 Floral Way',
      venueCity: 'Chicago',
      venueState: 'IL',
      venueZip: '60611',
      latitude: 41.8796,
      longitude: -87.6237,
      showAddToCalendar: true,
      modules: { countdown: true, gallery: true, addToCalendar: true, attractions: true },
    } as any;

    const structuredScheduleNodes = [
      {
        id: 'se-structured-1',
        type: 'Schedule' as const,
        tags: ['Homepage', 'Schedule'],
        data: {
          title: 'Ceremony',
          startTime: '2026-12-31T18:00:00Z',
          locationName: 'Main Lawn',
          location: '500 Floral Way, Chicago, IL',
          category: 'Ceremony',
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ];

    const hotels = [
      {
        id: 'hotel-drake',
        name: 'The Drake Hotel',
        description: 'Historic lakeside hotel.',
        imageUrl: '/images/placeholder.png',
        image: null,
        website: 'https://example.com/drake',
        directions: '140 E Walton Pl, Chicago, IL',
        category: 'hotel',
        latitude: 41.8998,
        longitude: -87.6233,
        isVisible: true,
        isSample: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];

    const { container } = render(
      <HomePageClient
        config={configWithVenueCoords}
        contentNodes={structuredScheduleNodes as any}
        attractions={hotels as any}
      />
    );

    // Venue section retains name, street address, description, and Google Maps directions link
    const venueSection = container.querySelector('#venue') as HTMLElement;
    expect(venueSection).toBeInTheDocument();
    expect(
      within(venueSection).getByRole('heading', { name: 'Botanic Conservatory' })
    ).toBeInTheDocument();
    expect(
      within(venueSection).getByText('500 Floral Way, Chicago, IL 60611')
    ).toBeInTheDocument();
    const directionsLink = within(venueSection).getByRole('link', {
      name: /Get directions to Botanic Conservatory/i,
    });
    expect(directionsLink).toHaveClass('min-h-11', 'min-w-11');
    expect(directionsLink).toHaveAttribute(
      'href',
      'https://www.google.com/maps/dir/?api=1&destination=41.8796,-87.6237'
    );
    expect(within(venueSection).getByText('A beautiful venue.')).toBeInTheDocument();

    // Hero Add to Calendar menu includes venueAddress and venueZip in Google Calendar URL
    const openSpy = jest.spyOn(window, 'open').mockImplementation(() => null);
    try {
      const calendarTrigger = screen.getAllByRole('button', { name: /add to calendar/i })[0];
      fireEvent.click(calendarTrigger);
      const googleCalItem = await screen.findByRole('menuitem', { name: /^Google$/i });
      fireEvent.click(googleCalItem);
      expect(openSpy).toHaveBeenCalledWith(
        expect.stringContaining('Botanic+Conservatory%2C+500+Floral+Way%2C+Chicago%2C+IL+60611'),
        '_blank',
        'noopener,noreferrer'
      );
    } finally {
      openSpy.mockRestore();
    }

    // Accommodations hotel card displays distance from venue
    expect(screen.getByTestId('venue-distance-badge')).toHaveTextContent('1.4 mi from venue');

    expect(
      await axe(venueSection, { rules: { 'label-content-name-mismatch': { enabled: true } } })
    ).toHaveNoViolations();
  });

  test('isolates #schedule category tabs to read-only schedule cards while mounting HouseholdRsvpWorkspace inside Respond to Events drawer with Escape and focus restoration', async () => {
    const originalFetch = global.fetch;
    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/guest/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              status: 'invitation',
              code: 'DRAWER26',
              guestName: 'Taylor Brooks',
            },
          }),
        } as any;
      }
      if (url.includes('/api/guest/address')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              code: 'DRAWER26',
              guestName: 'Taylor Brooks',
              householdName: 'Brooks Household',
              addressLine1: '10 Park Ave',
              city: 'New York',
              state: 'NY',
              zipCode: '10016',
              country: 'United States',
              plusOneAllocations: 0,
              plusOneNames: [],
              members: [
                {
                  id: 'm-taylor',
                  fullName: 'Taylor Brooks',
                  role: 'PRIMARY',
                  email: null,
                  phone: null,
                  dietaryNotes: '',
                  tags: [],
                  displayOrder: 0,
                },
              ],
              rsvpDraft: null,
            },
          }),
        } as any;
      }
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            guestName: 'Taylor Brooks',
            plusOneAllocations: 0,
            rsvpOpen: true,
            timezone: 'UTC',
            householdMembers: [
              {
                id: 'm-taylor',
                fullName: 'Taylor Brooks',
                role: 'PRIMARY',
                email: null,
                phone: null,
                dietaryNotes: '',
                tags: [],
                displayOrder: 0,
              },
            ],
            data: [
              {
                id: 'se-ceremony',
                title: 'Garden Ceremony',
                startTime: '2026-12-31T17:00:00Z',
                endTime: '2026-12-31T18:00:00Z',
                category: 'Ceremony',
                locationName: 'Rose Lawn',
                isPrivate: false,
                isReadOnly: false,
                mealOptions: [],
                customQuestions: [],
                userRsvp: null,
              },
              {
                id: 'se-reception',
                title: 'Evening Reception',
                startTime: '2026-12-31T19:00:00Z',
                endTime: '2026-12-31T23:00:00Z',
                category: 'Reception',
                locationName: 'Crystal Hall',
                isPrivate: false,
                isReadOnly: false,
                mealOptions: [],
                customQuestions: [],
                userRsvp: null,
              },
            ],
          }),
        } as any;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: {} }),
      } as any;
    });
    global.fetch = fetchMock;

    const multiCategoryNodes = [
      {
        id: 'se-ceremony',
        type: 'Schedule' as const,
        tags: ['Homepage', 'Schedule'],
        data: {
          title: 'Garden Ceremony',
          startTime: '2026-12-31T17:00:00Z',
          endTime: '2026-12-31T18:00:00Z',
          locationName: 'Rose Lawn',
          categoryTags: ['Ceremony'],
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
      {
        id: 'se-reception',
        type: 'Schedule' as const,
        tags: ['Homepage', 'Schedule'],
        data: {
          title: 'Evening Reception',
          startTime: '2026-12-31T19:00:00Z',
          endTime: '2026-12-31T23:00:00Z',
          locationName: 'Crystal Hall',
          categoryTags: ['Reception'],
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ];

    try {
      const { container } = render(
        <ToastProvider>
          <HomePageClient config={mockConfig} contentNodes={multiCategoryNodes as any} />
        </ToastProvider>
      );

      const scheduleSection = container.querySelector('#schedule') as HTMLElement;
      expect(scheduleSection).toBeInTheDocument();

      // Homepage #schedule timeline is strictly read-only (no inline RSVP cards) and exposes Respond to Events
      expect(within(scheduleSection).queryByTestId('rsvp-card-se-ceremony')).not.toBeInTheDocument();
      const respondBtn = within(scheduleSection).getByTestId('schedule-respond-to-events-button');
      expect(respondBtn).toHaveTextContent('Respond to Events');

      // Filter #schedule timeline to Reception tab only -> Garden Ceremony schedule card unmounts on timeline
      const receptionTab = within(scheduleSection).getByRole('tab', { name: 'Reception' });
      fireEvent.click(receptionTab);
      expect(within(scheduleSection).queryByText('Garden Ceremony')).not.toBeInTheDocument();
      expect(within(scheduleSection).getByText('Evening Reception')).toBeInTheDocument();

      // Open Respond to Events drawer -> HouseholdRsvpWorkspace still mounts BOTH Garden Ceremony & Evening Reception
      respondBtn.focus();
      fireEvent.click(respondBtn);

      const workspace = await screen.findByTestId('household-rsvp-workspace');
      expect(within(workspace).getByTestId('rsvp-card-se-ceremony')).toBeInTheDocument();
      expect(within(workspace).getByTestId('rsvp-card-se-reception')).toBeInTheDocument();

      // Make an edit inside the drawer -> Escape triggers dirty confirmation dialog
      fireEvent.click(
        within(screen.getByTestId('rsvp-member-row-se-ceremony-m-taylor')).getByRole('radio', {
          name: 'Attending',
        })
      );
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(
        await screen.findByText(/Close the workspace and keep your saved draft for later\?/i)
      ).toBeInTheDocument();

      // Confirm closing the drawer -> drawer closes and focus returns to Respond to Events trigger
      fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
      await new Promise((r) => setTimeout(r, 20));
      expect(screen.queryByTestId('household-rsvp-workspace')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(respondBtn);
    } finally {
      global.fetch = originalFetch;
    }
  });

  test('opens Respond to Events drawer with 0 network requests and 0 spinners for invited guest after InteractiveTimeline loads, and refreshes cleanly on household switch', async () => {
    const originalFetch = global.fetch;
    let activeHousehold: 'BROOKS' | 'NONE' = 'BROOKS';

    const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/schedule')) {
        if (activeHousehold === 'BROOKS') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              isGuest: true,
              invitationCode: 'BROOKS26',
              guestName: 'Taylor Brooks',
              householdName: 'Brooks Household',
              plusOneAllocations: 0,
              savedPlusOneNames: [],
              rsvpOpen: true,
              rsvpDeadlineDate: '2026-12-01',
              rsvpFormattedDeadline: 'December 1, 2026',
              timezone: 'UTC',
              rsvpDraft: {
                updatedAt: '2026-07-01T12:00:00.000Z',
                address: {
                  addressLine1: '100 Saved Postal Draft Rd',
                  city: 'Chicago',
                },
                events: {
                  'se-ceremony': {
                    status: 'attending',
                    plusOneCount: 0,
                    dietaryNotes: '',
                    memberRsvps: [
                      { householdMemberId: 'm-taylor', status: 'attending', mealOptionId: null },
                    ],
                  },
                },
              },
              householdMembers: [
                {
                  id: 'm-taylor',
                  fullName: 'Taylor Brooks',
                  role: 'PRIMARY',
                  email: null,
                  phone: null,
                  dietaryNotes: 'Dairy-Free',
                  tags: [],
                  displayOrder: 0,
                },
              ],
              data: [
                {
                  id: 'se-ceremony',
                  title: 'Garden Ceremony',
                  startTime: '2026-12-31T17:00:00Z',
                  endTime: '2026-12-31T18:00:00Z',
                  category: 'Ceremony',
                  locationName: 'Rose Lawn',
                  isPrivate: false,
                  isReadOnly: false,
                  mealOptions: [],
                  customQuestions: [],
                  userRsvp: null,
                },
                {
                  id: 'se-rehearsal',
                  title: 'Private Rehearsal Dinner',
                  startTime: '2026-12-30T23:00:00Z',
                  endTime: '2026-12-31T02:00:00Z',
                  category: 'Welcome',
                  locationName: 'Wine Cellar',
                  isPrivate: true,
                  isReadOnly: false,
                  mealOptions: [],
                  customQuestions: [],
                  userRsvp: null,
                },
              ],
            }),
          } as any;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            isGuest: false,
            invitationCode: null,
            guestName: null,
            householdName: null,
            householdMembers: [],
            plusOneAllocations: null,
            savedPlusOneNames: [],
            rsvpDraft: null,
            rsvpOpen: true,
            timezone: 'UTC',
            data: [
              {
                id: 'se-ceremony',
                title: 'Garden Ceremony',
                startTime: '2026-12-31T17:00:00Z',
                endTime: '2026-12-31T18:00:00Z',
                category: 'Ceremony',
                locationName: 'Rose Lawn',
                isPrivate: false,
                isReadOnly: false,
                mealOptions: [],
                customQuestions: [],
                userRsvp: null,
              },
            ],
          }),
        } as any;
      }

      if (url.includes('/api/registry/validate-code?bootstrap=1') && init?.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              valid: true,
              code: 'NEWHOUSE26',
              guestName: 'Morgan Lee',
              bootstrap: {
                address: {
                  addressLine1: '',
                  addressLine2: '',
                  city: '',
                  state: '',
                  zipCode: '',
                  country: '',
                },
                householdName: 'Lee Household',
                members: [
                  {
                    id: 'm-morgan',
                    fullName: 'Morgan Lee',
                    firstName: 'Morgan',
                    lastName: 'Lee',
                    role: 'PRIMARY',
                    email: null,
                    phone: null,
                    dietaryNotes: '',
                    tags: [],
                    displayOrder: 0,
                    seatNumber: null,
                  },
                ],
                rsvpDraft: null,
                schedule: {
                  events: [
                    {
                      id: 'se-ceremony',
                      title: 'Garden Ceremony',
                      startTime: '2026-12-31T17:00:00Z',
                      endTime: '2026-12-31T18:00:00Z',
                      category: 'Ceremony',
                      locationName: 'Rose Lawn',
                      location: '',
                      attireRules: null,
                      description: '',
                      isPrivate: false,
                      isReadOnly: false,
                      mealOptions: [],
                      customQuestions: [],
                      userRsvp: null,
                    },
                  ],
                  plusOneAllocations: 0,
                  savedPlusOneNames: [],
                  rsvpOpen: true,
                  rsvpDeadlineDate: '2026-12-01',
                  rsvpFormattedDeadline: 'December 1, 2026',
                  timezone: 'UTC',
                  rsvpClosedMessage: null,
                  showAddToCalendar: false,
                },
              },
            },
          }),
        } as any;
      }

      throw new Error(`Unexpected network request: ${url}`);
    });
    global.fetch = fetchMock;

    const scheduleNodes = [
      {
        id: 'se-ceremony',
        type: 'Schedule' as const,
        tags: ['Homepage', 'Schedule'],
        data: {
          title: 'Garden Ceremony',
          startTime: '2026-12-31T17:00:00Z',
          endTime: '2026-12-31T18:00:00Z',
          locationName: 'Rose Lawn',
          categoryTags: ['Ceremony'],
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ];

    try {
      render(
        <ToastProvider>
          <HomePageClient config={mockConfig} contentNodes={scheduleNodes as any} />
        </ToastProvider>
      );

      // Wait for InteractiveTimeline's initial /api/schedule fetch to resolve (private event appears)
      expect(await screen.findByText('Private Rehearsal Dinner')).toBeInTheDocument();
      fetchMock.mockClear();

      // Open Respond to Events drawer -> 0 network requests, 0 spinners, immediate workspace render!
      fireEvent.click(screen.getByTestId('schedule-respond-to-events-button'));

      const workspace = await screen.findByTestId('household-rsvp-workspace');
      expect(screen.queryByText(/Checking your household invitation/i)).not.toBeInTheDocument();
      expect(screen.queryByTestId('rsvp-workspace-loading')).not.toBeInTheDocument();
      expect(within(workspace).getByTestId('rsvp-card-se-ceremony')).toBeInTheDocument();
      expect(within(workspace).getByTestId('rsvp-card-se-rehearsal')).toBeInTheDocument();
      expect(
        within(screen.getByTestId('rsvp-member-row-se-ceremony-m-taylor')).getByRole('radio', {
          name: 'Attending',
        })
      ).toHaveAttribute('aria-checked', 'true');
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 650));
      });
      expect(fetchMock).toHaveBeenCalledTimes(0);

      // Simulate external Switch Household / session clear -> refreshes timeline and prompts for invitation code
      const { notifyGuestSessionChanged } = await import('@/utils/guestSessionEvents');
      activeHousehold = 'NONE';
      await act(async () => {
        notifyGuestSessionChanged();
      });

      expect(await screen.findByTestId('schedule-rsvp-drawer-signin')).toBeInTheDocument();
      expect(screen.queryByTestId('household-rsvp-workspace')).not.toBeInTheDocument();

      // Submitting a valid code inside the drawer unlocks the new household workspace without extra address/schedule fetches
      fetchMock.mockClear();
      fireEvent.change(screen.getByLabelText('Invitation Code'), {
        target: { value: 'NEWHOUSE26' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Continue to Household RSVPs/i }));

      expect(await screen.findByTestId('household-rsvp-workspace')).toBeInTheDocument();
      expect(
        within(screen.getByTestId('rsvp-member-row-se-ceremony-m-morgan')).getByText('Morgan Lee')
      ).toBeInTheDocument();
      const drawerCalls = fetchMock.mock.calls.map((c) => String(c[0]));
      expect(drawerCalls.some((u) => u.includes('/api/guest/address'))).toBe(false);
      expect(drawerCalls[0]).toBe('/api/registry/validate-code?bootstrap=1');
    } finally {
      global.fetch = originalFetch;
    }
  });

  test('preserves rsvp-workspace-success-banner on drawer RSVP submit when InteractiveTimeline is hydrated via initialScheduleMeta (sharedScheduleSession starts null) and still logs out on external Switch Household', async () => {
    const originalFetch = global.fetch;
    let activeHousehold: 'BENNET' | 'NONE' = 'BENNET';
    let savedStatus: 'pending' | 'declined' = 'pending';

    const bennetMember = {
      id: 'm-clara',
      fullName: 'Clara Bennet',
      firstName: 'Clara',
      lastName: 'Bennet',
      role: 'PRIMARY' as const,
      email: 'clara@example.com',
      phone: null,
      dietaryNotes: 'Vegetarian',
      tags: [],
      displayOrder: 0,
      seatNumber: null,
    };

    const buildCeremonyEvent = () => ({
      id: 'se-ceremony',
      title: 'Garden Ceremony',
      startTime: '2026-12-31T17:00:00Z',
      endTime: '2026-12-31T18:00:00Z',
      category: 'Ceremony',
      locationName: 'Rose Lawn',
      location: '',
      attireRules: null,
      description: '',
      isPrivate: false,
      isReadOnly: false,
      mealOptions: [],
      customQuestions: [],
      userRsvp:
        savedStatus === 'declined'
          ? {
            status: 'declined',
            plusOneCount: 0,
            memberRsvps: [
              {
                householdMemberId: 'm-clara',
                status: 'declined',
                mealSelection: null,
                dietaryNotes: 'Vegetarian',
              },
            ],
          }
          : null,
    });

    const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);

      if (url.includes('/api/guest/session?bootstrap=1')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              status: 'invitation',
              isVerified: true,
              hasPasscodeSession: true,
              guestName: 'Clara Bennet',
              invitationCode: 'A11YTEST',
              bootstrap: {
                address: {
                  addressLine1: '',
                  addressLine2: '',
                  city: '',
                  state: '',
                  zipCode: '',
                  country: '',
                },
                householdName: 'The Bennet Household',
                members: [bennetMember],
                rsvpDraft: null,
                schedule: {
                  events: [buildCeremonyEvent()],
                  plusOneAllocations: 0,
                  savedPlusOneNames: [],
                  rsvpOpen: true,
                  rsvpDeadlineDate: '2026-12-01',
                  rsvpFormattedDeadline: 'December 1, 2026',
                  timezone: 'UTC',
                  rsvpClosedMessage: null,
                  showAddToCalendar: false,
                },
              },
            },
          }),
        } as any;
      }

      if (url.includes('/api/rsvp') && init?.method === 'POST') {
        savedStatus = 'declined';
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: [
              {
                subEventId: 'se-ceremony',
                status: 'declined',
                plusOneCount: 0,
                memberRsvps: [
                  {
                    householdMemberId: 'm-clara',
                    status: 'declined',
                    mealSelection: null,
                    dietaryNotes: 'Vegetarian',
                  },
                ],
              },
            ],
          }),
        } as any;
      }

      if (url.includes('/api/schedule')) {
        if (activeHousehold === 'BENNET') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              isGuest: true,
              invitationCode: 'A11YTEST',
              guestName: 'Clara Bennet',
              householdName: 'The Bennet Household',
              householdMembers: [bennetMember],
              plusOneAllocations: 0,
              savedPlusOneNames: [],
              rsvpDraft: null,
              rsvpOpen: true,
              rsvpDeadlineDate: '2026-12-01',
              rsvpFormattedDeadline: 'December 1, 2026',
              timezone: 'UTC',
              rsvpClosedMessage: null,
              showAddToCalendar: false,
              data: [buildCeremonyEvent()],
            }),
          } as any;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            isGuest: false,
            invitationCode: null,
            guestName: null,
            householdName: null,
            householdMembers: [],
            plusOneAllocations: null,
            savedPlusOneNames: [],
            rsvpDraft: null,
            rsvpOpen: true,
            timezone: 'UTC',
            data: [buildCeremonyEvent()],
          }),
        } as any;
      }

      throw new Error(`Unexpected network request: ${url}`);
    });
    global.fetch = fetchMock;

    const scheduleNodes = [
      {
        id: 'se-ceremony',
        type: 'Schedule' as const,
        tags: ['Homepage', 'Schedule'],
        data: {
          title: 'Garden Ceremony',
          startTime: '2026-12-31T17:00:00Z',
          endTime: '2026-12-31T18:00:00Z',
          locationName: 'Rose Lawn',
          categoryTags: ['Ceremony'],
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ];

    try {
      render(
        <ToastProvider>
          <HomePageClient
            config={mockConfig}
            contentNodes={scheduleNodes as any}
            initialScheduleMeta={{
              isGuest: true,
              rsvpOpen: true,
              rsvpDeadlineDate: '2026-12-01',
              rsvpFormattedDeadline: 'December 1, 2026',
              timezone: 'UTC',
              rsvpClosedMessage: '',
              showAddToCalendar: false,
            }}
          />
        </ToastProvider>
      );

      // Hydrated via initialScheduleMeta: 0 /api/schedule fetches on mount (sharedScheduleSession starts null)
      expect(fetchMock).not.toHaveBeenCalled();

      // Open Respond to Events drawer -> lazily hydrates via /api/guest/session?bootstrap=1 once
      fireEvent.click(screen.getByTestId('schedule-respond-to-events-button'));
      const workspace = await screen.findByTestId('household-rsvp-workspace');
      expect(
        fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/guest/session?bootstrap=1'))
      ).toHaveLength(1);

      // Select Declined and submit all RSVPs
      fetchMock.mockClear();
      const memberRow = within(workspace).getByTestId('rsvp-member-row-se-ceremony-m-clara');
      fireEvent.click(within(memberRow).getByRole('radio', { name: 'Declined' }));
      fireEvent.click(within(workspace).getByTestId('rsvp-workspace-submit-all'));

      // Receipt banner stays visible (HouseholdRsvpWorkspace is never unmounted by isInitialLoading)
      expect(await screen.findByTestId('rsvp-workspace-success-banner')).toBeInTheDocument();
      expect(screen.queryByText(/Checking your household invitation/i)).not.toBeInTheDocument();

      // InteractiveTimeline refreshed /api/schedule on notifyGuestSessionChanged(), with zero redundant /api/guest/session calls
      await waitFor(() => {
        expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/api/schedule'))).toBe(true);
      });
      expect(
        fetchMock.mock.calls.some((c) => String(c[0]).includes('/api/guest/session'))
      ).toBe(false);
      // Receipt banner remains mounted even after InteractiveTimeline updates sharedScheduleSession
      expect(screen.getByTestId('rsvp-workspace-success-banner')).toBeInTheDocument();

      // External Switch Household still logs the drawer out cleanly via InteractiveTimeline's sharedScheduleSession update
      fetchMock.mockClear();
      const { notifyGuestSessionChanged } = await import('@/utils/guestSessionEvents');
      activeHousehold = 'NONE';
      await act(async () => {
        notifyGuestSessionChanged();
      });

      expect(await screen.findByTestId('schedule-rsvp-drawer-signin')).toBeInTheDocument();
      expect(screen.queryByTestId('household-rsvp-workspace')).not.toBeInTheDocument();
      expect(
        fetchMock.mock.calls.some((c) => String(c[0]).includes('/api/guest/session'))
      ).toBe(false);
    } finally {
      global.fetch = originalFetch;
    }
  });

  test('renders the themed Interactive 3D Keepsake showcase card with /heart CTA when interactive3D is enabled and hides it when disabled', () => {
    const { rerender } = render(
      <HomePageClient
        config={{
          ...mockConfig,
          modules: { ...mockConfig.modules, interactive3D: true },
        }}
      />
    );

    const showcaseCard = screen.getByTestId('home-heart-showcase-card');
    expect(showcaseCard).toBeInTheDocument();
    expect(showcaseCard).toHaveAttribute('data-theme-preset', 'classic');
    expect(within(showcaseCard).getByRole('heading', { name: 'Interactive 3D Keepsake' })).toBeInTheDocument();
    expect(within(showcaseCard).getByRole('link', { name: 'Play with the Heart' })).toHaveAttribute(
      'href',
      '/heart'
    );
    expect(within(showcaseCard).getByText('Alice & Bob')).toBeInTheDocument();

    // Empty partner names should omit the engraving without leaving a stray ampersand
    rerender(
      <HomePageClient
        config={{
          ...mockConfig,
          partner1Name: '',
          partner2Name: '',
          brideName: '',
          groomName: '',
          modules: { ...mockConfig.modules, interactive3D: true },
        }}
      />
    );

    const emptyNamesCard = screen.getByTestId('home-heart-showcase-card');
    expect(within(emptyNamesCard).queryByText('&')).not.toBeInTheDocument();
    expect(within(emptyNamesCard).getByRole('link', { name: 'Play with the Heart' })).toHaveAttribute(
      'href',
      '/heart'
    );

    // Disabled interactive3D hides the showcase card completely
    rerender(
      <HomePageClient
        config={{
          ...mockConfig,
          modules: { ...mockConfig.modules, interactive3D: false },
        }}
      />
    );

    expect(screen.queryByTestId('home-heart-showcase-card')).not.toBeInTheDocument();
  });

  test('renders non-heart asset artwork and copy in the Interactive 3D Keepsake card for floral-crest preset', () => {
    mockUseTheme.mockReturnValueOnce({
      themePreset: 'romantic',
      themePrimary: '#8a4853',
      themeSecondary: '#745a27',
      scene3d: {
        asset: 'floral-crest',
        animation: 'heartbeat-pulse',
        lighting: 'golden-hour-garden',
        backdrop: 'blush-velvet',
      },
    });

    render(
      <HomePageClient
        config={{
          ...mockConfig,
          modules: { ...mockConfig.modules, interactive3D: true },
        }}
      />
    );

    const showcaseCard = screen.getByTestId('home-heart-showcase-card');
    expect(showcaseCard).toHaveAttribute('data-scene-asset', 'floral-crest');
    expect(
      showcaseCard.querySelector('svg[data-asset-preset="floral-crest"]')
    ).toBeInTheDocument();
    expect(
      within(showcaseCard).getByText(
        'Explore our interactive floral crest in 3D, with a matching themed 2D keepsake mode on every device.'
      )
    ).toBeInTheDocument();
    expect(
      within(showcaseCard).getByRole('link', { name: 'Explore the Floral Crest' })
    ).toHaveAttribute('href', '/heart');
    expect(within(showcaseCard).getByText('Alice & Bob')).toBeInTheDocument();
  });

  test('exports real scheduled sub-events from /api/schedule/ics?scope=all on homepage hero when structured schedule items exist', async () => {
    const originalFetch = global.fetch;
    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/schedule/ics?scope=all')) {
        return new Response('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR', {
          status: 200,
          headers: {
            'Content-Type': 'text/calendar; charset=utf-8',
            'Content-Disposition': 'attachment; filename="wedding-schedule.ics"',
          },
        });
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            {
              id: 'se-ceremony',
              title: 'Garden Ceremony',
              startTime: '2026-06-20T15:00:00.000Z',
              endTime: '2026-06-20T16:00:00.000Z',
              locationName: 'Estate Lawn',
              isPrivate: false,
            },
          ],
          isGuest: false,
          showAddToCalendar: true,
        }),
      } as Response;
    });
    global.fetch = fetchMock as typeof global.fetch;

    const createObjectUrlSpy = jest.fn(() => 'blob:mock-schedule');
    const revokeObjectUrlSpy = jest.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: createObjectUrlSpy,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: revokeObjectUrlSpy,
    });

    try {
      const scheduleNodes = [
        {
          id: 'se-ceremony',
          type: 'Schedule' as const,
          tags: ['Homepage', 'Schedule'],
          data: {
            title: 'Garden Ceremony',
            startTime: '2026-06-20T15:00:00.000Z',
            endTime: '2026-06-20T16:00:00.000Z',
            locationName: 'Estate Lawn',
            categoryTags: ['Ceremony'],
          },
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        },
      ];

      render(
        <ToastProvider>
          <HomePageClient
            config={{
              ...mockConfig,
              showAddToCalendar: true,
              modules: { ...mockConfig.modules, addToCalendar: true },
            }}
            contentNodes={scheduleNodes}
          />
        </ToastProvider>
      );

      const heroTrigger = screen.getAllByRole('button', { name: /add to calendar/i })[0];
      fireEvent.click(heroTrigger);
      const appleOption = await screen.findByRole('menuitem', { name: /^Apple$/i });
      await act(async () => {
        fireEvent.click(appleOption);
      });

      expect(
        fetchMock.mock.calls.some((call) => String(call[0]).includes('/api/schedule/ics?scope=all'))
      ).toBe(true);
    } finally {
      global.fetch = originalFetch;
    }
  });

  test('dynamically splits ScheduleRsvpDrawerBody with ssr: false, accessible loading status, zero static RSVP imports, and idempotent hover/focus preload', () => {
    const clientSource = fs.readFileSync(
      path.join(process.cwd(), 'src/components/home/HomePageClient.tsx'),
      'utf8'
    );

    expect(clientSource).toContain("import dynamic from 'next/dynamic'");
    expect(clientSource).toContain("import('./ScheduleRsvpDrawerBody')");
    expect(clientSource).toMatch(/ssr:\s*false/);
    expect(clientSource).toContain('role="status"');
    expect(clientSource).toContain('aria-live="polite"');

    const staticRuntimeImportSpecifiers = Array.from(
      clientSource.matchAll(/^\s*import\s+(?!type\b)[\s\S]*?\sfrom\s+['"]([^'"]+)['"]/gm),
      (match) => match[1]
    );
    const forbiddenSpecifiers = [
      'HouseholdRsvpWorkspace',
      'useGuestAddressPortal',
      'useScheduleRsvpManager',
      'rsvp-workspace',
      'ScheduleRsvpDrawerBody',
    ];
    for (const specifier of staticRuntimeImportSpecifiers) {
      for (const forbidden of forbiddenSpecifiers) {
        expect(specifier).not.toContain(forbidden);
      }
    }

    expect(clientSource).toContain('function preloadScheduleRsvpDrawerBody()');
    expect(clientSource).toMatch(
      /\.catch\(\(\) => \{\s*hasPrefetchedScheduleRsvpDrawerBody = false;\s*\}\)/
    );
    expect(clientSource).toContain('onPointerEnter={preloadScheduleRsvpDrawerBody}');
    expect(clientSource).toContain('onMouseEnter={preloadScheduleRsvpDrawerBody}');
    expect(clientSource).toContain('onFocus={preloadScheduleRsvpDrawerBody}');

    const scheduleNodes = [
      {
        id: 'se-pub-prefetch',
        type: 'Schedule' as const,
        tags: ['Homepage', 'Schedule'],
        data: {
          title: 'Garden Ceremony',
          startTime: '2026-06-20T15:00:00.000Z',
          endTime: '2026-06-20T16:00:00.000Z',
          locationName: 'Estate Lawn',
          categoryTags: ['Ceremony'],
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ];

    render(<HomePageClient config={mockConfig} contentNodes={scheduleNodes} />);
    const respondBtn = screen.getByTestId('schedule-respond-to-events-button');

    fireEvent.pointerEnter(respondBtn);
    fireEvent.mouseEnter(respondBtn);
    fireEvent.focus(respondBtn);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});


