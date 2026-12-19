'use client';

import { createContext, useContext, useEffect, useMemo, useState, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { m } from 'framer-motion';
import { MotionProvider } from '@/components/ui/MotionProvider';
import { Dialog } from '@/components/ui/Dialog';
import { VisibilitySentinel } from '@/components/VisibilitySentinel';

import RegistryCard from '../components/RegistryCard';
import { ExternalStoreRegistriesSection } from '../components/ExternalStoreRegistriesSection';
import {
  readStoredSessionClaimHolds,
  subscribeClaimHubStorage,
} from '../lib/claimHubStorage';
import { useOptionalDemo } from '@/components/demo/DemoContext';
import { CategoryFilter } from '@/components/ui/CategoryFilter';
import { PriceRangeFilter } from '../components/PriceRangeFilter';
import RegistryCardSkeleton from '../components/RegistryCardSkeleton';
import EmptyState from '@/components/EmptyState';
import {
  useRegistry,
  type GiftTypeFilter,
  type SortOption,
  type UseRegistryOptions,
} from '../hooks/useRegistry';
import { Button } from '@/components/ui/Button';
import { FormGroup, Checkbox, Label, Input, Select } from '@/components/ui/forms';
import { Icon } from '@/components/ui/Icon';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { useStickyOffset } from '@/components/ui/useStickyOffset';
import { useFocusHandoff } from '@/hooks/useFocusHandoff';
import {
  REGISTRY_INITIAL_VISIBLE_ITEMS,
  REGISTRY_LOAD_MORE_INCREMENT,
} from '@/utils/registryPagination';

import {
  GuestSessionProvider,
  useGuestSession,
  type InitialGuestSession,
} from '../context/GuestSessionContext';
import { formatRegistryShippingAddress } from '../utils/paymentUrls';
import { sanitizeExternalRegistryHref } from '@/utils/externalRegistryPresets';

interface RegistryModalLoadingContextValue {
  titleId?: string;
  title: string;
  onClose: () => void;
}

const RegistryModalLoadingContext = createContext<RegistryModalLoadingContextValue | null>(null);

function RegistryItemCardLoadingSkeleton() {
  const ctx = useContext(RegistryModalLoadingContext);
  return (
    <div
      data-testid="registry-item-modal-loading"
      className="relative w-full max-w-xl mx-auto rounded-2xl bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-700 shadow-xl p-6 text-gray-900 dark:text-gray-100"
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="absolute top-3 right-3 z-10 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 shadow-sm"
        onClick={ctx?.onClose}
        aria-label="Close modal"
      >
        <Icon name="X" className="w-5 h-5" />
      </Button>
      <div className="w-full h-56 mb-4 rounded bg-gray-200 dark:bg-gray-700 animate-pulse" aria-hidden="true" />
      <h2
        id={ctx?.titleId}
        className="text-2xl font-bold mb-2 text-primary pr-10"
      >
        {ctx?.title || 'Loading gift details'}
      </h2>
      <div
        role="status"
        aria-live="polite"
        className="text-sm text-gray-700 dark:text-gray-300 mb-4"
      >
        Loading gift details...
      </div>
      <div className="space-y-3" aria-hidden="true">
        <div className="h-4 w-3/4 rounded bg-gray-200 dark:bg-gray-700 animate-pulse" />
        <div className="h-4 w-1/2 rounded bg-gray-200 dark:bg-gray-700 animate-pulse" />
        <div className="h-10 w-full rounded-lg bg-gray-200 dark:bg-gray-700 animate-pulse mt-4" />
      </div>
    </div>
  );
}

function ClaimFulfillmentHubLoadingSkeleton() {
  const ctx = useContext(RegistryModalLoadingContext);
  return (
    <div
      data-testid="claim-hub-modal-loading"
      className="w-full max-w-5xl mx-auto rounded-2xl bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-700 shadow-xl overflow-hidden text-gray-900 dark:text-gray-100"
    >
      <div className="px-6 sm:px-8 py-5 border-b border-stone-200 dark:border-gray-700 flex items-start justify-between gap-4 bg-stone-50/70 dark:bg-gray-900/50">
        <div className="space-y-1">
          <h2
            id={ctx?.titleId ?? 'registry-claim-hub-modal-title'}
            className="font-serif text-xl sm:text-2xl font-bold text-gray-900 dark:text-white tracking-tight"
          >
            {ctx?.title || 'My Reserved Gifts & Fulfillment Hub'}
          </h2>
          <p className="text-sm text-gray-700 dark:text-gray-300">
            Manage your active holds and record purchase tracking directly for the couple.
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={ctx?.onClose}
          aria-label="Close modal"
          className="shrink-0 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700"
        >
          <Icon name="X" className="w-5 h-5" />
        </Button>
      </div>
      <div className="py-12 px-6 space-y-4">
        <div
          role="status"
          aria-live="polite"
          className="text-center text-sm text-gray-700 dark:text-gray-300"
        >
          Loading your reserved gifts...
        </div>
        <div className="max-w-lg mx-auto space-y-3" aria-hidden="true">
          <div className="h-4 w-full rounded bg-gray-200 dark:bg-gray-700 animate-pulse" />
          <div className="h-4 w-2/3 rounded bg-gray-200 dark:bg-gray-700 animate-pulse" />
        </div>
      </div>
    </div>
  );
}

const DynamicRegistryItemCard = dynamic(
  () => import('../components/RegistryItemCard'),
  {
    ssr: false,
    loading: () => <RegistryItemCardLoadingSkeleton />,
  }
);

const DynamicClaimFulfillmentHub = dynamic(
  () => import('../components/ClaimFulfillmentHub').then((mod) => mod.ClaimFulfillmentHub),
  {
    ssr: false,
    loading: () => <ClaimFulfillmentHubLoadingSkeleton />,
  }
);

let hasPrefetchedRegistryItemCard = false;
function preloadRegistryItemCard() {
  if (hasPrefetchedRegistryItemCard) return;
  hasPrefetchedRegistryItemCard = true;
  void import('../components/RegistryItemCard').catch(() => {
    hasPrefetchedRegistryItemCard = false;
  });
}

let hasPrefetchedClaimFulfillmentHub = false;
function preloadClaimFulfillmentHub() {
  if (hasPrefetchedClaimFulfillmentHub) return;
  hasPrefetchedClaimFulfillmentHub = true;
  void import('../components/ClaimFulfillmentHub').catch(() => {
    hasPrefetchedClaimFulfillmentHub = false;
  });
}

const gridVariants = {
  hidden: { opacity: 0, y: 30 },
  visible: { opacity: 1, y: 0, transition: { staggerChildren: 0.08, duration: 0.7 } },
};

const cardVariants = {
  hidden: { opacity: 0, y: 20 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.5 } },
};

