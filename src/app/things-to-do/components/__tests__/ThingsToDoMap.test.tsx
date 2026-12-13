import React from 'react';
import fs from 'fs';
import path from 'path';
import { act, fireEvent, render, screen } from '@testing-library/react';
import L from 'leaflet';
import ThingsToDoMap, {
  calculateBoundsAndCentroid,
  createClusterMarkerIcon,
  createHotelMarkerIcon,
  createMapMarkerIcon,
  createVenueMarkerIcon,
  formatClusterLabel,
  type VenueMapPin,
} from '../ThingsToDoMap';
import { useTheme } from '@/components/ThemeProvider';

jest.mock('@/components/ThemeProvider', () => ({
  useTheme: jest.fn(() => ({ resolvedTheme: 'dark' })),
}));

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
] as any;

const mockSetView = jest.fn();
const mockFitBounds = jest.fn();
const mockPanBy = jest.fn();
const mockMap = {
  setView: mockSetView,
  fitBounds: mockFitBounds,
  panBy: mockPanBy,
};

jest.mock('react-leaflet', () => ({
  MapContainer: ({ children, ...props }: React.ComponentPropsWithoutRef<'div'>) => (
    <div data-testid="map-container" {...props}>
      {children}
    </div>
  ),
  TileLayer: ({ url, attribution }: { url: string; attribution: string }) => (
    <div data-testid="tile-layer" data-url={url} data-attribution={attribution} />
  ),
  Marker: ({ children, icon }: { children: React.ReactNode; icon: any }) => (
    <div data-testid="marker" data-icon-class={icon?.options?.className}>{children}</div>
  ),
  Popup: ({ children }: { children: React.ReactNode }) => <div data-testid="popup">{children}</div>,
  useMap: () => mockMap,
}));

describe('calculateBoundsAndCentroid helper', () => {
  it('returns count 0 and fallback centroid for empty attractions', () => {
    const res = calculateBoundsAndCentroid([], [10.0, 20.0]);
    expect(res.count).toBe(0);
    expect(res.bounds).toBeNull();
    expect(res.centroid).toEqual([10.0, 20.0]);
  });

  it('filters out attractions with invalid coordinates', () => {
    const invalid = [
      { latitude: NaN, longitude: -90.0 },
      { latitude: 45.0, longitude: null },
      { latitude: '45.0', longitude: -90.0 },
    ] as any;
    const res = calculateBoundsAndCentroid(invalid, [0, 0]);
    expect(res.count).toBe(0);
  });

  it('calculates single attraction bounds and centroid', () => {
    const res = calculateBoundsAndCentroid([attractions[0]]);
    expect(res.count).toBe(1);
    expect(res.centroid).toEqual([45.0, -90.0]);
  });

  it('calculates min/max bounds and centroid for multiple attractions', () => {
    const res = calculateBoundsAndCentroid(attractions);
    expect(res.count).toBe(2);
    expect(res.bounds).toEqual([
      [45.0, -90.1],
      [45.1, -90.0],
    ]);
    expect(res.centroid).toEqual([45.05, -90.05]);
  });
});

describe('createMapMarkerIcon helper', () => {
  it('creates an L.divIcon with 44x44 dimensions, role="img", and aria-label', () => {
    const icon = createMapMarkerIcon('Test Landmark');
    expect(icon.options.className).toBe('custom-map-pin');
    expect(icon.options.iconSize).toEqual([44, 44]);
    expect(icon.options.html).toContain('role="img"');
    expect(icon.options.html).toContain('aria-label="Test Landmark"');
    expect(icon.options.html).toContain('var(--map-marker-pin-color');
    expect(icon.options.html).toContain('var(--map-marker-border-color');
    expect(icon.options.html).toContain('var(--map-marker-shadow-color');
  });
});

