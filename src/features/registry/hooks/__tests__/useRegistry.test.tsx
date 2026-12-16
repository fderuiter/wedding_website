import { renderHook, act, waitFor, screen, fireEvent } from '@testing-library/react';
import { useRegistry } from '../useRegistry';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/ToastProvider';
import React from 'react';
import { RegistryItem, PaginatedRegistryItems } from '../../types';
import { checkAdminClient } from '@/core/auth/auth.client';
import { server } from '@/mocks/server';
import { http, HttpResponse } from 'msw';
import { createMockRegistryItem } from '@/testing/factories/registryFactory';
import { setStaticDemoRuntimeFlagForTests } from '@/lib/staticDemo/runtime';

// Mock next/navigation
const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
  }),
}));

// Mock admin check
jest.mock('@/core/auth/auth.client');
const mockedCheckAdminClient = checkAdminClient as jest.Mock;

// Mock window.confirm and window.alert
global.confirm = jest.fn(() => true);
global.alert = jest.fn();

const createTestQueryClient = () => new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
    },
  },
});

const wrapper = (client: QueryClient) => {
  const Wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>
      <ToastProvider>
        {children}
      </ToastProvider>
    </QueryClientProvider>
  );
  Wrapper.displayName = 'QueryClientWrapper';
  return Wrapper;
};

const mockItems: RegistryItem[] = [
  createMockRegistryItem({ id: '1', name: 'Coffee Maker', category: 'Category A', price: 100, purchased: false, isGroupGift: false, amountContributed: 0, contributors: [], description: 'Brews fresh espresso and filter coffee' }),
  createMockRegistryItem({ id: '2', name: 'Item 2', category: 'Category B', price: 200, purchased: true, isGroupGift: false, amountContributed: 0, contributors: [], purchaserName: 'John Doe', description: 'High-speed blender for smoothies' }),
  createMockRegistryItem({ id: '3', name: 'Item 3', category: 'Category A', price: 300, purchased: false, isGroupGift: true, amountContributed: 150, contributors: [], description: '' }),
];

