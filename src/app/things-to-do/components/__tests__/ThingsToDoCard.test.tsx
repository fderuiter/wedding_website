import { render, screen, fireEvent } from '@testing-library/react';
import { axe } from 'jest-axe';
import ThingsToDoCard from '../ThingsToDoCard';
import { AttractionDTO } from '@/features/attractions';

const mockAttraction: AttractionDTO = {
  id: 'test-1',
  name: 'Test Attraction',
  description: 'A great place to visit.',
  imageUrl: '/images/test.jpg',
  image: null,
  website: 'https://example.com',
  directions: 'https://maps.google.com',
  category: 'museum',
  latitude: 0.0,
  longitude: -92.4679,
  isVisible: true,
  isSample: false,
  createdAt: new Date(),
  updatedAt: new Date()
};

const mockHotelAttraction: AttractionDTO = {
  ...mockAttraction,
  id: 'hotel-1',
  name: 'Grand Hyatt Hotel',
  category: 'hotel',
  promoCode: 'WEDDING2026',
  roomRate: '$149/night',
  cutoffDate: 'October 15, 2026',
  bookingUrl: 'https://hyatt.example.com/booking',
  shuttleInfo: 'Shuttle leaves every 30 minutes',
};

describe('ThingsToDoCard', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('renders the attraction details correctly', () => {
    const { rerender } = render(<ThingsToDoCard attraction={mockAttraction} />);

    expect(screen.getByRole('heading', { level: 2, name: 'Test Attraction' })).toBeInTheDocument();
    expect(screen.getByTestId('attraction-category-badge')).toHaveTextContent('Museum');
    expect(screen.getByText('A great place to visit.')).toBeInTheDocument();
    expect(screen.getByAltText('Test Attraction')).toBeInTheDocument();

    rerender(<ThingsToDoCard attraction={mockAttraction} headingLevel="h3" layout="horizontal" />);
    expect(screen.getByRole('heading', { level: 3, name: 'Test Attraction' })).toBeInTheDocument();
    expect(screen.getByRole('article')).toHaveClass('sm:flex-row');
  });

  it('has correct links for website and directions', () => {
    const { container } = render(<ThingsToDoCard attraction={mockAttraction} />);

    expect(container.querySelector('article')).toBeInTheDocument();

    const websiteLink = screen.getByRole('link', {
      name: 'Website for Test Attraction (opens in a new tab)',
    });
    expect(websiteLink).toHaveAttribute('href', 'https://example.com');
    expect(websiteLink).toHaveAttribute('target', '_blank');

    const directionsLink = screen.getByRole('link', {
      name: 'Directions for Test Attraction (opens in a new tab)',
    });
    expect(directionsLink).toHaveAttribute('href', 'https://maps.google.com');
    expect(directionsLink).toHaveAttribute('target', '_blank');
  });

  it('renders a placeholder image if no image is provided', () => {
    const attractionWithoutImage = { ...mockAttraction, image: null, imageUrl: '' };
    render(<ThingsToDoCard attraction={attractionWithoutImage} />);
    const image = screen.getByAltText('Test Attraction') as HTMLImageElement;
    expect(image.src).toContain('/images/placeholder.png');
  });

  it('renders active hotel block metadata when cutoff date has not passed', async () => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask'],
      now: new Date('2026-10-15T20:00:00.000Z'),
    });

    const { container } = render(
      <ThingsToDoCard attraction={mockHotelAttraction} timezone="America/Los_Angeles" />
    );

    expect(
      await axe(container, { rules: { 'label-content-name-mismatch': { enabled: true } } })
    ).toHaveNoViolations();

    expect(screen.getByText('Grand Hyatt Hotel')).toBeInTheDocument();
    expect(screen.getByText('$149/night')).toBeInTheDocument();
    expect(screen.getByText('WEDDING2026')).toBeInTheDocument();
    expect(screen.getByText('October 15, 2026')).toBeInTheDocument();
    expect(screen.queryByTestId('hotel-cutoff-expired-banner')).not.toBeInTheDocument();
    expect(screen.getByText('Shuttle leaves every 30 minutes')).toBeInTheDocument();

    const bookBtn = screen.getByRole('link', {
      name: 'Book Hotel Block for Grand Hyatt Hotel (opens in a new tab)',
    });
    expect(bookBtn).toHaveAttribute('href', 'https://hyatt.example.com/booking');
    expect(bookBtn).toHaveAttribute('target', '_blank');
  });

  it('renders expired warning banner and secondary standard rates link after cutoff passes', async () => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask'],
      now: new Date('2026-10-16T07:00:00.000Z'),
    });

    const isoCutoffHotel: AttractionDTO = {
      ...mockHotelAttraction,
      cutoffDate: '2026-10-15',
    };

    const { container } = render(
      <ThingsToDoCard attraction={isoCutoffHotel} timezone="America/Los_Angeles" />
    );

    expect(
      await axe(container, { rules: { 'label-content-name-mismatch': { enabled: true } } })
    ).toHaveNoViolations();

    const alertBanner = screen.getByRole('alert');
    expect(alertBanner).toHaveTextContent('Room block expired on October 15, 2026');
    expect(screen.queryByText(/Cutoff Date:/i)).not.toBeInTheDocument();

    expect(
      screen.queryByRole('link', {
        name: 'Book Hotel Block for Grand Hyatt Hotel (opens in a new tab)',
      })
    ).not.toBeInTheDocument();

    const secondaryBtn = screen.getByRole('link', {
      name: 'Check Standard Rates (Block Expired) for Grand Hyatt Hotel (opens in a new tab)',
    });
    expect(secondaryBtn).toHaveAttribute('href', 'https://hyatt.example.com/booking');
    expect(secondaryBtn).toHaveAttribute('target', '_blank');
  });

  it('preserves raw text without expired warning for unparseable legacy cutoff strings', () => {
    jest.useFakeTimers().setSystemTime(new Date('2030-01-01T00:00:00.000Z'));

    const legacyHotel: AttractionDTO = {
      ...mockHotelAttraction,
      cutoffDate: 'Book 30 days prior',
    };

    render(<ThingsToDoCard attraction={legacyHotel} timezone="America/Los_Angeles" />);

    expect(screen.getByText('Book 30 days prior')).toBeInTheDocument();
    expect(screen.queryByTestId('hotel-cutoff-expired-banner')).not.toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: 'Book Hotel Block for Grand Hyatt Hotel (opens in a new tab)',
      })
    ).toBeInTheDocument();
  });

  it('handles promo code copy interaction', async () => {
    const writeTextMock = jest.fn().mockResolvedValue(undefined);
    Object.assign(navigator, {
      clipboard: {
        writeText: writeTextMock,
      },
    });

    render(<ThingsToDoCard attraction={mockHotelAttraction} />);

    const copyBtn = screen.getByRole('button', {
      name: 'Copy Code: copy promo code WEDDING2026 for Grand Hyatt Hotel',
    });
    expect(copyBtn).toBeInTheDocument();

    fireEvent.click(copyBtn);

    expect(writeTextMock).toHaveBeenCalledWith('WEDDING2026');
    expect(await screen.findByText('Copied!')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Promo code WEDDING2026 copied to clipboard.'
    );
  });

  it('omits booking link when bookingUrl contains an unsafe protocol', () => {
    const maliciousAttraction: AttractionDTO = {
      ...mockHotelAttraction,
      bookingUrl: 'javascript:alert("xss")',
    };

    render(<ThingsToDoCard attraction={maliciousAttraction} />);

    expect(screen.queryByText('Book Hotel Block')).not.toBeInTheDocument();
  });

  it('renders fallback Google Maps directions link when directions is missing but coordinates exist', () => {
    const fallbackAttraction: AttractionDTO = {
      ...mockAttraction,
      directions: '',
      latitude: 45.0,
      longitude: -90.0,
    };

    render(<ThingsToDoCard attraction={fallbackAttraction} />);

    const directionsLink = screen.getByText('Directions').closest('a');
    expect(directionsLink).toHaveAttribute(
      'href',
      'https://www.google.com/maps/dir/?api=1&destination=45,-90'
    );
    expect(directionsLink).toHaveAttribute('target', '_blank');
  });

  it('renders fallback Google Maps directions link when custom directions is invalid but coordinates exist', () => {
    const invalidDirectionsAttraction: AttractionDTO = {
      ...mockAttraction,
      directions: 'javascript:alert(1)',
      latitude: 45.0,
      longitude: -90.0,
    };

    render(<ThingsToDoCard attraction={invalidDirectionsAttraction} />);

    const directionsLink = screen.getByText('Directions').closest('a');
    expect(directionsLink).toHaveAttribute(
      'href',
      'https://www.google.com/maps/dir/?api=1&destination=45,-90'
    );
  });

  it('omits directions link when directions is empty and coordinates are (0, 0)', () => {
    const noDirectionsAttraction: AttractionDTO = {
      ...mockAttraction,
      directions: '',
      latitude: 0,
      longitude: 0,
    };

    render(<ThingsToDoCard attraction={noDirectionsAttraction} />);

    expect(screen.queryByText('Directions')).not.toBeInTheDocument();
  });

  it('displays distance from venue when both venue and attraction have valid non-zero coordinates', () => {
    const hotelWithCoords: AttractionDTO = {
      ...mockHotelAttraction,
      latitude: 41.8998,
      longitude: -87.6233,
    };

    const { rerender } = render(
      <ThingsToDoCard
        attraction={hotelWithCoords}
        venueCoords={{ latitude: 41.8796, longitude: -87.6237 }}
      />
    );

    expect(screen.getByTestId('venue-distance-badge')).toHaveTextContent('1.4 mi from venue');

    // Hides badge when venue coordinates are (0, 0)
    rerender(
      <ThingsToDoCard
        attraction={hotelWithCoords}
        venueCoords={{ latitude: 0, longitude: 0 }}
      />
    );
    expect(screen.queryByTestId('venue-distance-badge')).not.toBeInTheDocument();
  });

  it('renders Show on map button when valid coordinates exist, applies selected ring, and passes axe checks', async () => {
    const onShowOnMap = jest.fn();
    const mappedAttraction: AttractionDTO = {
      ...mockAttraction,
      id: 'mapped-1',
      latitude: 38.4042,
      longitude: -122.3644,
    };

    const { container, rerender } = render(
      <ThingsToDoCard
        attraction={mappedAttraction}
        isSelected
        onShowOnMap={onShowOnMap}
      />
    );

    const article = screen.getByRole('article');
    expect(article).toHaveAttribute('id', 'attraction-card-mapped-1');
    expect(article).toHaveAttribute('data-selected', 'true');
    expect(article).toHaveClass('border-primary', 'ring-2');

    const showOnMapBtn = screen.getByRole('button', {
      name: 'Show on map for Test Attraction',
    });
    expect(showOnMapBtn).toBeInTheDocument();
    fireEvent.click(showOnMapBtn);
    expect(onShowOnMap).toHaveBeenCalledWith('mapped-1');

    expect(
      await axe(container, { rules: { 'label-content-name-mismatch': { enabled: true } } })
    ).toHaveNoViolations();

    // Hides Show on map when coordinates are invalid (0, 0)
    rerender(
      <ThingsToDoCard
        attraction={{ ...mappedAttraction, latitude: 0, longitude: 0 }}
        onShowOnMap={onShowOnMap}
      />
    );
    expect(screen.queryByRole('button', { name: /Show on map/i })).not.toBeInTheDocument();
  });

  it('renders article with tabIndex=-1 and focus-visible ring so View card can focus it programmatically', async () => {
    const { container } = render(<ThingsToDoCard attraction={mockAttraction} />);

    const article = screen.getByRole('article');
    expect(article).toHaveAttribute('tabindex', '-1');
    expect(article).toHaveClass('focus:outline-none', 'focus-visible:ring-2');

    article.focus({ preventScroll: true });
    expect(article).toHaveFocus();

    expect(
      await axe(container, { rules: { 'label-content-name-mismatch': { enabled: true } } })
    ).toHaveNoViolations();
  });
});
