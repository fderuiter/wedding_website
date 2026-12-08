import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import RegistryPage from '../index';
import { useRegistry } from '../../hooks/useRegistry';

jest.mock('../../hooks/useRegistry');

const mockUseRegistry = useRegistry as jest.MockedFunction<typeof useRegistry>;

describe('RegistryPage', () => {
  const defaultMockState = {
    items: [],
    isLoading: false,
    error: null,
    refetch: jest.fn(),
    filters: {
      category: 'all',
      priceRange: { min: 0, max: 1000 },
      showPurchased: false,
      sortOrder: 'price-asc',
    },
    setFilters: jest.fn(),
    filteredItems: [],
    visibleItems: [],
    categories: [],
    minPrice: 0,
    maxPrice: 1000,
    categoryFilter: [],
    setCategoryFilter: jest.fn(),
    priceRange: [0, 1000] as [number, number],
    setPriceRange: jest.fn(),
    showGroupGiftsOnly: false,
    setShowGroupGiftsOnly: jest.fn(),
    showAvailableOnly: false,
    setShowAvailableOnly: jest.fn(),
    searchQuery: '',
    setSearchQuery: jest.fn(),
    giftTypeFilter: 'ALL' as const,
    setGiftTypeFilter: jest.fn(),
    sortOption: 'default',
    setSortOption: jest.fn(),
    handleClearFilters: jest.fn(),
    selectedItem: null,
    isModalOpen: false,
    setVisibleItemsCount: jest.fn(),
    isAdmin: false,
    handleCardClick: jest.fn(),
    handleCloseModal: jest.fn(),
    handleEdit: jest.fn(),
    handleDelete: jest.fn(),
    handleContribute: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockUseRegistry.mockReturnValue(defaultMockState as any);
  });

  it('renders the main heading and compact collapsed filter bar without placing static h1 in Tab order', () => {
    render(<RegistryPage />);
    const mainHeading = screen.getByRole('heading', { level: 1, name: /wedding registry/i });
    expect(mainHeading).toBeInTheDocument();
    expect(mainHeading).not.toHaveAttribute('tabIndex');

    // Compact row shows search, gift-type pills, and Filters toggle by default
    expect(screen.getByRole('textbox', { name: /search gifts/i })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: /filter by gift type/i })).toBeInTheDocument();

    const filtersToggle = screen.getByTestId('toggle-filters-button');
    expect(filtersToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('secondary-filters-panel')).not.toBeInTheDocument();

    // Expanding Filters reveals secondary controls including CategoryFilter
    fireEvent.click(filtersToggle);
    expect(filtersToggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('secondary-filters-panel')).toBeInTheDocument();
    expect(
      screen.getByRole('group', { name: 'Filter gifts by category' })
    ).toBeInTheDocument();
  });

  it('calls setGiftTypeFilter when gift-type quick filter pills are clicked and displays active secondary filter count', () => {
    const mockSetGiftTypeFilter = jest.fn();
    mockUseRegistry.mockReturnValue({
      ...defaultMockState,
      categoryFilter: ['Kitchen'],
      showAvailableOnly: true,
      setGiftTypeFilter: mockSetGiftTypeFilter,
    } as any);

    render(<RegistryPage />);

    const filtersToggle = screen.getByTestId('toggle-filters-button');
    expect(filtersToggle).toHaveTextContent('Filters');
    expect(filtersToggle).toHaveTextContent('2');

    fireEvent.click(screen.getByRole('button', { name: 'Physical' }));
    expect(mockSetGiftTypeFilter).toHaveBeenCalledWith('PHYSICAL');

    fireEvent.click(screen.getByRole('button', { name: 'Funds' }));
    expect(mockSetGiftTypeFilter).toHaveBeenCalledWith('FUND');
  });

  it('renders API error state with structured component and retry button', () => {
    const mockRefetch = jest.fn();
    mockUseRegistry.mockReturnValue({
      ...defaultMockState,
      error: new Error('Network Connection Error'),
      refetch: mockRefetch,
    } as any);

    render(<RegistryPage />);

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText(/unable to load registry/i)).toBeInTheDocument();
    expect(screen.getByText(/network connection error/i)).toBeInTheDocument();

    const retryButton = screen.getByRole('button', { name: /retry/i });
    fireEvent.click(retryButton);
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it('displays network fetch empty state when no items exist overall', () => {
    mockUseRegistry.mockReturnValue({
      ...defaultMockState,
      items: [],
      filteredItems: [],
      visibleItems: [],
    } as any);

    render(<RegistryPage />);

    expect(screen.getByText(/no gifts have been added to the registry yet/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /refresh registry/i })).toBeInTheDocument();
  });

  it('displays active filter zero-results empty state when items exist but filter returns empty', () => {
    mockUseRegistry.mockReturnValue({
      ...defaultMockState,
      items: [
        {
          id: '1',
          name: 'Coffee Maker',
          category: 'Kitchen',
          price: 150,
          amountContributed: 0,
          purchased: false,
          isGroupGift: false,
          contributors: [],
        },
      ],
      filteredItems: [],
      visibleItems: [],
    } as any);

    render(<RegistryPage />);

    expect(screen.getByText(/no gifts match the current filters/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /clear filters/i })).toBeInTheDocument();
  });

  it('renders search input control and handles typing', () => {
    const mockSetSearchQuery = jest.fn();
    mockUseRegistry.mockReturnValue({
      ...defaultMockState,
      setSearchQuery: mockSetSearchQuery,
    } as any);

    render(<RegistryPage />);

    const searchInput = screen.getByRole('textbox', { name: /search gifts/i });
    expect(searchInput).toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: 'espresso' } });
    expect(mockSetSearchQuery).toHaveBeenCalledWith('espresso');
  });

  it('renders sort select control and calls setSortOption on change', () => {
    const mockSetSortOption = jest.fn();
    mockUseRegistry.mockReturnValue({
      ...defaultMockState,
      setSortOption: mockSetSortOption,
    } as any);

    render(<RegistryPage />);

    fireEvent.click(screen.getByTestId('toggle-filters-button'));

    const sortSelect = screen.getByRole('combobox', { name: /sort gifts/i });
    expect(sortSelect).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Default' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Price: Low to High' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Price: High to Low' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Most Wanted' })).toBeInTheDocument();

    fireEvent.change(sortSelect, { target: { value: 'price-asc' } });
    expect(mockSetSortOption).toHaveBeenCalledWith('price-asc');
  });

  it('renders clear search button when searchQuery is non-empty and resets search query on click', () => {
    const mockSetSearchQuery = jest.fn();
    mockUseRegistry.mockReturnValue({
      ...defaultMockState,
      searchQuery: 'espresso',
      setSearchQuery: mockSetSearchQuery,
    } as any);

    render(<RegistryPage />);

    const clearButton = screen.getByRole('button', { name: /clear search query/i });
    expect(clearButton).toBeInTheDocument();

    fireEvent.click(clearButton);
    expect(mockSetSearchQuery).toHaveBeenCalledWith('');
  });

  it('calls handleClearFilters / setSearchQuery when Clear Filters button is clicked in empty state', () => {
    const mockSetSearchQuery = jest.fn();
    const mockHandleClearFilters = jest.fn();
    mockUseRegistry.mockReturnValue({
      ...defaultMockState,
      items: [
        {
          id: '1',
          name: 'Coffee Maker',
          category: 'Kitchen',
          price: 150,
          amountContributed: 0,
          purchased: false,
          isGroupGift: false,
          contributors: [],
        },
      ],
      filteredItems: [],
      visibleItems: [],
      searchQuery: 'nonexistent',
      setSearchQuery: mockSetSearchQuery,
      handleClearFilters: mockHandleClearFilters,
    } as any);

    render(<RegistryPage />);

    const clearFiltersBtns = screen.getAllByRole('button', { name: /clear filters/i });
    expect(clearFiltersBtns).toHaveLength(2);
    fireEvent.click(clearFiltersBtns[1]);

    expect(mockHandleClearFilters).toHaveBeenCalledTimes(1);
    expect(mockSetSearchQuery).toHaveBeenCalledWith('');
  });
});
