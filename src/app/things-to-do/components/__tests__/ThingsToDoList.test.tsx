import { render, screen, fireEvent, act } from '@testing-library/react';
import ThingsToDoList from '../ThingsToDoList';
import { DemoContext, type DemoContextValue } from '@/components/demo/DemoContext';
import { projectActiveDataset } from '@/lib/staticDemo/dtoMappers';
import { createDemoStore } from '@/lib/staticDemo/store';
import type { ArchetypeId } from '@/lib/sampleData/archetypes';
import type { PublicAppConfig } from '@/lib/config';
import { formatDistanceFromVenue } from '@/utils/maps';

jest.mock('@/utils/maps', () => {
  const actual = jest.requireActual<typeof import('@/utils/maps')>('@/utils/maps');
  return {
    ...actual,
    formatDistanceFromVenue: jest.fn(actual.formatDistanceFromVenue),
  };
});

const attractions = [
  {
    id: '1',
    name: 'Test Food Place',
    description: 'A place to eat',
    category: 'food',
    website: 'https://test.com',
    directions: 'Go straight',
    latitude: 45.0,
    longitude: -90.0,
    isVisible: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    image: null
  },
  {
    id: '2',
    name: 'Test Park',
    description: 'A place to walk',
    category: 'activity',
    website: 'https://test.com',
    directions: 'Go left',
    latitude: 45.1,
    longitude: -90.1,
    isVisible: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    image: null
  }
];

const mapCalls: any[] = [];

jest.mock('../ThingsToDoMap', () => {
  const MockThingsToDoMap = (props: any) => {
    mapCalls.push(props);
    return <div data-testid="things-to-do-map" />;
  };
  MockThingsToDoMap.displayName = 'MockThingsToDoMap';
  return MockThingsToDoMap;
});

