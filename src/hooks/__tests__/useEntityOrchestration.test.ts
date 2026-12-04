import { renderHook, act, waitFor } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEntityOrchestration } from '../useEntityOrchestration';
import { ApiClient } from '@/lib/apiClient';

interface TestItem {
  id: string;
  name: string;
  position?: number;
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

describe('useEntityOrchestration', () => {
  let queryClient: QueryClient;
  let mockApiClient: jest.Mocked<ApiClient>;

  const queryKey = ['test-entities'];
  const endpoint = '/api/test-entities';
  const entityName = 'Test Entity';

  const initialItems: TestItem[] = [
    { id: '1', name: 'Item One', position: 1 },
    { id: '2', name: 'Item Two', position: 2 },
    { id: '3', name: 'Item Three', position: 3 },
    { id: '4', name: 'Item Four', position: 4 },
  ];

  beforeEach(() => {
    queryClient = createTestQueryClient();
    mockApiClient = {
      get: jest.fn(),
      post: jest.fn(),
      put: jest.fn(),
      delete: jest.fn(),
    } as unknown as jest.Mocked<ApiClient>;
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('fetches entities successfully', async () => {
    mockApiClient.get.mockResolvedValue(initialItems);

    const { result } = renderHook(
      () =>
        useEntityOrchestration<TestItem>({
          queryKey,
          endpoint,
          entityName,
          apiClient: mockApiClient,
        }),
      { wrapper: createWrapper(queryClient) }
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.data).toEqual(initialItems);
    expect(mockApiClient.get).toHaveBeenCalledWith(endpoint);
  });

  describe('optimistic reordering', () => {
    beforeEach(() => {
      queryClient.setQueryData<TestItem[]>(queryKey, initialItems);
    });

    it('optimistically reorders cached entities according to orderedIds', async () => {
      mockApiClient.put.mockResolvedValue({ success: true });

      const { result } = renderHook(
        () =>
          useEntityOrchestration<TestItem>({
            queryKey,
            endpoint,
            entityName,
            apiClient: mockApiClient,
          }),
        { wrapper: createWrapper(queryClient) }
      );

      const orderedIds = ['3', '1', '4', '2'];

      await act(async () => {
        await result.current.reorder(orderedIds);
      });

      const cachedData = queryClient.getQueryData<TestItem[]>(queryKey);
      expect(cachedData).toEqual([
        { id: '3', name: 'Item Three', position: 3 },
        { id: '1', name: 'Item One', position: 1 },
        { id: '4', name: 'Item Four', position: 4 },
        { id: '2', name: 'Item Two', position: 2 },
      ]);

      expect(mockApiClient.put).toHaveBeenCalledWith(endpoint, {
        action: 'reorder',
        orderedIds,
      });
    });

    it('preserves unlisted entities by appending them to the end', async () => {
      mockApiClient.put.mockResolvedValue({ success: true });

      const { result } = renderHook(
        () =>
          useEntityOrchestration<TestItem>({
            queryKey,
            endpoint,
            entityName,
            apiClient: mockApiClient,
          }),
        { wrapper: createWrapper(queryClient) }
      );

      const orderedIds = ['3', '1'];

      await act(async () => {
        await result.current.reorder(orderedIds);
      });

      const cachedData = queryClient.getQueryData<TestItem[]>(queryKey);
      expect(cachedData).toEqual([
        { id: '3', name: 'Item Three', position: 3 },
        { id: '1', name: 'Item One', position: 1 },
        { id: '2', name: 'Item Two', position: 2 },
        { id: '4', name: 'Item Four', position: 4 },
      ]);
    });

    it('handles IDs in orderedIds that do not exist in previousData safely', async () => {
      mockApiClient.put.mockResolvedValue({ success: true });

      const { result } = renderHook(
        () =>
          useEntityOrchestration<TestItem>({
            queryKey,
            endpoint,
            entityName,
            apiClient: mockApiClient,
          }),
        { wrapper: createWrapper(queryClient) }
      );

      const orderedIds = ['non-existent-id', '2', '1'];

      await act(async () => {
        await result.current.reorder(orderedIds);
      });

      const cachedData = queryClient.getQueryData<TestItem[]>(queryKey);
      expect(cachedData).toEqual([
        { id: '2', name: 'Item Two', position: 2 },
        { id: '1', name: 'Item One', position: 1 },
        { id: '3', name: 'Item Three', position: 3 },
        { id: '4', name: 'Item Four', position: 4 },
      ]);
    });

    it('rolls back to previousData when reorder API call fails', async () => {
      mockApiClient.put.mockRejectedValue(new Error('Network error'));

      const { result } = renderHook(
        () =>
          useEntityOrchestration<TestItem>({
            queryKey,
            endpoint,
            entityName,
            apiClient: mockApiClient,
          }),
        { wrapper: createWrapper(queryClient) }
      );

      await act(async () => {
        try {
          await result.current.reorder(['4', '3', '2', '1']);
        } catch {
          // Ignore expected rejection
        }
      });

      const cachedData = queryClient.getQueryData<TestItem[]>(queryKey);
      expect(cachedData).toEqual(initialItems);
    });

    it('supports reorderEndpoint, reorderOrderField, reorderMessages, isReordering, pagination metadata preservation, and milestone invalidation', async () => {
      const { attachResponsePaginationMeta } = await import('@/lib/apiClient');
      const { ADMIN_ONBOARDING_MILESTONES_QUERY_KEY } = await import('@/lib/adminCacheSync');
      const { MutationCache } = await import('@tanstack/react-query');

      interface OrderedTestItem {
        id: string;
        name: string;
        displayOrder: number;
      }

      const successToasts: string[] = [];
      const errorToasts: string[] = [];
      const customQueryClient = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
        mutationCache: new MutationCache({
          onSuccess: (_data, _vars, _ctx, mutation) => {
            if (typeof mutation.meta?.successMessage === 'string') {
              successToasts.push(mutation.meta.successMessage);
            }
          },
          onError: (_err, _vars, _ctx, mutation) => {
            if (typeof mutation.meta?.errorMessage === 'string') {
              errorToasts.push(mutation.meta.errorMessage);
            }
          },
        }),
      });

      const itemsWithMeta: OrderedTestItem[] = [
        { id: 'a', name: 'Alpha', displayOrder: 0 },
        { id: 'b', name: 'Beta', displayOrder: 1 },
        { id: 'c', name: 'Gamma', displayOrder: 2 },
      ];
      attachResponsePaginationMeta(itemsWithMeta, {
        totalCount: 25,
        page: 2,
        limit: 10,
        totalPages: 3,
      });
      mockApiClient.get.mockResolvedValueOnce(itemsWithMeta);

      let resolvePut!: (value: unknown) => void;
      mockApiClient.put.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePut = resolve;
          })
      );

      const invalidateSpy = jest.spyOn(customQueryClient, 'invalidateQueries');

      const { result } = renderHook(
        () =>
          useEntityOrchestration<OrderedTestItem>({
            queryKey: ['ordered-entities'],
            endpoint: '/api/items',
            reorderEndpoint: '/api/admin/items',
            reorderOrderField: 'displayOrder',
            reorderMessages: {
              successMessage: 'Custom reorder succeeded.',
              errorMessage: 'Custom reorder failed.',
            },
            entityName: 'ordered item',
            apiClient: mockApiClient,
          }),
        { wrapper: createWrapper(customQueryClient) }
      );

      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.totalCount).toBe(25);
      expect(result.current.isReordering).toBe(false);

      let pendingPromise!: Promise<unknown>;
      act(() => {
        pendingPromise = result.current.reorder(['c', 'a']);
      });

      await waitFor(() => {
        expect(result.current.isReordering).toBe(true);
        expect(result.current.data).toEqual([
          { id: 'c', name: 'Gamma', displayOrder: 0 },
          { id: 'a', name: 'Alpha', displayOrder: 1 },
          { id: 'b', name: 'Beta', displayOrder: 2 },
        ]);
      });

      expect(result.current.totalCount).toBe(25);
      expect(result.current.paginationMeta).toEqual(
        expect.objectContaining({
          totalCount: 25,
          page: 2,
          limit: 10,
          totalPages: 3,
        })
      );

      await act(async () => {
        resolvePut({ success: true });
        await pendingPromise;
      });

      await waitFor(() => {
        expect(result.current.isReordering).toBe(false);
      });
      expect(mockApiClient.put).toHaveBeenCalledWith('/api/admin/items', {
        action: 'reorder',
        orderedIds: ['c', 'a'],
      });
      expect(successToasts).toEqual(['Custom reorder succeeded.']);
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ADMIN_ONBOARDING_MILESTONES_QUERY_KEY,
      });