describe('useRegistry', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    if (typeof window !== 'undefined') {
      window.history.replaceState({}, '', '/');
    }
    mockedCheckAdminClient.mockResolvedValue(false);
    queryClient = createTestQueryClient();
    
    // Default success handler for fetching items
    server.use(
      http.get('/api/registry/items', () => {
        return HttpResponse.json({ success: true, data: mockItems });
      })
    );
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should fetch registry items and return initial state', async () => {
    const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.items).toEqual(mockItems);
    expect(result.current.isAdmin).toBe(false);
  });

  it('should handle card click and open modal', async () => {
    const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const item = result.current.items[0];

    act(() => {
      result.current.handleCardClick(item);
    });

    expect(result.current.selectedItem).toEqual(item);
    expect(result.current.isModalOpen).toBe(true);
  });

  it('should open modal in read-only mode for purchased item', async () => {
    const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const item = result.current.items[1];

    act(() => {
      result.current.handleCardClick(item);
    });

    expect(result.current.selectedItem).toEqual(item);
    expect(result.current.isModalOpen).toBe(true);
  });

  it('should handle modal close', async () => {
    const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.handleCardClick(result.current.items[0]);
    });

    expect(result.current.isModalOpen).toBe(true);

    act(() => {
      result.current.handleCloseModal();
    });

    expect(result.current.isModalOpen).toBe(false);
    expect(result.current.selectedItem).toBeNull();
  });

  it('should handle edit', async () => {
    const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.handleEdit('1');
    });

    expect(mockPush).toHaveBeenCalledWith('/registry/edit-item/1');

    setStaticDemoRuntimeFlagForTests(true);
    try {
      act(() => {
        result.current.handleEdit('demo-custom-item-7');
      });
      expect(mockPush).toHaveBeenCalledWith('/registry/edit-item/fallback?id=demo-custom-item-7');
    } finally {
      setStaticDemoRuntimeFlagForTests(null);
    }
  });

  it('should handle delete', async () => {
    let deleteCalled = false;
    server.use(
      http.delete('/api/registry/items/1', () => {
        deleteCalled = true;
        return HttpResponse.json({ success: true });
      })
    );

    const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.handleDelete('1');
    });

    const confirmButton = await screen.findByRole('button', { name: 'Confirm' });
    
    await act(async () => {
      fireEvent.click(confirmButton);
    });

    await waitFor(() => {
      expect(deleteCalled).toBe(true);
    });
  });

  it('should handle contribution and keep optimistic update when response has no id', async () => {
    let contributeBody = null;
    server.use(
      http.post('/api/registry/contribute', async ({ request }) => {
        contributeBody = await request.json();
        return HttpResponse.json({ success: true });
      })
    );

    const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.handleCardClick(result.current.items[0]);
    });
    expect(result.current.isModalOpen).toBe(true);

    await act(async () => {
      await result.current.handleContribute('1', 'Jane Doe', 100);
    });

    expect(contributeBody).toEqual({ itemId: '1', purchaserName: 'Jane Doe', amount: 100 });
    expect(result.current.isModalOpen).toBe(true);
    expect(result.current.selectedItem?.purchased).toBe(true);
    expect(result.current.items.find(i => i.id === '1')?.purchased).toBe(true);
  });

  it('should synchronize PaginatedRegistryItems cache entries and keep modal open after handleContribute', async () => {
    const paginatedPage1: PaginatedRegistryItems = {
      items: mockItems.map(item => ({ ...item })),
      total: 4,
      page: 1,
      limit: 20,
      totalPages: 2,
    };
    const secondaryCacheKey = ['registry-items', 1, 20, 'Category A', 0, 1000] as const;
    queryClient.setQueryData<PaginatedRegistryItems>(secondaryCacheKey, {
      items: [mockItems[0], mockItems[2]].map(item => ({ ...item })),
      total: 2,
      page: 1,
      limit: 20,
      totalPages: 1,
    });

    const serverUpdatedItem: RegistryItem = {
      ...mockItems[0],
      purchased: true,
      purchaserName: 'J*** D***',
    };
    let hasContributed = false;

    server.use(
      http.get('/api/registry/items', () => {
        return HttpResponse.json({
          ...paginatedPage1,
          items: hasContributed
            ? [serverUpdatedItem, ...paginatedPage1.items.slice(1)]
            : paginatedPage1.items,
        });
      }),
      http.post('/api/registry/contribute', () => {
        hasContributed = true;
        return HttpResponse.json(serverUpdatedItem);
      })
    );

    const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.setShowAvailableOnly(true);
      result.current.handleCardClick(result.current.items[0]);
    });

    expect(result.current.isModalOpen).toBe(true);
    expect(result.current.selectedItem?.id).toBe('1');

    await act(async () => {
      await result.current.handleContribute('1', 'Jane Doe', 100);
    });

    // Modal stays open with updated selectedItem even after showAvailableOnly removes item from filteredItems
    expect(result.current.isModalOpen).toBe(true);
    expect(result.current.selectedItem).toEqual(serverUpdatedItem);
    expect(result.current.filteredItems.find(i => i.id === '1')).toBeUndefined();

    // Active InfiniteData<PaginatedRegistryItems> query cache is updated while preserving pagination metadata
    const activeQueries = queryClient
      .getQueryCache()
      .findAll({ queryKey: ['registry-items'] })
      .filter((q) => Array.isArray(q.queryKey) && typeof q.queryKey[1] === 'object');
    const activeCached = activeQueries[0]?.state.data as
      | { pages: PaginatedRegistryItems[]; pageParams: number[] }
      | undefined;
    expect(activeCached?.pages[0]?.total).toBe(4);
    expect(activeCached?.pages[0]?.totalPages).toBe(2);
    expect(activeCached?.pages[0]?.items.find(i => i.id === '1')).toEqual(serverUpdatedItem);

    // Other cached PaginatedRegistryItems pages/filters under ['registry-items'] are also synchronized
    const secondaryCached = queryClient.getQueryData<PaginatedRegistryItems>(secondaryCacheKey);
    expect(secondaryCached?.items.find(i => i.id === '1')).toEqual(serverUpdatedItem);
  });

  it('should roll back PaginatedRegistryItems caches and selectedItem on contribution error', async () => {
    const paginatedData: PaginatedRegistryItems = {
      items: mockItems.map(item => ({ ...item })),
      total: 3,
      page: 1,
      limit: 20,
      totalPages: 1,
    };
    const secondaryCacheKey = ['registry-items', 2, 20, '', 0, 1000] as const;
    queryClient.setQueryData<PaginatedRegistryItems>(secondaryCacheKey, {
      items: [{ ...mockItems[2] }],
      total: 3,
      page: 2,
      limit: 20,
      totalPages: 2,
    });

    server.use(
      http.get('/api/registry/items', () => {
        return HttpResponse.json(paginatedData);
      }),
      http.post('/api/registry/contribute', () => {
        return HttpResponse.json({ error: 'Payment record failed' }, { status: 500 });
      })
    );

    const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    const targetGroupItem = result.current.items[2];
    act(() => {
      result.current.handleCardClick(targetGroupItem);
    });

    await act(async () => {
      await expect(
        result.current.handleContribute('3', 'Jane Doe', 150)
      ).rejects.toThrow('Payment record failed');
    });

    expect(result.current.isModalOpen).toBe(true);
    expect(result.current.selectedItem?.purchased).toBe(false);
    expect(result.current.selectedItem?.amountContributed).toBe(150);

    const activeQueries = queryClient
      .getQueryCache()
      .findAll({ queryKey: ['registry-items'] })
      .filter((q) => Array.isArray(q.queryKey) && typeof q.queryKey[1] === 'object');
    const activeCached = activeQueries[0]?.state.data as
      | { pages: PaginatedRegistryItems[]; pageParams: number[] }
      | undefined;
    const revertedItem =
      activeCached?.pages[0]?.items.find(i => i.id === '3') ??
      result.current.items.find(i => i.id === '3');
    expect(revertedItem?.purchased).toBe(false);
    expect(revertedItem?.amountContributed).toBe(150);

    const secondaryCached = queryClient.getQueryData<PaginatedRegistryItems>(secondaryCacheKey);
    expect(secondaryCached?.items[0].purchased).toBe(false);
    expect(secondaryCached?.items[0].amountContributed).toBe(150);
  });

  it('should filter items by category', async () => {
    const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.setCategoryFilter(['Category B']);
    });

    expect(result.current.filteredItems.length).toBe(1);
    expect(result.current.filteredItems[0].id).toBe('2');
  });

  it('should filter by price range', async () => {
    const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.setPriceRange([150, 250]);
    });

    expect(result.current.filteredItems.length).toBe(1);
    expect(result.current.filteredItems[0].id).toBe('2');
  });

  it('should filter by group gifts only', async () => {
    const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.setShowGroupGiftsOnly(true);
    });

    expect(result.current.filteredItems.length).toBe(1);
    expect(result.current.filteredItems[0].id).toBe('3');
  });

  it('should filter by available only', async () => {
    const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.setShowAvailableOnly(true);
    });

    expect(result.current.filteredItems.length).toBe(2);
    expect(result.current.filteredItems.map(i => i.id)).toEqual(['1', '3']);
  });

  it('should filter items by search query matching item title / name', async () => {
    const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.setSearchQuery('coffee');
    });

    expect(result.current.filteredItems.length).toBe(1);
    expect(result.current.filteredItems[0].id).toBe('1');
  });

  it('should filter items by search query matching item description', async () => {
    const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.setSearchQuery('smoothies');
    });

    expect(result.current.filteredItems.length).toBe(1);
    expect(result.current.filteredItems[0].id).toBe('2');
  });

  it('should trim search whitespace and match case-insensitively', async () => {
    const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.setSearchQuery('  ESPRESSO  ');
    });

    expect(result.current.filteredItems.length).toBe(1);
    expect(result.current.filteredItems[0].id).toBe('1');
  });

  it('should reset search query when handleClearFilters is called', async () => {
    const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.setSearchQuery('smoothies');
      result.current.setShowGroupGiftsOnly(true);
    });

    expect(result.current.searchQuery).toBe('smoothies');
    expect(result.current.filteredItems.length).toBe(0);

    act(() => {
      result.current.handleClearFilters();
    });

    expect(result.current.searchQuery).toBe('');
    expect(result.current.showGroupGiftsOnly).toBe(false);
    expect(result.current.filteredItems.length).toBe(3);
  });

  describe('sorting options', () => {
    it('should default to original item order', async () => {
      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      expect(result.current.sortOption).toBe('default');
      expect(result.current.filteredItems.map(i => i.id)).toEqual(['1', '2', '3']);
    });

    it('should sort items by price low to high (price-asc)', async () => {
      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      act(() => {
        result.current.setSortOption('price-asc');
      });

      expect(result.current.sortOption).toBe('price-asc');
      expect(result.current.filteredItems.map(i => i.id)).toEqual(['1', '2', '3']);
    });

    it('should sort items by price high to low (price-desc)', async () => {
      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      act(() => {
        result.current.setSortOption('price-desc');
      });

      expect(result.current.sortOption).toBe('price-desc');
      expect(result.current.filteredItems.map(i => i.id)).toEqual(['3', '2', '1']);
    });

    it('should sort items by most wanted prioritizing isMostWanted flag and displayOrder', async () => {
      const customItems: RegistryItem[] = [
        createMockRegistryItem({ id: '1', name: 'Coffee Maker', category: 'Category A', price: 100, purchased: false, isGroupGift: false, isMostWanted: false, displayOrder: 1, amountContributed: 200, contributors: [], description: '' }),
        createMockRegistryItem({ id: '2', name: 'Item 2', category: 'Category B', price: 200, purchased: false, isGroupGift: false, isMostWanted: true, displayOrder: 2, amountContributed: 0, contributors: [], description: '' }),
        createMockRegistryItem({ id: '3', name: 'Item 3', category: 'Category A', price: 300, purchased: false, isGroupGift: false, isMostWanted: true, displayOrder: 1, amountContributed: 0, contributors: [], description: '' }),
      ];
      server.use(
        http.get('/api/registry/items', () => {
          return HttpResponse.json({ success: true, data: customItems });
        })
      );

      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      act(() => {
        result.current.setSortOption('most-wanted');
      });

      expect(result.current.sortOption).toBe('most-wanted');
      expect(result.current.filteredItems.map(i => i.id)).toEqual(['3', '2', '1']);
    });
  });

  describe('URL query param synchronization', () => {
    it('should auto-open target item modal when ?item=<itemId> is present in URL', async () => {
      window.history.replaceState({}, '', '/?item=3');
      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await waitFor(() => {
        expect(result.current.isModalOpen).toBe(true);
        expect(result.current.selectedItem?.id).toBe('3');
      });
    });

    it('should update URL when card is clicked and clear URL when modal is closed', async () => {
      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      act(() => {
        result.current.handleCardClick(mockItems[0]);
      });

      expect(window.location.search).toContain('item=1');
      expect(result.current.isModalOpen).toBe(true);

      act(() => {
        result.current.handleCloseModal();
      });

      expect(window.location.search).not.toContain('item=1');
      expect(result.current.isModalOpen).toBe(false);
    });
  });

  describe('bounded full-catalog fetch and client faceted filtering', () => {
    const largeCatalog: RegistryItem[] = Array.from({ length: 35 }, (_, idx) => {
      const num = idx + 1;
      const categories = ['Kitchen', 'Bedroom', 'Outdoor', 'Cash Fund'];
      const category = categories[idx % categories.length];
      return {
        id: `gift-${num}`,
        itemType: category === 'Cash Fund' ? 'CASH_FUND' : 'PHYSICAL',
        name: num === 35 ? 'Artisan Pizza Oven' : `Registry Gift ${num}`,
        description: num === 28 ? 'Handcrafted cedar picnic blanket basket' : `Description for item ${num}`,
        category,
        price: num === 35 ? 1250 : num * 25,
        quantity: 1,
        purchased: num % 5 === 0,
        isGroupGift: category === 'Cash Fund' || num % 4 === 0,
        isMostWanted: num === 32 || num === 5,
        displayOrder: num === 32 ? 1 : num === 5 ? 2 : num,
        isSample: false,
        amountContributed: num === 35 ? 250 : 0,
        contributors: [],
        imageUrl: '',
      };
    });

    it('fetches 12-item pages on demand and sends server category params while keeping full-catalog facets', async () => {
      const requestedUrls: string[] = [];
      const catalogFacets = {
        categories: ['Bedroom', 'Cash Fund', 'Kitchen', 'Outdoor'],
        minPrice: 25,
        maxPrice: 1250,
      };

      server.use(
        http.get('/api/registry/items', ({ request }) => {
          requestedUrls.push(request.url);
          const url = new URL(request.url);
          const page = Number(url.searchParams.get('page') ?? '1');
          const limit = Number(url.searchParams.get('limit') ?? '12');
          const selectedCategories = url.searchParams
            .getAll('categories')
            .flatMap((v) => v.split(','))
            .filter(Boolean);
          const filtered = selectedCategories.length > 0
            ? largeCatalog.filter(item => selectedCategories.includes(item.category))
            : largeCatalog;
          const start = (page - 1) * limit;
          const slice = filtered.slice(start, start + limit);
          return HttpResponse.json({
            success: true,
            data: {
              items: slice,
              total: filtered.length,
              page,
              limit,
              totalPages: Math.max(1, Math.ceil(filtered.length / limit)),
              ...(url.searchParams.get('includeFacets') === 'true' ? { facets: catalogFacets } : {}),
            },
          });
        })
      );

      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      expect(result.current.items).toHaveLength(12);
      expect(result.current.visibleItems).toHaveLength(12);
      expect(result.current.totalCount).toBe(35);
      expect(result.current.totalCatalogCount).toBe(35);
      expect(result.current.hasNextPage).toBe(true);
      expect(requestedUrls).toHaveLength(1);
      const parsedUrl = new URL(requestedUrls[0]);
      expect(parsedUrl.searchParams.get('limit')).toBe('12');
      expect(parsedUrl.searchParams.get('page')).toBe('1');
      expect(parsedUrl.searchParams.get('includeFacets')).toBe('true');

      // On-demand pagination fetches page 2 and appends to loaded items
      await act(async () => {
        await result.current.fetchNextPage();
      });

      await waitFor(() => expect(result.current.items).toHaveLength(24));
      expect(new URL(requestedUrls[1]).searchParams.get('page')).toBe('2');
      expect(new URL(requestedUrls[1]).searchParams.get('limit')).toBe('12');

      // Selecting multiple categories queries server with categories=Kitchen,Outdoor while keeping all catalog facets
      act(() => {
        result.current.setCategoryFilter(['Kitchen', 'Outdoor']);
      });

      await waitFor(() =>
        expect(
          requestedUrls.some((u) => {
            const cats = new URL(u).searchParams.getAll('categories');
            return cats.includes('Kitchen') && cats.includes('Outdoor');
          })
        ).toBe(true)
      );
      await waitFor(() =>
        expect(
          result.current.filteredItems.length > 0 &&
          result.current.filteredItems.every(i => i.category === 'Kitchen' || i.category === 'Outdoor')
        ).toBe(true)
      );
      expect(result.current.categories).toEqual(['Bedroom', 'Cash Fund', 'Kitchen', 'Outdoor']);
      expect(result.current.categoryFilter).toEqual(['Kitchen', 'Outdoor']);
      expect(result.current.filteredItems.some(i => i.category === 'Kitchen')).toBe(true);
      expect(result.current.filteredItems.some(i => i.category === 'Outdoor')).toBe(true);
    });

    it('keeps minPrice and maxPrice anchored to full catalog bounds and restores items when widening price slider', async () => {
      server.use(
        http.get('/api/registry/items', () =>
          HttpResponse.json({
            success: true,
            data: { items: largeCatalog, total: 35, page: 1, limit: 500, totalPages: 1 },
          })
        )
      );

      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      // Includes $1,250 gift-35 on initial load without clipping at $1,000
      expect(result.current.minPrice).toBe(25);
      expect(result.current.maxPrice).toBe(1250);
      expect(result.current.priceRange).toEqual([25, 1250]);
      expect(result.current.filteredItems).toHaveLength(35);

      // Combine category + narrow price range
      act(() => {
        result.current.setCategoryFilter(['Outdoor']);
        result.current.setPriceRange([100, 300]);
      });

      expect(result.current.minPrice).toBe(25);
      expect(result.current.maxPrice).toBe(1250);
      expect(result.current.categories).toEqual(['Bedroom', 'Cash Fund', 'Kitchen', 'Outdoor']);
      const narrowedCount = result.current.filteredItems.length;
      expect(narrowedCount).toBeGreaterThan(0);
      expect(result.current.filteredItems.every(i => i.price >= 100 && i.price <= 300 && i.category === 'Outdoor')).toBe(true);

      // Widen price slider outward without clearing filters — excluded Outdoor gifts (including $1,250 gift-35) return immediately
      act(() => {
        result.current.setPriceRange([25, 1250]);
      });

      expect(result.current.categoryFilter).toEqual(['Outdoor']);
      expect(result.current.filteredItems.length).toBeGreaterThan(narrowedCount);
      expect(result.current.filteredItems.some(i => i.id === 'gift-35')).toBe(true);
    });

    it('searches and sorts across all 35 catalog items including items past position 20', async () => {
      server.use(
        http.get('/api/registry/items', () =>
          HttpResponse.json({
            success: true,
            data: { items: largeCatalog, total: 35, page: 1, limit: 500, totalPages: 1 },
          })
        )
      );

      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      // Search name past position 20
      act(() => {
        result.current.setSearchQuery('pizza oven');
      });
      expect(result.current.filteredItems.map(i => i.id)).toEqual(['gift-35']);

      // Search description past position 20
      act(() => {
        result.current.setSearchQuery('cedar picnic');
      });
      expect(result.current.filteredItems.map(i => i.id)).toEqual(['gift-28']);

      // Clear search and sort across entire 35-item catalog
      act(() => {
        result.current.setSearchQuery('');
        result.current.setSortOption('price-desc');
      });
      expect(result.current.filteredItems[0].id).toBe('gift-35');
      expect(result.current.filteredItems[34].id).toBe('gift-1');

      act(() => {
        result.current.setSortOption('most-wanted');
      });
      expect(result.current.filteredItems[0].id).toBe('gift-32');
      expect(result.current.filteredItems[1].id).toBe('gift-5');
    });

    it('opens contribution dialog for ?item= deep link past position 20 and updates availability immediately on contribution', async () => {
      window.history.replaceState({}, '', '/registry?item=gift-34');
      let gift34Purchased = false;
      server.use(
        http.get('/api/registry/items', () =>
          HttpResponse.json({
            success: true,
            data: {
              items: largeCatalog.map((item) =>
                item.id === 'gift-34' && gift34Purchased
                  ? { ...item, amountContributed: item.price, purchased: true }
                  : item
              ),
              total: 35,
              page: 1,
              limit: 500,
              totalPages: 1,
            },
          })
        ),
        http.post('/api/registry/contribute', () => {
          gift34Purchased = true;
          return HttpResponse.json({
            success: true,
            data: {
              ...largeCatalog[33],
              amountContributed: largeCatalog[33].price,
              purchased: true,
            },
          });
        })
      );

      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await waitFor(() => {
        expect(result.current.isModalOpen).toBe(true);
        expect(result.current.selectedItem?.id).toBe('gift-34');
      });

      act(() => {
        result.current.setShowAvailableOnly(true);
      });
      expect(result.current.filteredItems.some(i => i.id === 'gift-34')).toBe(true);

      await act(async () => {
        await result.current.handleContribute('gift-34', 'Alex Rivera', largeCatalog[33].price);
      });

      expect(result.current.isModalOpen).toBe(true);
      expect(result.current.selectedItem?.purchased).toBe(true);
      expect(result.current.items.find(i => i.id === 'gift-34')?.purchased).toBe(true);
      expect(result.current.filteredItems.some(i => i.id === 'gift-34')).toBe(false);
    });

    it('sends clientSecret alongside paymentIntentId in POST /api/registry/contribute', async () => {
      let capturedBody: Record<string, unknown> | null = null;
      server.use(
        http.post('/api/registry/contribute', async ({ request }) => {
          capturedBody = (await request.json()) as Record<string, unknown>;
          return HttpResponse.json({
            success: true,
            data: { ...mockItems[2], amountContributed: 200 },
          });
        })
      );

      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await act(async () => {
        await result.current.handleContribute(
          '3',
          'Card Donor',
          50,
          undefined,
          'Happy wedding!',
          true,
          'donor@example.com',
          'pi_hook_123',
          undefined,
          undefined,
          'pi_hook_123_secret_xyz'
        );
      });

      expect(capturedBody).toMatchObject({
        itemId: '3',
        purchaserName: 'Card Donor',
        amount: 50,
        paymentIntentId: 'pi_hook_123',
        clientSecret: 'pi_hook_123_secret_xyz',
      });
    });

    it('filters items by giftTypeFilter (ALL, PHYSICAL, FUND) and resets on handleClearFilters', async () => {
      const mixedItems: RegistryItem[] = [
        { ...mockItems[0], id: 'phys-1', name: 'Blender', itemType: 'PHYSICAL', isGroupGift: false },
        { ...mockItems[1], id: 'cash-1', name: 'Honeymoon Fund', itemType: 'CASH_FUND', isGroupGift: true },
        { ...mockItems[2], id: 'exp-1', name: 'Dinner Date', itemType: 'EXPERIENCE_FUND', isGroupGift: true },
      ];
      server.use(
        http.get('/api/registry/items', () => HttpResponse.json(mixedItems))
      );

      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      expect(result.current.giftTypeFilter).toBe('ALL');
      expect(result.current.filteredItems).toHaveLength(3);

      act(() => {
        result.current.setGiftTypeFilter('PHYSICAL');
      });
      expect(result.current.filteredItems.map((i) => i.id)).toEqual(['phys-1']);

      act(() => {
        result.current.setGiftTypeFilter('FUND');
      });
      expect(result.current.filteredItems.map((i) => i.id)).toEqual(['cash-1', 'exp-1']);

      act(() => {
        result.current.handleClearFilters();
      });
      expect(result.current.giftTypeFilter).toBe('ALL');
      expect(result.current.filteredItems).toHaveLength(3);
    });

    it('resets giftTypeFilter to ALL for non-admin guests when groupGiftingEnabled is false', async () => {
      const physicalOnlyItems: RegistryItem[] = [
        { ...mockItems[0], id: 'phys-1', name: 'Blender', itemType: 'PHYSICAL', isGroupGift: false },
      ];
      server.use(
        http.get('/api/registry/items', () => HttpResponse.json(physicalOnlyItems)),
        http.get('/api/registry/capabilities', () =>
          HttpResponse.json({
            success: true,
            data: {
              cardCheckoutEnabled: false,
              stripePublishableKey: null,
              groupGiftingEnabled: false,
            },
          })
        )
      );

      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      await waitFor(() => expect(result.current.groupGiftingEnabled).toBe(false));

      act(() => {
        result.current.setGiftTypeFilter('FUND');
      });

      expect(result.current.giftTypeFilter).toBe('ALL');
      expect(result.current.filteredItems.map((i) => i.id)).toEqual(['phys-1']);
    });
  });

  describe('SSR hydration and query deduplication', () => {
    it('hydrates items, stores, capabilities, and admin state with zero mount fetches', async () => {
      let itemsCalls = 0;
      let storesCalls = 0;
      let capabilitiesCalls = 0;

      server.use(
        http.get('/api/registry/items', () => {
          itemsCalls += 1;
          return HttpResponse.json({ success: true, data: mockItems });
        }),
        http.get('/api/registry/stores', () => {
          storesCalls += 1;
          return HttpResponse.json({ success: true, data: { stores: [] } });
        }),
        http.get('/api/registry/capabilities', () => {
          capabilitiesCalls += 1;
          return HttpResponse.json({
            success: true,
            data: { cardCheckoutEnabled: false, stripePublishableKey: null },
          });
        })
      );

      const initialStores = [
        {
          id: 'store-ssr-1',
          name: 'Williams Sonoma',
          provider: 'williams_sonoma' as const,
          url: 'https://www.williams-sonoma.com/registry/example',
          note: '',
          isVisible: true,
          isSample: false,
          displayOrder: 0,
        },
      ];

      const { result } = renderHook(
        () =>
          useRegistry({
            initialItems: {
              items: mockItems,
              total: mockItems.length,
              page: 1,
              limit: 1000,
              totalPages: 1,
            },
            initialStores,
            initialCapabilities: {
              cardCheckoutEnabled: true,
              stripePublishableKey: 'pk_test_12345678901234567890',
              groupGiftingEnabled: true,
              giftAccessTier: 'PASSCODE_GUESTS',
              shippingDisclosureTier: 'PASSCODE_GUESTS',
              maxPendingReservations: 5,
              hasShippingAddress: false,
            },
            initialIsAdmin: true,
            initialDataUpdatedAt: Date.now(),
          }),
        { wrapper: wrapper(queryClient) }
      );

      expect(result.current.isLoading).toBe(false);
      expect(result.current.isAdmin).toBe(true);
      expect(result.current.items).toEqual(mockItems);
      expect(result.current.externalStores).toHaveLength(1);
      expect(result.current.cardCheckoutEnabled).toBe(true);

      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });

      expect(mockedCheckAdminClient).not.toHaveBeenCalled();
      expect(itemsCalls).toBe(0);
      expect(storesCalls).toBe(0);
      expect(capabilitiesCalls).toBe(0);
    });

    it('fetches /api/registry/stores at most once for admins on client-only mounts', async () => {
      mockedCheckAdminClient.mockResolvedValue(true);
      const storeRequestUrls: string[] = [];

      server.use(
        http.get('/api/registry/stores', ({ request }) => {
          storeRequestUrls.push(request.url);
          return HttpResponse.json({
            success: true,
            data: {
              stores: [
                {
                  id: 'store-admin-1',
                  name: 'Sample Store',
                  provider: 'TARGET',
                  url: 'https://www.target.com/gift-registry/example',
                  isVisible: true,
                  isSample: true,
                  displayOrder: 0,
                },
              ],
            },
          });
        })
      );

      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });

      await waitFor(() => {
        expect(result.current.isAdmin).toBe(true);
        expect(result.current.externalStores).toHaveLength(1);
      });

      expect(storeRequestUrls).toHaveLength(1);
      expect(storeRequestUrls[0]).toContain('includeSample=true');
    });
  });

  describe('React Query cache source of truth after syncItemInCache and refetch', () => {
    it('replaces a higher synced balance with a lower refunded or cancelled balance in both grid and open modal after refetch', async () => {
      let currentServerItem: RegistryItem = createMockRegistryItem({
        id: 'item-refund-1',
        name: 'Artisan Ceramic Dinner Plates',
        category: 'Kitchen',
        price: 75,
        quantity: 4,
        itemType: 'PHYSICAL',
        isGroupGift: false,
        purchased: false,
        amountContributed: 150,
        contributors: [],
      });

      server.use(
        http.get('/api/registry/items', () =>
          HttpResponse.json({
            success: true,
            data: {
              items: [currentServerItem],
              total: 1,
              page: 1,
              limit: 1000,
              totalPages: 1,
            },
          })
        )
      );

      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      act(() => {
        result.current.handleCardClick(result.current.items[0]);
      });
      expect(result.current.selectedItem?.amountContributed).toBe(150);

      // Simulate claim confirmation or Stripe redirect reconciliation writing a higher balance into cache
      const higherSyncedItem: RegistryItem = {
        ...currentServerItem,
        amountContributed: 300,
        purchased: true,
      };
      act(() => {
        result.current.syncItemInCache(higherSyncedItem);
      });

      expect(result.current.items[0].amountContributed).toBe(300);
      expect(result.current.items[0].purchased).toBe(true);
      expect(result.current.selectedItem?.amountContributed).toBe(300);
      expect(result.current.selectedItem?.purchased).toBe(true);
      const invalidatedQueries = queryClient
        .getQueryCache()
        .findAll({ queryKey: ['registry-items'] });
      expect(invalidatedQueries.length).toBeGreaterThan(0);
      expect(invalidatedQueries.every((q) => q.state.isInvalidated)).toBe(true);

      // Server now reflects a refund / cancellation / admin void with a lower balance
      currentServerItem = {
        ...currentServerItem,
        amountContributed: 75,
        purchased: false,
      };

      await act(async () => {
        await result.current.refetch();
      });

      await waitFor(() => {
        expect(result.current.items[0].amountContributed).toBe(75);
      });
      expect(result.current.items[0].purchased).toBe(false);
      expect(result.current.selectedItem?.amountContributed).toBe(75);
      expect(result.current.selectedItem?.purchased).toBe(false);
    });

    it('preserves a synced item when an in-flight initial page fetch resolves afterward, then yields to a subsequent fresher refetch', async () => {
      let releaseInitialFetch!: () => void;
      const initialFetchGate = new Promise<void>((resolve) => {
        releaseInitialFetch = resolve;
      });
      let fetchCount = 0;

      const staleInitialItem: RegistryItem = createMockRegistryItem({
        id: 'race-fund-1',
        name: 'Tokyo Honeymoon Fund',
        description: 'Group fund',
        price: 200,
        category: 'Cash Fund',
        itemType: 'CASH_FUND',
        isGroupGift: true,
        purchased: false,
        amountContributed: 150,
        contributors: [],
      });

      const reconciledItem: RegistryItem = {
        ...staleInitialItem,
        amountContributed: 200,
        purchased: true,
      };

      const refundedServerItem: RegistryItem = {
        ...staleInitialItem,
        amountContributed: 100,
        purchased: false,
      };

      server.use(
        http.get('/api/registry/items', async () => {
          fetchCount += 1;
          if (fetchCount === 1) {
            await initialFetchGate;
            return HttpResponse.json({
              success: true,
              data: {
                items: [staleInitialItem],
                total: 1,
                page: 1,
                limit: 12,
                totalPages: 1,
              },
            });
          }
          return HttpResponse.json({
            success: true,
            data: {
              items: [refundedServerItem],
              total: 1,
              page: 1,
              limit: 12,
              totalPages: 1,
            },
          });
        })
      );

      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });

      await waitFor(() => expect(fetchCount).toBe(1));

      // Reconcile completes before the in-flight initial page fetch commits to the cache
      act(() => {
        result.current.syncItemInCache(reconciledItem);
      });

      // Now the stale in-flight initial page fetch resolves
      await act(async () => {
        releaseInitialFetch();
        await initialFetchGate;
      });

      await waitFor(() => expect(result.current.items).toHaveLength(1));
      expect(result.current.items[0].amountContributed).toBe(200);
      expect(result.current.items[0].purchased).toBe(true);

      // A later refetch started after syncItemInCache should replace the override with fresher server state
      await act(async () => {
        await result.current.refetch();
      });

      await waitFor(() => {
        expect(result.current.items[0].amountContributed).toBe(100);
      });
      expect(result.current.items[0].purchased).toBe(false);
    });
  });

  describe('SSR page-1 hydration, multi-page optimistic updates, and deep-link fallback', () => {
    it('hydrates SSR page 1 and initialFacets with zero mount fetches and loads page 2 on demand', async () => {
      const page1Items = Array.from({ length: 12 }, (_, idx) =>
        createMockRegistryItem({
          id: `ssr-item-${idx + 1}`,
          name: `SSR Gift ${idx + 1}`,
          category: idx % 2 === 0 ? 'Kitchen' : 'Bedroom',
          price: 50 + idx * 10,
          purchased: false,
          amountContributed: 0,
          contributors: [],
        })
      );
      const page2Items = Array.from({ length: 5 }, (_, idx) =>
        createMockRegistryItem({
          id: `ssr-item-${idx + 13}`,
          name: `SSR Gift ${idx + 13}`,
          category: 'Outdoor',
          price: 200 + idx * 25,
          purchased: false,
          amountContributed: 0,
          contributors: [],
        })
      );

      const requestedUrls: string[] = [];
      server.use(
        http.get('/api/registry/items', ({ request }) => {
          requestedUrls.push(request.url);
          const url = new URL(request.url);
          const page = Number(url.searchParams.get('page') ?? '1');
          return HttpResponse.json({
            success: true,
            data: {
              items: page === 2 ? page2Items : page1Items,
              total: 17,
              page,
              limit: 12,
              totalPages: 2,
            },
          });
        })
      );

      const { result } = renderHook(
        () =>
          useRegistry({
            initialItems: {
              items: page1Items,
              total: 17,
              page: 1,
              limit: 12,
              totalPages: 2,
            },
            initialFacets: {
              categories: ['Bedroom', 'Kitchen', 'Outdoor'],
              minPrice: 50,
              maxPrice: 300,
            },
            initialDataUpdatedAt: Date.now(),
          }),
        { wrapper: wrapper(queryClient) }
      );

      expect(result.current.isLoading).toBe(false);
      expect(result.current.items).toHaveLength(12);
      expect(result.current.totalCount).toBe(17);
      expect(result.current.hasNextPage).toBe(true);
      expect(result.current.categories).toEqual(['Bedroom', 'Kitchen', 'Outdoor']);
      expect(result.current.minPrice).toBe(50);
      expect(result.current.maxPrice).toBe(300);
      expect(requestedUrls).toHaveLength(0);

      await act(async () => {
        await result.current.fetchNextPage();
      });

      await waitFor(() => expect(result.current.items).toHaveLength(17));
      expect(result.current.hasNextPage).toBe(false);
      expect(requestedUrls).toHaveLength(1);
      expect(new URL(requestedUrls[0]).searchParams.get('page')).toBe('2');
    });

    it('applies optimistic contribution updates across multi-page loaded items', async () => {
      const page1Item = createMockRegistryItem({
        id: 'mp-1',
        name: 'Page 1 Gift',
        category: 'Kitchen',
        price: 100,
        purchased: false,
        amountContributed: 0,
        contributors: [],
      });
      const page2Item = createMockRegistryItem({
        id: 'mp-2',
        name: 'Page 2 Gift',
        category: 'Outdoor',
        price: 250,
        isGroupGift: true,
        purchased: false,
        amountContributed: 50,
        contributors: [],
      });
      const updatedPage2Item: RegistryItem = {
        ...page2Item,
        amountContributed: 150,
      };

      let page2Contributed = false;
      server.use(
        http.get('/api/registry/items', ({ request }) => {
          const page = Number(new URL(request.url).searchParams.get('page') ?? '1');
          return HttpResponse.json({
            success: true,
            data: {
              items: page === 2 ? [page2Contributed ? updatedPage2Item : page2Item] : [page1Item],
              total: 2,
              page,
              limit: 1,
              totalPages: 2,
            },
          });
        }),
        http.post('/api/registry/contribute', () => {
          page2Contributed = true;
          return HttpResponse.json(updatedPage2Item);
        })
      );

      const { result } = renderHook(
        () =>
          useRegistry({
            initialItems: {
              items: [page1Item],
              total: 2,
              page: 1,
              limit: 1,
              totalPages: 2,
            },
            initialDataUpdatedAt: Date.now(),
          }),
        { wrapper: wrapper(queryClient) }
      );

      await act(async () => {
        await result.current.fetchNextPage();
      });
      await waitFor(() => expect(result.current.items).toHaveLength(2));

      act(() => {
        result.current.handleCardClick(result.current.items[1]);
      });

      await act(async () => {
        await result.current.handleContribute('mp-2', 'Alex', 100);
      });

      expect(result.current.items.find((i) => i.id === 'mp-2')?.amountContributed).toBe(150);
      expect(result.current.selectedItem?.amountContributed).toBe(150);
    });

    it('fetches ?item=<id> deep-link item via /api/registry/items/:id when not present on page 1', async () => {
      window.history.replaceState({}, '', '/registry?item=beyond-page-1');
      const page1Item = createMockRegistryItem({
        id: 'p1-item',
        name: 'Page 1 Item',
        category: 'Kitchen',
        price: 100,
        purchased: false,
        amountContributed: 0,
        contributors: [],
      });
      const deepLinkedItem = createMockRegistryItem({
        id: 'beyond-page-1',
        name: 'Deep Linked Item',
        category: 'Outdoor',
        price: 400,
        purchased: false,
        amountContributed: 0,
        contributors: [],
      });

      server.use(
        http.get('/api/registry/items/beyond-page-1', () =>
          HttpResponse.json({ success: true, data: deepLinkedItem })
        )
      );

      const { result } = renderHook(
        () =>
          useRegistry({
            initialItems: {
              items: [page1Item],
              total: 25,
              page: 1,
              limit: 12,
              totalPages: 3,
            },
            initialDataUpdatedAt: Date.now(),
          }),
        { wrapper: wrapper(queryClient) }
      );

      await waitFor(() => expect(result.current.isModalOpen).toBe(true));
      expect(result.current.selectedItem?.id).toBe('beyond-page-1');
      expect(result.current.selectedItem?.name).toBe('Deep Linked Item');
    });
  });

  describe('pagination hardening, search debouncing, tie-breakers, and case-insensitive categories', () => {
    it('preserves page 1 items and sets isFetchNextPageError when page 2 fails, then recovers via fetchNextPage', async () => {
      const page1Items = [
        createMockRegistryItem({ id: 'p1-1', name: 'Gift 1', category: 'Kitchen', price: 50 }),
        createMockRegistryItem({ id: 'p1-2', name: 'Gift 2', category: 'Kitchen', price: 60 }),
      ];
      const page2Items = [
        createMockRegistryItem({ id: 'p2-1', name: 'Gift 3', category: 'Kitchen', price: 70 }),
      ];

      let page2Attempts = 0;
      server.use(
        http.get('/api/registry/items', ({ request }) => {
          const page = Number(new URL(request.url).searchParams.get('page') ?? '1');
          if (page === 2) {
            page2Attempts += 1;
            if (page2Attempts === 1) {
              return HttpResponse.json({ error: 'Temporary server error' }, { status: 500 });
            }
            return HttpResponse.json({
              success: true,
              data: { items: page2Items, total: 3, page: 2, limit: 2, totalPages: 2 },
            });
          }
          return HttpResponse.json({
            success: true,
            data: { items: page1Items, total: 3, page: 1, limit: 2, totalPages: 2 },
          });
        })
      );

      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.items.map((i) => i.id)).toEqual(['p1-1', 'p1-2']);
      expect(result.current.isFetchNextPageError).toBe(false);

      await act(async () => {
        await result.current.fetchNextPage();
      });

      await waitFor(() => expect(result.current.isFetchNextPageError).toBe(true));
      // Loaded page 1 items remain preserved
      expect(result.current.items.map((i) => i.id)).toEqual(['p1-1', 'p1-2']);
      expect(result.current.hasNextPage).toBe(true);

      // Retrying via fetchNextPage recovers page 2 cleanly
      await act(async () => {
        await result.current.fetchNextPage();
      });

      await waitFor(() => expect(result.current.items.map((i) => i.id)).toEqual(['p1-1', 'p1-2', 'p2-1']));
      expect(result.current.isFetchNextPageError).toBe(false);
      expect(result.current.hasNextPage).toBe(false);
    });

    it('debounces searchQuery network requests by 250ms and tracks isSearchDebouncing', async () => {
      jest.useFakeTimers();
      const requestedSearches: Array<string | null> = [];

      server.use(
        http.get('/api/registry/items', ({ request }) => {
          const url = new URL(request.url);
          requestedSearches.push(url.searchParams.get('search'));
          return HttpResponse.json({
            success: true,
            data: { items: mockItems, total: mockItems.length, page: 1, limit: 12, totalPages: 1 },
          });
        })
      );

      try {
        const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
        await waitFor(() => expect(result.current.isLoading).toBe(false));
        expect(requestedSearches).toEqual([null]);

        act(() => {
          result.current.setSearchQuery('cof');
        });
        expect(result.current.isSearchDebouncing).toBe(true);

        act(() => {
          jest.advanceTimersByTime(150);
          result.current.setSearchQuery('coffee');
        });
        expect(result.current.isSearchDebouncing).toBe(true);
        // No search request should have fired yet
        expect(requestedSearches).toEqual([null]);

        act(() => {
          jest.advanceTimersByTime(250);
        });

        await waitFor(() => expect(requestedSearches).toEqual([null, 'coffee']));
        expect(result.current.isSearchDebouncing).toBe(false);
      } finally {
        jest.useRealTimers();
      }
    });

    it('uses deterministic id tie-breakers for tied prices in client sorting', async () => {
      const tiedItems = [
        createMockRegistryItem({ id: 'gift-c', name: 'Gift C', category: 'Kitchen', price: 100 }),
        createMockRegistryItem({ id: 'gift-a', name: 'Gift A', category: 'Kitchen', price: 100 }),
        createMockRegistryItem({ id: 'gift-b', name: 'Gift B', category: 'Kitchen', price: 100 }),
      ];
      server.use(
        http.get('/api/registry/items', () =>
          HttpResponse.json({ success: true, data: tiedItems })
        )
      );

      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      act(() => {
        result.current.setSortOption('price-asc');
      });
      expect(result.current.filteredItems.map((i) => i.id)).toEqual(['gift-a', 'gift-b', 'gift-c']);

      act(() => {
        result.current.setSortOption('price-desc');
      });
      expect(result.current.filteredItems.map((i) => i.id)).toEqual(['gift-a', 'gift-b', 'gift-c']);
    });

    it('invalidates registry-items on contribute so availableOnly totalCount and page 2 boundary stay accurate', async () => {
      const catalog = [
        createMockRegistryItem({ id: 'avail-1', name: 'Gift 1', category: 'Kitchen', price: 50, purchased: false }),
        createMockRegistryItem({ id: 'avail-2', name: 'Gift 2', category: 'Kitchen', price: 60, purchased: false }),
        createMockRegistryItem({ id: 'avail-3', name: 'Gift 3', category: 'Kitchen', price: 70, purchased: false }),
        createMockRegistryItem({ id: 'avail-4', name: 'Gift 4', category: 'Kitchen', price: 80, purchased: false }),
      ];

      server.use(
        http.get('/api/registry/items', ({ request }) => {
          const url = new URL(request.url);
          const page = Number(url.searchParams.get('page') ?? '1');
          const availableOnly = url.searchParams.get('availableOnly') === 'true';
          const pool = availableOnly ? catalog.filter((i) => !i.purchased) : catalog;
          const limit = 2;
          const start = (page - 1) * limit;
          return HttpResponse.json({
            success: true,
            data: {
              items: pool.slice(start, start + limit),
              total: pool.length,
              page,
              limit,
              totalPages: Math.ceil(pool.length / limit),
            },
          });
        }),
        http.post('/api/registry/contribute', async ({ request }) => {
          const body = (await request.json()) as { itemId: string };
          const target = catalog.find((i) => i.id === body.itemId)!;
          target.purchased = true;
          target.amountContributed = target.price;
          return HttpResponse.json({ success: true, data: { ...target } });
        })
      );

      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      act(() => {
        result.current.setShowAvailableOnly(true);
      });
      await waitFor(() => expect(result.current.items.map((i) => i.id)).toEqual(['avail-1', 'avail-2']));
      expect(result.current.totalCount).toBe(4);

      await act(async () => {
        await result.current.handleContribute('avail-1', 'Guest', 50);
      });

      // Invalidated query resyncs page 1 with shifted boundary item avail-3 and accurate totalCount=3
      await waitFor(() => expect(result.current.items.map((i) => i.id)).toEqual(['avail-2', 'avail-3']));
      expect(result.current.totalCount).toBe(3);

      // Loading page 2 fetches avail-4 without skipping avail-3
      await act(async () => {
        await result.current.fetchNextPage();
      });
      await waitFor(() => expect(result.current.items.map((i) => i.id)).toEqual(['avail-2', 'avail-3', 'avail-4']));
      expect(result.current.totalCount).toBe(3);
    });

    it('matches categories case-insensitively so merged labels return all case variants', async () => {
      const mixedCaseItems = [
        createMockRegistryItem({ id: 'k-lower', name: 'Kettle', category: 'kitchen', price: 80 }),
        createMockRegistryItem({ id: 'k-title', name: 'Mixer', category: 'Kitchen', price: 250 }),
        createMockRegistryItem({ id: 'o-title', name: 'Tent', category: 'Outdoor', price: 300 }),
      ];
      server.use(
        http.get('/api/registry/items', () =>
          HttpResponse.json({ success: true, data: mixedCaseItems })
        )
      );

      const { result } = renderHook(() => useRegistry(), { wrapper: wrapper(queryClient) });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      act(() => {
        result.current.setCategoryFilter(['Kitchen']);
      });

      expect(result.current.filteredItems.map((i) => i.id)).toEqual(['k-lower', 'k-title']);
    });
  });
});