describe('ThingsToDoMap', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (useTheme as jest.Mock).mockReturnValue({ resolvedTheme: 'dark' });
  });

  it('renders the map with dark CartoDB tile URL when resolvedTheme is dark', () => {
    render(<ThingsToDoMap attractions={attractions} />);

    expect(screen.getByTestId('map-container')).toBeInTheDocument();
    const tileLayer = screen.getByTestId('tile-layer');
    expect(tileLayer).toHaveAttribute('data-url', 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png');

    const markers = screen.getAllByTestId('marker');
    expect(markers).toHaveLength(attractions.length);
  });

  it('renders light CartoDB tile URL when resolvedTheme is light', () => {
    (useTheme as jest.Mock).mockReturnValue({ resolvedTheme: 'light' });
    render(<ThingsToDoMap attractions={attractions} />);

    const tileLayer = screen.getByTestId('tile-layer');
    expect(tileLayer).toHaveAttribute('data-url', 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png');
  });

  it('falls back to defaultCenter setView when no attractions are provided', () => {
    render(<ThingsToDoMap attractions={[]} defaultCenter={[41.8781, -87.6298]} />);

    expect(mockSetView).toHaveBeenCalledWith([41.8781, -87.6298], 13);
  });

  it('uses setView with zoom level 14 for a single attraction', () => {
    render(<ThingsToDoMap attractions={[attractions[0]]} />);

    expect(mockSetView).toHaveBeenCalledWith([45.0, -90.0], 14);
  });

  it('uses fitBounds with computed bounds for multiple attractions', () => {
    render(<ThingsToDoMap attractions={attractions} />);

    expect(mockFitBounds).toHaveBeenCalledWith(
      [
        [45.0, -90.1],
        [45.1, -90.0],
      ],
      { padding: [50, 50] }
    );
  });

  it('renders Google Maps directions fallback in popup when custom directions is missing', () => {
    const attractionNoDirections = [
      {
        id: '3',
        name: 'Test Spot',
        description: 'A spot',
        category: 'activity',
        directions: '',
        latitude: 45.0,
        longitude: -90.0,
      },
    ] as any;

    render(<ThingsToDoMap attractions={attractionNoDirections} />);

    const directionsLink = screen.getByText('Directions').closest('a');
    expect(directionsLink).toHaveAttribute(
      'href',
      'https://www.google.com/maps/dir/?api=1&destination=45,-90'
    );
    expect(directionsLink).toHaveAttribute(
      'aria-label',
      'Directions to Test Spot (opens in a new tab)'
    );
    expect(directionsLink).toHaveAttribute('target', '_blank');
    expect(directionsLink).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('renders accessible directions link announcing destination details and new-tab warning', () => {
    const attractionWithDirections = [
      {
        id: '4',
        name: 'Millennium Park',
        description: 'Iconic park',
        category: 'activity',
        directions: 'https://maps.example.com/millennium-park',
        latitude: 41.8826,
        longitude: -87.6226,
      },
    ] as any;

    render(<ThingsToDoMap attractions={attractionWithDirections} />);

    const directionsLink = screen.getByRole('link', {
      name: 'Directions to Millennium Park (opens in a new tab)',
    });
    expect(directionsLink).toBeInTheDocument();
    expect(directionsLink).toHaveAttribute('href', 'https://maps.example.com/millennium-park');
    expect(directionsLink).toHaveAttribute('target', '_blank');
    expect(directionsLink).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('renders map container with region role and accessible label', () => {
    render(<ThingsToDoMap attractions={attractions} />);

    const mapRegion = screen.getByRole('region', { name: 'Things to do map' });
    expect(mapRegion).toBeInTheDocument();
    expect(mapRegion).toHaveAttribute('data-testid', 'map-container');
  });

  it('filters out attractions with invalid coordinates when rendering markers', () => {
    const mixedAttractions = [
      ...attractions,
      {
        id: '3',
        name: 'Invalid Lat Attraction',
        description: 'Invalid latitude',
        latitude: NaN,
        longitude: -90.0,
      },
      {
        id: '4',
        name: 'Null Lng Attraction',
        description: 'Null longitude',
        latitude: 45.0,
        longitude: null,
      },
      {
        id: '5',
        name: 'String Coordinates Attraction',
        description: 'String coords',
        latitude: '45.0',
        longitude: '-90.0',
      },
    ] as unknown as Parameters<typeof ThingsToDoMap>[0]['attractions'];

    render(<ThingsToDoMap attractions={mixedAttractions} />);

    const markers = screen.getAllByTestId('marker');
    expect(markers).toHaveLength(attractions.length);
  });

  it('loads CartoDB voyager light tiles immediately without requesting dark_all tiles when mounted under ThemeProvider on a light OS client', () => {
    const actualThemeModule = jest.requireActual('@/components/ThemeProvider');
    const ActualThemeProvider = actualThemeModule.ThemeProvider;
    (useTheme as jest.Mock).mockImplementation(() => actualThemeModule.useTheme());

    const prevMatchMedia = window.matchMedia;
    document.documentElement.className = 'light';
    window.matchMedia = jest.fn().mockReturnValue({
      matches: false,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    });

    try {
      render(
        <ActualThemeProvider initialThemeMode="system">
          <ThingsToDoMap attractions={attractions} />
        </ActualThemeProvider>
      );

      const tileLayer = screen.getByTestId('tile-layer');
      expect(tileLayer).toHaveAttribute(
        'data-url',
        'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png'
      );
      expect(tileLayer.getAttribute('data-url')).not.toContain('dark_all');
    } finally {
      window.matchMedia = prevMatchMedia;
      document.documentElement.className = '';
    }
  });

  it('filters out (0, 0) coordinates and renders empty map placeholder when no valid coordinates exist', () => {
    const zeroAttractions = [
      {
        id: 'zero-1',
        name: 'Zero Hotel',
        description: 'Unresolved pin',
        category: 'hotel',
        latitude: 0,
        longitude: 0,
      },
    ] as any;

    render(
      <ThingsToDoMap
        attractions={zeroAttractions}
        defaultCenter={[0, 0]}
        venue={{ name: 'TBD Venue', latitude: 0, longitude: 0 }}
      />
    );

    expect(screen.getByTestId('map-empty-placeholder')).toBeInTheDocument();
    expect(screen.queryByTestId('map-container')).not.toBeInTheDocument();
  });

  it('plots a distinct Wedding Venue pin and includes it in bounds alongside attractions', () => {
    const venueIcon = createVenueMarkerIcon('The Glasshouse');
    expect(venueIcon.options.className).toBe('custom-venue-map-pin');
    expect(venueIcon.options.iconSize).toEqual([44, 44]);

    const venuePin: VenueMapPin = {
      name: 'The Glasshouse',
      address: '660 12th Ave, New York, NY 10019',
      latitude: 45.2,
      longitude: -90.2,
    };

    render(<ThingsToDoMap attractions={attractions} venue={venuePin} />);

    const markers = screen.getAllByTestId('marker');
    expect(markers).toHaveLength(attractions.length + 1);
    expect(markers[0]).toHaveAttribute('data-icon-class', 'custom-venue-map-pin');
    expect(screen.getByText('Wedding Venue')).toBeInTheDocument();
    expect(screen.getByText('The Glasshouse')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Directions to The Glasshouse (opens in a new tab)' })
    ).toHaveAttribute('href', 'https://www.google.com/maps/dir/?api=1&destination=45.2,-90.2');
  });

  it('moves focus into opened venue and attraction popups and restores focus to originating marker on close', () => {
    type PopupPayload = {
      popup: {
        getElement: () => HTMLElement;
        _source: { getElement: () => HTMLElement };
      };
    };
    type MapWithEvents = typeof mockMap & {
      on?: (event: string, cb: (ev: PopupPayload) => void) => void;
      off?: (event: string, cb: (ev: PopupPayload) => void) => void;
      closePopup?: jest.Mock;
    };
    const typedMockMap = mockMap as MapWithEvents;
    const listeners: Record<string, Array<(event: PopupPayload) => void>> = {};
    const originalOn = typedMockMap.on;
    const originalOff = typedMockMap.off;
    const originalClosePopup = typedMockMap.closePopup;
    const originalRaf = window.requestAnimationFrame;
    const originalCancelRaf = window.cancelAnimationFrame;

    typedMockMap.on = jest.fn((event: string, cb: (ev: PopupPayload) => void) => {
      listeners[event] = listeners[event] ?? [];
      listeners[event].push(cb);
    });
    typedMockMap.off = jest.fn((event: string, cb: (ev: PopupPayload) => void) => {
      listeners[event] = (listeners[event] ?? []).filter((fn) => fn !== cb);
    });
    const closePopupMock = jest.fn();
    typedMockMap.closePopup = closePopupMock;
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    }) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = jest.fn();

    try {
      const { unmount } = render(<ThingsToDoMap attractions={attractions} />);

      const markerEl = document.createElement('div');
      markerEl.className = 'leaflet-marker-icon';
      markerEl.tabIndex = 0;
      document.body.appendChild(markerEl);

      const popupEl = document.createElement('div');
      popupEl.className = 'leaflet-popup';
      popupEl.innerHTML =
        '<div class="leaflet-popup-content"><a href="https://maps.example.com">Directions</a></div><a class="leaflet-popup-close-button" href="#close">×</a>';
      document.body.appendChild(popupEl);

      const directionsLink = popupEl.querySelector('a') as HTMLAnchorElement;
      markerEl.focus();
      expect(markerEl).toHaveFocus();

      const fakePopup = {
        getElement: () => popupEl,
        _source: { getElement: () => markerEl },
      };

      for (const handler of listeners.popupopen ?? []) {
        handler({ popup: fakePopup });
      }
      expect(directionsLink).toHaveFocus();

      // Escape inside popup triggers map.closePopup
      directionsLink.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      );
      expect(closePopupMock).toHaveBeenCalledWith(fakePopup);

      // Closing popup restores focus to originating marker
      popupEl.remove();
      for (const handler of listeners.popupclose ?? []) {
        handler({ popup: fakePopup });
      }
      expect(markerEl).toHaveFocus();

      markerEl.remove();
      unmount();
    } finally {
      typedMockMap.on = originalOn;
      typedMockMap.off = originalOff;
      typedMockMap.closePopup = originalClosePopup;
      window.requestAnimationFrame = originalRaf;
      window.cancelAnimationFrame = originalCancelRaf;
    }
  });

  it('renders single-pointer directional pan controls that call map.panBy with 120px offsets (WCAG 2.5.7)', () => {
    render(<ThingsToDoMap attractions={attractions} />);

    const controlsGroup = screen.getByRole('group', { name: 'Map pan controls' });
    expect(controlsGroup).toBeInTheDocument();

    const northButton = screen.getByRole('button', { name: 'Pan map north' });
    const southButton = screen.getByRole('button', { name: 'Pan map south' });
    const westButton = screen.getByRole('button', { name: 'Pan map west' });
    const eastButton = screen.getByRole('button', { name: 'Pan map east' });

    for (const button of [northButton, southButton, westButton, eastButton]) {
      expect(button).toHaveAttribute('type', 'button');
      expect(button).toHaveClass('h-11', 'w-11');
    }

    fireEvent.click(northButton);
    expect(mockPanBy).toHaveBeenLastCalledWith([0, -120], { animate: true });

    fireEvent.click(southButton);
    expect(mockPanBy).toHaveBeenLastCalledWith([0, 120], { animate: true });

    fireEvent.click(westButton);
    expect(mockPanBy).toHaveBeenLastCalledWith([-120, 0], { animate: true });

    fireEvent.click(eastButton);
    expect(mockPanBy).toHaveBeenLastCalledWith([120, 0], { animate: true });
    expect(mockPanBy).toHaveBeenCalledTimes(4);
  });

  it('disables pan animation when prefers-reduced-motion is enabled and guards missing map.panBy', () => {
    const prevMatchMedia = window.matchMedia;
    window.matchMedia = jest.fn().mockReturnValue({
      matches: true,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    });

    try {
      const { unmount } = render(<ThingsToDoMap attractions={attractions} />);
      fireEvent.click(screen.getByRole('button', { name: 'Pan map north' }));
      expect(mockPanBy).toHaveBeenCalledWith([0, -120], { animate: false });
      unmount();
    } finally {
      window.matchMedia = prevMatchMedia;
    }

    const typedMockMap = mockMap as { panBy?: jest.Mock };
    const originalPanBy = typedMockMap.panBy;
    typedMockMap.panBy = undefined;

    try {
      render(<ThingsToDoMap attractions={attractions} />);
      expect(() =>
        fireEvent.click(screen.getByRole('button', { name: 'Pan map east' }))
      ).not.toThrow();
    } finally {
      typedMockMap.panBy = originalPanBy;
    }
  });

  it('renders distinct indigo hotel pins, selected pin highlights, and circular crimson cluster badges', () => {
    const hotelIcon = createHotelMarkerIcon('Silverado Resort');
    expect(hotelIcon.options.className).toBe('custom-hotel-map-pin');
    expect(hotelIcon.options.iconSize).toEqual([44, 44]);
    expect(hotelIcon.options.html).toContain('aria-label="Silverado Resort"');
    expect(hotelIcon.options.html).toContain('#4338ca');

    const selectedHotelIcon = createHotelMarkerIcon('Silverado Resort', { isSelected: true });
    expect(selectedHotelIcon.options.className).toContain('custom-map-pin-selected');

    const selectedLocalIcon = createMapMarkerIcon('Bouchon Bakery', { isSelected: true });
    expect(selectedLocalIcon.options.className).toContain('custom-map-pin-selected');

    const clusterIcon = createClusterMarkerIcon({ getChildCount: () => 4 });
    expect(clusterIcon.options.className).toBe('custom-cluster-pin');
    expect(clusterIcon.options.iconSize).toEqual([40, 40]);
    expect(clusterIcon.options.html).toContain('>4<');
    expect(clusterIcon.options.html).not.toContain('role="img"');
    expect(clusterIcon.options.html).toContain('aria-hidden="true"');
    expect(formatClusterLabel({ getChildCount: () => 4 })).toBe(
      '4 nearby locations, press Enter or Space to expand'
    );
    expect(formatClusterLabel({ getChildCount: () => 1 })).toBe(
      '1 nearby location, press Enter or Space to expand'
    );
  });

  it('renders enriched attraction popups with category, distance from venue, room rate, View card, and Directions', () => {
    const onViewCard = jest.fn();
    const hotelAndSpot = [
      {
        id: 'hotel-1',
        name: 'Silverado Resort',
        description: 'Official wedding hotel block',
        category: 'hotel',
        roomRate: '$219/night',
        website: 'https://silverado.example.com',
        directions: 'https://maps.example.com/silverado',
        latitude: 38.348,
        longitude: -122.264,
        isVisible: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        image: null,
      },
      {
        id: 'spot-1',
        name: 'Bouchon Bakery',
        description: 'French bakery',
        category: 'dining',
        website: 'https://bouchon.example.com',
        directions: 'https://maps.example.com/bouchon',
        latitude: 38.404,
        longitude: -122.364,
        isVisible: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        image: null,
      },
    ] as any;

    render(
      <ThingsToDoMap
        attractions={hotelAndSpot}
        venue={{ name: 'Willow Creek Arbor', latitude: 38.2975, longitude: -122.2869 }}
        selectedAttractionId="spot-1"
        onViewCard={onViewCard}
      />
    );

    const markers = screen.getAllByTestId('marker');
    expect(markers[0]).toHaveAttribute('data-icon-class', 'custom-venue-map-pin');
    expect(markers[1]).toHaveAttribute('data-icon-class', 'custom-hotel-map-pin');
    expect(markers[2]).toHaveAttribute('data-icon-class', 'custom-map-pin custom-map-pin-selected');

    expect(screen.getByText('Hotel')).toBeInTheDocument();
    expect(screen.getByText('$219/night')).toBeInTheDocument();
    expect(screen.getByText('Dining')).toBeInTheDocument();
    expect(screen.getAllByText(/mi from venue/i).length).toBeGreaterThanOrEqual(2);

    const viewCardButton = screen.getByRole('button', { name: 'View card for Bouchon Bakery' });
    fireEvent.click(viewCardButton);
    expect(onViewCard).toHaveBeenCalledWith('spot-1');
  });

  it('collapses MapPanControls into a single 44x44px toggle button below 640px and expands directional buttons on tap', () => {
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 390,
    });

    try {
      render(<ThingsToDoMap attractions={attractions} />);

      const toggleButton = screen.getByRole('button', { name: 'Open map pan controls' });
      expect(toggleButton).toHaveAttribute('aria-expanded', 'false');
      expect(toggleButton).toHaveClass('h-11', 'w-11');
      expect(screen.queryByRole('button', { name: 'Pan map north' })).not.toBeInTheDocument();

      fireEvent.click(toggleButton);

      expect(screen.getByRole('button', { name: 'Pan map north' })).toHaveClass('h-11', 'w-11');
      expect(screen.getByRole('button', { name: 'Pan map south' })).toHaveClass('h-11', 'w-11');
      expect(screen.getByRole('button', { name: 'Pan map west' })).toHaveClass('h-11', 'w-11');
      expect(screen.getByRole('button', { name: 'Pan map east' })).toHaveClass('h-11', 'w-11');

      const closeButton = screen.getByRole('button', { name: 'Close map pan controls' });
      expect(closeButton).toHaveAttribute('aria-expanded', 'true');
      fireEvent.click(closeButton);

      expect(screen.queryByRole('button', { name: 'Pan map north' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Open map pan controls' })).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: originalInnerWidth,
      });
    }
  });

  describe('clustered marker selection and lazy popup portal optimizations', () => {
    const fiveAttractions = [
      ...attractions,
      {
        id: '3',
        name: 'Riverfront Museum',
        description: 'Art and history',
        category: 'activity',
        website: 'https://museum.example.com',
        directions: 'https://maps.example.com/museum',
        latitude: 45.2,
        longitude: -90.2,
        isVisible: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        image: null,
      },
      {
        id: '4',
        name: 'Harbor Hotel',
        description: 'Hotel block',
        category: 'hotel',
        roomRate: '$199/night',
        website: 'https://hotel.example.com',
        directions: 'https://maps.example.com/hotel',
        latitude: 45.3,
        longitude: -90.3,
        isVisible: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        image: null,
      },
      {
        id: '5',
        name: 'Botanical Cafe',
        description: 'Coffee and pastries',
        category: 'food',
        website: 'https://cafe.example.com',
        directions: 'https://maps.example.com/cafe',
        latitude: 45.4,
        longitude: -90.4,
        isVisible: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        image: null,
      },
    ] as any;

    type ClusteredMapMock = typeof mockMap & {
      addLayer?: jest.Mock;
      removeLayer?: jest.Mock;
      on?: jest.Mock;
      off?: jest.Mock;
      closePopup?: jest.Mock;
    };

    interface TrackedMarker {
      title: string;
      marker: L.Marker;
      container: HTMLElement | null;
      setIconSpy: jest.SpyInstance;
      setZIndexOffsetSpy: jest.SpyInstance;
      listeners: Record<string, Array<(ev: any) => void>>;
      popup: {
        update: jest.Mock;
        getElement: () => HTMLElement | null;
        _source: { getElement: () => HTMLElement | null };
      };
    }

    function setupClusteredTestHarness() {
      const typedMockMap = mockMap as ClusteredMapMock;
      const originalAddLayer = typedMockMap.addLayer;
      const originalRemoveLayer = typedMockMap.removeLayer;
      const originalOn = typedMockMap.on;
      const originalOff = typedMockMap.off;
      const originalClosePopup = typedMockMap.closePopup;

      const mapListeners: Record<string, Array<(ev: any) => void>> = {};
      typedMockMap.addLayer = jest.fn();
      typedMockMap.removeLayer = jest.fn();
      typedMockMap.on = jest.fn((event: string, cb: (ev: any) => void) => {
        mapListeners[event] = mapListeners[event] ?? [];
        mapListeners[event].push(cb);
      });
      typedMockMap.off = jest.fn((event: string, cb: (ev: any) => void) => {
        mapListeners[event] = (mapListeners[event] ?? []).filter((fn) => fn !== cb);
      });
      typedMockMap.closePopup = jest.fn();

      const trackedMarkers: TrackedMarker[] = [];
      const originalMarker = L.marker.bind(L);
      const markerSpy = jest.spyOn(L, 'marker').mockImplementation((latlng, options) => {
        const marker = originalMarker(latlng, options);
        const setIconSpy = jest.spyOn(marker, 'setIcon');
        const setZIndexOffsetSpy = jest.spyOn(marker, 'setZIndexOffset');
        const listeners: Record<string, Array<(ev: any) => void>> = {};
        const record: TrackedMarker = {
          title: options?.title ?? '',
          marker,
          container: null,
          setIconSpy,
          setZIndexOffsetSpy,
          listeners,
          popup: {
            update: jest.fn(),
            getElement: () => null,
            _source: { getElement: () => null },
          },
        };

        jest.spyOn(marker, 'bindPopup').mockImplementation((content: any) => {
          if (content instanceof HTMLElement) {
            record.container = content;
          }
          return marker;
        });
        jest.spyOn(marker, 'getPopup').mockImplementation(() => record.popup as unknown as L.Popup);
        jest.spyOn(marker, 'on').mockImplementation(((event: any, handler: any) => {
          if (typeof event === 'string' && typeof handler === 'function') {
            listeners[event] = listeners[event] ?? [];
            listeners[event].push(handler);
          }
          return marker;
        }) as typeof marker.on);

        trackedMarkers.push(record);
        return marker;
      });

      const restore = () => {
        markerSpy.mockRestore();
        typedMockMap.addLayer = originalAddLayer;
        typedMockMap.removeLayer = originalRemoveLayer;
        typedMockMap.on = originalOn;
        typedMockMap.off = originalOff;
        typedMockMap.closePopup = originalClosePopup;
      };

      return { trackedMarkers, mapListeners, restore };
    }

    it('calls setIcon and setZIndexOffset only on previous and next markers when selection changes', () => {
      const { trackedMarkers, restore } = setupClusteredTestHarness();

      try {
        const { rerender, unmount } = render(
          <ThingsToDoMap attractions={fiveAttractions} selectedAttractionId={null} />
        );

        expect(trackedMarkers).toHaveLength(5);
        for (const item of trackedMarkers) {
          expect(item.setIconSpy).not.toHaveBeenCalled();
          expect(item.setZIndexOffsetSpy).not.toHaveBeenCalled();
        }

        // Initial selection: only marker 1 updates
        rerender(<ThingsToDoMap attractions={fiveAttractions} selectedAttractionId="1" />);
        expect(trackedMarkers[0].setIconSpy).toHaveBeenCalledTimes(1);
        expect(trackedMarkers[0].setZIndexOffsetSpy).toHaveBeenCalledWith(1000);
        for (let i = 1; i < trackedMarkers.length; i += 1) {
          expect(trackedMarkers[i].setIconSpy).not.toHaveBeenCalled();
          expect(trackedMarkers[i].setZIndexOffsetSpy).not.toHaveBeenCalled();
        }

        for (const item of trackedMarkers) {
          item.setIconSpy.mockClear();
          item.setZIndexOffsetSpy.mockClear();
        }

        // Switching selection 1 -> 3: only 2 markers call setIcon and setZIndexOffset
        rerender(<ThingsToDoMap attractions={fiveAttractions} selectedAttractionId="3" />);
        const totalSetIconCalls = trackedMarkers.reduce(
          (sum, item) => sum + item.setIconSpy.mock.calls.length,
          0
        );
        expect(totalSetIconCalls).toBe(2);
        expect(trackedMarkers[0].setIconSpy).toHaveBeenCalledTimes(1);
        expect(trackedMarkers[0].setZIndexOffsetSpy).toHaveBeenCalledWith(0);
        expect(trackedMarkers[2].setIconSpy).toHaveBeenCalledTimes(1);
        expect(trackedMarkers[2].setZIndexOffsetSpy).toHaveBeenCalledWith(1000);
        expect(trackedMarkers[1].setIconSpy).not.toHaveBeenCalled();
        expect(trackedMarkers[3].setIconSpy).not.toHaveBeenCalled();
        expect(trackedMarkers[4].setIconSpy).not.toHaveBeenCalled();

        unmount();
      } finally {
        restore();
      }
    });

    it('mounts only the active popup portal lazily, calls popup.update(), and preserves B portal on rapid A->B switch', () => {
      const { trackedMarkers, restore } = setupClusteredTestHarness();

      try {
        const { rerender, unmount } = render(
          <ThingsToDoMap
            attractions={fiveAttractions}
            venue={{ name: 'Willow Creek Arbor', latitude: 45.05, longitude: -90.05 }}
            onViewCard={jest.fn()}
          />
        );

        // 1 venue marker + 5 attraction markers; zero portals mounted before any popup opens
        expect(trackedMarkers).toHaveLength(6);
        for (const item of trackedMarkers) {
          expect(item.container?.childElementCount).toBe(0);
        }

        const markerA = trackedMarkers[1]; // attraction id '1'
        const markerB = trackedMarkers[2]; // attraction id '2'

        // Open popup A
        act(() => {
          for (const cb of markerA.listeners.popupopen ?? []) {
            cb({ popup: markerA.popup });
          }
        });

        expect(markerA.container?.querySelector('[data-testid="map-popup-1"]')).not.toBeNull();
        expect(markerB.container?.childElementCount).toBe(0);
        expect(trackedMarkers[0].container?.childElementCount).toBe(0);
        expect(markerA.popup.update).toHaveBeenCalledTimes(1);

        // Rapid switch A -> B where B's popupopen fires before A's popupclose
        act(() => {
          for (const cb of markerB.listeners.popupopen ?? []) {
            cb({ popup: markerB.popup });
          }
          for (const cb of markerA.listeners.popupclose ?? []) {
            cb({ popup: markerA.popup });
          }
        });

        expect(markerB.container?.querySelector('[data-testid="map-popup-2"]')).not.toBeNull();
        expect(markerA.container?.childElementCount).toBe(0);
        expect(markerB.popup.update).toHaveBeenCalledTimes(1);

        // Filtering / DRAFT_UPDATE clears stale activePopupKey and detached portals
        const filteredAttractions = [fiveAttractions[2], fiveAttractions[3]];
        rerender(
          <ThingsToDoMap
            attractions={filteredAttractions}
            venue={{ name: 'Willow Creek Arbor', latitude: 45.05, longitude: -90.05 }}
            selectedAttractionId="3"
            onViewCard={jest.fn()}
          />
        );

        expect(markerB.container?.childElementCount).toBe(0);
        const latestMarkers = trackedMarkers.slice(6);
        expect(latestMarkers).toHaveLength(3); // venue + 2 filtered attractions
        expect(latestMarkers[1].setIconSpy).toHaveBeenCalledTimes(1);
        expect(latestMarkers[1].setZIndexOffsetSpy).toHaveBeenCalledWith(1000);
        for (const item of latestMarkers) {
          expect(item.container?.childElementCount).toBe(0);
        }

        unmount();
      } finally {
        restore();
      }
    });

    it('moves keyboard focus into lazily mounted popup controls via MapController MutationObserver/rAF loop', async () => {
      const { trackedMarkers, mapListeners, restore } = setupClusteredTestHarness();
      const originalRaf = window.requestAnimationFrame;
      const originalCancelRaf = window.cancelAnimationFrame;
      const rafCallbacks: FrameRequestCallback[] = [];

      window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      }) as typeof window.requestAnimationFrame;
      window.cancelAnimationFrame = jest.fn();

      try {
        const { unmount } = render(
          <ThingsToDoMap attractions={attractions} onViewCard={jest.fn()} />
        );

        const markerA = trackedMarkers[0];
        const markerEl = document.createElement('div');
        markerEl.className = 'leaflet-marker-icon';
        markerEl.tabIndex = 0;
        document.body.appendChild(markerEl);

        const popupEl = document.createElement('div');
        popupEl.className = 'leaflet-popup';
        const contentEl = document.createElement('div');
        contentEl.className = 'leaflet-popup-content';
        contentEl.appendChild(markerA.container as HTMLElement);
        const closeBtn = document.createElement('a');
        closeBtn.className = 'leaflet-popup-close-button';
        closeBtn.href = '#close';
        closeBtn.textContent = '×';
        popupEl.appendChild(contentEl);
        popupEl.appendChild(closeBtn);
        document.body.appendChild(popupEl);

        markerA.popup.getElement = () => popupEl;
        markerA.popup._source = { getElement: () => markerEl };

        markerEl.focus();
        expect(markerEl).toHaveFocus();

        // Simulate Leaflet opening the popup before the lazy portal commits
        act(() => {
          for (const cb of mapListeners.popupopen ?? []) {
            cb({ popup: markerA.popup });
          }
          for (const cb of markerA.listeners.popupopen ?? []) {
            cb({ popup: markerA.popup });
          }
        });

        // Flush scheduled rAF / MutationObserver microtasks after portal commit
        await act(async () => {
          while (rafCallbacks.length > 0) {
            const cb = rafCallbacks.shift();
            cb?.(16);
          }
          await Promise.resolve();
        });

        const viewCardButton = popupEl.querySelector('button') as HTMLButtonElement;
        expect(viewCardButton).not.toBeNull();
        expect(viewCardButton).toHaveFocus();

        popupEl.remove();
        markerEl.remove();
        unmount();
      } finally {
        window.requestAnimationFrame = originalRaf;
        window.cancelAnimationFrame = originalCancelRaf;
        restore();
      }
    });

    it('skips icon rebuilds for unchanged markers in non-clustered fallback mode', () => {
      const divIconSpy = jest.spyOn(L, 'divIcon');

      try {
        const { rerender, unmount } = render(
          <ThingsToDoMap attractions={fiveAttractions} selectedAttractionId={null} />
        );

        expect(divIconSpy).toHaveBeenCalledTimes(5);
        divIconSpy.mockClear();

        // Select marker 1: only 1 icon rebuilt
        rerender(<ThingsToDoMap attractions={fiveAttractions} selectedAttractionId="1" />);
        expect(divIconSpy).toHaveBeenCalledTimes(1);
        divIconSpy.mockClear();

        // Switch 1 -> 2: only 2 icons rebuilt (not 5)
        rerender(<ThingsToDoMap attractions={fiveAttractions} selectedAttractionId="2" />);
        expect(divIconSpy).toHaveBeenCalledTimes(2);

        unmount();
      } finally {
        divIconSpy.mockRestore();
      }
    });

    it('overrides Leaflet popup link color with --color-primary-text in globals.css and uses text-primary on popup Directions links', () => {
      const globalsCss = fs.readFileSync(
        path.resolve(process.cwd(), 'src/app/globals.css'),
        'utf8'
      );
      const darkCloseIdx = globalsCss.indexOf('.dark .leaflet-container a.leaflet-popup-close-button:hover');
      const popupLinkIdx = globalsCss.indexOf('.leaflet-container .leaflet-popup-content a');
      expect(darkCloseIdx).toBeGreaterThan(-1);
      expect(popupLinkIdx).toBeGreaterThan(darkCloseIdx);
      expect(globalsCss.slice(popupLinkIdx, popupLinkIdx + 220)).toContain(
        'color: var(--color-primary-text);'
      );
      expect(globalsCss).toContain(':focus-visible {\n  outline: 2px solid var(--color-focus-ring, currentColor);');

      render(
        <ThingsToDoMap
          attractions={attractions}
          venue={{ name: 'Willow Creek Arbor', latitude: 45.2, longitude: -90.2 }}
        />
      );
      const directionsLinks = screen.getAllByRole('link', { name: /Directions to/i });
      expect(directionsLinks.length).toBeGreaterThanOrEqual(2);
      for (const link of directionsLinks) {
        expect(link).toHaveClass('text-primary');
      }
    });

    it('closes popup on View card and skips marker snap-back when focus moves outside the map, while Escape/close button still return focus to marker', async () => {
      const { trackedMarkers, mapListeners, restore } = setupClusteredTestHarness();
      const typedMockMap = mockMap as ClusteredMapMock & { getContainer?: () => HTMLElement };
      const originalGetContainer = typedMockMap.getContainer;
      const originalRaf = window.requestAnimationFrame;
      const originalCancelRaf = window.cancelAnimationFrame;

      const mapContainer = document.createElement('div');
      document.body.appendChild(mapContainer);
      typedMockMap.getContainer = () => mapContainer;

      window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      }) as typeof window.requestAnimationFrame;
      window.cancelAnimationFrame = jest.fn();

      const externalCard = document.createElement('article');
      externalCard.id = 'attraction-card-1';
      externalCard.tabIndex = -1;
      document.body.appendChild(externalCard);

      const onViewCard = jest.fn((id: string) => {
        const el = document.getElementById(`attraction-card-${id}`);
        el?.focus({ preventScroll: true });
      });

      try {
        const { unmount } = render(
          <ThingsToDoMap attractions={attractions} onViewCard={onViewCard} />
        );

        const markerA = trackedMarkers[0];
        const markerEl = document.createElement('div');
        markerEl.className = 'leaflet-marker-icon';
        markerEl.tabIndex = 0;
        mapContainer.appendChild(markerEl);

        const popupEl = document.createElement('div');
        popupEl.className = 'leaflet-popup';
        const contentEl = document.createElement('div');
        contentEl.className = 'leaflet-popup-content';
        contentEl.appendChild(markerA.container as HTMLElement);
        const closeBtn = document.createElement('a');
        closeBtn.className = 'leaflet-popup-close-button';
        closeBtn.href = '#close';
        closeBtn.textContent = '×';
        popupEl.appendChild(contentEl);
        popupEl.appendChild(closeBtn);
        mapContainer.appendChild(popupEl);

        markerA.popup.getElement = () => popupEl;
        markerA.popup._source = { getElement: () => markerEl };

        typedMockMap.closePopup?.mockImplementation(() => {
          popupEl.remove();
          for (const cb of mapListeners.popupclose ?? []) {
            cb({ popup: markerA.popup });
          }
        });

        // Open popup
        markerEl.focus();
        await act(async () => {
          for (const cb of mapListeners.popupopen ?? []) {
            cb({ popup: markerA.popup });
          }
          for (const cb of markerA.listeners.popupopen ?? []) {
            cb({ popup: markerA.popup });
          }
          await Promise.resolve();
        });

        const viewCardBtn = popupEl.querySelector('button') as HTMLButtonElement;
        expect(viewCardBtn).toHaveFocus();

        // Clicking View card focuses external card and closes popup without snapping back to marker
        fireEvent.click(viewCardBtn);
        expect(onViewCard).toHaveBeenCalledWith('1');
        expect(typedMockMap.closePopup).toHaveBeenCalled();
        expect(externalCard).toHaveFocus();
        expect(markerEl).not.toHaveFocus();

        // Re-open popup and close via close button -> focus MUST return to originating marker
        mapContainer.appendChild(popupEl);
        markerEl.focus();
        act(() => {
          for (const cb of mapListeners.popupopen ?? []) {
            cb({ popup: markerA.popup });
          }
        });
        closeBtn.focus();
        act(() => {
          popupEl.remove();
          for (const cb of mapListeners.popupclose ?? []) {
            cb({ popup: markerA.popup });
          }
        });
        expect(markerEl).toHaveFocus();

        unmount();
      } finally {
        typedMockMap.getContainer = originalGetContainer;
        window.requestAnimationFrame = originalRaf;
        window.cancelAnimationFrame = originalCancelRaf;
        externalCard.remove();
        mapContainer.remove();
        restore();
      }
    });

    it('supports Space and Enter cluster expansion with focus handoff to child marker, nested sub-cluster, or map container and LiveStatusRegion announcements', () => {
      const { mapListeners, restore } = setupClusteredTestHarness();
      const typedMockMap = mockMap as ClusteredMapMock & { getContainer?: () => HTMLElement };
      const originalGetContainer = typedMockMap.getContainer;

      const mapContainer = document.createElement('div');
      mapContainer.tabIndex = 0;
      document.body.appendChild(mapContainer);
      typedMockMap.getContainer = () => mapContainer;

      try {
        const { unmount } = render(<ThingsToDoMap attractions={fiveAttractions} />);

        const addedClusterGroup = typedMockMap.addLayer?.mock.calls[0]?.[0] as {
          options: { clusterLabel?: (c: { getChildCount: () => number }) => string };
          fire: (event: string, payload?: unknown) => void;
          getVisibleParent: (marker: L.Marker) => unknown;
        };
        expect(addedClusterGroup).toBeDefined();
        expect(addedClusterGroup.options.clusterLabel?.({ getChildCount: () => 3 })).toBe(
          '3 nearby locations, press Enter or Space to expand'
        );

        const statusRegion = screen.getByTestId('map-cluster-status');
        expect(statusRegion).toHaveAttribute('role', 'status');
        expect(statusRegion).toHaveAttribute('aria-live', 'polite');

        // 1. Space activation -> spiderfied moves focus to first revealed child marker
        const childMarkerEl = document.createElement('div');
        childMarkerEl.className = 'leaflet-marker-icon';
        childMarkerEl.tabIndex = 0;
        mapContainer.appendChild(childMarkerEl);

        const childMarker = {
          options: { title: 'Test Food Place' },
          getElement: () => childMarkerEl,
        } as unknown as L.Marker;

        const mockClusterSpiderfy = {
          getChildCount: () => 2,
          getAllChildMarkers: () => [childMarker],
          zoomToBounds: jest.fn(),
          spiderfy: jest.fn(() => {
            addedClusterGroup.fire('spiderfied', {
              cluster: mockClusterSpiderfy,
              markers: [childMarker],
            });
          }),
        };

        const spaceEvent = new KeyboardEvent('keydown', {
          key: ' ',
          code: 'Space',
          cancelable: true,
          bubbles: true,
        });
        const prevSpiderfies = (addedClusterGroup as any)._spiderfiesOnClick;
        (addedClusterGroup as any)._spiderfiesOnClick = () => true;

        act(() => {
          addedClusterGroup.fire('clusterkeydown', {
            layer: mockClusterSpiderfy,
            originalEvent: spaceEvent,
          });
        });

        expect(spaceEvent.defaultPrevented).toBe(true);
        expect(mockClusterSpiderfy.spiderfy).toHaveBeenCalledTimes(1);
        expect(childMarkerEl).toHaveFocus();
        expect(statusRegion).toHaveTextContent(
          'Expanded cluster of 2 locations. Focus moved to Test Food Place.'
        );

        // 2. Enter activation -> zoomend expanding into nested sub-cluster focuses sub-cluster icon
        (addedClusterGroup as any)._spiderfiesOnClick = prevSpiderfies;
        const subClusterEl = document.createElement('div');
        subClusterEl.className = 'leaflet-marker-icon custom-cluster-pin';
        subClusterEl.tabIndex = 0;
        subClusterEl.setAttribute(
          'aria-label',
          '3 nearby locations, press Enter or Space to expand'
        );
        mapContainer.appendChild(subClusterEl);

        const hiddenChildMarker = {
          options: { title: 'Hidden Spot' },
          getElement: () => null,
        } as unknown as L.Marker;

        const visibleParentSpy = jest
          .spyOn(addedClusterGroup, 'getVisibleParent')
          .mockReturnValue({ getElement: () => subClusterEl } as any);

        const mockClusterZoom = {
          getChildCount: () => 5,
          getAllChildMarkers: () => [hiddenChildMarker],
          zoomToBounds: jest.fn(() => {
            for (const cb of mapListeners.zoomend ?? []) {
              cb({});
            }
          }),
        };

        const enterEvent = new KeyboardEvent('keydown', {
          key: 'Enter',
          cancelable: true,
          bubbles: true,
        });

        act(() => {
          addedClusterGroup.fire('clusterkeydown', {
            layer: mockClusterZoom,
            originalEvent: enterEvent,
          });
        });

        expect(enterEvent.defaultPrevented).toBe(true);
        expect(mockClusterZoom.zoomToBounds).toHaveBeenCalledTimes(1);
        expect(subClusterEl).toHaveFocus();
        expect(statusRegion).toHaveTextContent(
          'Expanded cluster of 5 locations. Focus moved to 3 nearby locations, press Enter or Space to expand.'
        );

        // 3. Fallback to map container only when no child marker or sub-cluster mounts
        visibleParentSpy.mockReturnValue(null as any);
        const spaceFallbackEvent = new KeyboardEvent('keydown', {
          key: ' ',
          code: 'Space',
          cancelable: true,
          bubbles: true,
        });

        act(() => {
          addedClusterGroup.fire('clusterkeydown', {
            layer: mockClusterZoom,
            originalEvent: spaceFallbackEvent,
          });
        });

        expect(mapContainer).toHaveFocus();
        expect(statusRegion).toHaveTextContent('Expanded cluster of 5 locations.');

        visibleParentSpy.mockRestore();
        unmount();
      } finally {
        typedMockMap.getContainer = originalGetContainer;
        mapContainer.remove();
        restore();
      }
    });
  });
});