      mockApiClient.put.mockRejectedValueOnce(new Error('Reorder failed'));
      await act(async () => {
        await expect(result.current.reorder(['b', 'c', 'a'])).rejects.toThrow('Reorder failed');
      });
      expect(errorToasts).toEqual(['Custom reorder failed.']);
    });
  });

  describe('CRUD operations', () => {
    beforeEach(() => {
      queryClient.setQueryData<TestItem[]>(queryKey, initialItems);
    });

    it('optimistically creates an item and updates on success', async () => {
      const newItemPayload = { name: 'Item Five' };
      const createdItem: TestItem = { id: '5', name: 'Item Five', position: 5 };
      mockApiClient.post.mockResolvedValue(createdItem);

      const { result } = renderHook(
        () =>
          useEntityOrchestration<TestItem>({
            queryKey,
            endpoint,
            entityName,
            apiClient: mockApiClient,
          }),
        { wrapper: createWrapper(queryClient) }
      );

      await act(async () => {
        await result.current.create(newItemPayload);
      });

      const cachedData = queryClient.getQueryData<TestItem[]>(queryKey);
      expect(cachedData).toContainEqual(createdItem);
      expect(mockApiClient.post).toHaveBeenCalledWith(endpoint, newItemPayload);
    });

    it('optimistically updates an item', async () => {
      const updatedItem: TestItem = { id: '2', name: 'Updated Item Two', position: 2 };
      mockApiClient.put.mockResolvedValue(updatedItem);

      const { result } = renderHook(
        () =>
          useEntityOrchestration<TestItem>({
            queryKey,
            endpoint,
            entityName,
            apiClient: mockApiClient,
          }),
        { wrapper: createWrapper(queryClient) }
      );

      await act(async () => {
        await result.current.update('2', { name: 'Updated Item Two' });
      });

      const cachedData = queryClient.getQueryData<TestItem[]>(queryKey);
      expect(cachedData?.find((item) => item.id === '2')).toEqual(updatedItem);
      expect(mockApiClient.put).toHaveBeenCalledWith(`${endpoint}/2`, { name: 'Updated Item Two' });
    });

    it('optimistically removes an item', async () => {
      mockApiClient.delete.mockResolvedValue({ success: true });

      const { result } = renderHook(
        () =>
          useEntityOrchestration<TestItem>({
            queryKey,
            endpoint,
            entityName,
            apiClient: mockApiClient,
          }),
        { wrapper: createWrapper(queryClient) }
      );

      await act(async () => {
        await result.current.remove('2');
      });

      const cachedData = queryClient.getQueryData<TestItem[]>(queryKey);
      expect(cachedData?.find((item) => item.id === '2')).toBeUndefined();
      expect(cachedData?.length).toBe(3);
      expect(mockApiClient.delete).toHaveBeenCalledWith(`${endpoint}/2`);
    });

    it('supports fetchEndpoint, unwraps { item } mutation envelopes, and invalidates related query keys', async () => {
      const paginatedResponse = {
        items: initialItems,
        total: 4,
        page: 1,
        limit: 500,
        totalPages: 1,
      };
      mockApiClient.get.mockResolvedValueOnce(paginatedResponse);
      mockApiClient.post.mockResolvedValueOnce({
        message: 'Created',
        item: { id: '5', name: 'Wrapped Item Five', position: 5 },
      });
      mockApiClient.put.mockResolvedValueOnce({
        message: 'Updated',
        item: { id: '5', name: 'Renamed Item Five', position: 5 },
      });

      const invalidateSpy = jest.spyOn(queryClient, 'invalidateQueries');

      const { result } = renderHook(
        () =>
          useEntityOrchestration<TestItem>({
            queryKey,
            endpoint,
            fetchEndpoint: `${endpoint}?limit=500`,
            invalidateQueryKeys: [['public-entities'], ['single-entity']],
            entityName,
            apiClient: mockApiClient,
          }),
        { wrapper: createWrapper(queryClient) }
      );

      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(mockApiClient.get).toHaveBeenCalledWith(`${endpoint}?limit=500`);
      expect(result.current.data).toEqual(initialItems);

      await act(async () => {
        const created = await result.current.create({ name: 'Wrapped Item Five' });
        expect(created).toEqual({ id: '5', name: 'Wrapped Item Five', position: 5 });
      });
      expect(mockApiClient.post).toHaveBeenCalledWith(endpoint, { name: 'Wrapped Item Five' });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['public-entities'] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['single-entity'] });

      await act(async () => {
        const updated = await result.current.update('5', { name: 'Renamed Item Five' });
        expect(updated).toEqual({ id: '5', name: 'Renamed Item Five', position: 5 });
      });
      expect(mockApiClient.put).toHaveBeenCalledWith(`${endpoint}/5`, { name: 'Renamed Item Five' });
      expect(queryClient.getQueryData<TestItem[]>(queryKey)?.find((i) => i.id === '5')?.name).toBe(
        'Renamed Item Five'
      );
    });

    it('updates and rolls back paginated { items, total, limit, totalPages } caches on remove', async () => {
      const paginatedKey = ['paginated-entities', 1, 2] as const;
      const initialPaginated = {
        items: initialItems.slice(0, 3),
        total: 3,
        page: 1,
        limit: 2,
        totalPages: 2,
      };
      queryClient.setQueryData(paginatedKey, initialPaginated);
      mockApiClient.delete.mockResolvedValueOnce({ success: true });

      const { result } = renderHook(
        () =>
          useEntityOrchestration<TestItem>({
            queryKey: paginatedKey,
            endpoint,
            entityName,
            apiClient: mockApiClient,
            enabled: false,
          }),
        { wrapper: createWrapper(queryClient) }
      );

      await act(async () => {
        await result.current.remove('2');
      });

      expect(queryClient.getQueryData(paginatedKey)).toEqual({
        items: [initialItems[0], initialItems[2]],
        total: 2,
        page: 1,
        limit: 2,
        totalPages: 1,
      });

      mockApiClient.delete.mockRejectedValueOnce(new Error('Delete failed'));
      await act(async () => {
        await expect(result.current.remove('1')).rejects.toThrow('Delete failed');
      });

      expect(queryClient.getQueryData(paginatedKey)).toEqual({
        items: [initialItems[0], initialItems[2]],
        total: 2,
        page: 1,
        limit: 2,
        totalPages: 1,
      });
    });

    it('exposes totalCount and paginationMeta from attached response metadata and adjusts totalCount on optimistic create/remove', async () => {
      const { attachResponsePaginationMeta } = await import('@/lib/apiClient');
      const itemsWithMeta = [...initialItems];
      attachResponsePaginationMeta(itemsWithMeta, {
        totalCount: 122,
        page: 1,
        limit: 1000,
        totalPages: 1,
      });
      mockApiClient.get.mockResolvedValueOnce(itemsWithMeta);
      const { result } = renderHook(
        () =>
          useEntityOrchestration<TestItem>({
            queryKey: ['meta-entities'],
            endpoint,
            entityName,
            apiClient: mockApiClient,
          }),
        { wrapper: createWrapper(queryClient) }
      );

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.totalCount).toBe(122);
      expect(result.current.paginationMeta).toEqual(
        expect.objectContaining({
          totalCount: 122,
          limit: 1000,
        })
      );

      let resolvePost!: (val: TestItem) => void;
      mockApiClient.post.mockImplementationOnce(
        () =>
          new Promise<TestItem>((res) => {
            resolvePost = res;
          })
      );

      let createPromise!: Promise<TestItem>;
      await act(async () => {
        createPromise = result.current.create({ name: 'Optimistic Six' });
      });

      await waitFor(() => {
        expect(result.current.totalCount).toBe(123);
      });

      await act(async () => {
        resolvePost({ id: '6', name: 'Optimistic Six', position: 6 });
        await createPromise;
      });
    });
  });
});
