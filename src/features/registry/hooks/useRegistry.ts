'use client';

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import type { SetStateAction } from 'react';
import { useRouter } from 'next/navigation';
import {
  useQueryClient,
  useMutation,
  useQuery,
  useInfiniteQuery,
  type InfiniteData,
} from '@tanstack/react-query';
import { useToast } from '@/components/ui/ToastProvider';
import type {
  RegistryItem,
  RegistryCatalogFacets,
  ExternalRegistry,
  PaginatedRegistryItems,
  RegistryCapabilitiesData,
  OrderTrackingDetails,
  ContributorAddressDetails,
  GuestClaimActions,
  ReconciledContributionReceipt,
  ReconcilePaymentIntentResponse,
} from '../types';
import { checkAdminClient } from '@/core/auth/auth.client';
import { useOptionalDemo } from '@/components/demo/DemoContext';

import { apiClient } from '@/lib/apiClient';
import { useEntityOrchestration } from '@/hooks/useEntityOrchestration';

import { useFilter } from '@/hooks/useFilter';
import { CARD_PROCESSING_FEE_RATE } from '@/lib/stripe.client';
import {
  REGISTRY_INITIAL_VISIBLE_ITEMS,
  REGISTRY_LOAD_MORE_INCREMENT,
} from '@/utils/registryPagination';
import { normalizeCategoryKey } from '@/utils/category';
import { useRegistryCapabilities } from './useRegistryCapabilities';
import { getItemTotalTargetAmount } from '../lib/registryStatusUtils';
import { projectGuestRegistryItems } from '../lib/groupGiftingProjection';
import { isStaticDemoRuntimeActive } from '@/lib/staticDemo/runtime';
import { buildRegistryEditItemHref } from '@/lib/sampleData/registryEditHref';

export type SortOption = 'default' | 'price-asc' | 'price-desc' | 'most-wanted';
export type GiftTypeFilter = 'ALL' | 'PHYSICAL' | 'FUND';

const EMPTY_ITEMS: RegistryItem[] = [];
const EMPTY_STORES: ExternalRegistry[] = [];
const REGISTRY_ITEMS_QUERY_PREFIX = 'registry-items' as const;
const REGISTRY_PAGE_SIZE = REGISTRY_INITIAL_VISIBLE_ITEMS;
const EXTERNAL_STORES_QUERY_KEY = ['external-registries'] as const;
const EXTERNAL_STORES_ENDPOINT = '/api/registry/stores';
const SSR_INITIAL_DATA_STALE_TIME_MS = 60_000;
const SEARCH_DEBOUNCE_MS = 250;

function compareItemIds(a?: string, b?: string): number {
  const idA = a ?? '';
  const idB = b ?? '';
  if (idA < idB) return -1;
  if (idA > idB) return 1;
  return 0;
}

interface RegistryFilterQueryKey {
  categories: string[];
  minPrice?: number;
  maxPrice?: number;
  giftType: GiftTypeFilter;
  groupGiftsOnly: boolean;
  availableOnly: boolean;
  search: string;
  sortBy: SortOption;
}

const DEFAULT_REGISTRY_FILTER_KEY: RegistryFilterQueryKey = {
  categories: [],
  minPrice: undefined,
  maxPrice: undefined,
  giftType: 'ALL',
  groupGiftsOnly: false,
  availableOnly: false,
  search: '',
  sortBy: 'default',
};

export interface UseRegistryOptions {
  initialItems?: PaginatedRegistryItems | RegistryItem[];
  initialFacets?: RegistryCatalogFacets;
  initialStores?: ExternalRegistry[];
  initialCapabilities?: RegistryCapabilitiesData;
  initialIsAdmin?: boolean;
  initialDataUpdatedAt?: number;
}

type RegistryQueryData = PaginatedRegistryItems | RegistryItem[];
type RegistryAnyCacheData =
  | InfiniteData<PaginatedRegistryItems, number>
  | PaginatedRegistryItems
  | RegistryItem[];
type ExternalStoresQueryData =
  | ExternalRegistry[]
  | { stores?: ExternalRegistry[]; items?: ExternalRegistry[] };

interface ContributeVariables {
  itemId: string;
  purchaserName: string;
  amount: number;
  unitCount?: number | null;
  code?: string;
  message?: string | null;
  coverFee?: boolean;
  transferConfirmed?: boolean;
  email?: string | null;
  paymentIntentId?: string;
  clientSecret?: string;
  retailerOrderNumber?: string;
  carrier?: string;
  trackingNumber?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  country?: string;
}

function applyOptimisticContribution(item: RegistryItem, variables: ContributeVariables): RegistryItem {
  if (item.id !== variables.itemId) return item;
  const totalTargetAmount = getItemTotalTargetAmount(item);
  const newAmount = (item.amountContributed || 0) + variables.amount;
  if (item.isGroupGift) {
    const isFund = item.itemType === 'CASH_FUND' || item.itemType === 'EXPERIENCE_FUND';
    const isPayableGroupGift = Boolean(isFund || item.isGroupGift);
    const effectiveCoverFee =
      isPayableGroupGift && !variables.paymentIntentId ? false : (variables.coverFee ?? false);
    return {
      ...item,
      amountContributed: Math.min(totalTargetAmount, newAmount),
      contributors: [
        ...item.contributors,
        {
          name: variables.purchaserName,
          amount: variables.amount,
          ...(typeof variables.unitCount === 'number' ? { unitCount: variables.unitCount } : {}),
          refundedAmount: 0,
          status:
            variables.paymentIntentId || variables.transferConfirmed ? 'CONFIRMED' : 'RESERVED',
          coverFee: effectiveCoverFee,
          feeAmount: effectiveCoverFee
            ? Math.round(variables.amount * CARD_PROCESSING_FEE_RATE * 100) / 100
            : 0,
          date: new Date().toISOString(),
          isPlusOne: false,
          thankYouStatus: 'Unsent',
          thankYouSentAt: null,
          stripePaymentIntentId: variables.paymentIntentId ?? null,
          stripeChargeId: null,
          transactionTimestamp: new Date().toISOString(),
        },
      ],
      purchased: newAmount >= totalTargetAmount,
    };
  }
  return {
    ...item,
    amountContributed: Math.min(totalTargetAmount, newAmount),
    purchased: newAmount >= totalTargetAmount,
    purchaserName: item.purchaserName
      ? `${item.purchaserName}, ${variables.purchaserName}`
      : variables.purchaserName,
  };
}

