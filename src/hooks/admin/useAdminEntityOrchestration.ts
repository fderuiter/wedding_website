import type { QueryKey } from '@tanstack/react-query';
import { apiClient } from '@/features/admin';
import { useEntityOrchestration } from '../useEntityOrchestration';

export interface AdminHookOptions {
  enabled?: boolean;
}

export interface UseAdminEntityOrchestrationOptions<T extends { id: string } = { id: string }> {
  queryKey: QueryKey;
  cacheQueryKeyPrefix?: QueryKey;
  projectCacheItem?: (_item: T, _cacheKey: QueryKey) => T;
  endpoint: string;
  fetchEndpoint?: string;
  invalidateQueryKeys?: readonly QueryKey[];
  entityName: string;
  options?: AdminHookOptions;
  enabled?: boolean;
}

export function useAdminEntityOrchestration<T extends { id: string }>({
  queryKey,
  cacheQueryKeyPrefix,
  projectCacheItem,
  endpoint,
  fetchEndpoint,
  invalidateQueryKeys,
  entityName,
  options,
  enabled,
}: UseAdminEntityOrchestrationOptions<T>) {
  const resolvedEnabled = options !== undefined ? options.enabled : enabled;
  return useEntityOrchestration<T>({
    queryKey,
    cacheQueryKeyPrefix,
    projectCacheItem,
    endpoint,
    fetchEndpoint,
    invalidateQueryKeys,
    entityName,
    apiClient,
    enabled: resolvedEnabled,
  });
}
