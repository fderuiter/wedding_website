import { render, screen } from '@testing-library/react';
import ThingsToDoPage from '../page';
import { enforceActiveGuestPageSession } from '@/core/auth/guestInviteSession';
import { getAppConfig } from '@/lib/config';
import { attractionsRepository } from '@/features/attractions';
import { logisticsService } from '@/features/logistics';
import { getCachedGeocodeBestMatch } from '@/lib/geocoding';
import { scheduleVenueCoordinateBackfill } from '@/lib/venueCoordinateBackfill';

jest.mock('@/core/auth/guestInviteSession', () => ({
  enforceActiveGuestPageSession: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/lib/config', () => {
  const actual = jest.requireActual('@/lib/config');
  return {
    ...actual,
    getAppConfig: jest.fn(),
  };
});

jest.mock('@/features/attractions', () => ({
  attractionsRepository: {
    getVisibleAttractions: jest.fn(),
  },
}));

jest.mock('@/features/logistics', () => ({
  logisticsService: {
    getHomepageLogistics: jest.fn(),
  },
}));

jest.mock('@/lib/geocoding', () => ({
  getCachedGeocodeBestMatch: jest.fn(),
}));

jest.mock('@/lib/venueCoordinateBackfill', () => ({
  scheduleVenueCoordinateBackfill: jest.fn(),
}));

const capturedListProps: any[] = [];
jest.mock('../components/ThingsToDoList', () => ({
  __esModule: true,
  default: (props: any) => {
    capturedListProps.push(props);
    return <div data-testid="things-to-do-list-mock" />;
  },
}));

const mockEnforceActiveGuestPageSession = enforceActiveGuestPageSession as jest.MockedFunction<
  typeof enforceActiveGuestPageSession
>;
const mockGetAppConfig = getAppConfig as jest.MockedFunction<typeof getAppConfig>;
const mockGetVisibleAttractions = attractionsRepository.getVisibleAttractions as jest.MockedFunction<
  typeof attractionsRepository.getVisibleAttractions
>;
const mockGetHomepageLogistics = logisticsService.getHomepageLogistics as jest.MockedFunction<
  typeof logisticsService.getHomepageLogistics
>;
const mockGetCachedGeocodeBestMatch = getCachedGeocodeBestMatch as jest.MockedFunction<
  typeof getCachedGeocodeBestMatch
>;
const mockScheduleVenueCoordinateBackfill = scheduleVenueCoordinateBackfill as jest.MockedFunction<
  typeof scheduleVenueCoordinateBackfill
>;

describe('ThingsToDoPage SSR parallelization and non-blocking geocoding', () => {
  const originalStaticExport = process.env.STATIC_EXPORT;

  beforeEach(() => {
    jest.clearAllMocks();
    capturedListProps.length = 0;
    delete process.env.STATIC_EXPORT;
    mockEnforceActiveGuestPageSession.mockResolvedValue(undefined);
    mockGetVisibleAttractions.mockResolvedValue([]);
    mockGetHomepageLogistics.mockResolvedValue([]);
    mockGetCachedGeocodeBestMatch.mockReturnValue({ hit: false, match: null });
    mockScheduleVenueCoordinateBackfill.mockReturnValue(null);
  });

  afterAll(() => {
    if (originalStaticExport === undefined) {
      delete process.env.STATIC_EXPORT;
    } else {
      process.env.STATIC_EXPORT = originalStaticExport;
    }
  });

  it('calls enforceActiveGuestPageSession and getAppConfig concurrently', async () => {
    let resolveSession!: () => void;
    let configStartedWhileSessionPending = false;

    mockEnforceActiveGuestPageSession.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSession = resolve;
        })
    );
    mockGetAppConfig.mockImplementationOnce(async () => {
      configStartedWhileSessionPending = true;
      resolveSession();
      return {
        id: 'global',
        venueName: 'Lakeside Pavilion',
        venueAddress: '100 Lake Dr',
        venueCity: 'Austin',
        venueState: 'TX',
        venueZip: '78701',
        latitude: 30.2672,
        longitude: -97.7431,
        modules: { attractions: true },
      } as any;
    });

    const element = await ThingsToDoPage();
    render(element);

    expect(configStartedWhileSessionPending).toBe(true);
    expect(capturedListProps[0].defaultCenter).toEqual([30.2672, -97.7431]);
    expect(capturedListProps[0].venue).toMatchObject({
      name: 'Lakeside Pavilion',
      latitude: 30.2672,
      longitude: -97.7431,
    });
    expect(mockGetCachedGeocodeBestMatch).not.toHaveBeenCalled();
    expect(mockScheduleVenueCoordinateBackfill).not.toHaveBeenCalled();
  });

  it('filters out (0, 0) coordinates for placeholder venue text without scheduling geocoding', async () => {
    mockGetAppConfig.mockResolvedValue({
      id: 'global',
      venueName: 'TBD',
      venueAddress: 'TBD',
      venueCity: 'TBD',
      venueState: 'TBD',
      venueZip: 'TBD',
      latitude: 0,
      longitude: 0,
      modules: { attractions: true },
    } as any);

    const element = await ThingsToDoPage();
    render(element);

    expect(screen.getByTestId('things-to-do-list-mock')).toBeInTheDocument();
    expect(capturedListProps[0].defaultCenter).toBeUndefined();
    expect(capturedListProps[0].venue).toBeNull();
    expect(mockGetCachedGeocodeBestMatch).not.toHaveBeenCalled();
    expect(mockScheduleVenueCoordinateBackfill).not.toHaveBeenCalled();
  });

  it('renders immediately when coordinates are (0, 0) and cache misses, scheduling background backfill without awaiting it', async () => {
    mockGetAppConfig.mockResolvedValue({
      id: 'profile-1',
      venueName: 'Lakeside Pavilion',
      venueAddress: '100 Lake Dr',
      venueCity: 'Austin',
      venueState: 'TX',
      venueZip: '78701',
      latitude: 0,
      longitude: 0,
      modules: { attractions: true },
    } as any);
    mockGetCachedGeocodeBestMatch.mockReturnValue({ hit: false, match: null });
    // Simulate a stalled background lookup that never resolves during SSR
    mockScheduleVenueCoordinateBackfill.mockReturnValue(new Promise(() => {}));

    const element = await ThingsToDoPage();
    render(element);

    expect(screen.getByTestId('things-to-do-list-mock')).toBeInTheDocument();
    expect(capturedListProps[0].defaultCenter).toBeUndefined();
    expect(capturedListProps[0].venue).toBeNull();
    expect(mockScheduleVenueCoordinateBackfill).toHaveBeenCalledWith({
      configId: 'profile-1',
      venueName: 'Lakeside Pavilion',
      venueAddress: '100 Lake Dr',
      venueCity: 'Austin',
      venueState: 'TX',
      venueZip: '78701',
    });
  });

  it('uses synchronously cached geocode coordinates as defaultCenter and venue when stored coordinates are (0, 0)', async () => {
    mockGetAppConfig.mockResolvedValue({
      id: 'global',
      venueName: 'Lakeside Pavilion',
      venueAddress: 'TBD',
      venueCity: 'Austin',
      venueState: 'TX',
      venueZip: 'TBD',
      latitude: 0,
      longitude: 0,
      modules: { attractions: true },
    } as any);
    mockGetCachedGeocodeBestMatch.mockReturnValue({
      hit: true,
      match: {
        displayName: 'Austin, TX, USA',
        name: 'Austin',
        streetAddress: '',
        city: 'Austin',
        state: 'TX',
        zip: '',
        country: 'USA',
        latitude: 30.2672,
        longitude: -97.7431,
      },
    });

    const element = await ThingsToDoPage();
    render(element);

    expect(capturedListProps[0].defaultCenter).toEqual([30.2672, -97.7431]);
    expect(capturedListProps[0].venue).toMatchObject({
      name: 'Lakeside Pavilion',
      latitude: 30.2672,
      longitude: -97.7431,
    });
    expect(mockScheduleVenueCoordinateBackfill).not.toHaveBeenCalled();
  });

  it('preserves static export behavior by skipping cache lookup and background backfill', async () => {
    process.env.STATIC_EXPORT = 'true';
    mockGetAppConfig.mockResolvedValue({
      id: 'global',
      venueName: 'Lakeside Pavilion',
      venueAddress: '100 Lake Dr',
      venueCity: 'Austin',
      venueState: 'TX',
      venueZip: '78701',
      latitude: 0,
      longitude: 0,
      modules: { attractions: true },
    } as any);

    const element = await ThingsToDoPage();
    render(element);

    expect(capturedListProps[0].defaultCenter).toBeUndefined();
    expect(capturedListProps[0].venue).toBeNull();
    expect(mockGetCachedGeocodeBestMatch).not.toHaveBeenCalled();
    expect(mockScheduleVenueCoordinateBackfill).not.toHaveBeenCalled();
  });

  it('renders shared visible Logistics travel cards inside Getting Here & Travel Advice alongside travelAdvice', async () => {
    mockGetAppConfig.mockResolvedValue({
      id: 'global',
      venueName: 'Willow Creek Botanical Arbor',
      venueAddress: '1120 Silverado Trail',
      venueCity: 'Napa',
      venueState: 'CA',
      venueZip: '94558',
      latitude: 38.2975,
      longitude: -122.2869,
      travelAdvice: 'Fly into SFO or OAK and allow 75 minutes for the drive.',
      modules: { attractions: true },
    } as any);
    mockGetHomepageLogistics.mockResolvedValue([
      {
        id: 'log-shuttle',
        type: 'Logistics',
        tags: ['Homepage', 'Logistics'],
        data: {
          title: 'Airport & Shuttles',
          description: 'Shuttles depart downtown hotels at 3:30 PM',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: 'log-parking',
        type: 'Logistics',
        tags: ['Homepage', 'Logistics'],
        data: {
          title: 'Venue Parking',
          description: 'Complimentary valet at the main gate',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: 'log-ceremony',
        type: 'Logistics',
        tags: ['Homepage', 'Logistics'],
        data: {
          ceremonyTitle: 'Ceremony',
          ceremonyTime: '4:00 PM',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ] as any);

    const element = await ThingsToDoPage();
    render(element);

    const travelSection = screen.getByTestId('getting-here-travel-section');
    expect(travelSection).toHaveTextContent('Getting Here & Travel Advice');
    expect(travelSection).toHaveTextContent('Fly into SFO or OAK');
    expect(travelSection).toHaveTextContent('Airport & Shuttles');
    expect(travelSection).toHaveTextContent('Shuttles depart downtown hotels at 3:30 PM');
    expect(travelSection).toHaveTextContent('Venue Parking');
    expect(travelSection).toHaveTextContent('Complimentary valet at the main gate');
    expect(travelSection).not.toHaveTextContent('Ceremony');
  });
});
