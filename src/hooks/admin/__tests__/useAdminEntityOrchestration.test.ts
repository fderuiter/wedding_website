import React from 'react';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAdminEntityOrchestration } from '../useAdminEntityOrchestration';
import { useAdminAttractions } from '../useAdminAttractions';
import { useAdminWeddingParty } from '../useAdminWeddingParty';
import { useAdminContent } from '../useAdminContent';
import { useAdminRegistry, useAdminRegistryItem } from '../useAdminRegistry';
import { useAdminSubEvents } from '../useAdminSubEvents';
import { useAdminInvitationCodes } from '../useAdminInvitationCodes';
import { apiClient } from '@/features/admin';
import { ADMIN_ONBOARDING_MILESTONES_QUERY_KEY } from '@/lib/adminCacheSync';

jest.mock('@/features/admin/apiClient', () => ({
  apiClient: {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    delete: jest.fn(),
  },
}));

interface TestItem {
  id: string;
  name: string;
}

const createTestQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
      mutations: {
        retry: false,
      },
    },
  });

const createWrapper = (queryClient: QueryClient) => {
  const Wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: queryClient }, children);
  Wrapper.displayName = 'TestQueryClientWrapper';
  return Wrapper;
};

describe('useAdminEntityOrchestration', () => {
  let queryClient: QueryClient;
  const mockApiClient = apiClient as jest.Mocked<typeof apiClient>;

  beforeEach(() => {
    queryClient = createTestQueryClient();
    jest.clearAllMocks();
  });

  it('fetches entities successfully when options are omitted (default enabled)', async () => {
    const items: TestItem[] = [
      { id: '1', name: 'Entity One' },
      { id: '2', name: 'Entity Two' },
    ];
    mockApiClient.get.mockResolvedValueOnce(items);

    const { result } = renderHook(
      () =>
        useAdminEntityOrchestration<TestItem>({
          queryKey: ['admin-test-entities'],
          endpoint: '/api/admin/test-entities',
          entityName: 'test entity',
        }),
      { wrapper: createWrapper(queryClient) }
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.data).toEqual(items);
    expect(mockApiClient.get).toHaveBeenCalledWith('/api/admin/test-entities');
  });

  it('handles res.items shape correctly', async () => {
    const items: TestItem[] = [{ id: '1', name: 'Entity One' }];
    mockApiClient.get.mockResolvedValueOnce({ items });

    const { result } = renderHook(
      () =>
        useAdminEntityOrchestration<TestItem>({
          queryKey: ['admin-test-entities'],
          endpoint: '/api/admin/test-entities',
          entityName: 'test entity',
        }),
      { wrapper: createWrapper(queryClient) }
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.data).toEqual(items);
  });

  it('does not fetch when enabled option is false', async () => {
    const { result } = renderHook(
      () =>
        useAdminEntityOrchestration<TestItem>({
          queryKey: ['admin-test-entities'],
          endpoint: '/api/admin/test-entities',
          entityName: 'test entity',
          options: { enabled: false },
        }),
      { wrapper: createWrapper(queryClient) }
    );

    expect(mockApiClient.get).not.toHaveBeenCalled();
    expect(result.current.isLoading).toBe(false);
    expect(result.current.data).toEqual([]);
  });

  it('fetches when enabled option is true', async () => {
    const items: TestItem[] = [{ id: '1', name: 'Entity One' }];
    mockApiClient.get.mockResolvedValueOnce(items);

    const { result } = renderHook(
      () =>
        useAdminEntityOrchestration<TestItem>({
          queryKey: ['admin-test-entities'],
          endpoint: '/api/admin/test-entities',
          entityName: 'test entity',
          options: { enabled: true },
        }),
      { wrapper: createWrapper(queryClient) }
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.data).toEqual(items);
    expect(mockApiClient.get).toHaveBeenCalledWith('/api/admin/test-entities');
  });

  it('creates an entity successfully', async () => {
    const newItem: TestItem = { id: 'created-1', name: 'New Entity' };
    mockApiClient.get.mockResolvedValueOnce([]);
    mockApiClient.post.mockResolvedValueOnce(newItem);

    const { result } = renderHook(
      () =>
        useAdminEntityOrchestration<TestItem>({
          queryKey: ['admin-test-entities'],
          endpoint: '/api/admin/test-entities',
          entityName: 'test entity',
        }),
      { wrapper: createWrapper(queryClient) }
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      await result.current.create({ name: 'New Entity' });
    });

    expect(mockApiClient.post).toHaveBeenCalledWith('/api/admin/test-entities', { name: 'New Entity' });
  });

  it('updates an entity successfully', async () => {
    const existingItems: TestItem[] = [{ id: 'item-1', name: 'Existing' }];
    const updatedItem: TestItem = { id: 'item-1', name: 'Updated' };
    mockApiClient.get.mockResolvedValueOnce(existingItems);
    mockApiClient.put.mockResolvedValueOnce(updatedItem);

    const { result } = renderHook(
      () =>
        useAdminEntityOrchestration<TestItem>({
          queryKey: ['admin-test-entities'],
          endpoint: '/api/admin/test-entities',
          entityName: 'test entity',
        }),
      { wrapper: createWrapper(queryClient) }
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      await result.current.update('item-1', { name: 'Updated' });
    });

    expect(mockApiClient.put).toHaveBeenCalledWith('/api/admin/test-entities/item-1', { name: 'Updated' });
  });

  it('removes an entity successfully', async () => {
    const existingItems: TestItem[] = [{ id: 'item-1', name: 'Existing' }];
    mockApiClient.get.mockResolvedValueOnce(existingItems);
    mockApiClient.delete.mockResolvedValueOnce({ success: true });

    const { result } = renderHook(
      () =>
        useAdminEntityOrchestration<TestItem>({
          queryKey: ['admin-test-entities'],
          endpoint: '/api/admin/test-entities',
          entityName: 'test entity',
        }),
      { wrapper: createWrapper(queryClient) }
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      await result.current.remove('item-1');
    });

    expect(mockApiClient.delete).toHaveBeenCalledWith('/api/admin/test-entities/item-1');
  });

  describe('delegating admin wrapper hooks', () => {
    it('useAdminAttractions queries /api/admin/attractions', async () => {
      mockApiClient.get.mockResolvedValueOnce([]);
      const { result } = renderHook(() => useAdminAttractions(), {
        wrapper: createWrapper(queryClient),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(mockApiClient.get).toHaveBeenCalledWith('/api/admin/attractions');
    });

    it('useAdminWeddingParty queries /api/admin/wedding-party and updates order field on reorder', async () => {
      mockApiClient.get.mockResolvedValueOnce([
        { id: 'wp-1', name: 'Alice', order: 0 },
        { id: 'wp-2', name: 'Bob', order: 1 },
      ]);
      mockApiClient.put.mockResolvedValueOnce({ success: true });

      const { result } = renderHook(() => useAdminWeddingParty(), {
        wrapper: createWrapper(queryClient),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(mockApiClient.get).toHaveBeenCalledWith('/api/admin/wedding-party');

      await act(async () => {
        await result.current.reorder(['wp-2', 'wp-1']);
      });

      expect(mockApiClient.put).toHaveBeenCalledWith('/api/admin/wedding-party', {
        action: 'reorder',
        orderedIds: ['wp-2', 'wp-1'],
      });
      await waitFor(() => {
        expect(result.current.data).toEqual([
          { id: 'wp-2', name: 'Bob', order: 0 },
          { id: 'wp-1', name: 'Alice', order: 1 },
        ]);
      });
    });

    it('useAdminContent queries /api/admin/content-nodes', async () => {
      mockApiClient.get.mockResolvedValueOnce([]);
      const { result } = renderHook(() => useAdminContent(), {
        wrapper: createWrapper(queryClient),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(mockApiClient.get).toHaveBeenCalledWith('/api/admin/content-nodes');
    });

    it('useAdminContent supports type filtering, URL encoding, enabled gating, and shared prefix invalidation on mutations', async () => {
      const invalidateSpy = jest.spyOn(queryClient, 'invalidateQueries');
      const existingLogistics = [
        { id: 'log-1', type: 'Logistics', tags: ['Homepage'], data: { title: 'Shuttle' } },
      ];
      mockApiClient.get.mockResolvedValueOnce(existingLogistics);

      const { result: disabledResult } = renderHook(
        () => useAdminContent({ type: 'Logistics', enabled: false }),
        { wrapper: createWrapper(queryClient) }
      );
      expect(mockApiClient.get).not.toHaveBeenCalled();
      expect(disabledResult.current.data).toEqual([]);

      const { result } = renderHook(
        () => useAdminContent({ type: 'Logistics', enabled: true }),
        { wrapper: createWrapper(queryClient) }
      );
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(mockApiClient.get).toHaveBeenCalledWith('/api/admin/content-nodes?type=Logistics');
      expect(queryClient.getQueryData(['admin-content-nodes', 'Logistics'])).toEqual(
        existingLogistics
      );

      // Seed an unfiltered cache entry to verify mutations invalidate both filtered and shared keys
      queryClient.setQueryData(['admin-content-nodes'], existingLogistics);
      invalidateSpy.mockClear();

      const createdNode = {
        id: 'log-2',
        type: 'Logistics',
        tags: ['Homepage'],
        data: { title: 'Parking' },
      };
      mockApiClient.post.mockResolvedValueOnce(createdNode);
      mockApiClient.get.mockResolvedValueOnce([createdNode, ...existingLogistics]);
      await act(async () => {
        await result.current.create({ type: 'Logistics', data: { title: 'Parking' } });
      });
      expect(mockApiClient.post).toHaveBeenCalledWith('/api/admin/content-nodes', {
        type: 'Logistics',
        data: { title: 'Parking' },
      });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['admin-content-nodes'] });
      expect(queryClient.getQueryState(['admin-content-nodes'])?.isInvalidated).toBe(true);
      await waitFor(() => {
        expect(mockApiClient.get).toHaveBeenCalledTimes(2);
      });
      expect(mockApiClient.get).toHaveBeenLastCalledWith('/api/admin/content-nodes?type=Logistics');

      // Update and remove also invalidate shared ['admin-content-nodes'] prefix
      invalidateSpy.mockClear();
      mockApiClient.put.mockResolvedValueOnce({ ...createdNode, data: { title: 'Valet Parking' } });
      mockApiClient.get.mockResolvedValueOnce([
        { ...createdNode, data: { title: 'Valet Parking' } },
        ...existingLogistics,
      ]);
      await act(async () => {
        await result.current.update('log-2', { data: { title: 'Valet Parking' } });
      });
      expect(mockApiClient.put).toHaveBeenCalledWith('/api/admin/content-nodes/log-2', {
        data: { title: 'Valet Parking' },
      });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['admin-content-nodes'] });

      invalidateSpy.mockClear();
      mockApiClient.delete.mockResolvedValueOnce({ success: true });
      mockApiClient.get.mockResolvedValueOnce(existingLogistics);
      await act(async () => {
        await result.current.remove('log-2');
      });
      expect(mockApiClient.delete).toHaveBeenCalledWith('/api/admin/content-nodes/log-2');
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['admin-content-nodes'] });

      // URL encoding for special characters in type
      mockApiClient.get.mockResolvedValueOnce([]);
      const { result: encodedResult } = renderHook(
        () => useAdminContent({ type: 'Travel & Tips' }),
        { wrapper: createWrapper(queryClient) }
      );
      await waitFor(() => expect(encodedResult.current.isLoading).toBe(false));
      expect(mockApiClient.get).toHaveBeenCalledWith(
        '/api/admin/content-nodes?type=Travel%20%26%20Tips'
      );

      // Whitespace-only type falls back to unfiltered endpoint and key
      mockApiClient.get.mockResolvedValueOnce([]);
      const { result: blankTypeResult } = renderHook(
        () => useAdminContent({ type: '   ' }),
        { wrapper: createWrapper(queryClient) }
      );
      await waitFor(() => expect(blankTypeResult.current.isLoading).toBe(false));
      expect(mockApiClient.get).toHaveBeenCalledWith('/api/admin/content-nodes');
    });

    it('useAdminRegistry queries /api/registry/items?limit=500 while keeping clean mutation paths', async () => {
      mockApiClient.get.mockResolvedValueOnce([]);
      mockApiClient.put.mockResolvedValueOnce({ message: 'Updated', item: { id: '35', name: 'Gift 35' } });
      const { result } = renderHook(() => useAdminRegistry(), {
        wrapper: createWrapper(queryClient),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(mockApiClient.get).toHaveBeenCalledWith('/api/registry/items?limit=500');

      await act(async () => {
        await result.current.update('35', { name: 'Gift 35' });
      });
      expect(mockApiClient.put).toHaveBeenCalledWith('/api/registry/items/35', { name: 'Gift 35' });
    });

    it('useAdminRegistry fires /api/admin/external-registries in parallel before /api/registry/items?limit=500 resolves and skips both when disabled', async () => {
      let resolveItems!: (_value: unknown) => void;
      const itemsPromise = new Promise((resolve) => {
        resolveItems = resolve;
      });
      const storeEnvelope = {
        items: [
          { id: 'store-1', name: 'Crate & Barrel', url: 'https://cb.example', displayOrder: 0 },
        ],
        total: 1,
        page: 1,
        limit: 100,
        totalPages: 1,
      };

      mockApiClient.get.mockImplementation((url: string) => {
        if (url === '/api/registry/items?limit=500') {
          return itemsPromise;
        }
        if (url === '/api/admin/external-registries?orderBy=displayOrder&orderDir=asc&limit=100') {
          return Promise.resolve(storeEnvelope);
        }
        return Promise.resolve([]);
      });

      const { result } = renderHook(() => useAdminRegistry(), {
        wrapper: createWrapper(queryClient),
      });

      await waitFor(() => {
        expect(mockApiClient.get).toHaveBeenCalledWith(
          '/api/admin/external-registries?orderBy=displayOrder&orderDir=asc&limit=100'
        );
      });

      expect(mockApiClient.get).toHaveBeenCalledWith('/api/registry/items?limit=500');
      expect(result.current.isLoading).toBe(true);
      await waitFor(() => {
        expect(result.current.externalStores).toHaveLength(1);
      });

      await act(async () => {
        resolveItems([{ id: 'item-1', name: 'Kettle', displayOrder: 0 }]);
        await itemsPromise;
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
        expect(result.current.data).toHaveLength(1);
      });

      mockApiClient.get.mockClear();
      const disabledQueryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });

      const { result: disabledResult } = renderHook(
        () => useAdminRegistry({ enabled: false }),
        {
          wrapper: createWrapper(disabledQueryClient),
        }
      );

      expect(disabledResult.current.isLoading).toBe(false);
      expect(disabledResult.current.isLoadingStores).toBe(false);
      expect(mockApiClient.get).not.toHaveBeenCalled();
    });

    it('useAdminRegistry preserves referential stability of action wrappers across rerenders', async () => {
      mockApiClient.get.mockResolvedValue([]);
      const { result, rerender } = renderHook(() => useAdminRegistry(), {
        wrapper: createWrapper(queryClient),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      const initialCallbacks = {
        createStoreRegistry: result.current.createStoreRegistry,
        updateStoreRegistry: result.current.updateStoreRegistry,
        deleteStoreRegistry: result.current.deleteStoreRegistry,
        reorderStoreRegistries: result.current.reorderStoreRegistries,
        reorderItems: result.current.reorderItems,
        toggleMostWanted: result.current.toggleMostWanted,
        performContributorAction: result.current.performContributorAction,
        unclaimItem: result.current.unclaimItem,
        updateContributor: result.current.updateContributor,
        deleteContributor: result.current.deleteContributor,
      };

      rerender();

      expect(result.current.createStoreRegistry).toBe(initialCallbacks.createStoreRegistry);
      expect(result.current.updateStoreRegistry).toBe(initialCallbacks.updateStoreRegistry);
      expect(result.current.deleteStoreRegistry).toBe(initialCallbacks.deleteStoreRegistry);
      expect(result.current.reorderStoreRegistries).toBe(initialCallbacks.reorderStoreRegistries);
      expect(result.current.reorderItems).toBe(initialCallbacks.reorderItems);
      expect(result.current.toggleMostWanted).toBe(initialCallbacks.toggleMostWanted);
      expect(result.current.performContributorAction).toBe(
        initialCallbacks.performContributorAction
      );
      expect(result.current.unclaimItem).toBe(initialCallbacks.unclaimItem);
      expect(result.current.updateContributor).toBe(initialCallbacks.updateContributor);
      expect(result.current.deleteContributor).toBe(initialCallbacks.deleteContributor);
    });

    it('useAdminRegistry reorders items and store registries via orchestration, preserves pagination metadata, and invalidates onboarding milestones', async () => {
      const { attachResponsePaginationMeta } = await import('@/lib/apiClient');
      const successMessages: string[] = [];
      const customQueryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
        mutationCache: new (await import('@tanstack/react-query')).MutationCache({
          onSuccess: (_data, _vars, _ctx, mutation) => {
            if (typeof mutation.meta?.successMessage === 'string') {
              successMessages.push(mutation.meta.successMessage);
            }
          },
        }),
      });
      const invalidateSpy = jest.spyOn(customQueryClient, 'invalidateQueries');

      const itemsWithMeta = attachResponsePaginationMeta(
        [
          { id: 'item-1', name: 'Kettle', displayOrder: 0 },
          { id: 'item-2', name: 'Toaster', displayOrder: 1 },
        ],
        {
          totalCount: 42,
          page: 1,
          limit: 500,
          totalPages: 1,
          nextCursor: 'cursor-2',
        }
      );
      const storeEnvelope = {
        items: [
          { id: 'store-1', name: 'Crate & Barrel', url: 'https://cb.example', displayOrder: 0 },
          { id: 'store-2', name: 'Heath Ceramics', url: 'https://heath.example', displayOrder: 1 },
        ],
        total: 2,
        page: 1,
        limit: 100,
        totalPages: 1,
      };

      mockApiClient.get.mockImplementation(async (url: string) => {
        if (url.startsWith('/api/registry/items')) return itemsWithMeta;
        if (url.startsWith('/api/admin/external-registries')) return storeEnvelope;
        return [];
      });
      mockApiClient.put.mockResolvedValue({ success: true });

      const { result } = renderHook(() => useAdminRegistry(), {
        wrapper: createWrapper(customQueryClient),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
        expect(result.current.isLoadingStores).toBe(false);
        expect(result.current.externalStores).toHaveLength(2);
      });

      expect(result.current.totalCount).toBe(42);
      invalidateSpy.mockClear();

      await act(async () => {
        await result.current.reorderItems(['item-2', 'item-1']);
      });

      expect(mockApiClient.put).toHaveBeenCalledWith('/api/admin/registry-items', {
        action: 'reorder',
        orderedIds: ['item-2', 'item-1'],
      });
      await waitFor(() => {
        expect(result.current.data).toEqual([
          { id: 'item-2', name: 'Toaster', displayOrder: 0 },
          { id: 'item-1', name: 'Kettle', displayOrder: 1 },
        ]);
      });
      expect(result.current.totalCount).toBe(42);
      expect(result.current.paginationMeta).toMatchObject({
        totalCount: 42,
        page: 1,
        limit: 500,
        totalPages: 1,
        nextCursor: 'cursor-2',
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ADMIN_ONBOARDING_MILESTONES_QUERY_KEY,
      });

      invalidateSpy.mockClear();

      await act(async () => {
        await result.current.reorderStoreRegistries(['store-2', 'store-1']);
      });

      expect(mockApiClient.put).toHaveBeenCalledWith('/api/admin/external-registries', {
        action: 'reorder',
        orderedIds: ['store-2', 'store-1'],
      });
      await waitFor(() => {
        expect(result.current.externalStores).toEqual([
          { id: 'store-2', name: 'Heath Ceramics', url: 'https://heath.example', displayOrder: 0 },
          { id: 'store-1', name: 'Crate & Barrel', url: 'https://cb.example', displayOrder: 1 },
        ]);
        expect(result.current.isReorderStoresPending).toBe(false);
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ADMIN_ONBOARDING_MILESTONES_QUERY_KEY,
      });
      expect(successMessages).toEqual([
        'Reordered registry items successfully.',
        'Reordered linked store registries.',
      ]);
    });

    it('useAdminRegistryItem fetches target item directly via /api/registry/items/:id and unwraps { item } envelopes', async () => {
      const targetGift = { id: 'gift-35', name: 'Espresso Grinder' };
      mockApiClient.get.mockResolvedValueOnce({ item: targetGift });
      const { result } = renderHook(() => useAdminRegistryItem('gift-35'), {
        wrapper: createWrapper(queryClient),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(mockApiClient.get).toHaveBeenCalledWith('/api/registry/items/gift-35');
      expect(result.current.data).toEqual(targetGift);
    });

    it('useAdminSubEvents queries /api/admin/sub-events', async () => {
      mockApiClient.get.mockResolvedValueOnce([]);
      const { result } = renderHook(() => useAdminSubEvents(), {
        wrapper: createWrapper(queryClient),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(mockApiClient.get).toHaveBeenCalledWith('/api/admin/sub-events');
    });

    it('useAdminInvitationCodes queries /api/admin/invitation-codes/catalog?limit=1000', async () => {
      mockApiClient.get.mockResolvedValueOnce([]);
      const { result } = renderHook(() => useAdminInvitationCodes(), {
        wrapper: createWrapper(queryClient),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(mockApiClient.get).toHaveBeenCalledWith('/api/admin/invitation-codes/catalog?limit=1000');
    });

    it('useAdminInvitationCodes.batchUpdateTags applies one optimistic update, rolls back on error, and suppresses global MutationCache toasts', async () => {
      const onSuccessToastSpy = jest.fn();
      const onErrorToastSpy = jest.fn();
      const customQueryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
        mutationCache: new (await import('@tanstack/react-query')).MutationCache({
          onSuccess: (_data, _vars, _ctx, mutation) => {
            if (mutation.meta?.successMessage || mutation.meta?.showSuccessToast !== false) {
              onSuccessToastSpy();
            }
          },
          onError: (_err, _vars, _ctx, mutation) => {
            if (mutation.meta?.errorMessage || mutation.meta?.showErrorToast !== false) {
              onErrorToastSpy();
            }
          },
        }),
      });

      const initialGuests = [
        { id: 'inv-1', code: 'C1', guestName: 'Alice', partyTags: ['Family'], used: false },
        { id: 'inv-2', code: 'C2', guestName: 'Bob', partyTags: [], used: false },
        { id: 'inv-3', code: 'C3', guestName: 'Cara', partyTags: ['Friends'], used: false },
      ];
      mockApiClient.get.mockResolvedValueOnce(initialGuests);

      let resolvePost!: (_val: unknown) => void;
      mockApiClient.post.mockImplementationOnce(
        () =>
          new Promise((res) => {
            resolvePost = res;
          })
      );

      const { result } = renderHook(() => useAdminInvitationCodes(), {
        wrapper: createWrapper(customQueryClient),
      });
      await waitFor(() => expect(result.current.data).toHaveLength(3));

      let mutationPromise!: Promise<unknown>;
      act(() => {
        mutationPromise = result.current.batchUpdateTags(['inv-1', 'inv-2'], ['VIP'], 'add');
      });

      // Verify optimistic update applied before server resolves
      await waitFor(() => {
        const cached = customQueryClient.getQueryData<typeof initialGuests>([
          'admin-invitation-codes',
        ]);
        expect(cached?.[0].partyTags).toEqual(['Family', 'VIP']);
        expect(cached?.[1].partyTags).toEqual(['VIP']);
        expect(cached?.[2].partyTags).toEqual(['Friends']);
      });

      await act(async () => {
        resolvePost({
          success: true,
          count: 2,
          updatedCount: 2,
          records: [
            { ...initialGuests[0], partyTags: ['Family', 'VIP'] },
            { ...initialGuests[1], partyTags: ['VIP'] },
          ],
        });
        await mutationPromise;
      });

      expect(mockApiClient.post).toHaveBeenCalledTimes(1);
      expect(mockApiClient.post).toHaveBeenCalledWith('/api/admin/invitation-codes/batch', {
        ids: ['inv-1', 'inv-2'],
        tags: ['VIP'],
        action: 'add',
      });
      expect(onSuccessToastSpy).not.toHaveBeenCalled();

      // Verify rollback on failure and error toast suppression
      mockApiClient.post.mockRejectedValueOnce(new Error('Network failure'));
      await act(async () => {
        await expect(
          result.current.batchUpdateTags(['inv-1', 'inv-2'], ['VIP'], 'remove')
        ).rejects.toThrow('Network failure');
      });

      const rolledBack = customQueryClient.getQueryData<typeof initialGuests>([
        'admin-invitation-codes',
      ]);
      expect(rolledBack?.[0].partyTags).toEqual(['Family', 'VIP']);
      expect(rolledBack?.[1].partyTags).toEqual(['VIP']);
      expect(onErrorToastSpy).not.toHaveBeenCalled();
    });

    it('supports disabled option in wrapper hooks', async () => {
      const { result } = renderHook(() => useAdminSubEvents({ enabled: false }), {
        wrapper: createWrapper(queryClient),
      });
      expect(mockApiClient.get).not.toHaveBeenCalled();
      expect(result.current.isLoading).toBe(false);
      expect(result.current.data).toEqual([]);
    });
  });
});