function normalizeRegistryPageResponse(
  raw: RegistryQueryData,
  page: number,
  limit: number
): PaginatedRegistryItems {
  if (Array.isArray(raw)) {
    return {
      items: raw,
      total: raw.length,
      page,
      limit,
      totalPages: raw.length > 0 ? 1 : 0,
    };
  }
  const items = Array.isArray(raw?.items) ? raw.items : [];
  const total = typeof raw?.total === 'number' ? raw.total : items.length;
  const effectiveLimit = typeof raw?.limit === 'number' && raw.limit > 0 ? raw.limit : limit;
  const effectivePage = typeof raw?.page === 'number' && raw.page >= 1 ? raw.page : page;
  const totalPages =
    typeof raw?.totalPages === 'number'
      ? raw.totalPages
      : total > 0
        ? Math.ceil(total / effectiveLimit)
        : 0;
  return {
    ...raw,
    items,
    total,
    page: effectivePage,
    limit: effectiveLimit,
    totalPages,
  };
}

function isInfiniteRegistryData(
  data: RegistryAnyCacheData
): data is InfiniteData<PaginatedRegistryItems, number> {
  return (
    typeof data === 'object' &&
    data !== null &&
    !Array.isArray(data) &&
    'pages' in data &&
    Array.isArray((data as InfiniteData<PaginatedRegistryItems, number>).pages)
  );
}

function mapRegistryQueryData(
  data: RegistryAnyCacheData | undefined,
  updater: (_item: RegistryItem) => RegistryItem
): RegistryAnyCacheData | undefined {
  if (!data) return data;
  if (Array.isArray(data)) {
    return data.map(updater);
  }
  if (isInfiniteRegistryData(data)) {
    return {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        items: Array.isArray(page.items) ? page.items.map(updater) : page.items,
      })),
    };
  }
  if (typeof data === 'object' && Array.isArray(data.items)) {
    return {
      ...data,
      items: data.items.map(updater),
    };
  }
  return data;
}

function buildRegistryItemsRequestUrl(
  page: number,
  limit: number,
  filters: RegistryFilterQueryKey,
  includeFacets: boolean
): string {
  const params = new URLSearchParams();
  params.set('page', String(page));
  params.set('limit', String(limit));
  for (const cat of filters.categories) {
    params.append('categories', cat);
  }
  if (filters.minPrice !== undefined) {
    params.set('minPrice', String(filters.minPrice));
  }
  if (filters.maxPrice !== undefined) {
    params.set('maxPrice', String(filters.maxPrice));
  }
  if (filters.giftType !== 'ALL') {
    params.set('giftType', filters.giftType);
  }
  if (filters.groupGiftsOnly) {
    params.set('groupGiftsOnly', 'true');
  }
  if (filters.availableOnly) {
    params.set('availableOnly', 'true');
  }
  if (filters.search) {
    params.set('search', filters.search);
  }
  if (filters.sortBy !== 'default') {
    params.set('sortBy', filters.sortBy);
  }
  if (includeFacets) {
    params.set('includeFacets', 'true');
  }
  return `/api/registry/items?${params.toString()}`;
}

