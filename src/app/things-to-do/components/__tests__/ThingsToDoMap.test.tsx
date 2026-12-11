import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import ThingsToDoMap, {
  calculateBoundsAndCentroid,
  createClusterMarkerIcon,
  createHotelMarkerIcon,
  createMapMarkerIcon,
  createVenueMarkerIcon,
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
    expect(clusterIcon.options.html).toContain('4 nearby locations');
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
});
