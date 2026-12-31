import React from 'react';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAdminSettings } from '../useAdminSettings';
import { apiClient } from '@/features/admin';

jest.mock('@/features/admin/apiClient', () => ({
  apiClient: {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    delete: jest.fn(),
  },
}));

const createTestQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

const createWrapper = (queryClient: QueryClient) => {
  const Wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: queryClient }, children);
  Wrapper.displayName = 'TestQueryClientWrapper';
  return Wrapper;
};

describe('useAdminSettings', () => {
  let queryClient: QueryClient;
  const mockApiClient = apiClient as jest.Mocked<typeof apiClient>;

  beforeEach(() => {
    queryClient = createTestQueryClient();
    jest.clearAllMocks();
  });

  it('fetches both active settings and profiles list by default', async () => {
    mockApiClient.get.mockImplementation(async (url: string) => {
      if (url === '/api/admin/settings?list=true') {
        return [{ id: 'global', coupleNames: 'Alex & Sam' }];
      }
      return { id: 'global', travelAdvice: 'Fly into SFO' };
    });

    const { result } = renderHook(() => useAdminSettings(), {
      wrapper: createWrapper(queryClient),
    });

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
      expect(result.current.loadingList).toBe(false);
    });

    expect(mockApiClient.get).toHaveBeenCalledWith('/api/admin/settings');
    expect(mockApiClient.get).toHaveBeenCalledWith('/api/admin/settings?list=true');
    expect(result.current.config).toEqual({ id: 'global', travelAdvice: 'Fly into SFO' });
    expect(result.current.profiles).toEqual([{ id: 'global', coupleNames: 'Alex & Sam' }]);
  });

  it('skips both settings and profiles queries when enabled is false', () => {
    const { result } = renderHook(
      () => useAdminSettings('global', { enabled: false, includeProfiles: false }),
      { wrapper: createWrapper(queryClient) }
    );

    expect(mockApiClient.get).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);
    expect(result.current.loadingList).toBe(false);
    expect(result.current.config).toBeUndefined();
    expect(result.current.profiles).toBeUndefined();
  });

  it('skips /api/admin/settings?list=true when includeProfiles is false', async () => {
    mockApiClient.get.mockResolvedValue({ id: 'global', travelAdvice: 'Shuttle departs at 3 PM' });

    const { result } = renderHook(
      () => useAdminSettings('global', { enabled: true, includeProfiles: false }),
      { wrapper: createWrapper(queryClient) }
    );

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(mockApiClient.get).toHaveBeenCalledTimes(1);
    expect(mockApiClient.get).toHaveBeenCalledWith('/api/admin/settings');
    expect(mockApiClient.get).not.toHaveBeenCalledWith('/api/admin/settings?list=true');
    expect(result.current.config).toEqual({
      id: 'global',
      travelAdvice: 'Shuttle departs at 3 PM',
    });
    expect(result.current.profiles).toBeUndefined();

    const invalidateSpy = jest.spyOn(queryClient, 'invalidateQueries');
    act(() => {
      result.current.fetchAll();
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['admin-settings', 'global'] });
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['admin-profiles-list'] });
  });

  it('targets loaded tenant config.id on saveSettings instead of hardcoding ?id=global', async () => {
    mockApiClient.get.mockResolvedValue({
      id: 'site-alice',
      subdomain: 'alice',
      travelAdvice: 'Fly into ORD',
    });
    mockApiClient.put.mockResolvedValue({
      id: 'site-alice',
      subdomain: 'alice',
      travelAdvice: 'Updated travel advice',
    });

    const { result } = renderHook(
      () => useAdminSettings(undefined, { enabled: true, includeProfiles: false }),
      { wrapper: createWrapper(queryClient) }
    );

    await waitFor(() => {
      expect(result.current.config?.id).toBe('site-alice');
    });

    await act(async () => {
      await result.current.saveSettings({ travelAdvice: 'Updated travel advice' });
    });

    expect(mockApiClient.put).toHaveBeenCalledWith(
      '/api/admin/settings?id=site-alice',
      expect.objectContaining({ travelAdvice: 'Updated travel advice' }),
    );
  });
});
