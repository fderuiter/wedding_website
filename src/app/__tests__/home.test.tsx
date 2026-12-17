/* eslint-disable @typescript-eslint/no-require-imports */
import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { getAppConfig } from '@/lib/config';

jest.mock('framer-motion', () => {
  const React = require('react');
  const framerMotionProps = [
    'initial',
    'animate',
    'exit',
    'variants',
    'transition',
    'whileHover',
    'whileTap',
    'whileFocus',
    'whileInView',
    'layout',
    'layoutId',
    'onLayoutAnimationComplete',
    'drag',
    'dragConstraints',
    'dragControls',
    'dragElastic',
    'dragMomentum',
    'dragSnapToOrigin',
    'dragTransition',
    'onDragStart',
    'onDrag',
    'onDragEnd',
    'viewport',
    'custom'
  ];

  const motionProxy = new Proxy(
    {
      create: (tag: string) =>
        function MotionCreateMock({
          children,
          style,
          ref,
          ...props
        }: Record<string, unknown> & {
          children?: React.ReactNode;
          style?: Record<string, unknown>;
          ref?: React.Ref<unknown>;
        }) {
          const filteredProps = Object.keys(props).reduce((acc, key) => {
            if (!framerMotionProps.includes(key)) {
              acc[key] = props[key];
            }
            return acc;
          }, {} as Record<string, unknown>);
          if (style) {
            const {
              transformPerspective: _tp,
              rotateX: _rx,
              rotateY: _ry,
              ...restStyle
            } = style;
            filteredProps.style = restStyle;
          }
          return React.createElement(tag, { ref, ...filteredProps }, children);
        },
    },
    {
      get: (target, tag) => {
        if (tag in target) {
          return target[tag as keyof typeof target];
        }
        return function MotionProxyMock({
          children,
          ref,
          ...props
        }: Record<string, unknown> & {
          children?: React.ReactNode;
          ref?: React.Ref<unknown>;
        }) {
          const filteredProps = Object.keys(props).reduce((acc, key) => {
            if (!framerMotionProps.includes(key)) {
              acc[key] = props[key];
            }
            return acc;
          }, {} as Record<string, unknown>);
          return React.createElement(tag as string, { ref, ...filteredProps }, children);
        };
      },
    }
  );

  return {
    __esModule: true,
    m: motionProxy,
    motion: motionProxy,
    LazyMotion: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
    domAnimation: {},
    AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    useMotionValue: (initial: number) => ({
      get: () => initial,
      set: jest.fn(),
    }),
    useSpring: (val: unknown) => val,
    useTransform: () => '0deg',
  };
});

const defaultMockConfig = {
  brideName: 'Bride',
  groomName: 'Groom',
  weddingDate: new Date('2025-10-10T00:00:00.000Z'),
  baseUrl: 'https://example.com',
  venueName: 'Wedding Venue',
  venueAddress: '123 Wedding St',
  venueCity: 'City',
  venueState: 'State',
  venueZip: '12345',
  latitude: 0.0,
  longitude: 0.0,
  storyText: 'Our story began...',
  venueDescription: 'A beautiful venue...',
  travelAdvice: 'Travel safely...',
};

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn(),
  toPublicAppConfig: jest.fn().mockImplementation((config) => {
    return config;
  })
}));

const mockGetVisibleAttractions = jest.fn();
jest.mock('@/features/attractions', () => ({
  attractionsRepository: {
    getVisibleAttractions: () => mockGetVisibleAttractions(),
  },
}));

const mockGetHomepageLogistics = jest.fn();
jest.mock('@/features/logistics', () => ({
  logisticsService: {
    getHomepageLogistics: (...args: unknown[]) => mockGetHomepageLogistics(...args),
  },
}));

const mockGetScheduleForGuest = jest.fn();
jest.mock('@/features/sub-events', () => ({
  subEventService: {
    getScheduleForGuest: (...args: unknown[]) => mockGetScheduleForGuest(...args),
  },
}));

const mockEnforceActiveGuestPageSession = jest.fn();
const mockGetGuestInviteSession = jest.fn();
jest.mock('@/core/auth/guestInviteSession', () => ({
  enforceActiveGuestPageSession: () => mockEnforceActiveGuestPageSession(),
  getGuestInviteSession: () => mockGetGuestInviteSession(),
}));