describe('ThingsToDoList', () => {
  let originalParent: any;

  beforeEach(() => {
    mapCalls.length = 0;
  });

  beforeAll(() => {
    originalParent = window.parent;
    Object.defineProperty(window, 'parent', {
      value: {},
      configurable: true,
      writable: true,
    });
  });

  afterAll(() => {
    Object.defineProperty(window, 'parent', {
      value: originalParent,
      configurable: true,
      writable: true,
    });
  });

  it('renders all attractions by default and omits hotel showcase when zero hotels exist', async () => {
    render(<ThingsToDoList attractions={attractions as any} />);
    await screen.findByTestId('things-to-do-map');
    expect(screen.queryByTestId('hotel-blocks-showcase')).not.toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Local Attractions & Dining' })
    ).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Filter attractions by category' })).toBeInTheDocument();
    expect(screen.getByTestId('local-attractions-list')).toHaveClass('grid-cols-1');
    expect(screen.getByTestId('local-attractions-list')).not.toHaveClass('lg:grid-cols-3');
    const attractionCards = screen.getAllByText(/Directions/);
    expect(attractionCards.length).toBe(attractions.length);
  });

  it('partitions hotel blocks into a full-width 2-column showcase above local attractions while keeping all pins on the map', async () => {
    const mixedAttractions = [
      ...attractions,
      {
        id: 'hotel-1',
        name: 'The Grand Hotel & Spa',
        description: 'Official wedding hotel block',
        category: 'hotel',
        promoCode: 'WEDDING26',
        roomRate: '$189/night',
        cutoffDate: 'May 15, 2026',
        bookingUrl: 'https://hotel.example.com/book',
        shuttleInfo: 'Complimentary shuttle',
        website: 'https://hotel.example.com',
        directions: 'https://maps.google.com',
        latitude: 45.05,
        longitude: -90.05,
        isVisible: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        image: null,
      },
    ];

    render(<ThingsToDoList attractions={mixedAttractions as any} />);
    await screen.findByTestId('things-to-do-map');

    const hotelShowcase = screen.getByTestId('hotel-blocks-showcase');
    expect(hotelShowcase).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Accommodations & Hotel Blocks' })
    ).toBeInTheDocument();
    expect(hotelShowcase).toHaveTextContent('The Grand Hotel & Spa');
    expect(hotelShowcase).toHaveTextContent('Hotel');

    // Hotel card is rendered in the showcase, not duplicated in local attractions list
    const localList = screen.getByTestId('local-attractions-list');
    expect(localList).not.toHaveTextContent('The Grand Hotel & Spa');
    expect(localList).toHaveTextContent('Test Food Place');
    expect(localList).toHaveTextContent('Test Park');

    // Map receives both hotel and local attraction pins
    const lastMapCall = mapCalls[mapCalls.length - 1];
    expect(lastMapCall.attractions.map((a: any) => a.id)).toEqual(['hotel-1', '1', '2']);
  });

  it('filters attractions when a title-cased category is toggled and merges case variants', async () => {
    const mixedCaseAttractions = [
      ...attractions,
      {
        ...attractions[0],
        id: 'food-upper',
        name: 'Upper Food Spot',
        category: 'Food',
      },
    ];

    render(<ThingsToDoList attractions={mixedCaseAttractions as any} />);
    await screen.findByTestId('things-to-do-map');

    const filterStatus = screen.getByTestId('things-to-do-filter-status');
    expect(filterStatus).toHaveAttribute('role', 'status');
    expect(filterStatus).toHaveAttribute('aria-live', 'polite');
    expect(filterStatus).toHaveTextContent('Showing all 3 attractions.');

    const foodCheckbox = screen.getByLabelText('Food');
    expect(screen.getAllByLabelText('Food')).toHaveLength(1);
    fireEvent.click(foodCheckbox);

    const attractionCards = screen.getAllByText(/Directions/);
    expect(attractionCards.length).toBe(2);
    expect(filterStatus).toHaveTextContent('Showing 2 attractions for Food.');
  });

  it('shows all attractions when no categories are selected', async () => {
    render(<ThingsToDoList attractions={attractions as any} />);
    await screen.findByTestId('things-to-do-map');

    // First filter to Food
    const foodCheckbox = screen.getByLabelText('Food');
    fireEvent.click(foodCheckbox);

    // Then uncheck Food
    fireEvent.click(foodCheckbox);

    const attractionCards = screen.getAllByText(/Directions/);
    expect(attractionCards.length).toBe(attractions.length);
  });

  it('renders EmptyState with informative message and no action button when attractions list is empty', async () => {
    render(<ThingsToDoList attractions={[]} />);
    await screen.findByTestId('things-to-do-map');

    const emptyStateHeading = screen.getByText('No items found');
    expect(emptyStateHeading).toBeInTheDocument();
    expect(screen.getByText('No attractions have been added yet. Please check back later!')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();

    const emptyStateComponent = emptyStateHeading.closest('div.col-span-full');
    expect(emptyStateComponent?.parentElement).toHaveClass('col-span-full');
  });

  it('renders EmptyState with "Clear filters" action button when active category filters yield no results', async () => {
    render(<ThingsToDoList attractions={attractions as any} />);
    await screen.findByTestId('things-to-do-map');

    // Filter to Food category
    const foodCheckbox = screen.getByLabelText('Food');
    fireEvent.click(foodCheckbox);

    // Verify food attraction is displayed
    expect(screen.getByText('Test Food Place')).toBeInTheDocument();

    // Cross-origin DRAFT_UPDATE messages must be ignored
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://evil.example.com',
          data: {
            type: 'DRAFT_UPDATE',
            draftType: 'attractions',
            draftData: [],
          },
        })
      );
    });
    expect(screen.getByText('Test Food Place')).toBeInTheDocument();

    // Simulate draft update where attractions only contains 'activity' category
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: 'DRAFT_UPDATE',
            draftType: 'attractions',
            draftData: [
              {
                id: '3',
                name: 'Test Museum',
                description: 'A museum to visit',
                category: 'activity',
                website: 'https://test.com',
                directions: 'Go straight ahead',
                latitude: 45.2,
                longitude: -90.2,
                isVisible: true,
                createdAt: new Date(),
                updatedAt: new Date(),
                image: null,
              },
            ],
          },
        })
      );
    });

    // EmptyState should now be visible since selected category 'Food' has no matches
    expect(screen.getByText('No items found')).toBeInTheDocument();
    expect(screen.getByText('No attractions match the selected categories.')).toBeInTheDocument();

    const clearButton = screen.getByRole('button', { name: 'Clear filters' });
    expect(clearButton).toBeInTheDocument();

    // Click "Clear filters" to reset category selection
    fireEvent.click(clearButton);

    // EmptyState should disappear and attractions should reappear
    expect(screen.queryByText('No items found')).not.toBeInTheDocument();
    expect(screen.getByText('Test Museum')).toBeInTheDocument();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('threads venue timezone into hotel showcase cards to evaluate expired room blocks', async () => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask'],
      now: new Date('2026-10-16T07:00:00.000Z'),
    });

    const mixedAttractions = [
      ...attractions,
      {
        id: 'hotel-expired',
        name: 'Expired Block Inn',
        description: 'Official wedding hotel block',
        category: 'hotel',
        cutoffDate: '2026-10-15',
        bookingUrl: 'https://hotel.example.com/book',
        website: 'https://hotel.example.com',
        directions: 'https://maps.google.com',
        latitude: 45.05,
        longitude: -90.05,
        isVisible: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        image: null,
      },
    ];

    render(<ThingsToDoList attractions={mixedAttractions as any} timezone="America/Los_Angeles" />);
    await screen.findByTestId('things-to-do-map');

    const hotelShowcase = screen.getByTestId('hotel-blocks-showcase');
    expect(hotelShowcase).toHaveTextContent('Room block expired on October 15, 2026');
    expect(
      screen.getByRole('link', {
        name: 'Check Standard Rates (Block Expired) for Expired Block Inn (opens in a new tab)',
      })
    ).toBeInTheDocument();
  });

  it('ignores non-array DRAFT_UPDATE payloads without crashing and preserves existing attractions', async () => {
    render(<ThingsToDoList attractions={attractions as any} />);
    await screen.findByTestId('things-to-do-map');

    expect(screen.getByText('Test Food Place')).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: 'DRAFT_UPDATE',
            draftType: 'attractions',
            draftData: { id: 'solo', name: 'Single Object Snapshot' },
          },
        })
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: 'DRAFT_UPDATE',
            draftType: 'attractions',
            draftData: null,
          },
        })
      );
    });

    expect(screen.getByText('Test Food Place')).toBeInTheDocument();
    expect(screen.getByText('Test Park')).toBeInTheDocument();
  });

  it('synchronizes selection bidirectionally between cards and map', async () => {
    const scrollIntoViewMock = jest.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    render(<ThingsToDoList attractions={attractions as any} />);
    await screen.findByTestId('things-to-do-map');

    const showOnMapBtn = screen.getByRole('button', { name: 'Show on map for Test Food Place' });
    fireEvent.click(showOnMapBtn);

    const card = document.getElementById('attraction-card-1');
    expect(card).toHaveAttribute('data-selected', 'true');
    const latestMapProps = mapCalls[mapCalls.length - 1];
    expect(latestMapProps.selectedAttractionId).toBe('1');
    expect(latestMapProps.selectionRequest).toMatchObject({ id: '1' });
    expect(scrollIntoViewMock).toHaveBeenCalled();

    // Map "View card" callback highlights and scrolls to the target card
    scrollIntoViewMock.mockClear();
    act(() => {
      latestMapProps.onViewCard('2');
    });

    expect(document.getElementById('attraction-card-2')).toHaveAttribute('data-selected', 'true');
    expect(document.getElementById('attraction-card-1')).not.toHaveAttribute('data-selected');
    expect(scrollIntoViewMock).toHaveBeenCalled();
  });

  it('does not re-render unselected ThingsToDoCard instances and keeps map venue/center props referentially stable on selection changes', async () => {
    Element.prototype.scrollIntoView = jest.fn();
    const distanceSpy = formatDistanceFromVenue as jest.MockedFunction<
      typeof formatDistanceFromVenue
    >;

    const fourAttractions = [
      ...attractions,
      {
        id: '3',
        name: 'Third Spot',
        description: 'Another place',
        category: 'activity',
        website: 'https://third.example.com',
        directions: 'Go right',
        latitude: 45.2,
        longitude: -90.2,
        isVisible: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        image: null,
      },
      {
        id: 'hotel-1',
        name: 'The Grand Hotel',
        description: 'Official wedding hotel block',
        category: 'hotel',
        website: 'https://hotel.example.com',
        directions: 'https://maps.google.com',
        latitude: 45.05,
        longitude: -90.05,
        isVisible: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        image: null,
      },
    ];

    render(
      <ThingsToDoList
        attractions={fourAttractions as any}
        defaultCenter={[45.0, -90.0]}
        venue={{ name: 'Willow Creek Arbor', latitude: 45.0, longitude: -90.0 }}
      />
    );
    await screen.findByTestId('things-to-do-map');

    const initialMapProps = mapCalls[mapCalls.length - 1];
    distanceSpy.mockClear();

    // Selecting card 1 should only re-render card 1 (not cards 2, 3, or hotel-1)
    fireEvent.click(screen.getByRole('button', { name: 'Show on map for Test Food Place' }));
    expect(distanceSpy).toHaveBeenCalledTimes(1);
    expect(distanceSpy.mock.calls[0][1]).toMatchObject({ id: '1' });

    const afterFirstSelectMapProps = mapCalls[mapCalls.length - 1];
    expect(afterFirstSelectMapProps.defaultCenter).toBe(initialMapProps.defaultCenter);
    expect(afterFirstSelectMapProps.venue).toBe(initialMapProps.venue);

    distanceSpy.mockClear();

    // Switching selection 1 -> 2 should only re-render cards 1 and 2 (not card 3 or hotel-1)
    act(() => {
      afterFirstSelectMapProps.onViewCard('2');
    });
    expect(distanceSpy).toHaveBeenCalledTimes(2);
    const renderedIds = distanceSpy.mock.calls.map((call) => (call[1] as { id?: string })?.id);
    expect(renderedIds).toEqual(['1', '2']);
  });

  it('focuses the target card with preventScroll on View card, falls back to plain focus(), and guards missing cards', async () => {
    const scrollIntoViewMock = jest.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    render(<ThingsToDoList attractions={attractions as any} />);
    await screen.findByTestId('things-to-do-map');

    const latestMapProps = mapCalls[mapCalls.length - 1];
    const card2 = document.getElementById('attraction-card-2') as HTMLElement;
    const focusSpy = jest.spyOn(card2, 'focus');

    act(() => {
      latestMapProps.onViewCard('2');
    });

    expect(scrollIntoViewMock).toHaveBeenCalled();
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
    expect(card2).toHaveFocus();

    // Fallback to plain focus() when focus({ preventScroll: true }) throws
    focusSpy.mockRestore();
    const originalFocus = card2.focus.bind(card2);
    const fallbackFocusSpy = jest.spyOn(card2, 'focus').mockImplementation((options?: FocusOptions) => {
      if (options && 'preventScroll' in options) {
        throw new TypeError('preventScroll not supported');
      }
      originalFocus();
    });

    act(() => {
      latestMapProps.onViewCard('2');
    });
    expect(fallbackFocusSpy).toHaveBeenCalledWith({ preventScroll: true });
    expect(fallbackFocusSpy).toHaveBeenCalledWith();
    fallbackFocusSpy.mockRestore();

    // Missing card target leaves current focus intact and does not throw
    const outsideBtn = document.createElement('button');
    document.body.appendChild(outsideBtn);
    outsideBtn.focus();
    expect(outsideBtn).toHaveFocus();

    expect(() => {
      act(() => {
        latestMapProps.onViewCard('non-existent-id');
      });
    }).not.toThrow();
    expect(outsideBtn).toHaveFocus();
    outsideBtn.remove();
  });

  it('derives map center, venue pin, and timezone from activeDataset.siteConfig across archetypes and honors configOverrides', async () => {
    const buildDemoValue = (
      archetype: ArchetypeId,
      configOverrides: Partial<PublicAppConfig> = {},
    ): DemoContextValue => {
      const store = createDemoStore({ storage: null, initialArchetype: archetype });
      if (Object.keys(configOverrides).length > 0) {
        store.updateConfigOverrides(configOverrides);
      }
      const snapshot = store.getSnapshot();
      return {
        isDemoMode: true,
        persona: snapshot.persona,
        archetype: snapshot.activeArchetype,
        themePreset: snapshot.themePreset,
        isToolbarCollapsed: snapshot.isToolbarCollapsed,
        setupAuthenticated: snapshot.setupAuthenticated,
        configOverrides: snapshot.configOverrides,
        activeModules: snapshot.activeModules,
        activeDataset: projectActiveDataset(snapshot),
        shippingAddress: {} as DemoContextValue['shippingAddress'],
        resetCounter: snapshot.resetCounter,
        setPersona: jest.fn(),
        setArchetype: jest.fn(),
        setThemePreset: jest.fn(),
        setToolbarCollapsed: jest.fn(),
        setSetupAuthenticated: jest.fn(),
        updateConfigOverrides: jest.fn(),
        applySampleSelection: jest.fn(),
        validateInviteCode: jest.fn(),
        resetDemo: jest.fn(),
      };
    };

    const { rerender } = render(
      <DemoContext.Provider value={buildDemoValue('destination')}>
        <ThingsToDoList
          attractions={attractions as any}
          defaultCenter={[44.9778, -93.265]}
          venue={{
            name: 'The Glasshouse Estate',
            address: '123 Meadow Lane, Minneapolis, MN 55401',
            latitude: 44.9778,
            longitude: -93.265,
          }}
          timezone="America/Chicago"
        />
      </DemoContext.Provider>
    );
    await screen.findByTestId('things-to-do-map');

    let latestMapProps = mapCalls[mapCalls.length - 1];
    expect(latestMapProps.defaultCenter).toEqual([25.6938, -80.1628]);
    expect(latestMapProps.venue).toEqual({
      name: 'Oceanview Palms Resort & Spa',
      address: '1 Ocean Drive, Key Biscayne, FL 33149',
      latitude: 25.6938,
      longitude: -80.1628,
    });

    rerender(
      <DemoContext.Provider value={buildDemoValue('romantic')}>
        <ThingsToDoList
          attractions={attractions as any}
          defaultCenter={[44.9778, -93.265]}
          venue={{
            name: 'The Glasshouse Estate',
            address: '123 Meadow Lane, Minneapolis, MN 55401',
            latitude: 44.9778,
            longitude: -93.265,
          }}
          timezone="America/Chicago"
        />
      </DemoContext.Provider>
    );

    latestMapProps = mapCalls[mapCalls.length - 1];
    expect(latestMapProps.defaultCenter).toEqual([38.2919, -122.458]);
    expect(latestMapProps.venue).toEqual({
      name: 'Willow Creek Vineyard & Gardens',
      address: '45 Country Lane, Sonoma, CA 95476',
      latitude: 38.2919,
      longitude: -122.458,
    });

    rerender(
      <DemoContext.Provider
        value={buildDemoValue('romantic', {
          venueName: 'Custom Cliffside Villa',
          latitude: 36.5552,
          longitude: -121.9233,
        })}
      >
        <ThingsToDoList
          attractions={attractions as any}
          defaultCenter={[44.9778, -93.265]}
          venue={{
            name: 'The Glasshouse Estate',
            address: '123 Meadow Lane, Minneapolis, MN 55401',
            latitude: 44.9778,
            longitude: -93.265,
          }}
          timezone="America/Chicago"
        />
      </DemoContext.Provider>
    );

    latestMapProps = mapCalls[mapCalls.length - 1];
    expect(latestMapProps.defaultCenter).toEqual([36.5552, -121.9233]);
    expect(latestMapProps.venue).toEqual({
      name: 'Custom Cliffside Villa',
      address: '45 Country Lane, Sonoma, CA 95476',
      latitude: 36.5552,
      longitude: -121.9233,
    });
  });
});