export function useRegistry(options?: UseRegistryOptions) {
  const demo = useOptionalDemo();
  const isDemoMode = Boolean(demo?.isDemoMode);
  const queryClient = useQueryClient();
  const { confirm } = useToast();
  const {
    groupGiftingEnabled: detectedGroupGiftingEnabled,
    cardCheckoutEnabled: detectedCardCheckoutEnabled,
    stripePublishableKey,
    defaultPaymentHandleType: detectedDefaultPaymentHandleType,
    defaultPaymentHandle: detectedDefaultPaymentHandle,
    hasShippingAddress: detectedHasShippingAddress,
    shippingAddress: detectedShippingAddress,
    giftAccessTier: detectedGiftAccessTier,
    shippingDisclosureTier: detectedShippingDisclosureTier,
    maxPendingReservations: detectedMaxPendingReservations,
    isCapabilitiesLoading,
  } = useRegistryCapabilities({
    initialCapabilities: options?.initialCapabilities,
  });
  const groupGiftingEnabled = detectedGroupGiftingEnabled;
  const cardCheckoutEnabled = isCapabilitiesLoading ? undefined : detectedCardCheckoutEnabled;
  const defaultPaymentHandleType = isCapabilitiesLoading ? null : detectedDefaultPaymentHandleType;
  const defaultPaymentHandle = isCapabilitiesLoading ? null : detectedDefaultPaymentHandle;
  const hasShippingAddress = isCapabilitiesLoading ? false : detectedHasShippingAddress;
  const shippingAddress = isCapabilitiesLoading ? null : detectedShippingAddress;
  const giftAccessTier = detectedGiftAccessTier;
  const shippingDisclosureTier = detectedShippingDisclosureTier;
  const maxPendingReservations = detectedMaxPendingReservations;
  const [selectedItem, setSelectedItem] = useState<RegistryItem | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [reconciledReceipt, setReconciledReceipt] = useState<ReconciledContributionReceipt | null>(
    null
  );
  const [redirectRecoveryState, setRedirectRecoveryState] = useState<{
    itemId: string | null;
    message: string;
  } | null>(null);
  const [visibleItemsCount, setVisibleItemsCount] = useState(REGISTRY_INITIAL_VISIBLE_ITEMS);
  const hasInitialIsAdmin = typeof options?.initialIsAdmin === 'boolean';
  const [isAdmin, setIsAdmin] = useState<boolean>(options?.initialIsAdmin ?? false);
  const [isAdminResolved, setIsAdminResolved] = useState<boolean>(hasInitialIsAdmin);
  const [initialDataUpdatedAt] = useState<number>(() => options?.initialDataUpdatedAt ?? Date.now());
  const [categoryFilter, setCategoryFilterState] = useState<string[]>([]);
  const [priceRange, setPriceRange] = useState<[number, number]>([0, 1000]);
  const [giftTypeFilter, setGiftTypeFilterState] = useState<GiftTypeFilter>('ALL');
  const [showGroupGiftsOnly, setShowGroupGiftsOnlyState] = useState(false);
  const [showAvailableOnly, setShowAvailableOnlyState] = useState(false);
  const [searchQuery, setSearchQueryState] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [sortOption, setSortOptionState] = useState<SortOption>('default');
  const [priceRangeUserSet, setPriceRangeUserSet] = useState(false);
  const attemptedDeepLinkIds = useRef<Set<string>>(new Set());
  const reconciledIntentKeysRef = useRef<Set<string>>(new Set());
  const cacheSyncSeqRef = useRef(0);
  const [syncedItemOverrides, setSyncedItemOverrides] = useState<
    Record<string, { item: RegistryItem; seq: number }>
  >({});
  const syncedItemOverridesRef = useRef<Record<string, { item: RegistryItem; seq: number }>>({});
  const router = useRouter();

  const canFilterGiftTypes = groupGiftingEnabled || isAdmin;
  const effectiveGiftTypeFilter: GiftTypeFilter = canFilterGiftTypes ? giftTypeFilter : 'ALL';

  useEffect(() => {
    if (!canFilterGiftTypes && giftTypeFilter !== 'ALL') {
      queueMicrotask(() => {
        setGiftTypeFilterState('ALL');
      });
    }
  }, [canFilterGiftTypes, giftTypeFilter]);

  useEffect(() => {
    if (hasInitialIsAdmin && !isDemoMode) {
      return;
    }

    let active = true;
    const checkAdminStatus = async () => {
      try {
        const admin = await checkAdminClient();
        if (active) {
          setIsAdmin(admin);
          setIsAdminResolved(true);
        }
      } catch {
        if (active) {
          setIsAdminResolved(true);
        }
      }
    };
    void checkAdminStatus();
    return () => {
      active = false;
    };
  }, [demo?.persona, hasInitialIsAdmin, isDemoMode]);

  const initialFacetsFromOptions = useMemo<RegistryCatalogFacets | undefined>(() => {
    if (options?.initialFacets) {
      return options.initialFacets;
    }
    if (options?.initialItems && !Array.isArray(options.initialItems) && options.initialItems.facets) {
      return options.initialItems.facets;
    }
    return undefined;
  }, [options?.initialFacets, options?.initialItems]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    const delay = trimmed === '' ? 0 : SEARCH_DEBOUNCE_MS;
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(trimmed);
    }, delay);
    return () => {
      clearTimeout(timer);
    };
  }, [searchQuery]);

  const isSearchDebouncing = !isDemoMode && searchQuery.trim() !== debouncedSearchQuery;

  const normalizedFilterParams = useMemo<RegistryFilterQueryKey>(
    () => ({
      categories: Array.from(
        new Map(
          categoryFilter
            .map((c) => [normalizeCategoryKey(c), c.trim().replace(/\s+/g, ' ')] as const)
            .filter(([key]) => key.length > 0 && key !== 'all')
        ).entries()
      )
        .sort(([keyA], [keyB]) => keyA.localeCompare(keyB))
        .map(([, value]) => value),
      minPrice: priceRangeUserSet ? priceRange[0] : undefined,
      maxPrice: priceRangeUserSet ? priceRange[1] : undefined,
      giftType: effectiveGiftTypeFilter,
      groupGiftsOnly: groupGiftingEnabled && showGroupGiftsOnly,
      availableOnly: showAvailableOnly,
      search: debouncedSearchQuery,
      sortBy: sortOption,
    }),
    [
      categoryFilter,
      priceRangeUserSet,
      priceRange,
      effectiveGiftTypeFilter,
      groupGiftingEnabled,
      showGroupGiftsOnly,
      showAvailableOnly,
      debouncedSearchQuery,
      sortOption,
    ]
  );

  const isDefaultFilterState = useMemo(
    () =>
      normalizedFilterParams.categories.length === 0 &&
      normalizedFilterParams.minPrice === undefined &&
      normalizedFilterParams.maxPrice === undefined &&
      normalizedFilterParams.giftType === 'ALL' &&
      !normalizedFilterParams.groupGiftsOnly &&
      !normalizedFilterParams.availableOnly &&
      normalizedFilterParams.search === '' &&
      normalizedFilterParams.sortBy === 'default',
    [normalizedFilterParams]
  );

  const activeQueryKey = useMemo(
    () =>
      isDefaultFilterState
        ? ([REGISTRY_ITEMS_QUERY_PREFIX, DEFAULT_REGISTRY_FILTER_KEY] as const)
        : ([REGISTRY_ITEMS_QUERY_PREFIX, normalizedFilterParams] as const),
    [isDefaultFilterState, normalizedFilterParams]
  );

  const initialItemsOption = options?.initialItems;
  const initialInfiniteData = useMemo<InfiniteData<PaginatedRegistryItems, number> | undefined>(() => {
    if (!initialItemsOption) {
      return undefined;
    }
    return {
      pages: [normalizeRegistryPageResponse(initialItemsOption, 1, REGISTRY_PAGE_SIZE)],
      pageParams: [1],
    };
  }, [initialItemsOption]);

  const {
    data: infiniteQueryResult,
    isLoading: isQueryLoading,
    error,
    isFetchNextPageError: isServerFetchNextPageError,
    isFetching: isServerFetching,
    isPlaceholderData: isServerPlaceholderData,
    refetch,
    hasNextPage: hasServerNextPage,
    isFetchingNextPage: isServerFetchingNextPage,
    fetchNextPage: fetchServerNextPage,
  } = useInfiniteQuery<
    PaginatedRegistryItems,
    Error,
    InfiniteData<PaginatedRegistryItems, number>,
    readonly [typeof REGISTRY_ITEMS_QUERY_PREFIX, RegistryFilterQueryKey],
    number
  >({
    queryKey: activeQueryKey,
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => {
      const requestSeq = ++cacheSyncSeqRef.current;
      const shouldIncludeFacets =
        pageParam === 1 && isDefaultFilterState && !initialFacetsFromOptions;
      const url = buildRegistryItemsRequestUrl(
        pageParam,
        REGISTRY_PAGE_SIZE,
        normalizedFilterParams,
        shouldIncludeFacets
      );
      const raw = await apiClient.get<RegistryQueryData>(url);
      const normalized = normalizeRegistryPageResponse(raw, pageParam, REGISTRY_PAGE_SIZE);
      if (normalized.items.length > 0) {
        const currentOverrides = syncedItemOverridesRef.current;
        const hasPrunableOverride = normalized.items.some((item) => {
          const existing = currentOverrides[item.id];
          return Boolean(existing && existing.seq <= requestSeq);
        });
        if (hasPrunableOverride) {
          setSyncedItemOverrides((prev) => {
            let changed = false;
            let next: Record<string, { item: RegistryItem; seq: number }> | null = null;
            for (const item of normalized.items) {
              const existing = prev[item.id];
              if (existing && existing.seq <= requestSeq) {
                if (!next) {
                  next = { ...prev };
                }
                delete next[item.id];
                changed = true;
              }
            }
            const resolved = changed && next ? next : prev;
            syncedItemOverridesRef.current = resolved;
            return resolved;
          });
        }
      }
      return normalized;
    },
    getNextPageParam: (lastPage) =>
      lastPage.page < lastPage.totalPages ? lastPage.page + 1 : undefined,
    enabled: !isDemoMode,
    placeholderData: (previousData) => previousData,
    ...(isDefaultFilterState && initialInfiniteData
      ? {
        initialData: initialInfiniteData,
        initialDataUpdatedAt,
        staleTime: SSR_INITIAL_DATA_STALE_TIME_MS,
      }
      : {}),
  });

  const isLoading = isDemoMode ? false : isQueryLoading;
  const isFetchNextPageError = isDemoMode ? false : Boolean(isServerFetchNextPageError);
  const isFetching = isDemoMode ? false : Boolean(isServerFetching);
  const isPlaceholderData = isDemoMode ? false : Boolean(isServerPlaceholderData);

  const { remove: deleteItem } = useEntityOrchestration<RegistryItem>({
    queryKey: [REGISTRY_ITEMS_QUERY_PREFIX],
    endpoint: '/api/registry/items',
    invalidateQueryKeys: [[REGISTRY_ITEMS_QUERY_PREFIX], ['admin-registry'], ['admin-registry-item']],
    entityName: 'registry item',
    apiClient,
    enabled: false,
  });

  const demoRegistryItems = demo?.activeDataset.registryItems;
  const demoExternalRegistries = demo?.activeDataset.externalRegistries;

  const hasInitialStores = options?.initialStores !== undefined;
  const { data: storesQueryResult, isLoading: isLoadingStores } = useQuery<
    ExternalStoresQueryData,
    Error
  >({
    queryKey: isAdmin
      ? [...EXTERNAL_STORES_QUERY_KEY, 'include-sample']
      : EXTERNAL_STORES_QUERY_KEY,
    queryFn: async () =>
      apiClient.get<ExternalStoresQueryData>(
        isAdmin
          ? `${EXTERNAL_STORES_ENDPOINT}?includeSample=true`
          : EXTERNAL_STORES_ENDPOINT
      ),
    enabled: !isDemoMode && isAdminResolved,
    placeholderData: (previousData) => previousData,
    ...(hasInitialStores
      ? {
        initialData: options.initialStores,
        initialDataUpdatedAt,
        staleTime: SSR_INITIAL_DATA_STALE_TIME_MS,
      }
      : {}),
  });

  const externalStores = useMemo<ExternalRegistry[]>(() => {
    let rawStores: ExternalRegistry[] = EMPTY_STORES;
    if (isDemoMode && demoExternalRegistries) {
      rawStores = demoExternalRegistries;
    } else if (Array.isArray(storesQueryResult)) {
      rawStores = storesQueryResult;
    } else if (
      storesQueryResult &&
      typeof storesQueryResult === 'object' &&
      Array.isArray(storesQueryResult.stores)
    ) {
      rawStores = storesQueryResult.stores;
    } else if (
      storesQueryResult &&
      typeof storesQueryResult === 'object' &&
      Array.isArray(storesQueryResult.items)
    ) {
      rawStores = storesQueryResult.items;
    }
    if (rawStores.length === 0) {
      return EMPTY_STORES;
    }
    return rawStores
      .filter((store) => store.isVisible !== false)
      .slice()
      .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0));
  }, [demoExternalRegistries, isDemoMode, storesQueryResult]);

  const items = useMemo<RegistryItem[]>(() => {
    if (isDemoMode && demoRegistryItems) {
      if (!isAdmin && !groupGiftingEnabled) {
        return projectGuestRegistryItems(demoRegistryItems, false);
      }
      return demoRegistryItems;
    }
    if (!infiniteQueryResult || !Array.isArray(infiniteQueryResult.pages)) {
      return EMPTY_ITEMS;
    }
    const seen = new Set<string>();
    const flattened: RegistryItem[] = [];
    for (const page of infiniteQueryResult.pages) {
      if (!page || !Array.isArray(page.items)) continue;
      for (const item of page.items) {
        if (!item?.id || seen.has(item.id)) continue;
        seen.add(item.id);
        const syncedOverride = syncedItemOverrides[item.id];
        flattened.push(syncedOverride ? syncedOverride.item : item);
      }
    }
    return flattened.length > 0 ? flattened : EMPTY_ITEMS;
  }, [
    demoRegistryItems,
    groupGiftingEnabled,
    infiniteQueryResult,
    isAdmin,
    isDemoMode,
    syncedItemOverrides,
  ]);

  const defaultCachedData = queryClient.getQueryData<InfiniteData<PaginatedRegistryItems, number>>([
    REGISTRY_ITEMS_QUERY_PREFIX,
    DEFAULT_REGISTRY_FILTER_KEY,
  ]);

  const resolvedFacets = useMemo<RegistryCatalogFacets | undefined>(() => {
    if (initialFacetsFromOptions) {
      return initialFacetsFromOptions;
    }
    const currentPageFacets = infiniteQueryResult?.pages?.[0]?.facets;
    if (currentPageFacets) {
      return currentPageFacets;
    }
    const defaultPageFacets = defaultCachedData?.pages?.[0]?.facets;
    if (defaultPageFacets) {
      return defaultPageFacets;
    }
    return undefined;
  }, [defaultCachedData, infiniteQueryResult, initialFacetsFromOptions]);

  const facetFallbackItems = useMemo<RegistryItem[]>(() => {
    if (isDemoMode) {
      return items;
    }
    const defaultItems = defaultCachedData?.pages?.flatMap((page) => page.items ?? []);
    if (defaultItems && defaultItems.length > 0) {
      return defaultItems;
    }
    return items;
  }, [defaultCachedData, isDemoMode, items]);

  const effectiveSelectedItem = useMemo<RegistryItem | null>(() => {
    if (!selectedItem) return null;
    if (isDemoMode && demoRegistryItems) {
      return items.find((i) => i.id === selectedItem.id) ?? null;
    }
    return items.find((i) => i.id === selectedItem.id) ?? selectedItem;
  }, [demoRegistryItems, isDemoMode, items, selectedItem]);

  const redirectRecoveryError = useMemo<string | null>(() => {
    if (!redirectRecoveryState) return null;
    if (
      redirectRecoveryState.itemId &&
      effectiveSelectedItem &&
      redirectRecoveryState.itemId !== effectiveSelectedItem.id
    ) {
      return null;
    }
    return redirectRecoveryState.message;
  }, [effectiveSelectedItem, redirectRecoveryState]);

  const effectiveIsModalOpen = isModalOpen && Boolean(effectiveSelectedItem);

  const { categories: derivedCategories } = useFilter(
    facetFallbackItems,
    useCallback((item: RegistryItem) => item.category, [])
  );

  const categories = useMemo<string[]>(() => {
    if (resolvedFacets && resolvedFacets.categories.length > 0) {
      return resolvedFacets.categories;
    }
    return derivedCategories;
  }, [derivedCategories, resolvedFacets]);

  const categoryFilteredItems = useMemo<RegistryItem[]>(() => {
    if (categoryFilter.length === 0) {
      return items;
    }
    const selectedSet = new Set(
      categoryFilter
        .map((category) => normalizeCategoryKey(category))
        .filter((key) => key.length > 0 && key !== 'all')
    );
    if (selectedSet.size === 0) {
      return items;
    }
    return items.filter((item) => selectedSet.has(normalizeCategoryKey(item.category)));
  }, [categoryFilter, items]);

  const handleSetCategoryFilter = useCallback((nextCategories: string[]) => {
    setCategoryFilterState(nextCategories);
    setVisibleItemsCount(REGISTRY_INITIAL_VISIBLE_ITEMS);
  }, []);

  const handleSetPriceRange = useCallback((range: [number, number]) => {
    setPriceRange(range);
    setPriceRangeUserSet(true);
    setVisibleItemsCount(REGISTRY_INITIAL_VISIBLE_ITEMS);
  }, []);

  const setGiftTypeFilter = useCallback((value: SetStateAction<GiftTypeFilter>) => {
    setGiftTypeFilterState((prev) => {
      const next = typeof value === 'function' ? value(prev) : value;
      if (!canFilterGiftTypes) {
        return 'ALL';
      }
      return next;
    });
    setVisibleItemsCount(REGISTRY_INITIAL_VISIBLE_ITEMS);
  }, [canFilterGiftTypes]);

  const setShowGroupGiftsOnly = useCallback((value: SetStateAction<boolean>) => {
    setShowGroupGiftsOnlyState(value);
    setVisibleItemsCount(REGISTRY_INITIAL_VISIBLE_ITEMS);
  }, []);

  const setShowAvailableOnly = useCallback((value: SetStateAction<boolean>) => {
    setShowAvailableOnlyState(value);
    setVisibleItemsCount(REGISTRY_INITIAL_VISIBLE_ITEMS);
  }, []);

  const setSearchQuery = useCallback((value: SetStateAction<string>) => {
    setSearchQueryState(value);
    setVisibleItemsCount(REGISTRY_INITIAL_VISIBLE_ITEMS);
  }, []);

  const setSortOption = useCallback((value: SetStateAction<SortOption>) => {
    setSortOptionState(value);
    setVisibleItemsCount(REGISTRY_INITIAL_VISIBLE_ITEMS);
  }, []);

  const { mutate: contribute } = useMutation({
    mutationFn: async ({
      itemId,
      purchaserName,
      amount,
      unitCount,
      code,
      message,
      coverFee,
      transferConfirmed,
      email,
      paymentIntentId,
      clientSecret,
      retailerOrderNumber,
      carrier,
      trackingNumber,
      addressLine1,
      addressLine2,
      city,
      state,
      zipCode,
      country,
    }: ContributeVariables) => {
      return apiClient.post('/api/registry/contribute', {
        itemId,
        purchaserName,
        amount,
        ...(typeof unitCount === 'number' && Number.isInteger(unitCount) && unitCount > 0
          ? { unitCount }
          : {}),
        code,
        message,
        coverFee,
        ...(transferConfirmed ? { transferConfirmed: true } : {}),
        email,
        paymentIntentId,
        ...(paymentIntentId && clientSecret ? { clientSecret } : {}),
        ...(retailerOrderNumber ? { retailerOrderNumber } : {}),
        ...(carrier ? { carrier } : {}),
        ...(trackingNumber ? { trackingNumber } : {}),
        ...(addressLine1 ? { addressLine1 } : {}),
        ...(addressLine2 ? { addressLine2 } : {}),
        ...(city ? { city } : {}),
        ...(state ? { state } : {}),
        ...(zipCode ? { zipCode } : {}),
        ...(country ? { country } : {}),
      });
    },
    onMutate: async (variables) => {
      await queryClient.cancelQueries({ queryKey: [REGISTRY_ITEMS_QUERY_PREFIX] });
      const previousQueries = queryClient.getQueriesData<RegistryAnyCacheData>({
        queryKey: [REGISTRY_ITEMS_QUERY_PREFIX],
      });
      const previousSelectedItem = selectedItem;
      const previousSyncedOverride = syncedItemOverridesRef.current[variables.itemId];

      if (previousSyncedOverride) {
        setSyncedItemOverrides((prev) => {
          if (!(variables.itemId in prev)) {
            return prev;
          }
          const next = { ...prev };
          delete next[variables.itemId];
          syncedItemOverridesRef.current = next;
          return next;
        });
      }

      queryClient.setQueriesData<RegistryAnyCacheData>(
        { queryKey: [REGISTRY_ITEMS_QUERY_PREFIX] },
        (old) => mapRegistryQueryData(old, (item) => applyOptimisticContribution(item, variables))
      );

      setSelectedItem((prev) =>
        prev && prev.id === variables.itemId ? applyOptimisticContribution(prev, variables) : prev
      );

      return { previousQueries, previousSelectedItem, previousSyncedOverride };
    },
    onError: (_err, variables, context) => {
      if (context?.previousQueries) {
        for (const [queryKey, previousData] of context.previousQueries) {
          queryClient.setQueryData(queryKey, previousData);
        }
      }
      if (context?.previousSyncedOverride) {
        const restoredOverride = context.previousSyncedOverride;
        setSyncedItemOverrides((prev) => {
          const next = {
            ...prev,
            [variables.itemId]: restoredOverride,
          };
          syncedItemOverridesRef.current = next;
          return next;
        });
      }
      if (context && 'previousSelectedItem' in context) {
        setSelectedItem(context.previousSelectedItem);
      }
    },
    onSuccess: (updatedItem, variables) => {
      if (updatedItem && typeof updatedItem === 'object' && 'id' in updatedItem && updatedItem.id) {
        const { claimActions: _claimActions, ...itemFields } = updatedItem as RegistryItem & {
          claimActions?: GuestClaimActions;
        };
        const nextItem = itemFields as RegistryItem;
        const successSeq = ++cacheSyncSeqRef.current;
        setSyncedItemOverrides((prev) => {
          const next = {
            ...prev,
            [nextItem.id]: { item: nextItem, seq: successSeq },
          };
          syncedItemOverridesRef.current = next;
          return next;
        });
        queryClient.setQueriesData<RegistryAnyCacheData>(
          { queryKey: [REGISTRY_ITEMS_QUERY_PREFIX] },
          (old) => mapRegistryQueryData(old, (item) => (item.id === nextItem.id ? nextItem : item))
        );
        setSelectedItem((prev) => (prev && prev.id === nextItem.id ? nextItem : prev));
      }
      queryClient.invalidateQueries({ queryKey: [REGISTRY_ITEMS_QUERY_PREFIX] });
      queryClient.invalidateQueries({ queryKey: ['admin-registry'] });
      queryClient.invalidateQueries({ queryKey: ['admin-registry-item', variables.itemId] });
    },
    meta: {
      successMessage: 'Thank you for your contribution!',
      errorMessage: 'Error: Could not process contribution.'
    }
  });

  const [minPrice, maxPrice] = useMemo(() => {
    if (
      resolvedFacets &&
      typeof resolvedFacets.minPrice === 'number' &&
      typeof resolvedFacets.maxPrice === 'number'
    ) {
      return [Math.floor(resolvedFacets.minPrice), Math.ceil(resolvedFacets.maxPrice)];
    }
    if (facetFallbackItems.length === 0) {
      return externalStores.length > 0 ? [0, 0] : [0, 1000];
    }
    let min = facetFallbackItems[0].price;
    let max = facetFallbackItems[0].price;
    for (const item of facetFallbackItems) {
      if (item.price < min) min = item.price;
      if (item.price > max) max = item.price;
    }
    return [Math.floor(min), Math.ceil(max)];
  }, [resolvedFacets, facetFallbackItems, externalStores.length]);

  const hasPhysicalItems = useMemo(() => {
    if (typeof resolvedFacets?.hasPhysicalItems === 'boolean') {
      return resolvedFacets.hasPhysicalItems;
    }
    return facetFallbackItems.some(
      (item) =>
        item.itemType !== 'CASH_FUND' && item.itemType !== 'EXPERIENCE_FUND'
    );
  }, [resolvedFacets, facetFallbackItems]);

  const effectivePriceRange = useMemo<[number, number]>(
    () => (priceRangeUserSet ? priceRange : [minPrice, maxPrice]),
    [priceRangeUserSet, priceRange, minPrice, maxPrice]
  );

  const filteredItems = useMemo(() => {
    const trimmedQuery = searchQuery.trim().toLowerCase();
    const result = categoryFilteredItems.filter(item => {
      const isFundItem = item.itemType === 'CASH_FUND' || item.itemType === 'EXPERIENCE_FUND';
      const matchesGiftType =
        effectiveGiftTypeFilter === 'ALL' ||
        (effectiveGiftTypeFilter === 'FUND' ? isFundItem : !isFundItem);
      const inPrice =
        !priceRangeUserSet ||
        (item.price >= effectivePriceRange[0] && item.price <= effectivePriceRange[1]);
      const isGroupGift = !groupGiftingEnabled || !showGroupGiftsOnly || item.isGroupGift;
      const isAvailable = !showAvailableOnly || !item.purchased;
      const matchesSearch = !trimmedQuery || (
        (item.name?.toLowerCase().includes(trimmedQuery) ?? false) ||
        (item.description?.toLowerCase().includes(trimmedQuery) ?? false)
      );
      return matchesGiftType && inPrice && isGroupGift && isAvailable && matchesSearch;
    });

    if (sortOption === 'price-asc') {
      return [...result].sort((a, b) => a.price - b.price || compareItemIds(a.id, b.id));
    }
    if (sortOption === 'price-desc') {
      return [...result].sort((a, b) => b.price - a.price || compareItemIds(a.id, b.id));
    }
    if (sortOption === 'most-wanted') {
      return [...result].sort((a, b) => {
        const mostWantedDiff = (b.isMostWanted ? 1 : 0) - (a.isMostWanted ? 1 : 0);
        if (mostWantedDiff !== 0) return mostWantedDiff;
        const orderDiff = (a.displayOrder ?? 0) - (b.displayOrder ?? 0);
        if (orderDiff !== 0) return orderDiff;
        const diff = (b.amountContributed || 0) - (a.amountContributed || 0);
        if (diff !== 0) return diff;
        const contributorsDiff = (b.contributors?.length || 0) - (a.contributors?.length || 0);
        if (contributorsDiff !== 0) return contributorsDiff;
        return compareItemIds(a.id, b.id);
      });
    }
    return result;
  }, [
    categoryFilteredItems,
    effectiveGiftTypeFilter,
    effectivePriceRange,
    priceRangeUserSet,
    groupGiftingEnabled,
    showGroupGiftsOnly,
    showAvailableOnly,
    searchQuery,
    sortOption,
  ]);

  const visibleItems = useMemo(() => {
    if (isDemoMode) {
      return filteredItems.slice(0, visibleItemsCount);
    }
    return filteredItems;
  }, [filteredItems, isDemoMode, visibleItemsCount]);

  const totalCount = useMemo(() => {
    if (isDemoMode) {
      return filteredItems.length;
    }
    const pages = infiniteQueryResult?.pages;
    const latestPage = pages && pages.length > 0 ? pages[pages.length - 1] : undefined;
    if (!latestPage) {
      return filteredItems.length;
    }
    return Math.max(filteredItems.length, latestPage.total);
  }, [filteredItems.length, infiniteQueryResult, isDemoMode]);

  const totalCatalogCount = useMemo(() => {
    if (isDemoMode) {
      return items.length;
    }
    const defaultTotal = defaultCachedData?.pages?.[0]?.total;
    if (typeof defaultTotal === 'number') {
      return defaultTotal;
    }
    if (initialItemsOption && !Array.isArray(initialItemsOption)) {
      return initialItemsOption.total;
    }
    return totalCount;
  }, [defaultCachedData, initialItemsOption, isDemoMode, items.length, totalCount]);

  const hasNextPage = isDemoMode
    ? visibleItems.length < filteredItems.length
    : Boolean(hasServerNextPage);

  const isFetchingNextPage = isDemoMode ? false : Boolean(isServerFetchingNextPage);

  const fetchNextPage = useCallback(async () => {
    if (isDemoMode) {
      const nextCount = Math.min(
        visibleItemsCount + REGISTRY_LOAD_MORE_INCREMENT,
        filteredItems.length
      );
      setVisibleItemsCount(nextCount);
      return {
        hasNextPage: nextCount < filteredItems.length,
        loadedCount: nextCount,
        totalCount: filteredItems.length,
      };
    }
    const res = await fetchServerNextPage();
    const pages = res.data?.pages ?? [];
    const loadedCount = pages.reduce((acc, p) => acc + (p.items?.length ?? 0), 0);
    const latestTotal =
      pages.length > 0 ? pages[pages.length - 1].total : totalCount;
    return {
      hasNextPage: Boolean(res.hasNextPage),
      loadedCount,
      totalCount: latestTotal,
    };
  }, [
    fetchServerNextPage,
    filteredItems.length,
    isDemoMode,
    totalCount,
    visibleItemsCount,
  ]);

  const handleCardClick = useCallback((item: RegistryItem) => {
    setReconciledReceipt((prev) => (prev && prev.itemId === item.id ? prev : null));
    setRedirectRecoveryState(null);
    setSelectedItem(item);
    setIsModalOpen(true);
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      params.set('item', item.id);
      const newUrl = `${window.location.pathname}?${params.toString()}`;
      window.history.pushState({}, '', newUrl);
    }
  }, []);

  const handleCloseModal = useCallback(() => {
    setIsModalOpen(false);
    setSelectedItem(null);
    setReconciledReceipt(null);
    setRedirectRecoveryState(null);
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.has('item')) {
        params.delete('item');
        const queryString = params.toString();
        const newUrl = queryString ? `${window.location.pathname}?${queryString}` : window.location.pathname;
        window.history.pushState({}, '', newUrl);
      }
    }
  }, []);

  const syncItemInCache = useCallback((nextItem: RegistryItem) => {
    if (!nextItem || !nextItem.id) return;
    const syncSeq = ++cacheSyncSeqRef.current;
    setSyncedItemOverrides((prev) => {
      const next = {
        ...prev,
        [nextItem.id]: { item: nextItem, seq: syncSeq },
      };
      syncedItemOverridesRef.current = next;
      return next;
    });
    queryClient.setQueriesData<RegistryAnyCacheData>(
      { queryKey: [REGISTRY_ITEMS_QUERY_PREFIX] },
      (old) => mapRegistryQueryData(old, (item) => (item.id === nextItem.id ? nextItem : item))
    );
    setSelectedItem((prev) => (prev && prev.id === nextItem.id ? nextItem : prev));
    queryClient.invalidateQueries({ queryKey: [REGISTRY_ITEMS_QUERY_PREFIX], refetchType: 'none' });
    queryClient.invalidateQueries({ queryKey: ['admin-registry'] });
    queryClient.invalidateQueries({ queryKey: ['admin-registry-item', nextItem.id] });
  }, [queryClient]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const searchParams = new URLSearchParams(window.location.search);
    const targetItemParam = searchParams.get('item');
    const paymentIntentId = searchParams.get('payment_intent');
    const clientSecret = searchParams.get('payment_intent_client_secret');
    const redirectStatus = searchParams.get('redirect_status');
    const hasStripeRedirectParams = Boolean(
      paymentIntentId ||
        clientSecret ||
        redirectStatus ||
        searchParams.has('source_redirect_slug')
    );

    if (!hasStripeRedirectParams) {
      return;
    }

    searchParams.delete('payment_intent');
    searchParams.delete('payment_intent_client_secret');
    searchParams.delete('redirect_status');
    searchParams.delete('source_redirect_slug');

    const cleanedQuery = searchParams.toString();
    const cleanedUrl = cleanedQuery
      ? `${window.location.pathname}?${cleanedQuery}`
      : window.location.pathname;
    window.history.replaceState(window.history.state ?? {}, '', cleanedUrl);

    const ensureItemQueryParam = (resolvedItemId: string) => {
      if (typeof window === 'undefined' || !resolvedItemId) return;
      const nextParams = new URLSearchParams(window.location.search);
      if (nextParams.get('item') !== resolvedItemId) {
        nextParams.set('item', resolvedItemId);
        window.history.replaceState(
          window.history.state ?? {},
          '',
          `${window.location.pathname}?${nextParams.toString()}`
        );
      }
    };

    const normalizedStatus = redirectStatus?.trim().toLowerCase() ?? '';
    const isExplicitNonSucceeded =
      normalizedStatus.length > 0 && normalizedStatus !== 'succeeded';

    if (isExplicitNonSucceeded) {
      const recoveryMessage =
        normalizedStatus === 'canceled' || normalizedStatus === 'cancelled'
          ? 'Your payment was canceled before completion. No contribution was recorded — you can try again below or choose another payment method.'
          : 'Your payment could not be completed. No contribution was recorded — please check your payment details and try again.';

      if (targetItemParam) {
        queueMicrotask(() => {
          setReconciledReceipt(null);
          setRedirectRecoveryState({
            itemId: targetItemParam,
            message: recoveryMessage,
          });
        });
        return;
      }

      if (paymentIntentId && clientSecret) {
        const dedupeKey = `${paymentIntentId}:${clientSecret}:failed`;
        if (reconciledIntentKeysRef.current.has(dedupeKey)) {
          return;
        }
        reconciledIntentKeysRef.current.add(dedupeKey);

        void (async () => {
          try {
            const res = await apiClient.post<ReconcilePaymentIntentResponse>(
              '/api/registry/payment-intent/reconcile',
              { paymentIntentId, clientSecret }
            );
            const fallbackItemId = res?.itemId ?? null;
            if (fallbackItemId) {
              ensureItemQueryParam(fallbackItemId);
              const fetchedItem = await apiClient
                .get<RegistryItem>(`/api/registry/items/${encodeURIComponent(fallbackItemId)}`)
                .catch(() => null);
              if (fetchedItem && fetchedItem.id === fallbackItemId) {
                setSelectedItem(fetchedItem);
                setIsModalOpen(true);
              }
            }
            setReconciledReceipt(null);
            setRedirectRecoveryState({
              itemId: fallbackItemId,
              message: res?.error || recoveryMessage,
            });
          } catch {
            setReconciledReceipt(null);
            setRedirectRecoveryState({
              itemId: null,
              message: recoveryMessage,
            });
          }
        })();
      }
      return;
    }

    if (!paymentIntentId || !clientSecret) {
      if (targetItemParam) {
        queueMicrotask(() => {
          setReconciledReceipt(null);
          setRedirectRecoveryState({
            itemId: targetItemParam,
            message:
              'We could not verify your payment redirect details. No contribution was recorded — please check your confirmation email or try again.',
          });
        });
      }
      return;
    }

    const dedupeKey = `${paymentIntentId}:${clientSecret}`;
    if (reconciledIntentKeysRef.current.has(dedupeKey)) {
      return;
    }
    reconciledIntentKeysRef.current.add(dedupeKey);

    void (async () => {
      try {
        const res = await apiClient.post<ReconcilePaymentIntentResponse>(
          '/api/registry/payment-intent/reconcile',
          {
            paymentIntentId,
            clientSecret,
            ...(targetItemParam ? { itemId: targetItemParam } : {}),
          }
        );

        if (res?.reconciled && res.item && res.receipt) {
          ensureItemQueryParam(res.item.id);
          syncItemInCache(res.item);
          setRedirectRecoveryState(null);
          setReconciledReceipt(res.receipt);
          setSelectedItem(res.item);
          setIsModalOpen(true);
          return;
        }

        const unresolvedItemId = res?.itemId ?? targetItemParam ?? null;
        if (unresolvedItemId) {
          ensureItemQueryParam(unresolvedItemId);
        }
        setReconciledReceipt(null);
        setRedirectRecoveryState({
          itemId: unresolvedItemId,
          message:
            res?.error ||
            'Your payment has not settled yet. No contribution was recorded — please try again or choose another payment method.',
        });
      } catch (err: unknown) {
        const errorMessage =
          err instanceof Error && err.message
            ? err.message
            : 'Unable to verify your payment right now. Please check your confirmation email or try again.';
        setReconciledReceipt(null);
        setRedirectRecoveryState({
          itemId: targetItemParam ?? null,
          message: errorMessage,
        });
      }
    })();
  }, [syncItemInCache]);

  useEffect(() => {
    if (typeof window === 'undefined' || isLoading) return;

    let cancelled = false;

    const resolveTargetItem = async (targetId: string) => {
      const match = items.find(i => i.id === targetId);
      if (match) {
        if (!cancelled) {
          setSelectedItem(match);
          setIsModalOpen(true);
        }
        return;
      }

      if (attemptedDeepLinkIds.current.has(targetId)) {
        return;
      }
      attemptedDeepLinkIds.current.add(targetId);

      try {
        const fetchedItem = await apiClient.get<RegistryItem>(`/api/registry/items/${encodeURIComponent(targetId)}`);
        if (!cancelled && fetchedItem && typeof fetchedItem === 'object' && fetchedItem.id === targetId) {
          setSelectedItem(fetchedItem);
          setIsModalOpen(true);
        }
      } catch {
        // Ignore missing or unreachable deep-linked item IDs
      }
    };

    const syncModalWithUrl = (isPopState = false) => {
      const searchParams = new URLSearchParams(window.location.search);
      const targetId = searchParams.get('item');
      if (targetId) {
        void resolveTargetItem(targetId);
      } else if (isPopState) {
        setIsModalOpen(false);
        setSelectedItem(null);
        setReconciledReceipt(null);
        setRedirectRecoveryState(null);
      }
    };

    const handlePopState = () => syncModalWithUrl(true);

    syncModalWithUrl(false);

    window.addEventListener('popstate', handlePopState);
    return () => {
      cancelled = true;
      window.removeEventListener('popstate', handlePopState);
    };
  }, [items, isLoading]);

  const handleEdit = useCallback((id: string) => {
    const useFallback = Boolean(demo?.isDemoMode) || isStaticDemoRuntimeActive();
    router.push(buildRegistryEditItemHref(id, useFallback));
  }, [demo?.isDemoMode, router]);

  const selectedItemIdRef = useRef<string | undefined>(selectedItem?.id);

  useEffect(() => {
    selectedItemIdRef.current = selectedItem?.id;
  }, [selectedItem?.id]);

  const handleDelete = useCallback(async (id: string) => {
    if (await confirm('Are you sure you want to delete this item?')) {
      if (selectedItemIdRef.current === id) {
        handleCloseModal();
      }
      await deleteItem(id);
    }
  }, [deleteItem, confirm, handleCloseModal]);

  const handleContribute = useCallback(async (
    itemId: string,
    purchaserName: string,
    amount: number,
    code?: string,
    message?: string,
    coverFee?: boolean,
    email?: string,
    paymentIntentId?: string,
    orderDetails?: OrderTrackingDetails,
    addressDetails?: ContributorAddressDetails,
    clientSecret?: string,
    unitCount?: number,
    transferConfirmed?: boolean
  ) => {
    return new Promise<unknown>((resolve, reject) => {
      contribute(
        {
          itemId,
          purchaserName,
          amount,
          ...(typeof unitCount === 'number' && Number.isInteger(unitCount) && unitCount > 0
            ? { unitCount }
            : {}),
          code,
          message,
          coverFee,
          transferConfirmed: transferConfirmed ? true : undefined,
          email,
          paymentIntentId,
          clientSecret: paymentIntentId ? clientSecret : undefined,
          retailerOrderNumber: orderDetails?.retailerOrderNumber || undefined,
          carrier: orderDetails?.carrier || undefined,
          trackingNumber: orderDetails?.trackingNumber || undefined,
          addressLine1: addressDetails?.addressLine1 || undefined,
          addressLine2: addressDetails?.addressLine2 || undefined,
          city: addressDetails?.city || undefined,
          state: addressDetails?.state || undefined,
          zipCode: addressDetails?.zipCode || undefined,
          country: addressDetails?.country || undefined,
        },
        {
          onSuccess: (data) => {
            resolve(data);
          },
          onError: (error) => {
            reject(error);
          },
        }
      );
    });
  }, [contribute]);

  const handleClearFilters = useCallback(() => {
    setCategoryFilterState([]);
    setGiftTypeFilterState('ALL');
    setPriceRange([minPrice, maxPrice]);
    setPriceRangeUserSet(false);
    setShowGroupGiftsOnlyState(false);
    setShowAvailableOnlyState(false);
    setSearchQueryState('');
    setDebouncedSearchQuery('');
    setSortOptionState('default');
    setVisibleItemsCount(REGISTRY_INITIAL_VISIBLE_ITEMS);
  }, [minPrice, maxPrice]);

  return {
    items,
    externalStores,
    isLoadingStores,
    isLoading,
    error,
    isFetchNextPageError,
    isFetching,
    isPlaceholderData,
    isSearchDebouncing,
    refetch,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    totalCount,
    totalCatalogCount,
    hasPhysicalItems,
    selectedItem: effectiveSelectedItem,
    isModalOpen: effectiveIsModalOpen,
    reconciledReceipt,
    redirectRecoveryError,
    setVisibleItemsCount,
    isAdmin,
    groupGiftingEnabled,
    cardCheckoutEnabled,
    stripePublishableKey,
    defaultPaymentHandleType,
    defaultPaymentHandle,
    hasShippingAddress,
    shippingAddress,
    giftAccessTier,
    shippingDisclosureTier,
    maxPendingReservations,
    filteredItems,
    visibleItems,
    categories,
    minPrice,
    maxPrice,
    categoryFilter,
    setCategoryFilter: handleSetCategoryFilter,
    priceRange: effectivePriceRange,
    setPriceRange: handleSetPriceRange,
    giftTypeFilter: effectiveGiftTypeFilter,
    setGiftTypeFilter,
    showGroupGiftsOnly,
    setShowGroupGiftsOnly,
    showAvailableOnly,
    setShowAvailableOnly,
    searchQuery,
    setSearchQuery,
    sortOption,
    setSortOption,
    handleClearFilters,
    handleCardClick,
    handleCloseModal,
    handleEdit,
    handleDelete,
    handleContribute,
    syncItemInCache,
  };
}