export interface RegistryPageProps extends UseRegistryOptions {
  initialSession?: InitialGuestSession;
}

/**
 * @page RegistryPage
 * @description The main page component for the wedding registry.
 *
 * This component displays the list of registry items, allowing users to browse, filter,
 * and search for gifts. It integrates `useRegistry` to manage state and API interactions,
 * including fetching items, handling contributions, and managing admin actions (edit/delete).
 * It features infinite scrolling to load more items as the user scrolls down.
 *
 * @returns {JSX.Element} The rendered registry page.
 */
export default function RegistryPage({
  initialSession,
  initialItems,
  initialFacets,
  initialStores,
  initialCapabilities,
  initialIsAdmin,
  initialDataUpdatedAt,
}: RegistryPageProps = {}) {
  return (
    <MotionProvider>
      <GuestSessionProvider initialSession={initialSession}>
        <RegistryPageContent
          initialItems={initialItems}
          initialFacets={initialFacets}
          initialStores={initialStores}
          initialCapabilities={initialCapabilities}
          initialIsAdmin={initialIsAdmin}
          initialDataUpdatedAt={initialDataUpdatedAt}
        />
      </GuestSessionProvider>
    </MotionProvider>
  );
}

function RegistryPageContent({
  initialItems,
  initialFacets,
  initialStores,
  initialCapabilities,
  initialIsAdmin,
  initialDataUpdatedAt,
}: UseRegistryOptions) {
  const {
    items,
    externalStores = [],
    isLoading,
    error,
    isFetchNextPageError = false,
    isFetching = false,
    isPlaceholderData = false,
    isSearchDebouncing = false,
    refetch,
    hasNextPage: hasNextPageFromHook,
    isFetchingNextPage: isFetchingNextPageFromHook,
    fetchNextPage,
    totalCount: totalCountFromHook,
    totalCatalogCount: totalCatalogCountFromHook,
    hasPhysicalItems: hasPhysicalItemsFromHook,
    selectedItem,
    isModalOpen,
    reconciledReceipt,
    redirectRecoveryError,
    setVisibleItemsCount,
    isAdmin,
    groupGiftingEnabled = true,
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
    setCategoryFilter,
    priceRange,
    setPriceRange,
    giftTypeFilter = 'ALL',
    setGiftTypeFilter,
    showGroupGiftsOnly,
    setShowGroupGiftsOnly,
    showAvailableOnly,
    setShowAvailableOnly,
    searchQuery = '',
    setSearchQuery,
    sortOption,
    setSortOption,
    handleClearFilters: clearFiltersFromHook,
    handleCardClick,
    handleCloseModal,
    handleEdit,
    handleDelete,
    handleContribute,
    syncItemInCache,
  } = useRegistry({
    initialItems,
    initialFacets,
    initialStores,
    initialCapabilities,
    initialIsAdmin,
    initialDataUpdatedAt,
  });

  const demo = useOptionalDemo();
  const isDemoMode = Boolean(demo?.isDemoMode);
  const {
    isVerified: isHouseholdVerified,
    hasPasscodeSession,
    openRecoveryModal,
  } = useGuestSession();
  const [isClaimHubOpen, setIsClaimHubOpen] = useState(false);
  const [isFiltersOpen, setIsFiltersOpen] = useState(false);
  const [storedHoldCount, setStoredHoldCount] = useState(0);
  const [shippingCopied, setShippingCopied] = useState(false);
  const shippingCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const syncStoredCount = () => {
      setStoredHoldCount(readStoredSessionClaimHolds().length);
    };
    syncStoredCount();
    return subscribeClaimHubStorage(syncStoredCount);
  }, []);

  const isNextPageError = Boolean(isFetchNextPageError && items.length > 0);
  const isInitialLoadError = Boolean(error && !isNextPageError && items.length === 0);

  const hasVisibleExternalStores = useMemo(
    () =>
      !isLoading &&
      !isInitialLoadError &&
      externalStores.some(
        (store) =>
          store.isVisible !== false &&
          Boolean(sanitizeExternalRegistryHref(store.url))
      ),
    [isLoading, isInitialLoadError, externalStores]
  );

  const effectiveTotalCount =
    typeof totalCountFromHook === 'number' ? totalCountFromHook : filteredItems.length;
  const effectiveTotalCatalogCount =
    typeof totalCatalogCountFromHook === 'number' ? totalCatalogCountFromHook : items.length;
  const effectiveHasNextPage =
    typeof hasNextPageFromHook === 'boolean'
      ? hasNextPageFromHook
      : visibleItems.length < effectiveTotalCount;
  const isFetchingNextPage = Boolean(isFetchingNextPageFromHook);
  const isFilterRefreshing = Boolean(
    !isLoading &&
      !isInitialLoadError &&
      (isPlaceholderData ||
        isSearchDebouncing ||
        (isFetching && !isFetchingNextPage))
  );
  const displayItems =
    visibleItems.length > 0
      ? visibleItems
      : isFilterRefreshing
        ? items
        : visibleItems;
  const showNextPageErrorBanner = Boolean(isNextPageError && visibleItems.length > 0);

  const isStoreOnlyRegistry = hasVisibleExternalStores && effectiveTotalCatalogCount === 0;

  const hasPhysicalItems = useMemo(() => {
    if (typeof hasPhysicalItemsFromHook === 'boolean') {
      return hasPhysicalItemsFromHook;
    }
    return items.some(
      (item) =>
        item.itemType !== 'CASH_FUND' && item.itemType !== 'EXPERIENCE_FUND'
    );
  }, [hasPhysicalItemsFromHook, items]);

  const showMyReservedGiftsLink = Boolean(
    isHouseholdVerified || hasPasscodeSession || storedHoldCount > 0 || isDemoMode
  );
  const showPageShippingDisclosureNotice = Boolean(
    !isAdmin &&
      !isStoreOnlyRegistry &&
      hasShippingAddress &&
      !shippingAddress &&
      ((shippingDisclosureTier === 'INVITED_HOUSEHOLDS' &&
        !hasVisibleExternalStores) ||
        (shippingDisclosureTier === 'POST_CLAIM_ONLY' && hasPhysicalItems))
  );

  const formattedShippingAddress = useMemo(
    () => (shippingAddress ? formatRegistryShippingAddress(shippingAddress) : ''),
    [shippingAddress]
  );

  const showDirectShippingAddressCard = Boolean(
    shippingAddress && formattedShippingAddress
  );
  const showShippingVerifyCard = Boolean(
    !showDirectShippingAddressCard &&
      !isAdmin &&
      hasShippingAddress &&
      shippingDisclosureTier === 'INVITED_HOUSEHOLDS'
  );
  const showShippingSigninCard = Boolean(
    !showDirectShippingAddressCard &&
      !isAdmin &&
      hasShippingAddress &&
      shippingDisclosureTier === 'PASSCODE_GUESTS'
  );
  const showStoreOnlyClaimHubFallback = Boolean(
    !showDirectShippingAddressCard &&
      !showShippingVerifyCard &&
      !showShippingSigninCard &&
      isStoreOnlyRegistry &&
      storedHoldCount > 0
  );
  const showExternalStoreShippingSection =
    hasVisibleExternalStores &&
    (showDirectShippingAddressCard ||
      showShippingVerifyCard ||
      showShippingSigninCard ||
      showStoreOnlyClaimHubFallback);

  const shippingSummaryLine = useMemo(() => {
    if (!shippingAddress) return '';
    const streetParts = [
      shippingAddress.addressLine1?.trim(),
      shippingAddress.addressLine2?.trim(),
    ].filter(Boolean);
    const cityState = [
      shippingAddress.city?.trim(),
      shippingAddress.state?.trim(),
    ]
      .filter(Boolean)
      .join(', ');
    const locality = [cityState, shippingAddress.zip?.trim()]
      .filter(Boolean)
      .join(' ');
    const locationPart = [
      ...streetParts,
      locality,
      shippingAddress.country?.trim(),
    ]
      .filter(Boolean)
      .join(', ');
    return [shippingAddress.recipientName?.trim(), locationPart]
      .filter(Boolean)
      .join(' · ');
  }, [shippingAddress]);

  const handleCopyStoreOnlyShippingAddress = useCallback(async () => {
    if (!formattedShippingAddress) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(formattedShippingAddress);
      }
      setShippingCopied(true);
      if (shippingCopyTimerRef.current) {
        clearTimeout(shippingCopyTimerRef.current);
      }
      shippingCopyTimerRef.current = setTimeout(() => {
        setShippingCopied(false);
        shippingCopyTimerRef.current = null;
      }, 2000);
    } catch {
      // Clipboard write may be blocked in restricted contexts
    }
  }, [formattedShippingAddress]);

  const [suppressedCounterKey, setSuppressedCounterKey] = useState<string | null>(null);
  const isLoadingMore = useRef(false);
  const counterRef = useRef<HTMLParagraphElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const { requestFocusHandoff } = useFocusHandoff();
  const filterNavRef = useStickyOffset<HTMLElement>({
    edge: 'top',
    scope: 'document',
  });

  useEffect(() => {
    return () => {
      if (shippingCopyTimerRef.current) {
        clearTimeout(shippingCopyTimerRef.current);
      }
    };
  }, []);

  const handleLoadMore = useCallback(() => {
    if (isLoadingMore.current || isFetchingNextPage || (!effectiveHasNextPage && !isNextPageError)) return;

    const wasLoadMoreButtonFocused = document.activeElement === buttonRef.current;

    if (fetchNextPage) {
      isLoadingMore.current = true;
      void fetchNextPage()
        .then((res) => {
          const isFinalPageTransition =
            res !== undefined && !res.hasNextPage && res.totalCount > 0;
          if (wasLoadMoreButtonFocused && isFinalPageTransition) {
            setSuppressedCounterKey(`${res.loadedCount}:${res.totalCount}`);
            requestFocusHandoff(() => counterRef.current);
          } else {
            setSuppressedCounterKey(null);
          }
        })
        .catch(() => {
          // React Query surfaces fetch errors on the hook state
        })
        .finally(() => {
          isLoadingMore.current = false;
        });
      return;
    }

    const nextCount = Math.min(
      visibleItems.length + REGISTRY_LOAD_MORE_INCREMENT,
      effectiveTotalCount
    );
    const isFinalPageTransition =
      nextCount >= effectiveTotalCount && effectiveTotalCount > 0;

    setVisibleItemsCount((prevCount) =>
      Math.min(prevCount + REGISTRY_LOAD_MORE_INCREMENT, effectiveTotalCount)
    );
    if (wasLoadMoreButtonFocused && isFinalPageTransition) {
      setSuppressedCounterKey(`${nextCount}:${effectiveTotalCount}`);
      requestFocusHandoff(() => counterRef.current);
    } else {
      setSuppressedCounterKey(null);
    }
  }, [
    effectiveHasNextPage,
    effectiveTotalCount,
    fetchNextPage,
    isFetchingNextPage,
    isNextPageError,
    requestFocusHandoff,
    setVisibleItemsCount,
    visibleItems.length,
  ]);

  const hasCategorySelection = Array.isArray(categoryFilter)
    ? categoryFilter.length > 0
    : Boolean(categoryFilter && categoryFilter !== 'All');
  const hasPriceSelection =
    Array.isArray(priceRange) &&
    priceRange.length === 2 &&
    (priceRange[0] > minPrice || priceRange[1] < maxPrice);
  const hasSortSelection = Boolean(
    sortOption && sortOption !== 'default' && (sortOption as string) !== 'recommended'
  );
  const showGiftTypeFilter = groupGiftingEnabled || isAdmin;
  const hasGiftTypeSelection = showGiftTypeFilter && giftTypeFilter !== 'ALL';
  const activeSecondaryFilterCount =
    (hasCategorySelection ? 1 : 0) +
    (hasPriceSelection ? 1 : 0) +
    (hasSortSelection ? 1 : 0) +
    (groupGiftingEnabled && showGroupGiftsOnly ? 1 : 0) +
    (showAvailableOnly ? 1 : 0);
  const hasActiveFilters = Boolean(
    (searchQuery && searchQuery.trim() !== '') ||
      hasGiftTypeSelection ||
      activeSecondaryFilterCount > 0
  );

  const counterAnnouncementKey = `${visibleItems.length}:${effectiveTotalCount}`;
  const isCounterFocusHandedOff = suppressedCounterKey === counterAnnouncementKey;
  const liveAnnouncement = isFetchingNextPage
    ? 'Loading more gifts...'
    : isFilterRefreshing
      ? 'Updating gifts...'
      : visibleItems.length > 0
        ? isCounterFocusHandedOff
          ? ''
          : `Showing ${visibleItems.length} of ${effectiveTotalCount} gifts`
        : !isLoading && !isInitialLoadError && (effectiveTotalCatalogCount > 0 || hasActiveFilters)
          ? 'Showing 0 of 0 gifts'
          : '';

  const handleClearFilters = useCallback(() => {
    setCategoryFilter([]);
    setGiftTypeFilter?.('ALL');
    setPriceRange([minPrice, maxPrice]);
    setShowGroupGiftsOnly(false);
    setShowAvailableOnly(false);
    if (setSearchQuery) {
      setSearchQuery('');
    }
    if (setSortOption) {
      setSortOption('default');
    }
    if (clearFiltersFromHook) {
      clearFiltersFromHook();
    }
  }, [clearFiltersFromHook, setCategoryFilter, setGiftTypeFilter, setPriceRange, minPrice, maxPrice, setShowGroupGiftsOnly, setShowAvailableOnly, setSearchQuery, setSortOption]);

  const [isItemModalDirty, setIsItemModalDirty] = useState(false);
  const [isClaimHubDirty, setIsClaimHubDirty] = useState(false);

  const handleCloseItemModalGuarded = useCallback(() => {
    setIsItemModalDirty(false);
    handleCloseModal();
  }, [handleCloseModal]);

  const handleCloseClaimHub = useCallback(() => {
    setIsClaimHubDirty(false);
    setIsClaimHubOpen(false);
  }, []);

  const itemModalLoadingContextValue = useMemo<RegistryModalLoadingContextValue>(
    () => ({
      titleId: selectedItem ? `registry-item-title-${selectedItem.id}` : undefined,
      title: selectedItem?.name || 'Loading gift details',
      onClose: handleCloseModal,
    }),
    [selectedItem, handleCloseModal]
  );

  const claimHubLoadingContextValue = useMemo<RegistryModalLoadingContextValue>(
    () => ({
      titleId: 'registry-claim-hub-modal-title',
      title: 'My Reserved Gifts & Fulfillment Hub',
      onClose: handleCloseClaimHub,
    }),
    [handleCloseClaimHub]
  );

  return (
    <ErrorBoundary title="Registry Error" message="An unexpected error occurred while displaying the registry.">
      <div className="min-h-screen bg-[var(--color-background)] text-[var(--color-foreground)] selection:bg-primary selection:text-[var(--color-text-on-primary)] dark:selection:bg-primary pb-32 px-2 sm:px-4">
        <LiveStatusRegion data-testid="registry-pagination-live-status">
          {liveAnnouncement}
        </LiveStatusRegion>
        <m.h1
          className={`text-5xl font-extrabold text-center ${
            hasVisibleExternalStores ? 'mb-8' : 'mb-12'
          } pt-12 text-primary tracking-tight drop-shadow-lg`}
          initial={{ opacity: 0, y: -30 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7 }}
          aria-label="Wedding Registry"
        >
          Wedding Registry
        </m.h1>
        <ExternalStoreRegistriesSection stores={externalStores} />

        {showExternalStoreShippingSection && (
          <section
            aria-label="Direct Gift Shipping Address"
            className={`max-w-4xl mx-auto px-2 sm:px-4 ${
              isStoreOnlyRegistry ? 'mb-10' : 'mb-8'
            }`}
          >
            {showDirectShippingAddressCard && shippingAddress ? (
              <div
                data-testid="store-only-shipping-card"
                className="bg-surface rounded-2xl border border-stone-200 dark:border-stone-700 p-5 sm:p-6 shadow-sm"
              >
                <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-5">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <Icon name="MapPin" className="w-4 h-4 text-primary shrink-0" />
                      <h2 className="font-serif text-lg font-bold text-foreground">
                        Direct Gift Shipping Address
                      </h2>
                    </div>
                    <p className="text-sm text-muted-text">
                      Sending a gift from a partner store? Ship packages directly to the couple:
                    </p>
                    <p
                      data-testid="store-only-shipping-address-text"
                      className="text-sm font-medium text-foreground pt-0.5"
                    >
                      {shippingSummaryLine || formattedShippingAddress}
                    </p>
                    {shippingAddress.deliveryNotes && (
                      <p className="text-xs text-muted-text">
                        {shippingAddress.deliveryNotes}
                      </p>
                    )}
                    {shippingAddress.phone && (
                      <p className="text-xs text-muted-text">
                        Phone: {shippingAddress.phone}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-4 shrink-0">
                    <button
                      type="button"
                      data-testid="store-only-copy-address-button"
                      onClick={() => void handleCopyStoreOnlyShippingAddress()}
                      className="inline-flex items-center justify-center gap-2 min-h-10 py-2 px-4 rounded-lg border border-primary text-primary text-sm font-semibold hover:bg-primary hover:text-[var(--color-text-on-primary,#ffffff)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <Icon
                        name={shippingCopied ? 'Check' : 'Copy'}
                        className="w-4 h-4 shrink-0"
                      />
                      <span>{shippingCopied ? 'Copied!' : 'Copy Address'}</span>
                    </button>
                    <span className="sr-only" aria-live="polite">
                      {shippingCopied ? 'Shipping address copied to clipboard.' : ''}
                    </span>
                    {isStoreOnlyRegistry && showMyReservedGiftsLink && (
                      <Link
                        href="/guest/claim"
                        data-testid="open-claim-hub-button"
                        onPointerEnter={preloadClaimFulfillmentHub}
                        onMouseEnter={preloadClaimFulfillmentHub}
                        onFocus={preloadClaimFulfillmentHub}
                        onClick={(e) => {
                          if (
                            !e.metaKey &&
                            !e.ctrlKey &&
                            !e.shiftKey &&
                            !e.altKey &&
                            e.button === 0
                          ) {
                            e.preventDefault();
                            setIsClaimHubOpen(true);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 text-sm font-semibold text-muted-text hover:text-primary underline underline-offset-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
                      >
                        <span>My Reserved Gifts</span>
                        {storedHoldCount > 0 && (
                          <span className="inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-full bg-primary text-[var(--color-text-on-primary,#ffffff)] text-xs font-bold">
                            {storedHoldCount}
                          </span>
                        )}
                      </Link>
                    )}
                  </div>
                </div>
              </div>
            ) : showShippingVerifyCard ? (
              <div
                data-testid="store-only-shipping-verify-card"
                className="bg-surface rounded-2xl border border-stone-200 dark:border-stone-700 p-5 sm:p-6 shadow-sm"
              >
                <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-5">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <Icon name="MapPin" className="w-4 h-4 text-primary shrink-0" />
                      <h2 className="font-serif text-lg font-bold text-foreground">
                        Direct Gift Shipping Address
                      </h2>
                    </div>
                    <p className="text-sm text-muted-text">
                      Verify the personal household code printed on your wedding invitation to view and copy the couple&apos;s shipping address.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 shrink-0">
                    <Button
                      type="button"
                      variant="outline"
                      data-testid="store-only-verify-household-button"
                      onClick={() => openRecoveryModal('verify')}
                    >
                      Verify Invitation Code
                    </Button>
                    {isStoreOnlyRegistry && storedHoldCount > 0 && (
                      <Link
                        href="/guest/claim"
                        data-testid="open-claim-hub-button"
                        onPointerEnter={preloadClaimFulfillmentHub}
                        onMouseEnter={preloadClaimFulfillmentHub}
                        onFocus={preloadClaimFulfillmentHub}
                        onClick={(e) => {
                          if (
                            !e.metaKey &&
                            !e.ctrlKey &&
                            !e.shiftKey &&
                            !e.altKey &&
                            e.button === 0
                          ) {
                            e.preventDefault();
                            setIsClaimHubOpen(true);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 text-sm font-semibold text-muted-text hover:text-primary underline underline-offset-4 transition-colors"
                      >
                        <span>My Reserved Gifts</span>
                        <span className="inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-full bg-primary text-[var(--color-text-on-primary,#ffffff)] text-xs font-bold">
                          {storedHoldCount}
                        </span>
                      </Link>
                    )}
                  </div>
                </div>
              </div>
            ) : showShippingSigninCard ? (
              <div
                data-testid="store-only-shipping-signin-card"
                className="bg-surface rounded-2xl border border-stone-200 dark:border-stone-700 p-5 sm:p-6 shadow-sm"
              >
                <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-5">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <Icon name="MapPin" className="w-4 h-4 text-primary shrink-0" />
                      <h2 className="font-serif text-lg font-bold text-foreground">
                        Direct Gift Shipping Address
                      </h2>
                    </div>
                    <p className="text-sm text-muted-text">
                      Sign in with the wedding passcode to view and copy the couple&apos;s direct shipping address.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 shrink-0">
                    <Link
                      href="/guest/login?callbackUrl=/registry"
                      className="inline-flex items-center justify-center min-h-10 py-2 px-4 rounded-lg border border-primary text-primary text-sm font-semibold hover:bg-primary hover:text-[var(--color-text-on-primary,#ffffff)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      Sign in with Wedding Passcode
                    </Link>
                    {isStoreOnlyRegistry && storedHoldCount > 0 && (
                      <Link
                        href="/guest/claim"
                        data-testid="open-claim-hub-button"
                        onPointerEnter={preloadClaimFulfillmentHub}
                        onMouseEnter={preloadClaimFulfillmentHub}
                        onFocus={preloadClaimFulfillmentHub}
                        onClick={(e) => {
                          if (
                            !e.metaKey &&
                            !e.ctrlKey &&
                            !e.shiftKey &&
                            !e.altKey &&
                            e.button === 0
                          ) {
                            e.preventDefault();
                            setIsClaimHubOpen(true);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 text-sm font-semibold text-muted-text hover:text-primary underline underline-offset-4 transition-colors"
                      >
                        <span>My Reserved Gifts</span>
                        <span className="inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-full bg-primary text-[var(--color-text-on-primary,#ffffff)] text-xs font-bold">
                          {storedHoldCount}
                        </span>
                      </Link>
                    )}
                  </div>
                </div>
              </div>
            ) : showStoreOnlyClaimHubFallback ? (
              <div className="flex justify-center">
                <Link
                  href="/guest/claim"
                  data-testid="open-claim-hub-button"
                  onPointerEnter={preloadClaimFulfillmentHub}
                  onMouseEnter={preloadClaimFulfillmentHub}
                  onFocus={preloadClaimFulfillmentHub}
                  onClick={(e) => {
                    if (
                      !e.metaKey &&
                      !e.ctrlKey &&
                      !e.shiftKey &&
                      !e.altKey &&
                      e.button === 0
                    ) {
                      e.preventDefault();
                      setIsClaimHubOpen(true);
                    }
                  }}
                  className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-primary/10 hover:bg-primary/20 text-primary border border-primary/30 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <Icon name="Gift" className="w-4 h-4 shrink-0" />
                  <span>My Reserved Gifts</span>
                  <span className="inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-full bg-primary text-[var(--color-text-on-primary,#ffffff)] text-xs font-bold">
                    {storedHoldCount}
                  </span>
                </Link>
              </div>
            ) : null}
          </section>
        )}

        {!isStoreOnlyRegistry && (
          <nav
            ref={filterNavRef}
            style={{
              top: 'var(--header-h)',
              maxHeight: 'calc(100dvh - var(--header-h, 0px))',
            }}
            className="sticky top-[var(--header-h)] max-h-[calc(100dvh-var(--header-h,0px))] overflow-hidden z-30 bg-white/95 dark:bg-gray-800/95 backdrop-blur border-b border-primary dark:border-gray-700 max-w-4xl mx-auto px-2.5 sm:px-5 mb-8 flex flex-col gap-2 py-2.5 rounded-xl shadow-md"
            aria-label="Registry Filters"
            role="navigation"
          >
            {/* Compact Sticky Row 1: Search + Filters Toggle */}
            <div className="flex items-center gap-2 w-full shrink-0">
              <FormGroup className="flex-1 min-w-0 space-y-0">
                <Label htmlFor="registry-search-input" className="sr-only">
                  Search gifts
                </Label>
                <div className="relative flex items-center w-full">
                  <Icon
                    name="Search"
                    className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-text pointer-events-none"
                  />
                  <Input
                    id="registry-search-input"
                    type="text"
                    placeholder="Search gifts by name or description..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery?.(e.target.value)}
                    className="pl-9 pr-8 py-1.5 text-sm h-9"
                    aria-label="Search gifts"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery?.('')}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 min-w-6 min-h-6 flex items-center justify-center text-muted-text hover:text-gray-700 dark:hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-primary rounded p-1"
                      aria-label="Clear search query"
                    >
                      <Icon name="X" className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </FormGroup>
              <button
                type="button"
                data-testid="toggle-filters-button"
                aria-expanded={isFiltersOpen}
                aria-controls="registry-secondary-filters"
                onClick={() => setIsFiltersOpen((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 min-h-9 py-1.5 px-3 rounded-lg border text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  isFiltersOpen || activeSecondaryFilterCount > 0
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-stone-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-foreground hover:bg-stone-100 dark:hover:bg-gray-800'
                }`}
              >
                <span>
                  {activeSecondaryFilterCount > 0
                    ? `Filters (${activeSecondaryFilterCount})`
                    : 'Filters'}
                </span>
                <Icon
                  name="ChevronDown"
                  className={`w-4 h-4 transition-transform ${isFiltersOpen ? 'rotate-180' : ''}`}
                />
              </button>
            </div>

            {/* Compact Sticky Row 2: Gift-Type Pills + Clear Filters (when active) + My Reserved Gifts */}
            {(showGiftTypeFilter || hasActiveFilters || showMyReservedGiftsLink) && (
              <div className="flex flex-wrap items-center justify-between gap-2 w-full shrink-0">
                {showGiftTypeFilter && (
                  <div
                    role="group"
                    aria-label="Filter by gift type"
                    data-testid="gift-type-filter-pills"
                    className="flex flex-wrap items-center gap-1.5"
                  >
                    {(
                      [
                        { value: 'ALL', label: 'All' },
                        { value: 'PHYSICAL', label: 'Physical' },
                        { value: 'FUND', label: 'Funds' },
                      ] as Array<{ value: GiftTypeFilter; label: string }>
                    ).map((option) => {
                      const isSelected = giftTypeFilter === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => setGiftTypeFilter?.(option.value)}
                          className={`min-h-8 py-1 px-2.5 sm:px-3.5 rounded-full text-xs font-semibold border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                            isSelected
                              ? 'bg-primary text-[var(--color-text-on-primary,#ffffff)] border-primary shadow-xs'
                              : 'bg-white dark:bg-gray-900 text-foreground border-stone-300 dark:border-gray-600 hover:bg-stone-100 dark:hover:bg-gray-800'
                          }`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                )}

                {(hasActiveFilters || showMyReservedGiftsLink) && (
                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0">
                    {hasActiveFilters && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleClearFilters}
                        data-testid="inline-clear-filters-button"
                        className="min-h-8 py-1 px-2.5 text-xs"
                      >
                        Clear Filters
                      </Button>
                    )}
                    {showMyReservedGiftsLink && (
                      <Link
                        href="/guest/claim"
                        data-testid="open-claim-hub-button"
                        onPointerEnter={preloadClaimFulfillmentHub}
                        onMouseEnter={preloadClaimFulfillmentHub}
                        onFocus={preloadClaimFulfillmentHub}
                        onClick={(e) => {
                          if (
                            !e.metaKey &&
                            !e.ctrlKey &&
                            !e.shiftKey &&
                            !e.altKey &&
                            e.button === 0
                          ) {
                            e.preventDefault();
                            setIsClaimHubOpen(true);
                          }
                        }}
                        className="inline-flex items-center justify-center gap-1.5 min-h-8 py-1 px-2.5 sm:px-3 rounded-lg bg-primary/10 hover:bg-primary/20 text-primary border border-primary/30 text-xs font-semibold text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      >
                        <Icon name="Gift" className="w-3.5 h-3.5 shrink-0 hidden sm:inline" />
                        <span>My Reserved Gifts</span>
                        {storedHoldCount > 0 && (
                          <span className="inline-flex items-center justify-center min-w-4 h-4 px-1 rounded-full bg-primary text-[var(--color-text-on-primary,#ffffff)] text-[11px] font-bold">
                            {storedHoldCount}
                          </span>
                        )}
                      </Link>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Collapsible Secondary Filters Panel */}
            {isFiltersOpen && (
              <div
                id="registry-secondary-filters"
                data-testid="secondary-filters-panel"
                className="flex flex-col flex-1 min-h-0 mt-1 border-t border-stone-200 dark:border-gray-700"
              >
                <div
                  data-testid="secondary-filters-scroll-body"
                  className="flex-1 min-h-0 overflow-y-auto overscroll-contain pt-3 pb-3 px-0.5 space-y-4"
                >
                  <PriceRangeFilter
                    min={minPrice}
                    max={maxPrice}
                    value={priceRange}
                    onChange={setPriceRange}
                  />

                  <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 pt-2 border-t border-stone-200/80 dark:border-gray-700/80">
                    <CategoryFilter
                      categories={categories}
                      selected={categoryFilter}
                      onChange={setCategoryFilter}
                      label="Filter gifts by category"
                      className="mb-0"
                    />
                    <FormGroup className="flex items-center space-y-0 space-x-2 shrink-0 min-w-0">
                      <Label className="font-semibold text-sm whitespace-nowrap">
                        Sort by:
                      </Label>
                      <Select
                        value={sortOption}
                        onChange={(e) => setSortOption(e.target.value as SortOption)}
                        aria-label="Sort gifts"
                        className="w-auto max-w-full min-w-0"
                      >
                        <option value="default">Default</option>
                        <option value="price-asc">Price: Low to High</option>
                        <option value="price-desc">Price: High to Low</option>
                        <option value="most-wanted">Most Wanted</option>
                      </Select>
                    </FormGroup>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-stone-200/80 dark:border-gray-700/80">
                    {groupGiftingEnabled && (
                      <FormGroup className="flex items-center space-y-0 space-x-2">
                        <Checkbox
                          checked={showGroupGiftsOnly}
                          onChange={(e) => setShowGroupGiftsOnly(e.target.checked)}
                        />
                        <Label className="font-normal cursor-pointer">
                          Show only group gifts
                        </Label>
                      </FormGroup>
                    )}
                    <FormGroup className="flex items-center space-y-0 space-x-2">
                      <Checkbox
                        checked={showAvailableOnly}
                        onChange={(e) => setShowAvailableOnly(e.target.checked)}
                      />
                      <Label className="font-normal cursor-pointer">
                        Show only available gifts
                      </Label>
                    </FormGroup>
                  </div>
                </div>

                <div className="shrink-0 pt-2.5 border-t border-stone-200 dark:border-gray-700 flex items-center justify-end">
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => setIsFiltersOpen(false)}
                    data-testid="apply-filters-button"
                  >
                    Apply Filters
                  </Button>
                </div>
              </div>
            )}
          </nav>
        )}

        {showPageShippingDisclosureNotice && (
          <div
            role="note"
            data-testid="registry-page-shipping-disclosure-notice"
            className="max-w-4xl mx-auto mb-8 px-4 py-3.5 rounded-xl bg-amber-50/90 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-amber-950 dark:text-amber-100 text-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs"
          >
            <div className="flex items-start gap-2.5">
              <Icon name="MapPin" className="w-4 h-4 text-primary shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">
                  {shippingDisclosureTier === 'POST_CLAIM_ONLY'
                    ? "Couple's Shipping Address Revealed After Reserving a Gift"
                    : 'Household Verification Required for Direct Shipping Address'}
                </p>
                <p className="text-xs text-amber-900/90 dark:text-amber-200 mt-0.5">
                  {shippingDisclosureTier === 'POST_CLAIM_ONLY'
                    ? "Select any physical gift and reserve it to immediately view and copy the couple's shipping address, or open My Reserved Gifts to manage existing holds."
                    : "Verify the personal household code printed on your wedding invitation inside any gift card to reveal the couple's direct shipping address."}
                </p>
              </div>
            </div>
            {showMyReservedGiftsLink && (
              <Link
                href="/guest/claim"
                onPointerEnter={preloadClaimFulfillmentHub}
                onMouseEnter={preloadClaimFulfillmentHub}
                onFocus={preloadClaimFulfillmentHub}
                onClick={(e) => {
                  if (
                    !e.metaKey &&
                    !e.ctrlKey &&
                    !e.shiftKey &&
                    !e.altKey &&
                    e.button === 0
                  ) {
                    e.preventDefault();
                    setIsClaimHubOpen(true);
                  }
                }}
                className="text-xs font-semibold text-primary underline whitespace-nowrap shrink-0"
              >
                View My Reserved Gifts
              </Link>
            )}
          </div>
        )}

        {isFilterRefreshing && (
          <div
            data-testid="registry-filter-updating-status"
            className="max-w-4xl mx-auto -mt-4 mb-6 flex items-center justify-center gap-2 text-xs font-medium text-muted-text"
          >
            <Icon name="Loader2" className="w-3.5 h-3.5 animate-spin text-primary shrink-0" />
            <span>Updating gifts...</span>
          </div>
        )}

        {isInitialLoadError ? (
          <div
            role="alert"
            className="p-8 rounded-2xl bg-white/90 dark:bg-gray-800/90 border border-primary/30 text-center shadow-xl max-w-xl mx-auto my-8 flex flex-col items-center justify-center space-y-4"
          >
            <div className="p-3 rounded-full bg-primary/10 text-primary">
              <Icon name="AlertTriangle" className="w-8 h-8" />
            </div>
            <h2 className="text-2xl font-bold text-primary">Unable to Load Registry</h2>
            <p className="text-base text-red-700 dark:text-red-300 font-medium">
              Error loading registry: {error instanceof Error ? error.message : String(error)}
            </p>
            <Button onClick={() => refetch()} variant="primary" size="md">
              Retry
            </Button>
          </div>
        ) : isLoading ? (
          <div className="grid grid-cols-1 xs:grid-cols-2 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-10 max-w-7xl mx-auto">
            {Array.from({ length: REGISTRY_INITIAL_VISIBLE_ITEMS }).map((_, index) => (
              <RegistryCardSkeleton key={index} />
            ))}
          </div>
        ) : effectiveTotalCatalogCount === 0 && !hasActiveFilters && !isFilterRefreshing ? (
          isStoreOnlyRegistry ? null : (
            <EmptyState
              message="No gifts have been added to the registry yet. Please check back later!"
              onAction={() => refetch()}
              actionLabel="Refresh Registry"
            />
          )
        ) : displayItems.length > 0 ? (
          <m.div
            data-testid="registry-gifts-grid"
            aria-busy={isFilterRefreshing || undefined}
            className={`grid grid-cols-1 xs:grid-cols-2 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-10 max-w-7xl mx-auto transition-opacity duration-150 ${
              isFilterRefreshing ? 'opacity-60' : 'opacity-100'
            }`}
            variants={gridVariants}
            initial="hidden"
            animate="visible"
          >
            {displayItems.map((item) => (
              <m.div key={item.id} variants={cardVariants}>
                <RegistryCard
                  item={item}
                  onClick={handleCardClick}
                  onPrefetch={preloadRegistryItemCard}
                  isAdmin={isAdmin}
                  groupGiftingEnabled={groupGiftingEnabled}
                  cardCheckoutEnabled={cardCheckoutEnabled}
                  defaultPaymentHandleType={defaultPaymentHandleType}
                  defaultPaymentHandle={defaultPaymentHandle}
                  onEdit={isAdmin ? handleEdit : undefined}
                  onDelete={isAdmin ? handleDelete : undefined}
                />
              </m.div>
            ))}
          </m.div>
        ) : isFilterRefreshing ? (
          <div className="grid grid-cols-1 xs:grid-cols-2 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-10 max-w-7xl mx-auto opacity-60">
            {Array.from({ length: REGISTRY_INITIAL_VISIBLE_ITEMS }).map((_, index) => (
              <RegistryCardSkeleton key={index} />
            ))}
          </div>
        ) : (
          <EmptyState
            role="status"
            message="No gifts match the current filters. Try adjusting your search!"
            onAction={handleClearFilters}
            actionLabel="Clear Filters"
          />
        )}

        {!isLoading && !isInitialLoadError && visibleItems.length > 0 && (
          <div className="flex flex-col items-center justify-center p-8 gap-4 max-w-7xl mx-auto">
            <p
              ref={counterRef}
              tabIndex={-1}
              className="text-sm text-gray-600 dark:text-gray-400 font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded px-2"
            >
              Showing {visibleItems.length} of {effectiveTotalCount} gifts
            </p>
            {showNextPageErrorBanner ? (
              <div
                role="alert"
                data-testid="registry-load-more-error"
                className="w-full max-w-2xl rounded-xl bg-surface border border-primary/30 dark:border-stone-700 px-5 py-3.5 shadow-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
              >
                <div className="flex items-center gap-3">
                  <Icon name="AlertTriangle" className="w-5 h-5 text-primary shrink-0" />
                  <p className="text-sm text-foreground">
                    Could not load more gifts. Your loaded items are still here.
                  </p>
                </div>
                <Button
                  ref={buttonRef}
                  type="button"
                  variant="primary"
                  size="sm"
                  className="shrink-0"
                  disabled={isFetchingNextPage}
                  onClick={handleLoadMore}
                >
                  {isFetchingNextPage ? 'Loading...' : 'Try Again'}
                </Button>
              </div>
            ) : effectiveHasNextPage ? (
              <>
                <Button
                  ref={buttonRef}
                  type="button"
                  variant="primary"
                  className="mt-2"
                  disabled={isFetchingNextPage}
                  onClick={handleLoadMore}
                >
                  {isFetchingNextPage ? 'Loading...' : 'Load More'}
                </Button>
                {!isFilterRefreshing && (
                  <VisibilitySentinel
                    onVisible={handleLoadMore}
                    className="h-1 w-full"
                  />
                )}
              </>
            ) : null}
          </div>
        )}
        <Dialog
          isOpen={!!(selectedItem && isModalOpen)}
          onClose={handleCloseItemModalGuarded}
          isDirty={isItemModalDirty}
          aria-labelledby={selectedItem ? `registry-item-title-${selectedItem.id}` : undefined}
          className="max-w-xl w-full p-0 border-none bg-transparent shadow-none"
          contentClassName="p-0"
          style={{
            backgroundColor: 'transparent',
            borderColor: 'transparent',
            boxShadow: 'none',
          }}
        >
          {selectedItem && (
            <RegistryModalLoadingContext.Provider value={itemModalLoadingContextValue}>
              <DynamicRegistryItemCard
                key={selectedItem.id}
                item={selectedItem}
                titleId={`registry-item-title-${selectedItem.id}`}
                onClose={handleCloseItemModalGuarded}
                onDirtyChange={setIsItemModalDirty}
                onContribute={handleContribute}
                onItemUpdated={syncItemInCache}
                groupGiftingEnabled={groupGiftingEnabled}
                cardCheckoutEnabled={cardCheckoutEnabled}
                stripePublishableKey={stripePublishableKey}
                defaultPaymentHandleType={defaultPaymentHandleType}
                defaultPaymentHandle={defaultPaymentHandle}
                hasShippingAddress={hasShippingAddress}
                shippingAddress={shippingAddress}
                giftAccessTier={giftAccessTier}
                shippingDisclosureTier={shippingDisclosureTier}
                maxPendingReservations={maxPendingReservations}
                onOpenClaimHub={() => setIsClaimHubOpen(true)}
                isAdmin={isAdmin}
                reconciledReceipt={reconciledReceipt}
                redirectRecoveryError={redirectRecoveryError}
              />
            </RegistryModalLoadingContext.Provider>
          )}
        </Dialog>

        <Dialog
          isOpen={isClaimHubOpen}
          onClose={handleCloseClaimHub}
          isDirty={isClaimHubDirty}
          aria-labelledby="registry-claim-hub-modal-title"
          className="max-w-5xl w-full p-0 border-none bg-transparent shadow-none"
          contentClassName="p-0 max-h-[92vh] overflow-y-auto"
          style={{
            backgroundColor: 'transparent',
            borderColor: 'transparent',
            boxShadow: 'none',
          }}
        >
          {isClaimHubOpen && (
            <RegistryModalLoadingContext.Provider value={claimHubLoadingContextValue}>
              <DynamicClaimFulfillmentHub
                mode="modal"
                titleId="registry-claim-hub-modal-title"
                onClose={handleCloseClaimHub}
                onDirtyChange={setIsClaimHubDirty}
                onItemUpdated={syncItemInCache}
                onHoldsChanged={() => {
                  void refetch();
                }}
              />
            </RegistryModalLoadingContext.Provider>
          )}
        </Dialog>
      </div>
    </ErrorBoundary>
  );
}
