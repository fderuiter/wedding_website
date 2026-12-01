import { useMutation, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { apiClient } from '@/features/admin';
import type {
  InvitationCatalogView,
  InvitationCodeDTO,
  MergeInvitationCodesResult,
} from '@/features/registry';
import type {
  AdminSingleGuestRsvpOverrideDTO,
  AdminBatchAttendanceOverrideDTO,
} from '@/features/sub-events';
import { INVITATION_MAX_CATALOG_LIMIT } from '@/utils/invitationPagination';
import { normalizePartyTags } from '@/utils/invitationValidation';
import {
  ADMIN_ONBOARDING_MILESTONES_QUERY_KEY,
  invalidateOnboardingMilestones,
} from '@/lib/adminCacheSync';
import { useAdminEntityOrchestration, type AdminHookOptions } from './useAdminEntityOrchestration';

type TagUpdateAction = 'add' | 'remove' | 'replace';

export interface UseAdminInvitationCodesOptions extends AdminHookOptions {
  view?: InvitationCatalogView;
}

interface PaginatedInvitationCache {
  items: InvitationCodeDTO[];
  total?: number;
  page?: number;
  limit?: number;
  totalPages?: number;
}

type InvitationCacheValue = InvitationCodeDTO[] | PaginatedInvitationCache;
type InvitationQuerySnapshotEntries = Array<[QueryKey, InvitationCacheValue | undefined]>;

interface BatchUpdateTagsResponse {
  success?: boolean;
  count?: number;
  updatedCount?: number;
  records?: InvitationCodeDTO[];
}

interface AdminSingleRsvpOverrideResponse {
  success?: boolean;
  invitationCode?: InvitationCodeDTO;
  rsvps?: unknown[];
  data?: {
    invitationCode?: InvitationCodeDTO;
    rsvps?: unknown[];
  };
}

interface AdminBatchAttendanceResponse {
  success?: boolean;
  updatedCount?: number;
  records?: InvitationCodeDTO[];
  data?: {
    updatedCount?: number;
    records?: InvitationCodeDTO[];
  };
}

const ADMIN_RSVP_SUMMARY_QUERY_KEY = ['admin-rsvp-summary'] as const;
const INVITATION_CODES_QUERY_KEY = ['admin-invitation-codes'] as const;
const INVITATION_CODES_ENDPOINT = '/api/admin/invitation-codes';
const INVITATION_CODES_CATALOG_ENDPOINT = `${INVITATION_CODES_ENDPOINT}/catalog?limit=${INVITATION_MAX_CATALOG_LIMIT}`;

function resolveInvitationQueryKey(view?: InvitationCatalogView): QueryKey {
  if (!view || view === 'full') {
    return INVITATION_CODES_QUERY_KEY;
  }
  return [...INVITATION_CODES_QUERY_KEY, view] as const;
}

function resolveInvitationCatalogEndpoint(view?: InvitationCatalogView): string {
  if (!view || view === 'full') {
    return INVITATION_CODES_CATALOG_ENDPOINT;
  }
  return `${INVITATION_CODES_CATALOG_ENDPOINT}&view=${encodeURIComponent(view)}`;
}

function projectInvitationForCacheKey(
  item: InvitationCodeDTO,
  cacheKey: QueryKey
): InvitationCodeDTO {
  const viewSegment = Array.isArray(cacheKey) ? cacheKey[1] : undefined;
  if (viewSegment === 'codes') {
    return {
      id: item.id,
      code: item.code ?? '',
      isSample: Boolean(item.isSample),
      partyTags: Array.isArray(item.partyTags) ? item.partyTags : [],
    } as InvitationCodeDTO;
  }
  if (viewSegment === 'address') {
    return {
      id: item.id,
      code: item.code ?? '',
      guestName: item.guestName ?? '',
      email: item.email ?? null,
      householdName: item.householdName ?? null,
      partyGroup: item.partyGroup ?? null,
      partyTags: Array.isArray(item.partyTags) ? item.partyTags : [],
      isSample: Boolean(item.isSample),
      addressLine1: item.addressLine1 ?? null,
      addressLine2: item.addressLine2 ?? null,
      city: item.city ?? null,
      state: item.state ?? null,
      zipCode: item.zipCode ?? null,
      country: item.country ?? null,
    } as InvitationCodeDTO;
  }
  if (viewSegment === 'roster') {
    if ('subEventRsvps' in item) {
      const clone = { ...item };
      delete clone.subEventRsvps;
      return clone;
    }
    return item;
  }
  return item;
}

function isPaginatedCache(value: unknown): value is PaginatedInvitationCache {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray((value as { items?: unknown }).items)
  );
}

function updateInvitationCache(
  old: InvitationCacheValue | undefined,
  updater: (_items: InvitationCodeDTO[]) => InvitationCodeDTO[]
): InvitationCacheValue | undefined {
  if (old === undefined) return old;
  if (Array.isArray(old)) {
    return updater(old);
  }
  if (isPaginatedCache(old)) {
    return {
      ...old,
      items: updater(old.items),
    };
  }
  return old;
}

