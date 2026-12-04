import type { QueryKey } from '@tanstack/react-query';
import { apiClient } from '@/features/admin';
import {
  useEntityOrchestration,
  type EntityReorderMessages,
  type EntityReorderOrderField,
} from '../useEntityOrchestration';

export interface AdminHookOptions {
  enabled?: boolean;
}

export interface UseAdminEntityOrchestrationOptions {
  queryKey: QueryKey;
  endpoint: string;
  fetchEndpoint?: string;
  reorderEndpoint?: string;
  reorderOrderField?: EntityReorderOrderField;
  reorderMessages?: EntityReorderMessages;
  invalidateQueryKeys?: readonly QueryKey[];
  entityName: string;
  options?: AdminHookOptions;
  enabled?: boolean;
}

export function useAdminEntityOrchestration<T extends { id: string }>({
  queryKey,
  endpoint,
  fetchEndpoint,
  reorderEndpoint,
  reorderOrderField,
  reorderMessages,
  invalidateQueryKeys,
  entityName,
  options,
  enabled,
}: UseAdminEntityOrchestrationOptions) {
  const resolvedEnabled = options !== undefined ? options.enabled : enabled;
  return useEntityOrchestration<T>({
    queryKey,
    endpoint,
    fetchEndpoint,
    reorderEndpoint,
    reorderOrderField,
    reorderMessages,
    invalidateQueryKeys,
    entityName,
    apiClient,
    enabled: resolvedEnabled,
  });
}
