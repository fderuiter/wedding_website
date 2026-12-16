import fs from 'fs';
import path from 'path';
import React from 'react';
import { render, screen, fireEvent, within, act, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import RegistryItemCard from '../../components/RegistryItemCard';
import { ClaimFulfillmentHub } from '../../components/ClaimFulfillmentHub';
import RegistryPage from '../index';
import { useRegistry } from '../../hooks/useRegistry';
import { RegistryItem } from '../../types';
import { createMockMedia } from '@/testing/factories/mediaFactory';
import { createMockRegistryItem } from '@/testing/factories/registryFactory';
import { recordStoredSessionClaimHold } from '../../lib/claimHubStorage';

type ModalDynamicKey = 'RegistryItemCard' | 'ClaimFulfillmentHub';

type DynamicBoundaryState = {
  loader?: () => Promise<unknown>;
  options?: { ssr?: boolean; loading?: () => React.ReactNode };
  deferLoad: boolean;
  mountCount: number;
};

type RegistryDynamicTestState = Record<ModalDynamicKey, DynamicBoundaryState>;

function getRegistryDynamicTestState(): RegistryDynamicTestState {
  const g = globalThis as typeof globalThis & {
    __registryDynamicTestState?: RegistryDynamicTestState;
  };
  if (!g.__registryDynamicTestState) {
    g.__registryDynamicTestState = {
      RegistryItemCard: { deferLoad: false, mountCount: 0 },
      ClaimFulfillmentHub: { deferLoad: false, mountCount: 0 },
    };
  }
  return g.__registryDynamicTestState;
}

jest.mock('next/dynamic', () => {
  const actualDynamic = jest.requireActual<{
    default: (
      loader: () => Promise<unknown>,
      options?: { ssr?: boolean; loading?: () => React.ReactNode }
    ) => React.ComponentType<Record<string, unknown>>;
  }>('next/dynamic');

  return {
    __esModule: true,
    default: (
      loader: () => Promise<unknown>,
      options?: { ssr?: boolean; loading?: () => React.ReactNode }
    ) => {
      const source = loader.toString();
      if (source.includes('RegistryItemCard')) {
        const entry = getRegistryDynamicTestState().RegistryItemCard;
        entry.loader = loader;
        entry.options = options;
        return function MockDynamicRegistryItemCard(
          props: React.ComponentProps<typeof RegistryItemCard>
        ) {
          const current = getRegistryDynamicTestState().RegistryItemCard;
          current.mountCount += 1;
          if (current.deferLoad) {
            return <>{options?.loading ? options.loading() : null}</>;
          }
          return <RegistryItemCard {...props} />;
        };
      }
      if (source.includes('ClaimFulfillmentHub')) {
        const entry = getRegistryDynamicTestState().ClaimFulfillmentHub;
        entry.loader = loader;
        entry.options = options;
        return function MockDynamicClaimFulfillmentHub(
          props: React.ComponentProps<typeof ClaimFulfillmentHub>
        ) {
          const current = getRegistryDynamicTestState().ClaimFulfillmentHub;
          current.mountCount += 1;
          if (current.deferLoad) {
            return <>{options?.loading ? options.loading() : null}</>;
          }
          return <ClaimFulfillmentHub {...props} />;
        };
      }
      return actualDynamic.default(loader, options);
    },
  };
});

// Mock useRegistry hook
jest.mock('../../hooks/useRegistry', () => ({
  useRegistry: jest.fn(),
}));

describe('RegistryPage Dialog integration', () => {
  const mockItem: RegistryItem = createMockRegistryItem({
    id: 'item-101',
    name: 'KitchenAid Stand Mixer',
    description: 'Professional 5-quart stand mixer in artisan red.',
    price: 350,
    category: 'Kitchen',
    isGroupGift: false,
    purchased: false,
    amountContributed: 0,
    contributors: [],
    image: createMockMedia({
      id: 'img-1',
      url: '/images/stand-mixer.jpg',
      altText: 'KitchenAid Stand Mixer',
      isDecorative: false,
    }),
  });

  const mockHandleCloseModal = jest.fn();
  const mockHandleContribute = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    window.sessionStorage.clear();
    const dynamicState = getRegistryDynamicTestState();
    dynamicState.RegistryItemCard.deferLoad = false;
    dynamicState.RegistryItemCard.mountCount = 0;
    dynamicState.ClaimFulfillmentHub.deferLoad = false;
    dynamicState.ClaimFulfillmentHub.mountCount = 0;
  });

  test('renders registry contribution modal using Dialog with role="dialog", aria-modal="true", and matching accessible name', () => {
    (useRegistry as jest.Mock).mockReturnValue({
      items: [mockItem],
      isLoading: false,
      error: null,
      refetch: jest.fn(),
      selectedItem: mockItem,
      isModalOpen: true,
      setVisibleItemsCount: jest.fn(),
      isAdmin: false,
      filteredItems: [mockItem],
      visibleItems: [mockItem],
      categories: ['Kitchen'],
      minPrice: 0,
      maxPrice: 500,
      categoryFilter: 'All',
      setCategoryFilter: jest.fn(),
      priceRange: [0, 500],
      setPriceRange: jest.fn(),
      showGroupGiftsOnly: false,
      setShowGroupGiftsOnly: jest.fn(),
      showAvailableOnly: false,
      setShowAvailableOnly: jest.fn(),
      searchQuery: '',
      setSearchQuery: jest.fn(),
      sortOption: 'recommended',
      setSortOption: jest.fn(),
      handleClearFilters: jest.fn(),
      handleCardClick: jest.fn(),
      handleCloseModal: mockHandleCloseModal,
      handleEdit: jest.fn(),
      handleDelete: jest.fn(),
      handleContribute: mockHandleContribute,
    });

    render(<RegistryPage />);

    // Check that role="dialog" is exposed with aria-modal="true"
    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    // Check that the accessible name matches the gift item title
    expect(screen.getByRole('dialog', { name: 'KitchenAid Stand Mixer' })).toBeInTheDocument();

    // Verify aria-labelledby points to the h2 heading inside RegistryItemCard
    const labelledBy = dialog.getAttribute('aria-labelledby');
    expect(labelledBy).toBe('registry-item-title-item-101');

    const heading = within(dialog).getByRole('heading', { level: 2 });
    expect(heading).toHaveAttribute('id', 'registry-item-title-item-101');
    expect(heading).toHaveTextContent('KitchenAid Stand Mixer');
  });

  test('closes dialog on Escape key and triggers handleCloseModal', () => {
    (useRegistry as jest.Mock).mockReturnValue({
      items: [mockItem],
      isLoading: false,
      error: null,
      refetch: jest.fn(),
      selectedItem: mockItem,
      isModalOpen: true,
      setVisibleItemsCount: jest.fn(),
      isAdmin: false,
      filteredItems: [mockItem],
      visibleItems: [mockItem],
      categories: ['Kitchen'],
      minPrice: 0,
      maxPrice: 500,
      categoryFilter: 'All',
      setCategoryFilter: jest.fn(),
      priceRange: [0, 500],
      setPriceRange: jest.fn(),
      showGroupGiftsOnly: false,
      setShowGroupGiftsOnly: jest.fn(),
      showAvailableOnly: false,
      setShowAvailableOnly: jest.fn(),
      searchQuery: '',
      setSearchQuery: jest.fn(),
      sortOption: 'recommended',
      setSortOption: jest.fn(),
      handleClearFilters: jest.fn(),
      handleCardClick: jest.fn(),
      handleCloseModal: mockHandleCloseModal,
      handleEdit: jest.fn(),
      handleDelete: jest.fn(),
      handleContribute: mockHandleContribute,
    });

    render(<RegistryPage />);

    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // Press Escape
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
    expect(mockHandleCloseModal).toHaveBeenCalledTimes(1);
  });

  test('traps keyboard Tab navigation inside the registry modal', () => {
    (useRegistry as jest.Mock).mockReturnValue({
      items: [mockItem],
      isLoading: false,
      error: null,
      refetch: jest.fn(),
      selectedItem: mockItem,
      isModalOpen: true,
      setVisibleItemsCount: jest.fn(),
      isAdmin: false,
      filteredItems: [mockItem],
      visibleItems: [mockItem],
      categories: ['Kitchen'],
      minPrice: 0,
      maxPrice: 500,
      categoryFilter: 'All',
      setCategoryFilter: jest.fn(),
      priceRange: [0, 500],
      setPriceRange: jest.fn(),
      showGroupGiftsOnly: false,
      setShowGroupGiftsOnly: jest.fn(),
      showAvailableOnly: false,
      setShowAvailableOnly: jest.fn(),
      searchQuery: '',
      setSearchQuery: jest.fn(),
      sortOption: 'recommended',
      setSortOption: jest.fn(),
      handleClearFilters: jest.fn(),
      handleCardClick: jest.fn(),
      handleCloseModal: mockHandleCloseModal,
      handleEdit: jest.fn(),
      handleDelete: jest.fn(),
      handleContribute: mockHandleContribute,
    });

    render(<RegistryPage />);

    const dialog = screen.getByRole('dialog');
    const closeBtn = within(dialog).getByRole('button', { name: /close modal/i });
    const nameInput = within(dialog).getByLabelText(/your name/i);
    const submitBtn = within(dialog).getByRole('button', { name: /claim gift/i });

    // Initial focus on first focusable element (close button)
    expect(closeBtn).toHaveFocus();

    // Tab through inputs
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    nameInput.focus();
    expect(nameInput).toHaveFocus();

    // Tab to last focusable element (submit button)
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    submitBtn.focus();
    expect(submitBtn).toHaveFocus();

    // Tab from last element wraps to first element (close button)
    fireEvent.keyDown(submitBtn, { key: 'Tab' });
    expect(closeBtn).toHaveFocus();

    // Shift+Tab from first element wraps to last element (submit button)
    fireEvent.keyDown(closeBtn, { key: 'Tab', shiftKey: true });
    expect(submitBtn).toHaveFocus();
  });

  test('progressively reveals gifts past 20 via scroll sentinel and Load More button and transfers focus to counter', () => {
    jest.useFakeTimers();

    let intersectionCallback: IntersectionObserverCallback | null = null;
    const originalIntersectionObserver = global.IntersectionObserver;
    global.IntersectionObserver = jest.fn((cb: IntersectionObserverCallback) => {
      intersectionCallback = cb;
      return {
        observe: jest.fn(),
        unobserve: jest.fn(),
        disconnect: jest.fn(),
        takeRecords: jest.fn(() => []),
        root: null,
        rootMargin: '0px',
        thresholds: [0],
      };
    }) as unknown as typeof IntersectionObserver;

    const thirtyItems: RegistryItem[] = Array.from({ length: 30 }, (_, idx) =>
      createMockRegistryItem({
        id: `item-${idx + 1}`,
        name: `Gift Item ${idx + 1}`,
        description: `Description ${idx + 1}`,
        price: (idx + 1) * 10,
        category: 'Home',
        isGroupGift: false,
        purchased: false,
        amountContributed: 0,
        contributors: [],
        image: createMockMedia({
          id: `img-${idx + 1}`,
          url: '/images/stand-mixer.jpg',
          altText: `Gift Item ${idx + 1}`,
          isDecorative: false,
        }),
      })
    );

    function StatefulRegistryHarness() {
      const [visibleCount, setVisibleCount] = React.useState(12);
      (useRegistry as jest.Mock).mockReturnValue({
        items: thirtyItems,
        isLoading: false,
        error: null,
        refetch: jest.fn(),
        selectedItem: null,
        isModalOpen: false,
        visibleItemsCount: visibleCount,
        setVisibleItemsCount: setVisibleCount,
        isAdmin: false,
        filteredItems: thirtyItems,
        visibleItems: thirtyItems.slice(0, visibleCount),
        categories: ['Home'],
        minPrice: 10,
        maxPrice: 300,
        categoryFilter: [],
        setCategoryFilter: jest.fn(),
        priceRange: [10, 300],
        setPriceRange: jest.fn(),
        showGroupGiftsOnly: false,
        setShowGroupGiftsOnly: jest.fn(),
        showAvailableOnly: false,
        setShowAvailableOnly: jest.fn(),
        searchQuery: '',
        setSearchQuery: jest.fn(),
        sortOption: 'default',
        setSortOption: jest.fn(),
        handleClearFilters: jest.fn(),
        handleCardClick: jest.fn(),
        handleCloseModal: mockHandleCloseModal,
        handleEdit: jest.fn(),
        handleDelete: jest.fn(),
        handleContribute: mockHandleContribute,
      });
      return <RegistryPage />;
    }

    try {
      render(<StatefulRegistryHarness />);

      expect(screen.getAllByText('Showing 12 of 30 gifts').length).toBeGreaterThan(0);

      // Load batch 1 via scroll sentinel: 12 -> 20
      React.act(() => {
        intersectionCallback?.(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      });
      React.act(() => {
        jest.advanceTimersByTime(500);
      });
      expect(screen.getAllByText('Showing 20 of 30 gifts').length).toBeGreaterThan(0);

      // Load batch 2 via Load More button: 20 -> 28 (past 20!)
      const loadMoreBtn2 = screen.getByRole('button', { name: /load more/i });
      loadMoreBtn2.focus();
      fireEvent.click(loadMoreBtn2);
      React.act(() => {
        jest.advanceTimersByTime(500);
      });
      expect(screen.getAllByText('Showing 28 of 30 gifts').length).toBeGreaterThan(0);

      // Final batch: 28 -> 30; Load More unmounts and focus transfers to counter paragraph
      const loadMoreBtn3 = screen.getByRole('button', { name: /load more/i });
      loadMoreBtn3.focus();
      fireEvent.click(loadMoreBtn3);
      React.act(() => {
        jest.advanceTimersByTime(500);
      });

      expect(screen.queryByRole('button', { name: /load more/i })).not.toBeInTheDocument();
      const focusableCounter = screen.getByText('Showing 30 of 30 gifts');
      expect(focusableCounter.tagName).toBe('P');
      expect(focusableCounter).not.toHaveAttribute('aria-hidden');
      expect(screen.getByText('Gift Item 30')).toBeInTheDocument();
      expect(focusableCounter).toHaveFocus();
      // LiveStatusRegion suppresses duplicate announcement when focus hands off to the visible counter
      expect(screen.getByTestId('registry-pagination-live-status')).toHaveTextContent('');
    } finally {
      global.IntersectionObserver = originalIntersectionObserver;
      jest.useRealTimers();
    }
  });

  test('positions sticky filter bar below fixed Navbar (var(--header-h)) and exposes inline Clear Filters button when filters or sort are active', () => {
    const mockClearFilters = jest.fn();
    const baseState = {
      items: [mockItem],
      isLoading: false,
      error: null,
      refetch: jest.fn(),
      selectedItem: null,
      isModalOpen: false,
      visibleItemsCount: 12,
      setVisibleItemsCount: jest.fn(),
      isAdmin: false,
      filteredItems: [mockItem],
      visibleItems: [mockItem],
      categories: ['Kitchen'],
      minPrice: 0,
      maxPrice: 500,
      categoryFilter: [],
      setCategoryFilter: jest.fn(),
      priceRange: [0, 500] as [number, number],
      setPriceRange: jest.fn(),
      showGroupGiftsOnly: false,
      setShowGroupGiftsOnly: jest.fn(),
      showAvailableOnly: false,
      setShowAvailableOnly: jest.fn(),
      searchQuery: '',
      setSearchQuery: jest.fn(),
      sortOption: 'default' as const,
      setSortOption: jest.fn(),
      handleClearFilters: mockClearFilters,
      handleCardClick: jest.fn(),
      handleCloseModal: mockHandleCloseModal,
      handleEdit: jest.fn(),
      handleDelete: jest.fn(),
      handleContribute: mockHandleContribute,
    };

    (useRegistry as jest.Mock).mockReturnValue(baseState);
    const { rerender } = render(<RegistryPage />);

    const filterNav = screen.getByRole('navigation', { name: 'Registry Filters' });
    expect(filterNav).toHaveClass(
      'sticky',
      'top-[var(--header-h)]',
      'max-h-[calc(100dvh-var(--header-h,0px))]',
      'overflow-hidden',
      'flex',
      'flex-col'
    );
    expect(filterNav).toHaveStyle({
      top: 'var(--header-h)',
      maxHeight: 'calc(100dvh - var(--header-h, 0px))',
    });
    expect(filterNav).not.toHaveClass('top-0', 'top-16');
    expect(screen.queryByTestId('inline-clear-filters-button')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('toggle-filters-button'));
    const secondaryPanel = screen.getByTestId('secondary-filters-panel');
    expect(secondaryPanel).toHaveClass('flex', 'flex-col', 'flex-1', 'min-h-0');
    const scrollBody = screen.getByTestId('secondary-filters-scroll-body');
    expect(scrollBody).toHaveClass('flex-1', 'min-h-0', 'overflow-y-auto', 'overscroll-contain');
    const applyBtn = screen.getByTestId('apply-filters-button');
    expect(applyBtn).toBeInTheDocument();
    expect(scrollBody).not.toContainElement(applyBtn);
    fireEvent.click(applyBtn);
    expect(screen.queryByTestId('secondary-filters-panel')).not.toBeInTheDocument();

    (useRegistry as jest.Mock).mockReturnValue({
      ...baseState,
      showAvailableOnly: true,
    });
    rerender(<RegistryPage />);

    const inlineClearBtn = screen.getByTestId('inline-clear-filters-button');
    expect(inlineClearBtn).toHaveTextContent('Clear Filters');
    fireEvent.click(inlineClearBtn);
    expect(mockClearFilters).toHaveBeenCalledTimes(1);
  });

  test('omits tabindex on h1, removes aria-live from gift grid, keeps initial empty state silent, and announces filtered zero-result state politely', () => {
    const baseState = {
      items: [],
      isLoading: false,
      error: null,
      refetch: jest.fn(),
      selectedItem: null,
      isModalOpen: false,
      visibleItemsCount: 12,
      setVisibleItemsCount: jest.fn(),
      isAdmin: false,
      filteredItems: [],
      visibleItems: [],
      categories: ['Kitchen'],
      minPrice: 0,
      maxPrice: 500,
      categoryFilter: [],
      setCategoryFilter: jest.fn(),
      priceRange: [0, 500] as [number, number],
      setPriceRange: jest.fn(),
      showGroupGiftsOnly: false,
      setShowGroupGiftsOnly: jest.fn(),
      showAvailableOnly: false,
      setShowAvailableOnly: jest.fn(),
      searchQuery: '',
      setSearchQuery: jest.fn(),
      sortOption: 'default' as const,
      setSortOption: jest.fn(),
      handleClearFilters: jest.fn(),
      handleCardClick: jest.fn(),
      handleCloseModal: mockHandleCloseModal,
      handleEdit: jest.fn(),
      handleDelete: jest.fn(),
      handleContribute: mockHandleContribute,
    };

    // 1. Initial empty registry: live status region is silent on mount
    (useRegistry as jest.Mock).mockReturnValue(baseState);
    const { container, rerender } = render(<RegistryPage />);

    const h1 = screen.getByRole('heading', { level: 1, name: 'Wedding Registry' });
    expect(h1).not.toHaveAttribute('tabindex');
    const initialLiveStatus = screen.getByTestId('registry-pagination-live-status');
    expect(initialLiveStatus).toHaveAttribute('role', 'status');
    expect(initialLiveStatus).toHaveAttribute('aria-live', 'polite');
    expect(initialLiveStatus).toHaveTextContent('');

    // 2. Populated grid: gift card grid itself must NOT be an aria-live region
    (useRegistry as jest.Mock).mockReturnValue({
      ...baseState,
      items: [mockItem],
      filteredItems: [mockItem],
      visibleItems: [mockItem],
    });
    rerender(<RegistryPage />);

    const card = screen.getByTestId('registry-card');
    expect(card.closest('[aria-live]')).toBeNull();
    expect(container.querySelector('.sr-only[aria-live="polite"]')).toHaveTextContent(
      'Showing 1 of 1 gifts'
    );

    // 3. Zero-result filter state: announces politely via EmptyState role="status" and live counter
    (useRegistry as jest.Mock).mockReturnValue({
      ...baseState,
      items: [mockItem],
      filteredItems: [],
      visibleItems: [],
      searchQuery: 'nonexistent',
    });
    rerender(<RegistryPage />);

    const statusRegions = screen.getAllByRole('status');
    const emptyStatus = statusRegions.find((el) =>
      el.textContent?.includes('No gifts match the current filters.')
    );
    expect(emptyStatus).toBeDefined();
    expect(emptyStatus).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByTestId('registry-pagination-live-status')).toHaveTextContent(
      'Showing 0 of 0 gifts'
    );
  });

  test('loads RegistryItemCard dynamically with ssr: false, keeps accessible loading skeleton, and hands focus to mounted modal', async () => {
    const dynamicState = getRegistryDynamicTestState().RegistryItemCard;
    expect(dynamicState.options?.ssr).toBe(false);
    const loadedModule = (await dynamicState.loader?.()) as { default?: unknown } | undefined;
    expect(loadedModule?.default).toBe(RegistryItemCard);

    dynamicState.deferLoad = true;
    (useRegistry as jest.Mock).mockReturnValue({
      items: [mockItem],
      isLoading: false,
      error: null,
      refetch: jest.fn(),
      selectedItem: mockItem,
      isModalOpen: true,
      setVisibleItemsCount: jest.fn(),
      isAdmin: false,
      filteredItems: [mockItem],
      visibleItems: [mockItem],
      categories: ['Kitchen'],
      minPrice: 0,
      maxPrice: 500,
      categoryFilter: 'All',
      setCategoryFilter: jest.fn(),
      priceRange: [0, 500],
      setPriceRange: jest.fn(),
      showGroupGiftsOnly: false,
      setShowGroupGiftsOnly: jest.fn(),
      showAvailableOnly: false,
      setShowAvailableOnly: jest.fn(),
      searchQuery: '',
      setSearchQuery: jest.fn(),
      sortOption: 'recommended',
      setSortOption: jest.fn(),
      handleClearFilters: jest.fn(),
      handleCardClick: jest.fn(),
      handleCloseModal: mockHandleCloseModal,
      handleEdit: jest.fn(),
      handleDelete: jest.fn(),
      handleContribute: mockHandleContribute,
    });

    const { rerender } = render(<RegistryPage />);

    const dialog = screen.getByRole('dialog', { name: 'KitchenAid Stand Mixer' });
    expect(dialog).toHaveAttribute('aria-labelledby', 'registry-item-title-item-101');
    expect(within(dialog).getByTestId('registry-item-modal-loading')).toBeInTheDocument();
    expect(within(dialog).getByRole('status')).toHaveTextContent(/loading gift details/i);

    const loadingCloseBtn = within(dialog).getByRole('button', { name: /close modal/i });
    expect(loadingCloseBtn).toHaveFocus();

    // Escape closes the modal even while the chunk is still loading
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
    expect(mockHandleCloseModal).toHaveBeenCalledTimes(1);

    // Finish loading the RegistryItemCard chunk; useOverlay should recover focus into the mounted modal
    dynamicState.deferLoad = false;
    await act(async () => {
      rerender(<RegistryPage />);
    });

    expect(within(dialog).queryByTestId('registry-item-modal-loading')).not.toBeInTheDocument();
    const loadedCloseBtn = within(dialog).getByRole('button', { name: /close modal/i });
    expect(loadedCloseBtn).not.toBe(loadingCloseBtn);
    await waitFor(() => {
      expect(loadedCloseBtn).toHaveFocus();
    });
  });

  test('loads ClaimFulfillmentHub dynamically with ssr: false, renders loading skeleton, and hands focus on mount', async () => {
    const dynamicState = getRegistryDynamicTestState().ClaimFulfillmentHub;
    expect(dynamicState.options?.ssr).toBe(false);
    const loadedComponent = await dynamicState.loader?.();
    expect(loadedComponent).toBe(ClaimFulfillmentHub);

    recordStoredSessionClaimHold({
      confirmToken: 'tok-confirm-1',
      cancelToken: 'tok-cancel-1',
      itemId: 'item-101',
      itemName: 'KitchenAid Stand Mixer',
      amount: 350,
    });

    dynamicState.deferLoad = true;
    (useRegistry as jest.Mock).mockReturnValue({
      items: [mockItem],
      isLoading: false,
      error: null,
      refetch: jest.fn(),
      selectedItem: null,
      isModalOpen: false,
      setVisibleItemsCount: jest.fn(),
      isAdmin: false,
      filteredItems: [mockItem],
      visibleItems: [mockItem],
      categories: ['Kitchen'],
      minPrice: 0,
      maxPrice: 500,
      categoryFilter: 'All',
      setCategoryFilter: jest.fn(),
      priceRange: [0, 500],
      setPriceRange: jest.fn(),
      showGroupGiftsOnly: false,
      setShowGroupGiftsOnly: jest.fn(),
      showAvailableOnly: false,
      setShowAvailableOnly: jest.fn(),
      searchQuery: '',
      setSearchQuery: jest.fn(),
      sortOption: 'recommended',
      setSortOption: jest.fn(),
      handleClearFilters: jest.fn(),
      handleCardClick: jest.fn(),
      handleCloseModal: mockHandleCloseModal,
      handleEdit: jest.fn(),
      handleDelete: jest.fn(),
      handleContribute: mockHandleContribute,
    });

    const { rerender } = render(<RegistryPage />);

    const openHubBtn = screen.getByTestId('open-claim-hub-button');
    fireEvent.mouseEnter(openHubBtn);
    fireEvent.focus(openHubBtn);
    fireEvent.click(openHubBtn);

    const dialog = screen.getByRole('dialog', {
      name: /My Reserved Gifts & Fulfillment Hub/i,
    });
    expect(dialog).toHaveAttribute('aria-labelledby', 'registry-claim-hub-modal-title');
    expect(within(dialog).getByTestId('claim-hub-modal-loading')).toBeInTheDocument();
    expect(within(dialog).getByRole('status')).toHaveTextContent(/loading your reserved gifts/i);

    const loadingCloseBtn = within(dialog).getByRole('button', { name: /close modal/i });
    expect(loadingCloseBtn).toHaveFocus();

    // Finish loading ClaimFulfillmentHub; useOverlay should recover focus into the mounted modal
    dynamicState.deferLoad = false;
    await act(async () => {
      rerender(<RegistryPage />);
    });

    expect(within(dialog).queryByTestId('claim-hub-modal-loading')).not.toBeInTheDocument();
    const loadedCloseBtn = within(dialog).getByRole('button', { name: /close modal/i });
    expect(loadedCloseBtn).not.toBe(loadingCloseBtn);
    await waitFor(() => {
      expect(loadedCloseBtn).toHaveFocus();
    });

    // Escape closes the loaded ClaimFulfillmentHub dialog
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  test('keeps src/features/registry/pages/index.tsx free of static modal imports while preserving ClaimFulfillmentHub barrel export', () => {
    const rootDir = process.cwd();
    const registryPageSource = fs.readFileSync(
      path.join(rootDir, 'src/features/registry/pages/index.tsx'),
      'utf8'
    );

    expect(registryPageSource).toContain("import dynamic from 'next/dynamic'");
    expect(registryPageSource).toMatch(/ssr:\s*false/);

    const staticRuntimeImportSpecifiers = Array.from(
      registryPageSource.matchAll(/^\s*import\s+(?!type\b)[\s\S]*?\sfrom\s+['"]([^'"]+)['"]/gm),
      (match) => match[1]
    );

    for (const specifier of staticRuntimeImportSpecifiers) {
      expect(specifier).not.toContain('RegistryItemCard');
      expect(specifier).not.toContain('ClaimFulfillmentHub');
      expect(specifier).not.toContain('useRegistryContributionMachine');
      expect(specifier).not.toContain('ThemedQRCode');
      expect(specifier).not.toBe('@stripe/react-stripe-js');
      expect(specifier).not.toBe('qrcode.react');
    }

    const registryBarrelSource = fs.readFileSync(
      path.join(rootDir, 'src/features/registry/index.ts'),
      'utf8'
    );
    expect(registryBarrelSource).toContain(
      "export { ClaimFulfillmentHub } from './components/ClaimFulfillmentHub';"
    );
  });

  test('keeps loaded cards, external stores, and pagination footer mounted on next-page error, pauses VisibilitySentinel, and retries via fetchNextPage()', async () => {
    const mockFetchNextPage = jest.fn().mockResolvedValue({
      hasNextPage: true,
      loadedCount: 2,
      totalCount: 4,
    });
    const mockRefetch = jest.fn();

    let intersectionCallback: IntersectionObserverCallback | null = null;
    const originalIntersectionObserver = global.IntersectionObserver;
    const observeSpy = jest.fn();
    global.IntersectionObserver = jest.fn((cb: IntersectionObserverCallback) => {
      intersectionCallback = cb;
      return {
        observe: observeSpy,
        unobserve: jest.fn(),
        disconnect: jest.fn(),
        takeRecords: jest.fn(() => []),
        root: null,
        rootMargin: '0px',
        thresholds: [0],
      };
    }) as unknown as typeof IntersectionObserver;

    try {
      (useRegistry as jest.Mock).mockReturnValue({
        items: [mockItem],
        externalStores: [
          {
            id: 'store-1',
            name: 'Williams Sonoma',
            provider: 'williams_sonoma',
            url: 'https://www.williams-sonoma.com/registry/test',
            isVisible: true,
            isSample: false,
            displayOrder: 0,
          },
        ],
        isLoading: false,
        error: new Error('Page 2 failed'),
        isFetchNextPageError: true,
        isFetching: false,
        isPlaceholderData: false,
        isSearchDebouncing: false,
        refetch: mockRefetch,
        hasNextPage: true,
        isFetchingNextPage: false,
        fetchNextPage: mockFetchNextPage,
        totalCount: 4,
        totalCatalogCount: 4,
        hasShippingAddress: true,
        shippingAddress: {
          recipientName: 'Clara & Julian',
          addressLine1: '123 Maple St',
          city: 'Portland',
          state: 'OR',
          zip: '97205',
          country: 'USA',
        },
        selectedItem: null,
        isModalOpen: false,
        setVisibleItemsCount: jest.fn(),
        isAdmin: false,
        filteredItems: [mockItem],
        visibleItems: [mockItem],
        categories: ['Kitchen'],
        minPrice: 0,
        maxPrice: 500,
        categoryFilter: [],
        setCategoryFilter: jest.fn(),
        priceRange: [0, 500],
        setPriceRange: jest.fn(),
        showGroupGiftsOnly: false,
        setShowGroupGiftsOnly: jest.fn(),
        showAvailableOnly: false,
        setShowAvailableOnly: jest.fn(),
        searchQuery: '',
        setSearchQuery: jest.fn(),
        sortOption: 'default',
        setSortOption: jest.fn(),
        handleClearFilters: jest.fn(),
        handleCardClick: jest.fn(),
        handleCloseModal: mockHandleCloseModal,
        handleEdit: jest.fn(),
        handleDelete: jest.fn(),
        handleContribute: mockHandleContribute,
      });

      render(<RegistryPage />);

      // Full-page error must NOT wipe the grid
      expect(screen.queryByText('Unable to Load Registry')).not.toBeInTheDocument();
      // Loaded gift card and external store shipping card stay visible
      expect(screen.getByText('KitchenAid Stand Mixer')).toBeInTheDocument();
      expect(screen.getByTestId('store-only-shipping-card')).toBeInTheDocument();
      expect(screen.getAllByText('Showing 1 of 4 gifts').length).toBeGreaterThan(0);

      // Inline error banner appears inside pagination footer
      const inlineAlert = screen.getByTestId('registry-load-more-error');
      expect(inlineAlert).toHaveAttribute('role', 'alert');
      expect(inlineAlert).toHaveTextContent(/Could not load more gifts/i);

      // VisibilitySentinel is paused/unmounted so scroll does not trigger automatic retries
      expect(observeSpy).not.toHaveBeenCalled();
      expect(intersectionCallback).toBeNull();

      // Clicking Try Again calls fetchNextPage() and NOT refetch()
      const tryAgainBtn = within(inlineAlert).getByRole('button', { name: /try again/i });
      fireEvent.click(tryAgainBtn);
      await waitFor(() => expect(mockFetchNextPage).toHaveBeenCalledTimes(1));
      expect(mockRefetch).not.toHaveBeenCalled();
    } finally {
      global.IntersectionObserver = originalIntersectionObserver;
    }
  });

  test('renders full-page Unable to Load Registry alert when initial load fails with zero items', () => {
    const mockRefetch = jest.fn();
    (useRegistry as jest.Mock).mockReturnValue({
      items: [],
      externalStores: [],
      isLoading: false,
      error: new Error('Network unreachable'),
      isFetchNextPageError: false,
      isFetching: false,
      isPlaceholderData: false,
      isSearchDebouncing: false,
      refetch: mockRefetch,
      selectedItem: null,
      isModalOpen: false,
      setVisibleItemsCount: jest.fn(),
      isAdmin: false,
      filteredItems: [],
      visibleItems: [],
      categories: [],
      minPrice: 0,
      maxPrice: 1000,
      categoryFilter: [],
      setCategoryFilter: jest.fn(),
      priceRange: [0, 1000],
      setPriceRange: jest.fn(),
      showGroupGiftsOnly: false,
      setShowGroupGiftsOnly: jest.fn(),
      showAvailableOnly: false,
      setShowAvailableOnly: jest.fn(),
      searchQuery: '',
      setSearchQuery: jest.fn(),
      sortOption: 'default',
      setSortOption: jest.fn(),
      handleClearFilters: jest.fn(),
      handleCardClick: jest.fn(),
      handleCloseModal: mockHandleCloseModal,
      handleEdit: jest.fn(),
      handleDelete: jest.fn(),
      handleContribute: mockHandleContribute,
    });

    render(<RegistryPage />);

    expect(screen.getByRole('alert')).toHaveTextContent('Unable to Load Registry');
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  test('dims previous grid, shows Updating gifts indicator, suppresses EmptyState, and avoids announcing 0 of 0 during active filter refresh', () => {
    (useRegistry as jest.Mock).mockReturnValue({
      items: [mockItem],
      isLoading: false,
      error: null,
      isFetchNextPageError: false,
      isFetching: true,
      isPlaceholderData: true,
      isSearchDebouncing: false,
      refetch: jest.fn(),
      selectedItem: null,
      isModalOpen: false,
      setVisibleItemsCount: jest.fn(),
      isAdmin: false,
      filteredItems: [],
      visibleItems: [],
      categories: ['Kitchen'],
      minPrice: 0,
      maxPrice: 500,
      categoryFilter: [],
      setCategoryFilter: jest.fn(),
      priceRange: [0, 500],
      setPriceRange: jest.fn(),
      showGroupGiftsOnly: false,
      setShowGroupGiftsOnly: jest.fn(),
      showAvailableOnly: false,
      setShowAvailableOnly: jest.fn(),
      searchQuery: 'espresso',
      setSearchQuery: jest.fn(),
      sortOption: 'default',
      setSortOption: jest.fn(),
      handleClearFilters: jest.fn(),
      handleCardClick: jest.fn(),
      handleCloseModal: mockHandleCloseModal,
      handleEdit: jest.fn(),
      handleDelete: jest.fn(),
      handleContribute: mockHandleContribute,
    });

    render(<RegistryPage />);

    expect(screen.getByTestId('registry-filter-updating-status')).toHaveTextContent('Updating gifts...');
    const grid = screen.getByTestId('registry-gifts-grid');
    expect(grid).toHaveClass('opacity-60');
    expect(grid).toHaveAttribute('aria-busy', 'true');
    // Previous card remains visible while refreshing
    expect(screen.getByText('KitchenAid Stand Mixer')).toBeInTheDocument();
    // False EmptyState is suppressed
    expect(screen.queryByText(/No gifts match the current filters/i)).not.toBeInTheDocument();
    // LiveStatusRegion does NOT announce Showing 0 of 0 gifts
    expect(screen.getByTestId('registry-pagination-live-status')).not.toHaveTextContent(
      'Showing 0 of 0 gifts'
    );
    expect(screen.getByTestId('registry-pagination-live-status')).toHaveTextContent(
      'Updating gifts...'
    );
  });
});