function setAllInvitationCaches(
  queryClient: QueryClient,
  updaterForKey: (_cacheKey: QueryKey, _items: InvitationCodeDTO[]) => InvitationCodeDTO[]
): void {
  const entries = queryClient.getQueriesData<InvitationCacheValue>({
    queryKey: INVITATION_CODES_QUERY_KEY,
  });
  for (const [entryKey, entryVal] of entries) {
    if (entryVal === undefined) continue;
    queryClient.setQueryData<InvitationCacheValue | undefined>(entryKey, (old) =>
      updateInvitationCache(old, (items) => updaterForKey(entryKey, items))
    );
  }
}

function computeNextTags(
  existingTags: string[] | undefined,
  cleanTags: string[],
  action: TagUpdateAction
): string[] {
  const current = normalizePartyTags(existingTags, { dedupe: true });
  if (action === 'replace') {
    return [...cleanTags];
  }
  if (action === 'remove') {
    const removeSet = new Set(cleanTags);
    return current.filter((tag) => !removeSet.has(tag));
  }
  return Array.from(new Set([...current, ...cleanTags]));
}

const INVITATION_INVALIDATE_QUERY_KEYS = [
  ADMIN_RSVP_SUMMARY_QUERY_KEY,
  ADMIN_ONBOARDING_MILESTONES_QUERY_KEY,
] as const;