const pageModule = require('../page');
const HomePage = pageModule.default;
const generateMetadata = pageModule.generateMetadata;

describe('Home Page', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getAppConfig as jest.Mock).mockResolvedValue({ ...defaultMockConfig });
    mockGetVisibleAttractions.mockResolvedValue([]);
    mockGetHomepageLogistics.mockResolvedValue([]);
    mockGetScheduleForGuest.mockResolvedValue([]);
    mockEnforceActiveGuestPageSession.mockResolvedValue(undefined);
    mockGetGuestInviteSession.mockResolvedValue(null);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('renders hero content and navigation after intro finishes', async () => {
    const Component = await HomePage();
    render(Component);

    // Wait for elements to appear after intro
    await screen.findByRole('link', { name: 'Our Story' });
    await screen.findByRole('link', { name: 'View Photos' });

    // Gallery and pre-wedding hero heading render
    expect(screen.getByRole('heading', { name: 'Bride & Groom' })).toBeInTheDocument();

    expect(screen.getByRole('link', { name: 'Our Story' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View Photos' })).toBeInTheDocument();
    
    expect(
      screen.getByRole('navigation', { name: /primary navigation/i })
    ).toBeInTheDocument();

    // Wrapper should not be hidden after intro
    const mainWrapper = document.getElementById('home-main');
    expect(mainWrapper?.parentElement).not.toHaveClass('hidden');
  });

  it('excludes private Schedule and Logistics ContentNodes while rendering public nodes when SubEvent is empty', async () => {
    mockGetHomepageLogistics.mockResolvedValue([
      {
        id: 'priv-sched',
        type: 'Schedule',
        tags: ['Homepage', 'Schedule'],
        data: {
          title: 'Private Rehearsal Dinner',
          startTime: '2026-06-19T18:00:00.000Z',
          isPrivate: true,
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
      {
        id: 'priv-log',
        type: 'Logistics',
        tags: ['Homepage', 'Logistics'],
        data: {
          title: 'Private VIP Shuttle',
          description: 'VIP shuttle pickup code',
          isPrivate: 'true',
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
      {
        id: 'pub-sched',
        type: 'Schedule',
        tags: ['Homepage', 'Schedule'],
        data: {
          title: 'Public Welcome Ceremony',
          startTime: '2026-06-20T15:00:00.000Z',
          isPrivate: 'false',
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
      {
        id: 'pub-log',
        type: 'Logistics',
        tags: ['Homepage', 'Logistics'],
        data: {
          title: 'Public Guest Parking',
          description: 'Complimentary parking at main gate',
          isPrivate: false,
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);

    const Component = await HomePage();
    render(Component);

    expect(screen.getByText('Public Welcome Ceremony')).toBeInTheDocument();
    expect(screen.getByText('Public Guest Parking')).toBeInTheDocument();
    expect(screen.queryByText('Private Rehearsal Dinner')).not.toBeInTheDocument();
    expect(screen.queryByText('Private VIP Shuttle')).not.toBeInTheDocument();
    expect(screen.queryByText('VIP shuttle pickup code')).not.toBeInTheDocument();
  });

  it('filters private ContentNodes from nonScheduleNodes while preserving authorized private SubEvents for invited guests', async () => {
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'VIP2026',
      guestName: 'VIP Household',
    });
    mockGetHomepageLogistics.mockResolvedValue([
      {
        id: 'priv-log-vip',
        type: 'Logistics',
        tags: ['Homepage', 'Logistics'],
        data: {
          title: 'Hidden Backstage Logistics',
          description: 'Secret door code',
          isPrivate: 'TRUE',
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
      {
        id: 'pub-log-shuttle',
        type: 'Logistics',
        tags: ['Homepage', 'Logistics'],
        data: {
          title: 'Hotel Shuttle Schedule',
          description: 'Shuttles depart on the hour',
          isPrivate: 'false',
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);
    mockGetScheduleForGuest.mockResolvedValue([
      {
        id: 'se-public',
        title: 'Main Garden Ceremony',
        description: 'Outdoor ceremony',
        startTime: new Date('2026-06-20T15:00:00.000Z'),
        endTime: new Date('2026-06-20T16:00:00.000Z'),
        locationName: 'Garden',
        isPrivate: false,
        isReadOnly: false,
        userRsvp: null,
      },
      {
        id: 'se-private-invited',
        title: 'Authorized Rehearsal Toast',
        description: 'Invited family dinner',
        startTime: new Date('2026-06-19T18:00:00.000Z'),
        endTime: new Date('2026-06-19T21:00:00.000Z'),
        locationName: 'Cellar',
        isPrivate: true,
        isReadOnly: false,
        userRsvp: null,
      },
    ]);

    const Component = await HomePage();
    render(Component);

    expect(screen.getByText('Main Garden Ceremony')).toBeInTheDocument();
    expect(screen.getByText('Authorized Rehearsal Toast')).toBeInTheDocument();
    expect(screen.getByText('Hotel Shuttle Schedule')).toBeInTheDocument();
    expect(screen.queryByText('Hidden Backstage Logistics')).not.toBeInTheDocument();
    expect(screen.queryByText('Secret door code')).not.toBeInTheDocument();
  });

  it('renders safe empty schedule state without crashing when all Schedule ContentNodes are private and SubEvent is empty', async () => {
    mockGetHomepageLogistics.mockResolvedValue([
      {
        id: 'priv-sched-1',
        type: 'Schedule',
        tags: ['Homepage', 'Schedule'],
        data: {
          title: 'Hidden Rehearsal Dinner',
          startTime: '2026-06-19T18:00:00.000Z',
          isPrivate: true,
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
      {
        id: 'priv-sched-2',
        type: 'Schedule',
        tags: ['Homepage', 'Schedule'],
        data: {
          title: 'Hidden Farewell Brunch',
          startTime: '2026-06-21T10:00:00.000Z',
          isPrivate: 'true',
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);

    const Component = await HomePage();
    render(Component);

    expect(screen.getByText('Details coming soon...')).toBeInTheDocument();
    expect(screen.queryByText('Hidden Rehearsal Dinner')).not.toBeInTheDocument();
    expect(screen.queryByText('Hidden Farewell Brunch')).not.toBeInTheDocument();
  });

  it('renders multi-paragraph travel advice, supplemental custom travel cards, and /things-to-do link when attractions module is active', async () => {
    (getAppConfig as jest.Mock).mockResolvedValue({
      ...defaultMockConfig,
      travelAdvice: 'Fly into MSP International Airport.\n\nComplimentary valet parking is available at the north gate.',
      modules: { attractions: true },
    });
    mockGetHomepageLogistics.mockResolvedValue([
      {
        id: 'custom-travel-card',
        type: 'Logistics',
        tags: ['Homepage', 'Logistics'],
        data: {
          title: 'Late Night Ride Share',
          description: 'Use pickup zone B after 11:00 PM.',
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);

    const Component = await HomePage();
    const { container } = render(Component);

    const travelSection = container.querySelector('#travel') as HTMLElement;
    expect(travelSection).toBeInTheDocument();
    expect(within(travelSection).getByText('Fly into MSP International Airport.')).toBeInTheDocument();
    expect(within(travelSection).getByText('Complimentary valet parking is available at the north gate.')).toBeInTheDocument();
    expect(within(travelSection).getByText('Late Night Ride Share')).toBeInTheDocument();
    expect(within(travelSection).getByText('Use pickup zone B after 11:00 PM.')).toBeInTheDocument();
    expect(within(travelSection).queryByText('Travel details coming soon...')).not.toBeInTheDocument();

    const guideLink = within(travelSection).getByRole('link', { name: /explore local guide & things to do/i });
    expect(guideLink).toHaveAttribute('href', '/things-to-do');
  });

  it('renders clickable URLs, emails, and phone numbers in travel advice and travel logistics nodes', async () => {
    (getAppConfig as jest.Mock).mockResolvedValue({
      ...defaultMockConfig,
      travelAdvice:
        'Reserve the shuttle at https://shuttle.example.com.\n\nEmail travel@example.com or call (707) 555-0194.',
    });
    mockGetHomepageLogistics.mockResolvedValue([
      {
        id: 'travel-node-links',
        type: 'Logistics',
        tags: ['Homepage', 'Logistics'],
        data: {
          title: 'Airport Car Rental',
          description: 'Book via https://cars.example.com or call 555-234-5678.',
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);

    const Component = await HomePage();
    const { container } = render(Component);

    const travelSection = container.querySelector('#travel') as HTMLElement;
    expect(travelSection).toBeInTheDocument();

    const shuttleLink = within(travelSection).getByRole('link', { name: 'https://shuttle.example.com' });
    expect(shuttleLink).toHaveAttribute('href', 'https://shuttle.example.com');
    expect(shuttleLink).toHaveAttribute('target', '_blank');
    expect(shuttleLink).toHaveAttribute('rel', 'noopener noreferrer');

    const emailLink = within(travelSection).getByRole('link', { name: 'travel@example.com' });
    expect(emailLink).toHaveAttribute('href', 'mailto:travel@example.com');

    const phoneLink = within(travelSection).getByRole('link', { name: '(707) 555-0194' });
    expect(phoneLink).toHaveAttribute('href', 'tel:7075550194');

    const carLink = within(travelSection).getByRole('link', { name: 'https://cars.example.com' });
    expect(carLink).toHaveAttribute('href', 'https://cars.example.com');
    expect(carLink).toHaveAttribute('target', '_blank');

    const rentalPhoneLink = within(travelSection).getByRole('link', { name: '555-234-5678' });
    expect(rentalPhoneLink).toHaveAttribute('href', 'tel:5552345678');
  });

  it('renders interactive hotel block cards instead of coming-soon text and omits non-hotel attractions', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-08-15T12:00:00.000Z'));

    const writeTextMock = jest.fn().mockResolvedValue(undefined);
    Object.assign(navigator, {
      clipboard: { writeText: writeTextMock },
    });

    mockGetVisibleAttractions.mockResolvedValue([
      {
        id: 'hotel-block-1',
        name: 'The Harbor Grand Hotel',
        description: 'Discounted waterfront suites reserved for wedding guests.',
        category: 'hotel',
        website: 'https://example.com/harbor-grand',
        directions: 'https://maps.google.com/?q=Harbor+Grand',
        latitude: 44.9778,
        longitude: -93.265,
        isVisible: true,
        promoCode: 'HARBOR2026',
        roomRate: '$179/night',
        cutoffDate: 'September 1, 2026',
        shuttleInfo: 'Shuttles depart from the main portico at 3:15 PM.',
        bookingUrl: 'https://example.com/book-harbor',
        image: null,
        isSample: false,
        createdAt: new Date('2026-02-01T00:00:00.000Z'),
        updatedAt: new Date('2026-02-01T00:00:00.000Z'),
      },
      {
        id: 'museum-1',
        name: 'City Art Institute',
        description: 'Modern art collection downtown.',
        category: 'museum',
        website: 'https://example.com/art',
        directions: '',
        latitude: 44.97,
        longitude: -93.27,
        isVisible: true,
        promoCode: null,
        roomRate: null,
        cutoffDate: null,
        shuttleInfo: null,
        bookingUrl: '',
        image: null,
        isSample: false,
        createdAt: new Date('2026-02-02T00:00:00.000Z'),
        updatedAt: new Date('2026-02-02T00:00:00.000Z'),
      },
    ]);

    const Component = await HomePage();
    const { container } = render(Component);

    const accommodationsSection = container.querySelector('#accommodations') as HTMLElement;
    expect(accommodationsSection).toBeInTheDocument();
    expect(within(accommodationsSection).getByText('The Harbor Grand Hotel')).toBeInTheDocument();
    expect(within(accommodationsSection).getByText('Discounted waterfront suites reserved for wedding guests.')).toBeInTheDocument();
    expect(within(accommodationsSection).getByText('$179/night')).toBeInTheDocument();
    expect(within(accommodationsSection).getByText('HARBOR2026')).toBeInTheDocument();
    expect(within(accommodationsSection).getByText('September 1, 2026')).toBeInTheDocument();
    expect(within(accommodationsSection).getByText('Shuttles depart from the main portico at 3:15 PM.')).toBeInTheDocument();
    expect(within(accommodationsSection).queryByText('Accommodation details coming soon...')).not.toBeInTheDocument();
    expect(within(accommodationsSection).queryByText('City Art Institute')).not.toBeInTheDocument();

    const bookingLink = within(accommodationsSection).getByRole('link', { name: /book hotel block/i });
    expect(bookingLink).toHaveAttribute('href', 'https://example.com/book-harbor');

    const copyBtn = within(accommodationsSection).getByRole('button', { name: /copy promo code HARBOR2026/i });
    fireEvent.click(copyBtn);
    expect(writeTextMock).toHaveBeenCalledWith('HARBOR2026');
    expect(await within(accommodationsSection).findByText('Copied!')).toBeInTheDocument();
  });

  it('skips attraction queries, hides hotel cards and /things-to-do links when attractions module is disabled, and preserves custom notes', async () => {
    (getAppConfig as jest.Mock).mockResolvedValue({
      ...defaultMockConfig,
      travelAdvice: 'Take Highway 101 North.',
      modules: { attractions: false },
    });
    mockGetHomepageLogistics.mockResolvedValue([
      {
        id: 'acc-note-1',
        type: 'Logistics',
        tags: ['Homepage', 'Logistics'],
        data: {
          title: 'Accommodations',
          description: 'Cabins are available directly on the ranch property.',
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);

    const Component = await HomePage();
    render(Component);

    expect(mockGetVisibleAttractions).not.toHaveBeenCalled();
    expect(screen.getByText('Cabins are available directly on the ranch property.')).toBeInTheDocument();
    expect(screen.getByText('Take Highway 101 North.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /explore local guide & things to do/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Accommodation details coming soon...')).not.toBeInTheDocument();
  });

  it('shows coming-soon fallbacks when travel advice, hotel blocks, and custom logistics notes are empty', async () => {
    (getAppConfig as jest.Mock).mockResolvedValue({
      ...defaultMockConfig,
      travelAdvice: '   ',
      modules: { attractions: false },
    });
    mockGetHomepageLogistics.mockResolvedValue([]);

    const Component = await HomePage();
    render(Component);

    expect(screen.getByText('Accommodation details coming soon...')).toBeInTheDocument();
    expect(screen.getByText('Travel details coming soon...')).toBeInTheDocument();
  });

  it('omits TBD and empty venue strings from homepage ceremony details, footer, and Event JSON-LD', async () => {
    (getAppConfig as jest.Mock).mockResolvedValue({
      ...defaultMockConfig,
      venueName: 'TBD',
      venueAddress: '',
      venueCity: 'TBD',
      venueState: '   ',
      venueZip: '',
      heroTitle: '',
      heroSubtitle: '',
    });
    mockGetHomepageLogistics.mockResolvedValue([]);

    const metadata = await generateMetadata();
    expect(metadata.other?.['application/ld+json']).toBeUndefined();

    const Component = await HomePage();
    const { container } = render(Component);

    const jsonLdScript = container.querySelector('script[type="application/ld+json"]');
    expect(jsonLdScript).not.toBeNull();
    const parsedJsonLd = JSON.parse(jsonLdScript!.textContent || '{}');
    expect(parsedJsonLd['@type']).toBe('Event');
    expect(parsedJsonLd.location).toBeUndefined();

    expect(screen.getByRole('heading', { name: 'Bride & Groom' })).toBeInTheDocument();
    expect(container.textContent).not.toContain('We Tied the Knot!');
    expect(container.textContent).not.toContain('TBD');
  });

  it('includes structured Place and PostalAddress in Event JSON-LD when venue fields are populated', async () => {
    (getAppConfig as jest.Mock).mockResolvedValue({
      ...defaultMockConfig,
      venueName: 'Conservatory Hall',
      venueAddress: '500 Park Ave',
      venueCity: 'Minneapolis',
      venueState: 'MN',
      venueZip: '55401',
    });

    const metadata = await generateMetadata();
    expect(metadata.other?.['application/ld+json']).toBeUndefined();

    const Component = await HomePage();
    const { container } = render(Component);
    const jsonLdScript = container.querySelector('script[type="application/ld+json"]');
    expect(jsonLdScript).not.toBeNull();
    const parsedJsonLd = JSON.parse(jsonLdScript!.textContent || '{}');
    expect(parsedJsonLd.location).toEqual({
      '@type': 'Place',
      name: 'Conservatory Hall',
      address: {
        '@type': 'PostalAddress',
        streetAddress: '500 Park Ave',
        addressLocality: 'Minneapolis',
        addressRegion: 'MN',
        postalCode: '55401',
        addressCountry: 'US',
      },
    });
  });

  it('emits open-source showcase metadata and SoftwareApplication JSON-LD script in STATIC_EXPORT mode with < escaped', async () => {
    const prevStaticExport = process.env.STATIC_EXPORT;
    const prevBasePath = process.env.NEXT_PUBLIC_BASE_PATH;
    process.env.STATIC_EXPORT = 'true';
    process.env.NEXT_PUBLIC_BASE_PATH = '/wedding_website/demo';

    (getAppConfig as jest.Mock).mockResolvedValue({
      ...defaultMockConfig,
      baseUrl: 'https://fderuiter.github.io/wedding_website/demo',
      seoDescription: 'Contains <script> unsafe chars',
    });

    try {
      const metadata = await generateMetadata();
      expect(metadata.other?.['application/ld+json']).toBeUndefined();
      expect(metadata.title).toEqual({
        absolute: 'Wedding Website & Custom Registry — Live Demo',
      });
      expect(metadata.openGraph?.title).toBe('Wedding Website & Custom Registry — Live Demo');
      expect(metadata.twitter?.images).toEqual([
        'https://fderuiter.github.io/wedding_website/docs/assets/social-preview.png',
      ]);

      const Component = await HomePage();
      const { container } = render(Component);
      const jsonLdScript = container.querySelector('script[type="application/ld+json"]');
      expect(jsonLdScript).not.toBeNull();
      const parsedJsonLd = JSON.parse(jsonLdScript!.textContent || '{}');
      expect(parsedJsonLd['@type']).toBe('SoftwareApplication');
      expect(parsedJsonLd.name).toBe('Wedding Website & Custom Registry');
      expect(parsedJsonLd.image).toBe(
        'https://fderuiter.github.io/wedding_website/docs/assets/social-preview.png'
      );

      // Verify < escaping in self-hosted Event JSON-LD as well
      delete process.env.STATIC_EXPORT;
      const SelfHostedComponent = await HomePage();
      const { container: selfHostedContainer } = render(SelfHostedComponent);
      const selfHostedScript = selfHostedContainer.querySelector(
        'script[type="application/ld+json"]'
      );
      expect(selfHostedScript?.innerHTML).not.toContain('<script>');
      expect(selfHostedScript?.innerHTML).toContain('\\u003cscript>');
    } finally {
      if (prevStaticExport === undefined) {
        delete process.env.STATIC_EXPORT;
      } else {
        process.env.STATIC_EXPORT = prevStaticExport;
      }
      if (prevBasePath === undefined) {
        delete process.env.NEXT_PUBLIC_BASE_PATH;
      } else {
        process.env.NEXT_PUBLIC_BASE_PATH = prevBasePath;
      }
    }
  });

  it('propagates HTTP 303 NEXT_REDIRECT from enforceActiveGuestPageSession without running data queries', async () => {
    const redirectError = Object.assign(new Error('NEXT_REDIRECT'), {
      digest: 'NEXT_REDIRECT;replace;/guest/login?callbackUrl=%2F;303;',
    });
    mockEnforceActiveGuestPageSession.mockRejectedValue(redirectError);

    await expect(HomePage()).rejects.toBe(redirectError);

    expect(mockGetGuestInviteSession).not.toHaveBeenCalled();
    expect(mockGetHomepageLogistics).not.toHaveBeenCalled();
    expect(mockGetScheduleForGuest).not.toHaveBeenCalled();
    expect(mockGetVisibleAttractions).not.toHaveBeenCalled();
  });

  it('executes Stage 1 config/session checks concurrently and Stage 2 data queries concurrently via Promise.all', async () => {
    let resolveConfig!: (val: typeof defaultMockConfig) => void;
    let resolveGuard!: () => void;
    let resolveLogistics!: (val: unknown[]) => void;
    let resolveSchedule!: (val: unknown[]) => void;
    let resolveAttractions!: (val: unknown[]) => void;

    const stage1Started: string[] = [];
    const stage2Started: string[] = [];

    (getAppConfig as jest.Mock).mockImplementation(
      () =>
        new Promise((resolve) => {
          stage1Started.push('getAppConfig');
          resolveConfig = resolve;
        })
    );
    mockEnforceActiveGuestPageSession.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          stage1Started.push('enforceActiveGuestPageSession');
          resolveGuard = resolve;
        })
    );
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'VIP2026',
      guestName: 'VIP Household',
    });

    let markStage2Entry!: () => void;
    const stage2AllEntered = new Promise<void>((resolve) => {
      markStage2Entry = () => {
        if (stage2Started.length === 3) {
          resolve();
        }
      };
    });

    mockGetHomepageLogistics.mockImplementation(
      () =>
        new Promise((resolve) => {
          stage2Started.push('getHomepageLogistics');
          resolveLogistics = resolve;
          markStage2Entry();
        })
    );
    mockGetScheduleForGuest.mockImplementation(
      () =>
        new Promise((resolve) => {
          stage2Started.push('getScheduleForGuest');
          resolveSchedule = resolve;
          markStage2Entry();
        })
    );
    mockGetVisibleAttractions.mockImplementation(
      () =>
        new Promise((resolve) => {
          stage2Started.push('getVisibleAttractions');
          resolveAttractions = resolve;
          markStage2Entry();
        })
    );

    const renderPromise = HomePage();

    // Both Stage 1 promises start synchronously before either resolves
    expect(stage1Started).toEqual(['getAppConfig', 'enforceActiveGuestPageSession']);
    expect(stage2Started).toEqual([]);

    resolveConfig({ ...defaultMockConfig });
    resolveGuard();

    await stage2AllEntered;

    // All three Stage 2 promises are in flight concurrently before any resolves
    expect(stage2Started).toEqual([
      'getHomepageLogistics',
      'getScheduleForGuest',
      'getVisibleAttractions',
    ]);
    expect(mockGetHomepageLogistics).toHaveBeenCalledWith({
      includePublicSubEvents: false,
    });
    expect(mockGetScheduleForGuest).toHaveBeenCalledWith('VIP2026', {
      includeContentNodeFallback: false,
    });

    resolveLogistics([]);
    resolveSchedule([]);
    resolveAttractions([]);

    const Component = await renderPromise;
    expect(Component).toBeTruthy();
  });

  it('preserves read-only Schedule ContentNode fallbacks for invited guests when SubEvent table is empty', async () => {
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'FALLBACK26',
      guestName: 'Fallback Household',
    });
    mockGetHomepageLogistics.mockResolvedValue([
      {
        id: 'fallback-sched-1',
        type: 'Schedule',
        tags: ['Homepage', 'Schedule'],
        data: {
          title: 'Fallback Sunset Ceremony',
          startTime: '2026-06-20T17:00:00.000Z',
          isPrivate: false,
          isReadOnly: true,
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);
    mockGetScheduleForGuest.mockResolvedValue([]);

    const Component = await HomePage();
    render(Component);

    expect(mockGetHomepageLogistics).toHaveBeenCalledWith({ includePublicSubEvents: false });
    expect(mockGetScheduleForGuest).toHaveBeenCalledWith('FALLBACK26', {
      includeContentNodeFallback: false,
    });
    expect(screen.getByText('Fallback Sunset Ceremony')).toBeInTheDocument();
  });

  it('bypasses guest session guards and loads static export schedules concurrently when STATIC_EXPORT=true', async () => {
    const prevStaticExport = process.env.STATIC_EXPORT;
    process.env.STATIC_EXPORT = 'true';

    try {
      mockGetHomepageLogistics.mockResolvedValue([
        {
          id: 'static-sched-stale',
          type: 'Schedule',
          tags: ['Homepage', 'Schedule'],
          data: {
            title: 'Stale Static Node Schedule',
            startTime: '2026-06-20T12:00:00.000Z',
          },
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        },
        {
          id: 'static-logistics-card',
          type: 'Logistics',
          tags: ['Homepage', 'Logistics'],
          data: {
            title: 'Static Shuttle Stop',
            description: 'Main fountain pickup',
          },
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        },
      ]);
      mockGetScheduleForGuest.mockResolvedValue([
        {
          id: 'static-se-1',
          title: 'Static Showcase Ceremony',
          description: 'Interactive showcase event',
          startTime: '2026-06-20T15:00:00.000Z',
          endTime: '2026-06-20T16:00:00.000Z',
          locationName: 'Showcase Lawn',
          isPrivate: false,
          isReadOnly: false,
          userRsvp: null,
        },
      ]);

      const Component = await HomePage();
      render(Component);

      expect(mockEnforceActiveGuestPageSession).not.toHaveBeenCalled();
      expect(mockGetGuestInviteSession).not.toHaveBeenCalled();
      expect(mockGetHomepageLogistics).toHaveBeenCalledWith({ includePublicSubEvents: false });
      expect(mockGetScheduleForGuest).toHaveBeenCalledWith(null, {
        includeContentNodeFallback: false,
      });
      expect(screen.getByText('Static Showcase Ceremony')).toBeInTheDocument();
      expect(screen.getByText('Static Shuttle Stop')).toBeInTheDocument();
      expect(screen.queryByText('Stale Static Node Schedule')).not.toBeInTheDocument();
      expect(Component.props.initialScheduleMeta).toBeUndefined();
    } finally {
      if (prevStaticExport === undefined) {
        delete process.env.STATIC_EXPORT;
      } else {
        process.env.STATIC_EXPORT = prevStaticExport;
      }
    }
  });

  it('hydrates initialScheduleMeta from config via evaluateRsvpCutoff so invited guest homepage loads execute 0 /api/schedule fetches on mount', async () => {
    const originalFetch = global.fetch;
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      (getAppConfig as jest.Mock).mockResolvedValue({
        ...defaultMockConfig,
        rsvpOpen: true,
        rsvpDeadlineDate: '2099-08-15',
        rsvpGracePeriodHours: 0,
        rsvpClosedMessage: 'Custom closed notice',
        timezone: 'America/Chicago',
        showAddToCalendar: true,
        modules: { addToCalendar: true },
      });
      mockGetGuestInviteSession.mockResolvedValue({
        code: 'FAM2026',
        guestName: 'Alice',
      });
      mockGetScheduleForGuest.mockResolvedValue([
        {
          id: 'se-ceremony',
          title: 'Garden Ceremony',
          description: 'Join us in the garden.',
          startTime: '2026-06-20T15:00:00.000Z',
          endTime: '2026-06-20T16:00:00.000Z',
          locationName: 'Rose Garden',
          isPrivate: false,
          isReadOnly: false,
          userRsvp: { status: 'attending' },
        },
      ]);

      const Component = await HomePage();
      const children = React.Children.toArray(Component.props.children) as React.ReactElement<{
        initialScheduleMeta?: unknown;
      }>[];
      const homeClientEl = children.find((child) => child.props && 'initialScheduleMeta' in child.props);
      expect(homeClientEl?.props.initialScheduleMeta).toEqual({
        isGuest: true,
        rsvpOpen: true,
        rsvpDeadlineDate: '2099-08-15',
        rsvpFormattedDeadline: 'August 15, 2099',
        timezone: 'America/Chicago',
        rsvpClosedMessage: 'Custom closed notice',
        showAddToCalendar: true,
      });

      render(Component);
      // Flush microtasks to verify no mount /api/schedule fetch runs
      await Promise.resolve();
      await Promise.resolve();

      expect(screen.getByText('Garden Ceremony')).toBeInTheDocument();
      expect(screen.getByTestId('schedule-rsvp-deadline-banner')).toHaveTextContent(
        'August 15, 2099'
      );
      expect(screen.getByTestId('rsvp-readonly-summary-se-ceremony')).toHaveTextContent(
        'Attending'
      );
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      global.fetch = originalFetch;
    }
  });
});
