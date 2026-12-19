import { useAdminEntityOrchestration, type AdminHookOptions } from './useAdminEntityOrchestration';
import type { ContentNodeDTO } from '@/features/content';

interface UseAdminContentOptions extends AdminHookOptions {
  type?: string;
}

const ADMIN_CONTENT_NODES_QUERY_KEY = ['admin-content-nodes'] as const;

export function useAdminContent(options?: UseAdminContentOptions) {
  const normalizedType = options?.type?.trim() || undefined;
  const queryKey = normalizedType
    ? ([...ADMIN_CONTENT_NODES_QUERY_KEY, normalizedType] as const)
    : ADMIN_CONTENT_NODES_QUERY_KEY;
  const fetchEndpoint = normalizedType
    ? `/api/admin/content-nodes?type=${encodeURIComponent(normalizedType)}`
    : '/api/admin/content-nodes';

  return useAdminEntityOrchestration<ContentNodeDTO>({
    queryKey,
    endpoint: '/api/admin/content-nodes',
    fetchEndpoint,
    invalidateQueryKeys: [ADMIN_CONTENT_NODES_QUERY_KEY],
    entityName: 'content node',
    options,
  });
}