export function useAdminInvitationCodes(options?: UseAdminInvitationCodesOptions) {
  const queryClient = useQueryClient();
  const view = options?.view;
  const scopedQueryKey = resolveInvitationQueryKey(view);
  const scopedCatalogEndpoint = resolveInvitationCatalogEndpoint(view);

  const orchestration = useAdminEntityOrchestration<InvitationCodeDTO>({
    queryKey: scopedQueryKey,
    cacheQueryKeyPrefix: INVITATION_CODES_QUERY_KEY,
    projectCacheItem: projectInvitationForCacheKey,
    endpoint: INVITATION_CODES_ENDPOINT,
    fetchEndpoint: scopedCatalogEndpoint,
    invalidateQueryKeys: INVITATION_INVALIDATE_QUERY_KEYS,
    entityName: 'invitation code',
    options,
  });

  const invalidateRsvpSummary = () => {
    queryClient.invalidateQueries({ queryKey: ADMIN_RSVP_SUMMARY_QUERY_KEY });
  };

  const invalidateDependentAdminQueries = () => {
    queryClient.invalidateQueries({ queryKey: ADMIN_RSVP_SUMMARY_QUERY_KEY });
    invalidateOnboardingMilestones(queryClient);
  };

  const { mutateAsync: mutateBatchUpdateTags } = useMutation({
    mutationFn: async ({
      ids,
      tags,
      action = 'add',
    }: {
      ids: string[];
      tags: string[];
      action?: TagUpdateAction;
    }) =>
      apiClient.post<BatchUpdateTagsResponse>(`${INVITATION_CODES_ENDPOINT}/batch`, {
        ids,
        tags,
        action,
      }),
    onMutate: async ({ ids, tags, action = 'add' }) => {
      await queryClient.cancelQueries({ queryKey: INVITATION_CODES_QUERY_KEY });
      const previousEntries: InvitationQuerySnapshotEntries =
        queryClient.getQueriesData<InvitationCacheValue>({
          queryKey: INVITATION_CODES_QUERY_KEY,
        });
      if (previousEntries.some(([, val]) => val !== undefined)) {
        const idSet = new Set(ids);
        const cleanTags = normalizePartyTags(tags, { dedupe: true });
        setAllInvitationCaches(queryClient, (entryKey, items) =>
          items.map((item) =>
            idSet.has(item.id)
              ? projectInvitationForCacheKey(
                { ...item, partyTags: computeNextTags(item.partyTags, cleanTags, action) },
                entryKey
              )
              : item
          )
        );
      }
      return { previousEntries };
    },
    onSuccess: (response, { ids, tags, action = 'add' }) => {
      const serverRecords = response?.records;
      if (Array.isArray(serverRecords) && serverRecords.length > 0) {
        const byId = new Map(serverRecords.map((rec) => [rec.id, rec]));
        setAllInvitationCaches(queryClient, (entryKey, items) =>
          items.map((item) => {
            const updated = byId.get(item.id);
            return updated
              ? projectInvitationForCacheKey({ ...item, ...updated }, entryKey)
              : item;
          })
        );
        invalidateDependentAdminQueries();
        return;
      }

      const idSet = new Set(ids);
      const cleanTags = normalizePartyTags(tags, { dedupe: true });
      setAllInvitationCaches(queryClient, (entryKey, items) =>
        items.map((item) =>
          idSet.has(item.id)
            ? projectInvitationForCacheKey(
              { ...item, partyTags: computeNextTags(item.partyTags, cleanTags, action) },
              entryKey
            )
            : item
        )
      );
      invalidateDependentAdminQueries();
    },
    onError: (_err, _variables, context) => {
      if (context && Array.isArray(context.previousEntries)) {
        for (const [entryKey, prevVal] of context.previousEntries) {
          queryClient.setQueryData(entryKey, prevVal);
        }
      }
    },
    meta: {
      showSuccessToast: false,
      showErrorToast: false,
    },
  });

  const { mutateAsync: mutateMergeDuplicates } = useMutation({
    mutationFn: async ({
      primaryId,
      secondaryIds,
    }: {
      primaryId: string;
      secondaryIds: string[];
    }) =>
      apiClient.post<MergeInvitationCodesResult>(`${INVITATION_CODES_ENDPOINT}/merge`, {
        primaryId,
        secondaryIds,
      }),
    onSuccess: (response, { primaryId, secondaryIds }) => {
      const secondarySet = new Set(secondaryIds);
      const mergedRecord = response?.record;
      setAllInvitationCaches(queryClient, (entryKey, items) =>
        items
          .filter((item) => !secondarySet.has(item.id))
          .map((item) =>
            item.id === primaryId && mergedRecord
              ? projectInvitationForCacheKey({ ...item, ...mergedRecord }, entryKey)
              : item
          )
      );
      invalidateDependentAdminQueries();
    },
    meta: {
      showSuccessToast: false,
      showErrorToast: false,
    },
  });

  const { mutateAsync: mutateUpdateGuestRsvps } = useMutation({
    mutationFn: async (payload: AdminSingleGuestRsvpOverrideDTO) =>
      apiClient.put<AdminSingleRsvpOverrideResponse>(`${INVITATION_CODES_ENDPOINT}/rsvps`, payload),
    onSuccess: (response, variables) => {
      const updatedInvite = response?.invitationCode ?? response?.data?.invitationCode;
      if (updatedInvite) {
        setAllInvitationCaches(queryClient, (entryKey, items) =>
          items.map((item) =>
            item.id === variables.invitationCodeId
              ? projectInvitationForCacheKey({ ...item, ...updatedInvite }, entryKey)
              : item
          )
        );
      } else {
        queryClient.invalidateQueries({ queryKey: INVITATION_CODES_QUERY_KEY });
      }
      invalidateRsvpSummary();
    },
    meta: {
      showSuccessToast: false,
      showErrorToast: false,
    },
  });

  const { mutateAsync: mutateBatchUpdateAttendance } = useMutation({
    mutationFn: async (payload: AdminBatchAttendanceOverrideDTO) =>
      apiClient.put<AdminBatchAttendanceResponse>(`${INVITATION_CODES_ENDPOINT}/rsvps`, payload),
    onSuccess: (response) => {
      const updatedRecords = response?.records ?? response?.data?.records;
      if (Array.isArray(updatedRecords) && updatedRecords.length > 0) {
        const byId = new Map(updatedRecords.map((rec) => [rec.id, rec]));
        setAllInvitationCaches(queryClient, (entryKey, items) =>
          items.map((item) => {
            const updated = byId.get(item.id);
            return updated
              ? projectInvitationForCacheKey({ ...item, ...updated }, entryKey)
              : item;
          })
        );
      } else {
        queryClient.invalidateQueries({ queryKey: INVITATION_CODES_QUERY_KEY });
      }
      invalidateRsvpSummary();
    },
    meta: {
      showSuccessToast: false,
      showErrorToast: false,
    },
  });

  const fetchAllAndSyncViews: typeof orchestration.fetchAll = async (refetchOptions) => {
    const result = await orchestration.fetchAll(refetchOptions);
    await queryClient.invalidateQueries({
      queryKey: INVITATION_CODES_QUERY_KEY,
      predicate: (query) =>
        query.queryKey.length !== scopedQueryKey.length ||
        query.queryKey.some((seg, idx) => seg !== scopedQueryKey[idx]),
    });
    return result;
  };

  return {
    ...orchestration,
    fetchAll: fetchAllAndSyncViews,
    batchUpdateTags: (
      ids: string[],
      tags: string[],
      action: TagUpdateAction = 'add'
    ) => mutateBatchUpdateTags({ ids, tags, action }),
    mergeDuplicates: (primaryId: string, secondaryIds: string[]) =>
      mutateMergeDuplicates({ primaryId, secondaryIds }),
    updateGuestRsvps: (payload: AdminSingleGuestRsvpOverrideDTO) =>
      mutateUpdateGuestRsvps(payload),
    batchUpdateAttendance: (
      invitationCodeIds: string[],
      status: AdminBatchAttendanceOverrideDTO['status'],
      subEventIds?: string[]
    ) => mutateBatchUpdateAttendance({ invitationCodeIds, status, subEventIds }),
  };
}
