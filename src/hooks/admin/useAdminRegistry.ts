import { useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/features/admin';
import { ADMIN_ONBOARDING_MILESTONES_QUERY_KEY } from '@/lib/adminCacheSync';
import { REGISTRY_MAX_CATALOG_LIMIT } from '@/utils/registryPagination';
import { useAdminEntityOrchestration, type AdminHookOptions } from './useAdminEntityOrchestration';
import type {
  AdminUpdateContributorInput,
  ContributorStatus,
  ExternalRegistry,
  ExternalRegistryCreateInput,
  ExternalRegistryUpdateInput,
  RegistryItem,
} from '@/features/registry';

const ADMIN_REGISTRY_QUERY_KEY = ['admin-registry'] as const;
const ADMIN_REGISTRY_ENTITY_ENDPOINT = '/api/admin/registry-items';
const REGISTRY_INVALIDATE_QUERY_KEYS = [['registry-items'], ['admin-registry-item']] as const;
const ADMIN_EXTERNAL_STORES_QUERY_KEY = ['admin-external-registries'] as const;
const ADMIN_EXTERNAL_STORES_ENDPOINT = '/api/admin/external-registries';
const EXTERNAL_STORES_INVALIDATE_QUERY_KEYS = [['external-registries']] as const;

function sortByPriorityAndOrder(items: RegistryItem[]): RegistryItem[] {
  return items
    .map((item, originalIndex) => ({ item, originalIndex }))
    .sort((a, b) => {
      const priorityDiff = Number(Boolean(b.item.isMostWanted)) - Number(Boolean(a.item.isMostWanted));
      if (priorityDiff !== 0) return priorityDiff;
      const orderDiff = (a.item.displayOrder ?? 0) - (b.item.displayOrder ?? 0);
      if (orderDiff !== 0) return orderDiff;
      return a.originalIndex - b.originalIndex;
    })
    .map(({ item }) => item);
}

function unwrapRegistryItemResponse(res: unknown): Partial<RegistryItem> | null {
  if (!res || typeof res !== 'object') return null;
  if ('item' in res && (res as { item?: unknown }).item && typeof (res as { item?: unknown }).item === 'object') {
    return (res as { item: Partial<RegistryItem> }).item;
  }
  return res as Partial<RegistryItem>;
}

export function useAdminRegistry(options?: AdminHookOptions) {
  const queryClient = useQueryClient();
  const orchestration = useAdminEntityOrchestration<RegistryItem>({
    queryKey: ADMIN_REGISTRY_QUERY_KEY,
    endpoint: '/api/registry/items',
    fetchEndpoint: `/api/registry/items?limit=${REGISTRY_MAX_CATALOG_LIMIT}`,
    invalidateQueryKeys: REGISTRY_INVALIDATE_QUERY_KEYS,
    entityName: 'registry item',
    options,
  });

  const storesEnabled =
    (options?.enabled ?? true) && !orchestration.isLoading && !orchestration.error;

  const storesOrchestration = useAdminEntityOrchestration<ExternalRegistry>({
    queryKey: ADMIN_EXTERNAL_STORES_QUERY_KEY,
    endpoint: ADMIN_EXTERNAL_STORES_ENDPOINT,
    fetchEndpoint: `${ADMIN_EXTERNAL_STORES_ENDPOINT}?orderBy=displayOrder&orderDir=asc&limit=100`,
    invalidateQueryKeys: EXTERNAL_STORES_INVALIDATE_QUERY_KEYS,
    entityName: 'store registry',
    enabled: storesEnabled,
  });

  const externalStores = useMemo<ExternalRegistry[]>(() => {
    const raw = storesOrchestration.data ?? [];
    return [...raw].sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0));
  }, [storesOrchestration.data]);

  const invalidateExternalStoreQueries = () => {
    queryClient.invalidateQueries({ queryKey: ADMIN_EXTERNAL_STORES_QUERY_KEY });
    for (const key of EXTERNAL_STORES_INVALIDATE_QUERY_KEYS) {
      queryClient.invalidateQueries({ queryKey: key });
    }
    queryClient.invalidateQueries({ queryKey: ADMIN_ONBOARDING_MILESTONES_QUERY_KEY });
  };

  const { mutateAsync: mutateCreateStoreRegistry, isPending: isCreateStorePending } =
    useMutation({
      mutationFn: async (input: ExternalRegistryCreateInput) =>
        apiClient.post<ExternalRegistry>('/api/registry/stores', input),
      onSuccess: () => {
        invalidateExternalStoreQueries();
      },
    });

  const { mutateAsync: mutateReorderStoreRegistries, isPending: isReorderStoresPending } =
    useMutation({
      mutationFn: async (orderedIds: string[]) =>
        apiClient.put(ADMIN_EXTERNAL_STORES_ENDPOINT, {
          action: 'reorder',
          orderedIds,
        }),
      onMutate: async (orderedIds) => {
        await queryClient.cancelQueries({ queryKey: ADMIN_EXTERNAL_STORES_QUERY_KEY });
        const previousStores = queryClient.getQueryData<ExternalRegistry[]>(
          ADMIN_EXTERNAL_STORES_QUERY_KEY
        );
        if (Array.isArray(previousStores)) {
          const storeMap = new Map<string, ExternalRegistry>(
            previousStores.map((store) => [store.id, store])
          );
          const reordered: ExternalRegistry[] = [];
          for (const id of orderedIds) {
            const match = storeMap.get(id);
            if (match) {
              reordered.push({ ...match, displayOrder: reordered.length });
              storeMap.delete(id);
            }
          }
          for (const remaining of storeMap.values()) {
            reordered.push({ ...remaining, displayOrder: reordered.length });
          }
          queryClient.setQueryData<ExternalRegistry[]>(
            ADMIN_EXTERNAL_STORES_QUERY_KEY,
            reordered
          );
        }
        return { previousStores };
      },
      onError: (_err, _orderedIds, context) => {
        if (context && context.previousStores !== undefined) {
          queryClient.setQueryData(
            ADMIN_EXTERNAL_STORES_QUERY_KEY,
            context.previousStores
          );
        }
      },
      onSuccess: () => {
        invalidateExternalStoreQueries();
      },
      meta: {
        successMessage: 'Reordered linked store registries.',
        errorMessage: 'Failed to reorder linked store registries.',
      },
    });

  const invalidateRelatedRegistryQueries = () => {
    for (const key of REGISTRY_INVALIDATE_QUERY_KEYS) {
      queryClient.invalidateQueries({ queryKey: key });
    }
  };

  const { mutateAsync: mutateReorderItems } = useMutation({
    mutationFn: async (orderedIds: string[]) =>
      apiClient.put(ADMIN_REGISTRY_ENTITY_ENDPOINT, {
        action: 'reorder',
        orderedIds,
      }),
    onMutate: async (orderedIds) => {
      await queryClient.cancelQueries({ queryKey: ADMIN_REGISTRY_QUERY_KEY });
      const previousData = queryClient.getQueryData<RegistryItem[]>(ADMIN_REGISTRY_QUERY_KEY);
      if (Array.isArray(previousData)) {
        const itemMap = new Map<string, RegistryItem>(previousData.map((item) => [item.id, item]));
        const reordered: RegistryItem[] = [];
        for (const id of orderedIds) {
          const match = itemMap.get(id);
          if (match) {
            reordered.push({ ...match, displayOrder: reordered.length });
            itemMap.delete(id);
          }
        }
        for (const remaining of itemMap.values()) {
          reordered.push({ ...remaining, displayOrder: reordered.length });
        }
        queryClient.setQueryData<RegistryItem[]>(ADMIN_REGISTRY_QUERY_KEY, reordered);
      }
      return { previousData };
    },
    onError: (_err, _orderedIds, context) => {
      if (context && context.previousData !== undefined) {
        queryClient.setQueryData(ADMIN_REGISTRY_QUERY_KEY, context.previousData);
      }
    },
    onSuccess: () => {
      invalidateRelatedRegistryQueries();
    },
    meta: {
      successMessage: 'Reordered registry items successfully.',
      errorMessage: 'Failed to reorder registry items.',
    },
  });

  const { mutateAsync: mutateToggleMostWanted } = useMutation({
    mutationFn: async ({ id, isMostWanted }: { id: string; isMostWanted: boolean }) => {
      const res = await apiClient.put<unknown>(
        `${ADMIN_REGISTRY_ENTITY_ENDPOINT}/${encodeURIComponent(id)}`,
        { isMostWanted }
      );
      return unwrapRegistryItemResponse(res);
    },
    onMutate: async ({ id, isMostWanted }) => {
      await queryClient.cancelQueries({ queryKey: ADMIN_REGISTRY_QUERY_KEY });
      const previousData = queryClient.getQueryData<RegistryItem[]>(ADMIN_REGISTRY_QUERY_KEY);
      if (Array.isArray(previousData)) {
        queryClient.setQueryData<RegistryItem[]>(
          ADMIN_REGISTRY_QUERY_KEY,
          sortByPriorityAndOrder(
            previousData.map((item) => (item.id === id ? { ...item, isMostWanted } : item))
          )
        );
      }
      return { previousData };
    },
    onError: (_err, _variables, context) => {
      if (context && context.previousData !== undefined) {
        queryClient.setQueryData(ADMIN_REGISTRY_QUERY_KEY, context.previousData);
      }
    },
    onSuccess: (updatedRecord, { id, isMostWanted }) => {
      queryClient.setQueryData<RegistryItem[] | undefined>(
        ADMIN_REGISTRY_QUERY_KEY,
        (old) =>
          Array.isArray(old)
            ? sortByPriorityAndOrder(
              old.map((item) => {
                if (item.id !== id) return item;
                return {
                  ...item,
                  ...(updatedRecord ?? {}),
                  isMostWanted:
                    typeof updatedRecord?.isMostWanted === 'boolean'
                      ? updatedRecord.isMostWanted
                      : isMostWanted,
                  image: updatedRecord?.image ?? item.image,
                  contributors: updatedRecord?.contributors ?? item.contributors,
                };
              })
            )
            : old
      );
      invalidateRelatedRegistryQueries();
    },
    meta: {
      successMessage: 'Updated registry item priority.',
      errorMessage: 'Failed to update registry item priority.',
    },
  });

  const { mutateAsync: mutateContributorAction, isPending: isContributorActionPending } =
    useMutation({
      mutationFn: async ({
        contributorId,
        action,
      }: {
        contributorId: string;
        action: 'confirm' | 'remind' | 'void';
      }) => {
        return apiClient.post<{
          action: 'confirm' | 'remind' | 'void';
          changed: boolean;
          contributor: {
            id: string;
            status: string;
            refundedAmount: number;
            reminderEmailSentAt?: string | null;
          };
          item?: RegistryItem | null;
        }>(`/api/admin/contributors/${encodeURIComponent(contributorId)}/action`, {
          action,
        });
      },
      onSuccess: (response) => {
        if (response?.item && response.item.id) {
          const updatedItem = response.item;
          queryClient.setQueryData<RegistryItem[] | undefined>(
            ADMIN_REGISTRY_QUERY_KEY,
            (old) =>
              Array.isArray(old)
                ? old.map((entry) => (entry.id === updatedItem.id ? updatedItem : entry))
                : old
          );
        } else if (response?.contributor?.id) {
          queryClient.setQueryData<RegistryItem[] | undefined>(
            ADMIN_REGISTRY_QUERY_KEY,
            (old) =>
              Array.isArray(old)
                ? old.map((entry) => ({
                  ...entry,
                  contributors: Array.isArray(entry.contributors)
                    ? entry.contributors.map((c) =>
                      c.id === response.contributor.id
                        ? {
                          ...c,
                          status: response.contributor.status as any,
                          refundedAmount: response.contributor.refundedAmount,
                          reminderEmailSentAt: response.contributor.reminderEmailSentAt,
                        }
                        : c
                    )
                    : entry.contributors,
                }))
                : old
          );
        }
        queryClient.invalidateQueries({ queryKey: ADMIN_REGISTRY_QUERY_KEY });
        invalidateRelatedRegistryQueries();
      },
    });

  const { mutateAsync: mutateUnclaimItem, isPending: isUnclaimPending } = useMutation({
    mutationFn: async ({
      itemId,
      confirmVerifiedPayment = false,
    }: {
      itemId: string;
      confirmVerifiedPayment?: boolean;
    }) => {
      const res = await apiClient.post<{ item?: RegistryItem }>(
        `/api/admin/registry/items/${encodeURIComponent(itemId)}/unclaim`,
        { confirmVerifiedPayment }
      );
      return unwrapRegistryItemResponse(res) as RegistryItem | null;
    },
    onSuccess: (updatedItem, { itemId }) => {
      if (updatedItem) {
        queryClient.setQueryData<RegistryItem[] | undefined>(
          ADMIN_REGISTRY_QUERY_KEY,
          (old) =>
            Array.isArray(old)
              ? old.map((entry) => (entry.id === itemId ? { ...entry, ...updatedItem } : entry))
              : old
        );
      }
      queryClient.invalidateQueries({ queryKey: ADMIN_REGISTRY_QUERY_KEY });
      invalidateRelatedRegistryQueries();
    },
  });

  const { mutateAsync: mutateUpdateContributor, isPending: isUpdateContributorPending } =
    useMutation({
      mutationFn: async ({
        contributorId,
        data,
      }: {
        contributorId: string;
        data: Partial<AdminUpdateContributorInput>;
      }) => {
        return apiClient.patch<{
          contributor: RegistryItem['contributors'][number];
          item?: RegistryItem | null;
        }>(`/api/admin/contributors/${encodeURIComponent(contributorId)}`, data);
      },
      onSuccess: (response) => {
        if (response?.item && response.item.id) {
          const updatedItem = response.item;
          queryClient.setQueryData<RegistryItem[] | undefined>(
            ADMIN_REGISTRY_QUERY_KEY,
            (old) =>
              Array.isArray(old)
                ? old.map((entry) => (entry.id === updatedItem.id ? updatedItem : entry))
                : old
          );
        }
        queryClient.invalidateQueries({ queryKey: ADMIN_REGISTRY_QUERY_KEY });
        invalidateRelatedRegistryQueries();
      },
    });

  const { mutateAsync: mutateDeleteContributor, isPending: isDeleteContributorPending } =
    useMutation({
      mutationFn: async ({
        contributorId,
        confirmVerifiedPayment = false,
      }: {
        contributorId: string;
        confirmVerifiedPayment?: boolean;
      }) => {
        return apiClient.delete<{
          deletedId: string;
          item?: RegistryItem | null;
        }>(`/api/admin/contributors/${encodeURIComponent(contributorId)}`, {
          confirmVerifiedPayment,
        });
      },
      onSuccess: (response) => {
        if (response?.item && response.item.id) {
          const updatedItem = response.item;
          queryClient.setQueryData<RegistryItem[] | undefined>(
            ADMIN_REGISTRY_QUERY_KEY,
            (old) =>
              Array.isArray(old)
                ? old.map((entry) => (entry.id === updatedItem.id ? updatedItem : entry))
                : old
          );
        }
        queryClient.invalidateQueries({ queryKey: ADMIN_REGISTRY_QUERY_KEY });
        invalidateRelatedRegistryQueries();
      },
    });

  return {
    ...orchestration,
    externalStores,
    isLoadingStores: storesOrchestration.isLoading,
    createStoreRegistry: (input: ExternalRegistryCreateInput) =>
      mutateCreateStoreRegistry(input),
    updateStoreRegistry: (id: string, input: ExternalRegistryUpdateInput) => {
      const { note, displayOrder, ...rest } = input;
      return storesOrchestration.update(id, {
        ...rest,
        ...(note !== undefined ? { note: note ?? '' } : {}),
        ...(typeof displayOrder === 'number' ? { displayOrder } : {}),
      });
    },
    deleteStoreRegistry: (id: string) => storesOrchestration.remove(id),
    reorderStoreRegistries: (orderedIds: string[]) =>
      mutateReorderStoreRegistries(orderedIds),
    isCreateStorePending,
    isReorderStoresPending,
    reorderItems: (orderedIds: string[]) => mutateReorderItems(orderedIds),
    toggleMostWanted: (id: string, isMostWanted: boolean) =>
      mutateToggleMostWanted({ id, isMostWanted }),
    performContributorAction: (
      contributorId: string,
      action: 'confirm' | 'remind' | 'void'
    ) => mutateContributorAction({ contributorId, action }),
    isContributorActionPending,
    unclaimItem: (itemId: string, confirmVerifiedPayment = false) =>
      mutateUnclaimItem({ itemId, confirmVerifiedPayment }),
    isUnclaimPending,
    updateContributor: (
      contributorId: string,
      data: {
        name?: string;
        email?: string | null;
        amount?: number;
        status?: ContributorStatus;
        message?: string | null;
        confirmVerifiedPayment?: boolean;
      }
    ) => mutateUpdateContributor({ contributorId, data }),
    isUpdateContributorPending,
    deleteContributor: (contributorId: string, confirmVerifiedPayment = false) =>
      mutateDeleteContributor({ contributorId, confirmVerifiedPayment }),
    isDeleteContributorPending,
  };
}

export function useAdminRegistryItem(itemId?: string) {
  return useQuery<RegistryItem | null, Error>({
    queryKey: ['admin-registry-item', itemId ?? ''],
    enabled: Boolean(itemId),
    queryFn: async () => {
      if (!itemId) return null;
      const res = await apiClient.get<RegistryItem | RegistryItem[] | { item?: RegistryItem }>(
        `/api/registry/items/${encodeURIComponent(itemId)}`
      );
      if (Array.isArray(res)) {
        return res.find((item) => item.id === itemId) ?? null;
      }
      if (res && typeof res === 'object' && 'item' in res && res.item) {
        return res.item;
      }
      return (res as RegistryItem | null) ?? null;
    },
  });
}

