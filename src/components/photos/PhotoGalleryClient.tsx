'use client';

import { useState, useEffect, useCallback, useRef, useMemo, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import type {
  GuestUploadQueueSummary,
  UploadedPhoto,
} from './GuestPhotoDropzone';
import { Icon } from '@/components/ui/Icon';
import { Button } from '@/components/ui/Button';
import { SegmentedTabs } from '@/components/ui/SegmentedTabs';
import { VisibilitySentinel } from '@/components/VisibilitySentinel';
import { useOptionalToast } from '@/components/ui/ToastProvider';
import { useFocusHandoff } from '@/hooks/useFocusHandoff';
import { triggerNativeExportDownload } from '@/utils/exportDownload';
import {
  PHOTOS_INITIAL_PAGE_LIMIT,
  type PhotoCategoryCounts,
} from '@/utils/photoPagination';
import { withBasePath } from '@/lib/basePath';
import { useOptionalDemo } from '@/components/demo/DemoContext';
import { useStaticDemoPageOverrides } from '@/lib/staticDemo/runtime';
import {
  buildSinglePhotoDownloadHref,
  doesPhotoMatchAnchor,
  type NormalizedPhotoItem,
  type PhotoCategory,
  type PhotoSlideAnchor,
  type PhotoTabPaginationState,
  type PublicPhotoItem,
} from './photoGalleryHelpers';
import { PhotoTile } from './PhotoTile';
import {
  createPhotoLightboxStore,
  PhotoLightbox,
} from './PhotoLightbox';
import {
  createUploadQueueStore,
  UploadQueueBanner,
} from './UploadQueueBanner';

export type { PhotoCategory, PhotoTabPaginationState, PublicPhotoItem };

const PRIORITY_TILE_COUNT = 4;

function GuestPhotoDropzoneLoading() {
  return (
    <div
      className="rounded-2xl border-2 border-dashed border-stone-300 dark:border-stone-700 bg-stone-50/70 dark:bg-stone-900/40 px-6 py-12 min-h-[260px] flex flex-col items-center justify-center gap-3 text-center"
      role="status"
      aria-live="polite"
      data-testid="guest-photo-dropzone-loading"
    >
      <Icon
        name="Loader2"
        className="animate-spin h-7 w-7 text-[var(--color-primary-text,var(--color-primary,#B91C1C))]"
        aria-hidden="true"
      />
      <p className="text-sm font-medium text-stone-600 dark:text-stone-300">
        Loading photo uploader...
      </p>
    </div>
  );
}

const GuestPhotoDropzone = dynamic(
  () =>
    import('./GuestPhotoDropzone').then((mod) => mod.GuestPhotoDropzone),
  {
    ssr: false,
    loading: () => <GuestPhotoDropzoneLoading />,
  }
);

let hasPrefetchedGuestPhotoDropzone = false;
function preloadGuestPhotoDropzone() {
  if (hasPrefetchedGuestPhotoDropzone) return;
  hasPrefetchedGuestPhotoDropzone = true;
  void import('./GuestPhotoDropzone').catch(() => {
    hasPrefetchedGuestPhotoDropzone = false;
  });
}

export interface PhotoGalleryClientProps {
  initialPhotos: (PublicPhotoItem | string)[];
  defaultTab?: PhotoCategory;
  isAdmin?: boolean;
  defaultUploaderName?: string;
  initialCounts?: PhotoCategoryCounts;
  initialPagination?: Partial<Record<PhotoCategory, PhotoTabPaginationState>>;
}

function normalizeInitialPhotos(items: (PublicPhotoItem | string)[]): NormalizedPhotoItem[] {
  return items
    .map((item, index): NormalizedPhotoItem | null => {
      if (typeof item === 'string') {
        if (!item) return null;
        const title = `Wedding photo ${index + 1}`;
        const download = buildSinglePhotoDownloadHref({ url: item, title }, index);
        return {
          url: item,
          title,
          isGuestUpload: false,
          category: 'curated',
          downloadHref: download.href,
          downloadFilename: download.filename,
        };
      }
      if (!item?.url) return null;
      const isGuest = Boolean(item.isGuestUpload || item.category === 'guest');
      const caption = item.caption?.trim() || undefined;
      const uploaderName = item.uploaderName?.trim() || undefined;
      const explicitTitle = item.title?.trim() || undefined;
      const explicitAltText = item.altText?.trim() || undefined;
      const resolvedTitle =
        explicitTitle ||
        caption ||
        explicitAltText ||
        (uploaderName ? `Photo by ${uploaderName}` : undefined) ||
        (isGuest ? 'Guest Photo' : `Wedding photo ${index + 1}`);
      const displayOrder =
        typeof item.displayOrder === 'number' && Number.isFinite(item.displayOrder)
          ? item.displayOrder
          : undefined;
      const download = buildSinglePhotoDownloadHref(
        { url: item.url, caption, title: resolvedTitle },
        index
      );
      return {
        id: item.id,
        ...(item.mediaId ? { mediaId: item.mediaId } : {}),
        url: item.url,
        title: resolvedTitle,
        ...(explicitAltText ? { altText: explicitAltText } : {}),
        ...(caption ? { caption } : {}),
        ...(uploaderName ? { uploaderName } : {}),
        isGuestUpload: isGuest,
        category: isGuest ? 'guest' : 'curated',
        ...(item.createdAt ? { createdAt: item.createdAt } : {}),
        ...(item.updatedAt ? { updatedAt: item.updatedAt } : {}),
        ...(displayOrder !== undefined ? { displayOrder } : {}),
        downloadHref: download.href,
        downloadFilename: download.filename,
      };
    })
    .filter((p): p is NormalizedPhotoItem => p !== null);
}

function getMaxPhotoTimestamp(items: readonly (PublicPhotoItem | string)[]): string | null {
  let maxMs = -Infinity;
  let maxIso: string | null = null;
  for (const item of items) {
    if (typeof item === 'string') continue;
    for (const candidate of [item.updatedAt, item.createdAt]) {
      if (!candidate) continue;
      const ms = new Date(candidate).getTime();
      if (!Number.isNaN(ms) && ms > maxMs) {
        maxMs = ms;
        maxIso = candidate;
      }
    }
  }
  return maxIso;
}

function sortPhotosByDisplayOrder(items: NormalizedPhotoItem[]): NormalizedPhotoItem[] {
  const hasDisplayOrder = items.some(
    (item) => typeof item.displayOrder === 'number' && Number.isFinite(item.displayOrder)
  );
  if (!hasDisplayOrder) {
    return items;
  }
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const aOrder =
        typeof a.item.displayOrder === 'number' && Number.isFinite(a.item.displayOrder)
          ? a.item.displayOrder
          : Number.POSITIVE_INFINITY;
      const bOrder =
        typeof b.item.displayOrder === 'number' && Number.isFinite(b.item.displayOrder)
          ? b.item.displayOrder
          : Number.POSITIVE_INFINITY;
      if (aOrder !== bOrder) {
        return aOrder - bOrder;
      }
      return a.index - b.index;
    })
    .map((entry) => entry.item);
}

function getVisiblePhotosForTab(
  items: readonly NormalizedPhotoItem[],
  tab: PhotoCategory
): NormalizedPhotoItem[] {
  return tab === 'curated'
    ? items.filter((p) => p.category === 'curated')
    : items.filter((p) => p.category === 'guest' || p.isGuestUpload);
}

function appendUniquePhotos(
  prevPhotos: readonly NormalizedPhotoItem[],
  incomingPhotos: readonly NormalizedPhotoItem[]
): NormalizedPhotoItem[] {
  if (incomingPhotos.length === 0) {
    return [...prevPhotos];
  }
  const seenIds = new Set<string>();
  const seenUrls = new Set<string>();
  const merged: NormalizedPhotoItem[] = [];
  for (const item of prevPhotos) {
    if (item.id) seenIds.add(item.id);
    seenUrls.add(item.url);
    merged.push(item);
  }
  for (const item of incomingPhotos) {
    if (item.id && seenIds.has(item.id)) continue;
    if (!item.id && seenUrls.has(item.url)) continue;
    if (item.id) seenIds.add(item.id);
    seenUrls.add(item.url);
    merged.push(item);
  }
  return sortPhotosByDisplayOrder(merged);
}

function reconcileGalleryPhotos(
  prevPhotos: readonly NormalizedPhotoItem[],
  incomingPhotos: NormalizedPhotoItem[],
  activeIds: readonly string[] | null,
  options?: { isPaginated?: boolean; loadedTabs?: ReadonlySet<PhotoCategory> }
): { photos: NormalizedPhotoItem[]; hasUnknownActiveId: boolean } {
  if (activeIds === null) {
    return {
      photos: sortPhotosByDisplayOrder(incomingPhotos),
      hasUnknownActiveId: false,
    };
  }

  if (options?.isPaginated) {
    const activeIdSet = new Set(activeIds);
    const incomingById = new Map<string, NormalizedPhotoItem>();
    const incomingWithoutId: NormalizedPhotoItem[] = [];
    for (const item of incomingPhotos) {
      if (item.id) {
        if (activeIdSet.has(item.id)) {
          incomingById.set(item.id, item);
        }
      } else {
        incomingWithoutId.push(item);
      }
    }

    const seenIds = new Set<string>();
    const seenUrls = new Set<string>();
    const retained: NormalizedPhotoItem[] = [];

    for (const item of prevPhotos) {
      if (item.id) {
        if (!activeIdSet.has(item.id)) continue;
        if (seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        const updated = incomingById.get(item.id) ?? item;
        retained.push(updated);
        seenUrls.add(updated.url);
      } else if (!seenUrls.has(item.url)) {
        retained.push(item);
        seenUrls.add(item.url);
      }
    }

    const newlyAdded: NormalizedPhotoItem[] = [];
    for (const item of incomingPhotos) {
      if (options.loadedTabs && !options.loadedTabs.has(item.category)) {
        continue;
      }
      if (item.id) {
        if (!activeIdSet.has(item.id) || seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        seenUrls.add(item.url);
        newlyAdded.push(item);
      }
    }
    for (const item of incomingWithoutId) {
      if (options.loadedTabs && !options.loadedTabs.has(item.category)) {
        continue;
      }
      if (!seenUrls.has(item.url)) {
        seenUrls.add(item.url);
        newlyAdded.push(item);
      }
    }

    return {
      photos: sortPhotosByDisplayOrder([...newlyAdded, ...retained]),
      hasUnknownActiveId: false,
    };
  }

  const existingById = new Map<string, NormalizedPhotoItem>();
  const existingWithoutId: NormalizedPhotoItem[] = [];
  for (const item of prevPhotos) {
    if (item.id) {
      existingById.set(item.id, item);
    } else {
      existingWithoutId.push(item);
    }
  }

  const incomingById = new Map<string, NormalizedPhotoItem>();
  const incomingWithoutId: NormalizedPhotoItem[] = [];
  for (const item of incomingPhotos) {
    if (item.id) {
      incomingById.set(item.id, item);
    } else {
      incomingWithoutId.push(item);
    }
  }

  let hasUnknownActiveId = false;
  const reconciled: NormalizedPhotoItem[] = [];
  const seenIds = new Set<string>();
  const seenUrls = new Set<string>();

  for (const id of activeIds) {
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    const incoming = incomingById.get(id);
    const existing = existingById.get(id);
    if (incoming) {
      reconciled.push(incoming);
      seenUrls.add(incoming.url);
    } else if (existing) {
      reconciled.push(existing);
      seenUrls.add(existing.url);
    } else {
      hasUnknownActiveId = true;
    }
  }

  for (const item of [...existingWithoutId, ...incomingWithoutId]) {
    if (!seenUrls.has(item.url)) {
      reconciled.push(item);
      seenUrls.add(item.url);
    }
  }

  return {
    photos: sortPhotosByDisplayOrder(reconciled),
    hasUnknownActiveId,
  };
}

function mapDraftContentNodesToPhotos(draftNodes: unknown[]): NormalizedPhotoItem[] {
  return draftNodes
    .map((rawNode, index): NormalizedPhotoItem | null => {
      if (!rawNode || typeof rawNode !== 'object') return null;
      const node = rawNode as {
        id?: string;
        type?: string;
        tags?: unknown;
        data?: Record<string, unknown> | null;
      };
      if (node.type !== 'Photo') return null;
      const data = node.data && typeof node.data === 'object' ? node.data : {};
      const rawStatus = typeof data.status === 'string' ? data.status.toUpperCase() : undefined;
      if (rawStatus === 'PENDING' || rawStatus === 'REJECTED') return null;
      if (data.isVisible === false) return null;

      const url =
        (typeof data.url === 'string' && data.url.trim()) ||
        (typeof data.imageUrl === 'string' && data.imageUrl.trim()) ||
        '';
      if (!url) return null;

      const tags = Array.isArray(node.tags) ? node.tags : [];
      const isGuest = tags.includes('guest-upload');
      const caption =
        typeof data.caption === 'string' && data.caption.trim() ? data.caption.trim() : undefined;
      const uploaderName =
        typeof data.uploaderName === 'string' && data.uploaderName.trim()
          ? data.uploaderName.trim()
          : undefined;
      const explicitTitle =
        typeof data.title === 'string' && data.title.trim() ? data.title.trim() : undefined;
      const explicitAlt =
        typeof data.altText === 'string' && data.altText.trim() ? data.altText.trim() : undefined;
      const resolvedTitle =
        explicitTitle ||
        caption ||
        explicitAlt ||
        (uploaderName ? `Photo by ${uploaderName}` : undefined) ||
        (isGuest ? 'Guest Photo' : `Wedding photo ${index + 1}`);
      const download = buildSinglePhotoDownloadHref(
        { url, caption, title: resolvedTitle },
        index
      );

      return {
        ...(typeof node.id === 'string' ? { id: node.id } : {}),
        ...(typeof data.mediaId === 'string' && data.mediaId ? { mediaId: data.mediaId } : {}),
        url,
        title: resolvedTitle,
        ...(explicitAlt ? { altText: explicitAlt } : {}),
        ...(caption ? { caption } : {}),
        ...(uploaderName ? { uploaderName } : {}),
        isGuestUpload: isGuest,
        category: isGuest ? 'guest' : 'curated',
        downloadHref: download.href,
        downloadFilename: download.filename,
      };
    })
    .filter((item): item is NormalizedPhotoItem => item !== null);
}

const GALLERY_POLL_INTERVAL_MS = 30_000;

function arePhotoListsEquivalent(
  prev: readonly NormalizedPhotoItem[],
  next: readonly NormalizedPhotoItem[]
): boolean {
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (
      a.id !== b.id ||
      a.mediaId !== b.mediaId ||
      a.url !== b.url ||
      a.title !== b.title ||
      a.altText !== b.altText ||
      a.caption !== b.caption ||
      a.uploaderName !== b.uploaderName ||
      a.category !== b.category ||
      a.displayOrder !== b.displayOrder
    ) {
      return false;
    }
  }
  return true;
}

function parseCountsFromPayload(payload: unknown): PhotoCategoryCounts | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const record = payload as Record<string, unknown>;
  const nested =
    record.data && typeof record.data === 'object'
      ? (record.data as Record<string, unknown>)
      : null;
  const rawCounts = record.counts ?? nested?.counts;
  if (rawCounts && typeof rawCounts === 'object') {
    const countsObj = rawCounts as Record<string, unknown>;
    if (
      typeof countsObj.curated === 'number' &&
      typeof countsObj.guest === 'number' &&
      Number.isFinite(countsObj.curated) &&
      Number.isFinite(countsObj.guest)
    ) {
      return {
        curated: Math.max(0, Math.floor(countsObj.curated)),
        guest: Math.max(0, Math.floor(countsObj.guest)),
      };
    }
  }
  return null;
}

const emptySubscribe = () => () => {};
const getClientHydratedSnapshot = () => true;
const getServerHydratedSnapshot = () => false;

const DEFAULT_TAB_PAGINATION: PhotoTabPaginationState = {
  nextCursor: null,
  hasMore: false,
  loaded: true,
};

export function PhotoGalleryClient({
  initialPhotos,
  defaultTab,
  isAdmin: initialIsAdmin = false,
  defaultUploaderName,
  initialCounts,
  initialPagination,
}: PhotoGalleryClientProps) {
  const toast = useOptionalToast();
  const toastRef = useRef(toast);
  useEffect(() => {
    toastRef.current = toast;
  }, [toast]);
  const demo = useOptionalDemo();
  const demoOverrides = useStaticDemoPageOverrides();
  const isDemoMode = Boolean(demo?.isDemoMode);
  const isAdmin = isDemoMode
    ? demo?.persona === 'admin'
    : demoOverrides
      ? demoOverrides.isAdminAuthenticated
      : initialIsAdmin;
  const [hasDraftOverride, setHasDraftOverride] = useState(false);
  const [localPhotos, setPhotos] = useState<NormalizedPhotoItem[]>(() =>
    sortPhotosByDisplayOrder(normalizeInitialPhotos(initialPhotos)),
  );
  const localPhotosRef = useRef<NormalizedPhotoItem[]>(localPhotos);

  const [serverCounts, setServerCounts] = useState<PhotoCategoryCounts | null>(
    () => initialCounts ?? null
  );
  const [tabPagination, setTabPagination] = useState<Record<PhotoCategory, PhotoTabPaginationState>>(
    () => ({
      curated: initialPagination?.curated ?? DEFAULT_TAB_PAGINATION,
      guest: initialPagination?.guest ?? DEFAULT_TAB_PAGINATION,
    })
  );
  const tabPaginationRef = useRef(tabPagination);
  const [loadingTabs, setLoadingTabs] = useState<Record<PhotoCategory, boolean>>({
    curated: false,
    guest: false,
  });
  const loadingPromisesRef = useRef<Record<PhotoCategory, Promise<boolean> | null>>({
    curated: null,
    guest: null,
  });
  const [tabErrors, setTabErrors] = useState<Record<PhotoCategory, string | null>>({
    curated: null,
    guest: null,
  });
  const tabErrorsRef = useRef<Record<PhotoCategory, string | null>>({
    curated: null,
    guest: null,
  });
  const setTabError = useCallback((tab: PhotoCategory, message: string | null) => {
    tabErrorsRef.current = { ...tabErrorsRef.current, [tab]: message };
    setTabErrors((prev) => (prev[tab] === message ? prev : { ...prev, [tab]: message }));
  }, []);

  const initialLatestTimestamp = useMemo(
    () => getMaxPhotoTimestamp(initialPhotos),
    [initialPhotos]
  );
  const latestTimestampRef = useRef<string | null>(initialLatestTimestamp);

  useEffect(() => {
    localPhotosRef.current = localPhotos;
  }, [localPhotos]);

  useEffect(() => {
    tabPaginationRef.current = tabPagination;
  }, [tabPagination]);

  useEffect(() => {
    if (!initialLatestTimestamp) return;
    const initialMs = new Date(initialLatestTimestamp).getTime();
    const currentMs = latestTimestampRef.current
      ? new Date(latestTimestampRef.current).getTime()
      : -Infinity;
    if (!Number.isNaN(initialMs) && initialMs > currentMs) {
      latestTimestampRef.current = initialLatestTimestamp;
    }
  }, [initialLatestTimestamp]);

  const photos = useMemo<NormalizedPhotoItem[]>(() => {
    if (hasDraftOverride) {
      return localPhotos;
    }
    if (isDemoMode && demo) {
      return normalizeInitialPhotos(
        demo.activeDataset.photos
          .filter((p) => p.status === 'APPROVED' && p.isVisible !== false)
          .map((p) => ({
            id: p.id,
            mediaId: p.mediaId,
            url: p.url,
            title: p.title,
            ...(p.altText ? { altText: p.altText } : {}),
            ...(p.caption ? { caption: p.caption } : {}),
            ...(p.uploaderName ? { uploaderName: p.uploaderName } : {}),
            isGuestUpload: p.isGuestUpload,
            category: p.category,
          })),
      );
    }
    if (!demoOverrides) {
      return localPhotos;
    }
    return normalizeInitialPhotos(demoOverrides.galleryPhotos);
  }, [demo, demoOverrides, hasDraftOverride, isDemoMode, localPhotos]);

  const approvedPhotoIds = useMemo<readonly string[]>(
    () =>
      photos.flatMap((item) =>
        [item.id, item.mediaId].filter((value): value is string => Boolean(value))
      ),
    [photos]
  );

  const { requestFocusHandoff } = useFocusHandoff();
  const photosRef = useRef<NormalizedPhotoItem[]>(photos);

  useEffect(() => {
    photosRef.current = photos;
  }, [photos]);

  const [activeTab, setActiveTab] = useState<PhotoCategory>(() => {
    if (typeof window !== 'undefined' && window.location?.search) {
      const tabParam = new URLSearchParams(window.location.search).get('tab');
      if (tabParam === 'guest' || tabParam === 'curated') {
        return tabParam;
      }
    }
    if (defaultTab) return defaultTab;
    const normalized = normalizeInitialPhotos(initialPhotos);
    return normalized.some((p) => p.category === 'curated') ? 'curated' : 'guest';
  });
  const [hasActivatedGuestTab, setHasActivatedGuestTab] = useState<boolean>(
    () => activeTab === 'guest'
  );
  const shouldMountGuestDropzone = hasActivatedGuestTab || activeTab === 'guest';

  const [uploadQueueStore] = useState(() => createUploadQueueStore());
  const [lightboxStore] = useState(() => createPhotoLightboxStore());

  const [selectedUrls, setSelectedUrls] = useState<Set<string>>(new Set());
  const [isExporting, setIsExporting] = useState(false);
  const activeTabRef = useRef<PhotoCategory>(activeTab);
  const isHydrated = useSyncExternalStore(
    emptySubscribe,
    getClientHydratedSnapshot,
    getServerHydratedSnapshot
  );

  const triggerButtonRef = useRef<HTMLElement | null>(null);
  const triggerPhotoAnchorRef = useRef<PhotoSlideAnchor | null>(null);
  const curatedSectionRef = useRef<HTMLElement | null>(null);
  const curatedGridRef = useRef<HTMLDivElement | null>(null);
  const guestSectionRef = useRef<HTMLElement | null>(null);
  const guestGridRef = useRef<HTMLDivElement | null>(null);
  const guestDropzoneRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  const handleQueueSummaryChange = useCallback(
    (summary: GuestUploadQueueSummary) => {
      uploadQueueStore.setSummary(summary);
    },
    [uploadQueueStore]
  );

  const resolveFallbackGalleryControl = useCallback(
    (tab: PhotoCategory = activeTabRef.current): HTMLElement | null => {
      const grid = tab === 'curated' ? curatedGridRef.current : guestGridRef.current;
      if (grid && grid.isConnected && !grid.closest('[hidden]')) {
        return grid;
      }
      const section = tab === 'curated' ? curatedSectionRef.current : guestSectionRef.current;
      if (section && section.isConnected && !section.closest('[hidden]')) {
        return section;
      }
      if (typeof document !== 'undefined') {
        return document.getElementById(tab === 'curated' ? 'tab-curated' : 'tab-guest');
      }
      return null;
    },
    []
  );

  const resolveTriggerRestoreTarget = useCallback(
    (anchor: PhotoSlideAnchor | null, tab: PhotoCategory = activeTabRef.current): HTMLElement | null => {
      if (anchor && typeof document !== 'undefined') {
        const currentVisible = getVisiblePhotosForTab(photosRef.current, tab);
        const resolvedIndex = currentVisible.findIndex((p) => doesPhotoMatchAnchor(p, anchor));
        if (resolvedIndex !== -1) {
          const panel = document.getElementById(
            tab === 'curated' ? 'tabpanel-curated' : 'tabpanel-guest'
          );
          const thumb = panel?.querySelector<HTMLElement>(
            `[data-photo-index="${resolvedIndex}"]`
          );
          if (thumb && thumb.isConnected && !thumb.closest('[hidden]')) {
            return thumb;
          }
        }
      }
      if (
        triggerButtonRef.current &&
        triggerButtonRef.current.isConnected &&
        !triggerButtonRef.current.closest('[hidden]')
      ) {
        return triggerButtonRef.current;
      }
      return null;
    },
    []
  );

  const loadMoreForTab = useCallback(
    (tab: PhotoCategory): Promise<boolean> => {
      if (isDemoMode || demoOverrides || hasDraftOverride) {
        return Promise.resolve(false);
      }
      const inFlightPromise = loadingPromisesRef.current[tab];
      if (inFlightPromise) {
        return inFlightPromise;
      }
      const currentState = tabPaginationRef.current[tab];
      if (currentState.loaded && (!currentState.hasMore || !currentState.nextCursor)) {
        return Promise.resolve(false);
      }

      const tabLabel = tab === 'curated' ? 'curated photos' : 'guest photos';
      const isInitialTabLoad = !currentState.loaded;
      const failureMessage = isInitialTabLoad
        ? 'We ran into a connection issue while loading this album. Your photos are still safe.'
        : `Could not load more ${tabLabel}. Please try again.`;
      const toastMessage = isInitialTabLoad
        ? `Could not load ${tabLabel}. Please try again.`
        : failureMessage;

      setTabError(tab, null);
      setLoadingTabs((prev) => (prev[tab] ? prev : { ...prev, [tab]: true }));

      let settled = false;
      const requestPromise = (async (): Promise<boolean> => {
        try {
          const params = new URLSearchParams({
            category: tab,
            limit: String(PHOTOS_INITIAL_PAGE_LIMIT),
            includeQr: 'false',
          });
          if (currentState.loaded && currentState.nextCursor) {
            params.set('cursor', currentState.nextCursor);
          }
          const response = await fetch(withBasePath(`/api/photos?${params.toString()}`), {
            cache: 'no-store',
            credentials: 'same-origin',
          });
          if (!response.ok || typeof response.json !== 'function') {
            setTabError(tab, failureMessage);
            toastRef.current?.addToast(toastMessage, 'error');
            return false;
          }
          const payload = await response.json();
          const rawList: unknown[] | null = Array.isArray(payload?.photos)
            ? payload.photos
            : Array.isArray(payload?.data?.photos)
              ? payload.data.photos
              : Array.isArray(payload?.data)
                ? payload.data
                : null;
          if (!rawList) {
            setTabError(tab, failureMessage);
            toastRef.current?.addToast(toastMessage, 'error');
            return false;
          }

          const nextPagePhotos = normalizeInitialPhotos(rawList as (PublicPhotoItem | string)[]);
          const nextMax = getMaxPhotoTimestamp(rawList as (PublicPhotoItem | string)[]);
          if (nextMax) {
            const nextMs = new Date(nextMax).getTime();
            const currentMs = latestTimestampRef.current
              ? new Date(latestTimestampRef.current).getTime()
              : -Infinity;
            if (!Number.isNaN(nextMs) && nextMs > currentMs) {
              latestTimestampRef.current = nextMax;
            }
          }

          const nextCounts = parseCountsFromPayload(payload);
          if (nextCounts) {
            setServerCounts(nextCounts);
          }

          const rawHasMore =
            typeof payload?.hasMore === 'boolean'
              ? payload.hasMore
              : typeof payload?.data?.hasMore === 'boolean'
                ? payload.data.hasMore
                : false;
          const rawNextCursor =
            typeof payload?.nextCursor === 'string' && payload.nextCursor.trim()
              ? payload.nextCursor.trim()
              : typeof payload?.data?.nextCursor === 'string' && payload.data.nextCursor.trim()
                ? payload.data.nextCursor.trim()
                : null;

          setPhotos((prev) => {
            const merged = appendUniquePhotos(prev, nextPagePhotos);
            localPhotosRef.current = merged;
            photosRef.current = merged;
            return merged;
          });

          setTabPagination((prev) => {
            const nextState: Record<PhotoCategory, PhotoTabPaginationState> = {
              ...prev,
              [tab]: {
                nextCursor: rawHasMore ? rawNextCursor : null,
                hasMore: rawHasMore && Boolean(rawNextCursor),
                loaded: true,
              },
            };
            tabPaginationRef.current = nextState;
            return nextState;
          });
          setTabError(tab, null);
          return true;
        } catch {
          // Preserve already-loaded photos and expose explicit inline retry controls
          setTabError(tab, failureMessage);
          toastRef.current?.addToast(toastMessage, 'error');
          return false;
        } finally {
          settled = true;
          loadingPromisesRef.current[tab] = null;
          setLoadingTabs((prev) => (prev[tab] ? { ...prev, [tab]: false } : prev));
        }
      })();

      if (!settled) {
        loadingPromisesRef.current[tab] = requestPromise;
      }
      return requestPromise;
    },
    [demoOverrides, hasDraftOverride, isDemoMode, setTabError]
  );

  // If the client opened with ?tab=<unloaded> (e.g. from URL search param), fetch its first page
  useEffect(() => {
    if (isDemoMode || demoOverrides || hasDraftOverride) return;
    const state = tabPaginationRef.current[activeTab];
    if (!state.loaded && state.hasMore && !tabErrorsRef.current[activeTab]) {
      void loadMoreForTab(activeTab);
    }
  }, [activeTab, demoOverrides, hasDraftOverride, isDemoMode, loadMoreForTab]);

  useEffect(() => {
    if (isDemoMode || demoOverrides || hasDraftOverride) {
      return;
    }

    let cancelled = false;
    let isPolling = false;
    let lastPollAt = Date.now();
    let lastEtag: string | null = null;
    let intervalId: ReturnType<typeof setInterval> | null = null;

    const advanceServerCursor = (items: readonly (PublicPhotoItem | string)[]) => {
      const nextCursor = getMaxPhotoTimestamp(items);
      if (!nextCursor) return;
      const nextMs = new Date(nextCursor).getTime();
      const currentMs = latestTimestampRef.current
        ? new Date(latestTimestampRef.current).getTime()
        : -Infinity;
      if (!Number.isNaN(nextMs) && nextMs > currentMs) {
        latestTimestampRef.current = nextCursor;
      }
    };

    const fetchPhotosPayload = async (cursor: string | null) => {
      const endpoint = cursor
        ? `/api/photos?since=${encodeURIComponent(cursor)}&includeQr=false`
        : '/api/photos?includeQr=false';
      const requestInit: RequestInit = {
        cache: 'no-store',
        credentials: 'same-origin',
        ...(cursor && lastEtag ? { headers: { 'If-None-Match': lastEtag } } : {}),
      };
      const response = await fetch(withBasePath(endpoint), requestInit);
      const responseEtag = response.headers?.get?.('etag');
      if (response.status === 304) {
        if (responseEtag) {
          lastEtag = responseEtag;
        }
        return null;
      }
      if (!response.ok || typeof response.json !== 'function') return null;
      if (responseEtag) {
        lastEtag = responseEtag;
      }
      const payload = await response.json();
      if (cancelled) return null;

      const rawList: unknown[] | null = Array.isArray(payload?.photos)
        ? payload.photos
        : Array.isArray(payload?.data?.photos)
          ? payload.data.photos
          : Array.isArray(payload?.data)
            ? payload.data
            : null;
      if (!rawList) return null;

      const rawActiveIds = Array.isArray(payload?.activeIds)
        ? payload.activeIds
        : Array.isArray(payload?.data?.activeIds)
          ? payload.data.activeIds
          : null;
      const activeIds: string[] | null = rawActiveIds
        ? rawActiveIds.filter((id: unknown): id is string => typeof id === 'string')
        : null;

      const counts = parseCountsFromPayload(payload);

      return {
        rawList: rawList as (PublicPhotoItem | string)[],
        activeIds,
        counts,
      };
    };

    const applyReconciledPhotos = (nextPhotos: NormalizedPhotoItem[]) => {
      const prevPhotos = localPhotosRef.current;
      if (arePhotoListsEquivalent(prevPhotos, nextPhotos)) {
        return;
      }

      const currentTab = activeTabRef.current;
      const nextVisible = getVisiblePhotosForTab(nextPhotos, currentTab);

      const currentOpenAnchor = lightboxStore.getSnapshot();
      if (currentOpenAnchor) {
        const stillVisible = nextVisible.some((p) => doesPhotoMatchAnchor(p, currentOpenAnchor));
        if (!stillVisible) {
          lightboxStore.setAnchor(null);
          triggerButtonRef.current = null;
          triggerPhotoAnchorRef.current = null;
          requestFocusHandoff(() => resolveFallbackGalleryControl(currentTab));
        }
      }

      const nextUrlSet = new Set(nextPhotos.map((p) => p.url));
      setSelectedUrls((prevSelected) => {
        if (prevSelected.size === 0) return prevSelected;
        let changed = false;
        const nextSelected = new Set<string>();
        for (const url of prevSelected) {
          if (nextUrlSet.has(url)) {
            nextSelected.add(url);
          } else {
            changed = true;
          }
        }
        return changed ? nextSelected : prevSelected;
      });

      localPhotosRef.current = nextPhotos;
      setPhotos(nextPhotos);
    };

    const pollLatestPhotos = async () => {
      if (cancelled || isPolling) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }

      isPolling = true;
      lastPollAt = Date.now();
      try {
        const cursor = latestTimestampRef.current;
        const fetched = await fetchPhotosPayload(cursor);
        if (!fetched || cancelled) return;

        if (fetched.counts) {
          setServerCounts(fetched.counts);
        }

        advanceServerCursor(fetched.rawList);
        const normalizedIncoming = normalizeInitialPhotos(fetched.rawList);

        const currentPagination = tabPaginationRef.current;
        const isPaginated =
          currentPagination.curated.hasMore ||
          currentPagination.guest.hasMore ||
          !currentPagination.curated.loaded ||
          !currentPagination.guest.loaded;
        const loadedTabs = new Set<PhotoCategory>();
        if (currentPagination.curated.loaded) loadedTabs.add('curated');
        if (currentPagination.guest.loaded) loadedTabs.add('guest');

        const reconciled = reconcileGalleryPhotos(
          localPhotosRef.current,
          normalizedIncoming,
          fetched.activeIds,
          { isPaginated, loadedTabs }
        );

        if (!isPaginated && cursor && reconciled.hasUnknownActiveId) {
          const resynced = await fetchPhotosPayload(null);
          if (resynced && !cancelled) {
            if (resynced.counts) {
              setServerCounts(resynced.counts);
            }
            advanceServerCursor(resynced.rawList);
            const fullNormalized = sortPhotosByDisplayOrder(
              normalizeInitialPhotos(resynced.rawList)
            );
            applyReconciledPhotos(fullNormalized);
            return;
          }
        }

        applyReconciledPhotos(reconciled.photos);
      } catch {
        // Keep displaying cached gallery photos across transient network errors
      } finally {
        isPolling = false;
      }
    };

    const resetPollInterval = () => {
      if (intervalId !== null) {
        clearInterval(intervalId);
      }
      intervalId = setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          return;
        }
        void pollLatestPhotos();
      }, GALLERY_POLL_INTERVAL_MS);
    };

    const handleVisibilityChange = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'visible') {
        return;
      }
      if (Date.now() - lastPollAt >= GALLERY_POLL_INTERVAL_MS) {
        void pollLatestPhotos();
        resetPollInterval();
      }
    };

    resetPollInterval();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      cancelled = true;
      if (intervalId !== null) {
        clearInterval(intervalId);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [demoOverrides, hasDraftOverride, isDemoMode, lightboxStore, requestFocusHandoff, resolveFallbackGalleryControl]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const isIframe = window !== window.parent;
    const isPreviewQuery = new URLSearchParams(window.location.search).get('preview') === 'true';
    if (!isIframe && !isPreviewQuery) return;

    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (
        event.data?.type === 'DRAFT_UPDATE' &&
        event.data.draftType === 'content' &&
        Array.isArray(event.data.draftData)
      ) {
        const nextPhotos = mapDraftContentNodesToPhotos(event.data.draftData);
        setHasDraftOverride(true);
        setPhotos(nextPhotos);
        const hasCurated = nextPhotos.some((p) => p.category === 'curated');
        const hasGuest = nextPhotos.some((p) => p.category === 'guest');
        const prevTab = activeTabRef.current;
        if (prevTab === 'curated' && !hasCurated && hasGuest) {
          setHasActivatedGuestTab(true);
          setActiveTab('guest');
        } else if (prevTab === 'guest' && !hasGuest && hasCurated) {
          setActiveTab('curated');
        }
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  const curatedPhotos = useMemo(
    () => photos.filter((p) => p.category === 'curated'),
    [photos]
  );
  const guestPhotos = useMemo(
    () => photos.filter((p) => p.category === 'guest' || p.isGuestUpload),
    [photos]
  );
  const visiblePhotos = activeTab === 'curated' ? curatedPhotos : guestPhotos;

  const useServerCounts = !hasDraftOverride && !isDemoMode && !demoOverrides && serverCounts !== null;
  const curatedCount = useServerCounts
    ? Math.max(serverCounts.curated, curatedPhotos.length)
    : curatedPhotos.length;
  const guestCount = useServerCounts
    ? Math.max(serverCounts.guest, guestPhotos.length)
    : guestPhotos.length;

  const isLivePaginationDisabled = hasDraftOverride || isDemoMode || Boolean(demoOverrides);
  const effectiveCuratedPagination = isLivePaginationDisabled
    ? DEFAULT_TAB_PAGINATION
    : tabPagination.curated;
  const effectiveGuestPagination = isLivePaginationDisabled
    ? DEFAULT_TAB_PAGINATION
    : tabPagination.guest;
  const activeTabPagination =
    activeTab === 'curated' ? effectiveCuratedPagination : effectiveGuestPagination;
  const activeTabHasMore = activeTabPagination.hasMore;
  const curatedTabError = isLivePaginationDisabled ? null : tabErrors.curated;
  const guestTabError = isLivePaginationDisabled ? null : tabErrors.guest;
  const activeTabError = activeTab === 'curated' ? curatedTabError : guestTabError;
  const activeTabTotalCount = activeTab === 'curated' ? curatedCount : guestCount;
  const isCuratedInitialLoading =
    loadingTabs.curated ||
    (!isLivePaginationDisabled &&
      activeTab === 'curated' &&
      !effectiveCuratedPagination.loaded &&
      effectiveCuratedPagination.hasMore &&
      !curatedTabError);
  const isGuestInitialLoading =
    loadingTabs.guest ||
    (!isLivePaginationDisabled &&
      activeTab === 'guest' &&
      !effectiveGuestPagination.loaded &&
      effectiveGuestPagination.hasMore &&
      !guestTabError);
  const showCuratedInitialError =
    curatedPhotos.length === 0 &&
    !isCuratedInitialLoading &&
    (Boolean(curatedTabError) || (!effectiveCuratedPagination.loaded && curatedCount > 0));
  const showGuestInitialError =
    guestPhotos.length === 0 &&
    !isGuestInitialLoading &&
    (Boolean(guestTabError) || (!effectiveGuestPagination.loaded && guestCount > 0));

  const visibleSelectedUrls = visiblePhotos.filter((p) => selectedUrls.has(p.url));
  const visibleSelectedCount = visibleSelectedUrls.length;
  const isAllSelectedInView = visiblePhotos.length > 0 && visibleSelectedCount === visiblePhotos.length;

  const openLightbox = useCallback(
    (targetPhoto: PhotoSlideAnchor, element?: HTMLElement) => {
      const anchor: PhotoSlideAnchor = {
        ...(targetPhoto.id ? { id: targetPhoto.id } : {}),
        url: targetPhoto.url,
      };
      triggerPhotoAnchorRef.current = anchor;
      triggerButtonRef.current = element || (document.activeElement as HTMLElement) || null;
      lightboxStore.setAnchor(anchor);
    },
    [lightboxStore]
  );

  const closeLightbox = useCallback(() => {
    const restoreAnchor = triggerPhotoAnchorRef.current ?? lightboxStore.getSnapshot();
    lightboxStore.setAnchor(null);
    requestFocusHandoff(
      () => resolveTriggerRestoreTarget(restoreAnchor) ?? resolveFallbackGalleryControl(),
      { fallback: () => resolveFallbackGalleryControl() }
    );
    triggerButtonRef.current = null;
    triggerPhotoAnchorRef.current = null;
  }, [lightboxStore, requestFocusHandoff, resolveTriggerRestoreTarget, resolveFallbackGalleryControl]);

  const handleUploadSuccess = useCallback((uploaded: UploadedPhoto) => {
    const uploadedUrl = uploaded.url;
    if (uploaded.status !== 'APPROVED' || uploaded.isVisible === false || !uploadedUrl) {
      return;
    }
    const caption = uploaded.caption?.trim() || undefined;
    const uploaderName = uploaded.uploaderName?.trim() || undefined;
    const explicitAltText = uploaded.altText?.trim() || undefined;
    const resolvedTitle =
      caption ||
      uploaded.title ||
      explicitAltText ||
      (uploaderName ? `Photo by ${uploaderName}` : 'Guest Photo');
    const download = buildSinglePhotoDownloadHref(
      { url: uploadedUrl, caption, title: resolvedTitle },
      0
    );
    const uploadedId = uploaded.nodeId || uploaded.id;
    const prev = localPhotosRef.current;
    if (prev.some((p) => (uploadedId && p.id === uploadedId) || p.url === uploadedUrl)) {
      return;
    }
    const next: NormalizedPhotoItem[] = [
      {
        id: uploadedId,
        ...(uploaded.id ? { mediaId: uploaded.id } : {}),
        url: uploadedUrl,
        title: resolvedTitle,
        ...(explicitAltText ? { altText: explicitAltText } : {}),
        ...(caption ? { caption } : {}),
        ...(uploaderName ? { uploaderName } : {}),
        isGuestUpload: true,
        category: 'guest',
        downloadHref: download.href,
        downloadFilename: download.filename,
      },
      ...prev,
    ];
    localPhotosRef.current = next;
    photosRef.current = next;
    setPhotos(next);
    setServerCounts((prevCounts) =>
      prevCounts ? { ...prevCounts, guest: prevCounts.guest + 1 } : prevCounts
    );
  }, []);

  const toggleSelect = useCallback((url: string) => {
    setSelectedUrls((prev) => {
      const next = new Set(prev);
      if (next.has(url)) {
        next.delete(url);
      } else {
        next.add(url);
      }
      return next;
    });
  }, []);

  const toggleSelectAll = () => {
    if (isAllSelectedInView) {
      setSelectedUrls((prev) => {
        const next = new Set(prev);
        visiblePhotos.forEach((p) => next.delete(p.url));
        return next;
      });
    } else {
      setSelectedUrls((prev) => {
        const next = new Set(prev);
        visiblePhotos.forEach((p) => next.add(p.url));
        return next;
      });
    }
  };

  const handleTabChange = (tab: PhotoCategory) => {
    if (tab === 'guest') {
      setHasActivatedGuestTab(true);
    }
    activeTabRef.current = tab;
    setActiveTab(tab);
    lightboxStore.setAnchor(null);
    if (!isDemoMode && !demoOverrides && !hasDraftOverride) {
      const state = tabPaginationRef.current[tab];
      if (!state.loaded && state.hasMore && !tabErrorsRef.current[tab]) {
        void loadMoreForTab(tab);
      }
    }
  };

  const handleActivateGuestUpload = () => {
    handleTabChange('guest');
    requestFocusHandoff(() => guestDropzoneRef.current, {
      fallback: () =>
        guestSectionRef.current ??
        (typeof document !== 'undefined' ? document.getElementById('tabpanel-guest') : null),
      timeoutMs: 3000,
    });
  };

  const handleReturnToUploads = useCallback(() => {
    setHasActivatedGuestTab(true);
    activeTabRef.current = 'guest';
    setActiveTab('guest');
    lightboxStore.setAnchor(null);
    if (!isDemoMode && !demoOverrides && !hasDraftOverride) {
      const state = tabPaginationRef.current.guest;
      if (!state.loaded && state.hasMore && !tabErrorsRef.current.guest) {
        void loadMoreForTab('guest');
      }
    }
    requestFocusHandoff(
      () => {
        if (typeof document !== 'undefined') {
          const panel = document.getElementById('tabpanel-guest');
          const confirmBtn = panel?.querySelector<HTMLElement>('[data-testid="confirm-upload-btn"]');
          if (confirmBtn) return confirmBtn;
          const retryBtn = panel?.querySelector<HTMLElement>('[data-testid="retry-failed-button"]');
          if (retryBtn) return retryBtn;
        }
        return guestDropzoneRef.current;
      },
      {
        fallback: () =>
          guestDropzoneRef.current ??
          guestSectionRef.current ??
          (typeof document !== 'undefined' ? document.getElementById('tabpanel-guest') : null),
        timeoutMs: 3000,
      }
    );
  }, [demoOverrides, hasDraftOverride, isDemoMode, lightboxStore, loadMoreForTab, requestFocusHandoff]);

  const handleLoadMoreCurrentTab = useCallback(() => {
    return loadMoreForTab(activeTabRef.current);
  }, [loadMoreForTab]);

  const handleDownload = async (
    url: string,
    bodyPayload?: { ids?: string[]; urls?: string[]; tag?: string; category?: string },
    filename = 'guest-photos.zip'
  ) => {
    setIsExporting(true);
    try {
      await triggerNativeExportDownload({
        url,
        filename,
        payload: bodyPayload,
      });
    } catch (err) {
      console.error('Failed to export photos archive:', err);
      toast?.addToast('Failed to export photos. Please retry the download.', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  const exportAllGuestPhotos = () => {
    handleDownload('/api/media/export?tag=guest-upload', undefined, 'guest-photos.zip');
  };

  const exportSelectedPhotos = () => {
    if (visibleSelectedCount === 0) return;
    const selectedVisible = visiblePhotos.filter((p) => selectedUrls.has(p.url));
    const ids: string[] = [];
    const urls: string[] = [];

    for (const p of selectedVisible) {
      const candidateId = p.id?.trim();
      const looksLikeUrl =
        Boolean(candidateId) &&
        (candidateId!.startsWith('/') ||
          candidateId!.startsWith('http://') ||
          candidateId!.startsWith('https://') ||
          candidateId!.startsWith('data:'));

      if (candidateId && !looksLikeUrl) {
        ids.push(candidateId);
      } else if (p.url) {
        urls.push(p.url);
      }
    }

    const payload: { ids?: string[]; urls?: string[] } = {
      ...(ids.length > 0 ? { ids } : {}),
      ...(urls.length > 0 ? { urls } : {}),
    };

    if (Object.keys(payload).length === 0) return;
    handleDownload('/api/media/export', payload, 'selected-photos.zip');
  };

  return (
    <div className="space-y-8" data-hydrated={isHydrated}>
      {/* Accessible Tab Bar and Live Slideshow Launcher */}
      <div className="flex flex-wrap items-center justify-center gap-3 border-b border-stone-200 dark:border-stone-800 pb-4 mb-6">
        <SegmentedTabs<PhotoCategory>
          variant="pills"
          aria-label="Photo gallery views"
          data-testid="photo-gallery-tabs"
          value={activeTab}
          onChange={handleTabChange}
          tabs={[
            {
              value: 'curated',
              id: 'tab-curated',
              panelId: 'tabpanel-curated',
              'data-testid': 'tab-curated',
              icon: <Icon name="Camera" className="w-4 h-4 shrink-0" />,
              label: 'Curated Album',
              count: curatedCount,
            },
            {
              value: 'guest',
              id: 'tab-guest',
              panelId: 'tabpanel-guest',
              'data-testid': 'tab-guest',
              icon: <Icon name="Upload" className="w-4 h-4 shrink-0" />,
              label: 'Guest Uploads',
              count: guestCount,
              onPointerEnter: preloadGuestPhotoDropzone,
              onMouseEnter: preloadGuestPhotoDropzone,
              onFocus: preloadGuestPhotoDropzone,
            },
          ]}
        />

        <Link
          href="/photos/slideshow"
          data-testid="launch-slideshow-link"
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-sm font-semibold border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-800 dark:text-stone-100 hover:bg-stone-100 dark:hover:bg-stone-800 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-focus-ring,var(--color-primary,#B91C1C))] focus-visible:ring-offset-2"
        >
          <Icon name="Monitor" className="w-4 h-4" />
          <span>Live Slideshow</span>
        </Link>
      </div>

      {/* Isolated Cross-Tab Upload Live Region and Status Banner */}
      <UploadQueueBanner
        store={uploadQueueStore}
        activeTab={activeTab}
        onReturnToUploads={handleReturnToUploads}
      />

      {/* Main Bulk Export Toolbar (Admin Only) */}
      {isAdmin && (
        <div
          className="flex flex-wrap items-center justify-between gap-4 p-4 rounded-xl bg-stone-50 dark:bg-stone-800/50 border border-stone-200 dark:border-stone-700/60 shadow-sm"
          data-testid="gallery-export-toolbar"
        >
          <div className="flex items-center gap-3">
            <Button
              onClick={exportAllGuestPhotos}
              disabled={isExporting}
              variant="primary"
              data-testid="export-all-guest-photos-btn"
              className="flex items-center gap-2"
            >
              <Icon name="Download" className="w-4 h-4" />
              {isExporting ? 'Preparing Archive...' : 'Export All Guest Photos (.zip)'}
            </Button>

            {visibleSelectedCount > 0 && (
              <Button
                onClick={exportSelectedPhotos}
                disabled={isExporting}
                variant="secondary"
                data-testid="export-selected-photos-btn"
                className="flex items-center gap-2"
              >
                <Icon name="Download" className="w-4 h-4" />
                Export Selected ({visibleSelectedCount}) (.zip)
              </Button>
            )}
          </div>

          {visiblePhotos.length > 0 && (
            <div className="flex items-center gap-2 text-sm">
              <Button
                variant="ghost"
                size="sm"
                onClick={toggleSelectAll}
                data-testid="toggle-select-all-photos-btn"
              >
                {isAllSelectedInView
                  ? 'Deselect All'
                  : activeTabHasMore
                    ? `Select All Loaded (${visiblePhotos.length})`
                    : 'Select All Photos'}
              </Button>
              {visibleSelectedCount > 0 && (
                <span className="text-xs text-[var(--color-muted-text,#4b5563)]">
                  {activeTabHasMore
                    ? `(${visibleSelectedCount} of ${visiblePhotos.length} loaded selected)`
                    : `(${visibleSelectedCount} of ${visiblePhotos.length} selected)`}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Curated Photos Tab Panel (grid unmounts when inactive) */}
      <section
        ref={curatedSectionRef}
        tabIndex={-1}
        id="tabpanel-curated"
        role="tabpanel"
        aria-labelledby="tab-curated"
        hidden={activeTab !== 'curated'}
        className="space-y-4 focus:outline-none"
        data-testid="curated-photos-section"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-2xl font-bold text-stone-800 dark:text-stone-200 flex items-center gap-2">
            <Icon name="Camera" className="w-6 h-6 text-primary" />
            Curated Wedding Photos{curatedCount > 0 ? ` (${curatedCount})` : ''}
          </h2>
          <Button
            type="button"
            variant="primary"
            size="sm"
            onPointerEnter={preloadGuestPhotoDropzone}
            onMouseEnter={preloadGuestPhotoDropzone}
            onFocus={preloadGuestPhotoDropzone}
            onClick={handleActivateGuestUpload}
            data-testid="curated-upload-cta"
            className="inline-flex items-center gap-2"
          >
            <Icon name="Upload" className="w-4 h-4" />
            <span>Upload Guest Photos</span>
          </Button>
        </div>

        {activeTab === 'curated' && (
          curatedPhotos.length > 0 ? (
            <>
              <div
                ref={curatedGridRef}
                tabIndex={-1}
                className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4 focus:outline-none"
                data-testid="curated-photos-grid"
              >
                {curatedPhotos.map((photo, index) => (
                  <PhotoTile
                    key={photo.id || photo.url || index}
                    photo={photo}
                    index={index}
                    variant="curated"
                    isAdmin={isAdmin}
                    isSelected={selectedUrls.has(photo.url)}
                    isPriority={index < PRIORITY_TILE_COUNT}
                    onOpenLightbox={openLightbox}
                    onToggleSelect={toggleSelect}
                  />
                ))}
              </div>
              {activeTabHasMore && (
                <div className="flex flex-col items-center gap-3 pt-4">
                  {curatedTabError ? (
                    <div
                      role="alert"
                      data-testid="photos-load-more-error"
                      className="w-full max-w-lg rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50/80 dark:bg-red-950/30 px-4 py-3 flex flex-col sm:flex-row items-center justify-between gap-3 text-center sm:text-left"
                    >
                      <div className="flex items-center gap-2.5 text-sm text-stone-800 dark:text-stone-100">
                        <Icon
                          name="AlertTriangle"
                          className="w-4 h-4 shrink-0 text-red-700 dark:text-red-300"
                          aria-hidden="true"
                        />
                        <span>{curatedTabError}</span>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleLoadMoreCurrentTab}
                        disabled={loadingTabs.curated}
                        data-testid="retry-load-more-btn"
                        className="shrink-0 inline-flex items-center gap-1.5"
                      >
                        <Icon name="RotateCw" className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Retry Loading More</span>
                      </Button>
                    </div>
                  ) : (
                    <>
                      <VisibilitySentinel
                        onVisible={handleLoadMoreCurrentTab}
                        rootMargin="200px"
                        data-testid="photos-load-more-sentinel"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        onClick={handleLoadMoreCurrentTab}
                        disabled={loadingTabs.curated}
                        data-testid="load-more-photos-btn"
                        aria-label="Load more curated photos"
                      >
                        {loadingTabs.curated ? 'Loading more photos...' : 'Load More Photos'}
                      </Button>
                    </>
                  )}
                </div>
              )}
            </>
          ) : isCuratedInitialLoading ? (
            <div
              role="status"
              aria-live="polite"
              data-testid="photos-tab-loading"
              className="rounded-2xl border border-dashed border-stone-300 dark:border-stone-700 bg-stone-50/50 dark:bg-stone-900/30 p-8 text-center flex flex-col items-center justify-center gap-3"
            >
              <Icon name="Loader2" className="w-6 h-6 animate-spin text-primary" aria-hidden="true" />
              <p className="text-sm text-[var(--color-muted-text,#4b5563)]">Loading curated photos...</p>
            </div>
          ) : showCuratedInitialError ? (
            <div
              role="alert"
              data-testid="curated-photos-error-state"
              className="rounded-2xl border border-dashed border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/25 px-8 py-12 text-center flex flex-col items-center justify-center"
            >
              <div className="w-14 h-14 rounded-full bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300 flex items-center justify-center mb-4">
                <Icon name="AlertTriangle" className="w-7 h-7" aria-hidden="true" />
              </div>
              <h3 className="text-lg font-semibold text-stone-900 dark:text-stone-100 mb-2">
                Could not load curated photos
              </h3>
              <p className="text-sm text-stone-600 dark:text-stone-300 max-w-md mb-6">
                {curatedTabError ||
                  'We ran into a connection issue while loading this album. Your photos are still safe.'}
              </p>
              <Button
                type="button"
                variant="primary"
                onClick={() => void loadMoreForTab('curated')}
                data-testid="retry-tab-load-btn"
                className="inline-flex items-center gap-2 rounded-full px-6"
              >
                <Icon name="RotateCw" className="w-4 h-4" aria-hidden="true" />
                <span>Try Again</span>
              </Button>
            </div>
          ) : (
            <div
              data-testid="curated-photos-empty-state"
              className="rounded-2xl border border-dashed border-stone-300 dark:border-stone-700 bg-stone-50/50 dark:bg-stone-900/30 p-8 text-center flex flex-col items-center justify-center space-y-3"
            >
              <div className="p-3 rounded-full bg-stone-200/60 dark:bg-stone-800 text-[var(--color-muted-text,#4b5563)]">
                <Icon name="ImageOff" className="w-8 h-8" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-stone-800 dark:text-stone-200">
                  No curated photos yet
                </h3>
                <p className="text-sm text-[var(--color-muted-text,#4b5563)] mt-1 max-w-sm">
                  Curated wedding photos will appear here once published.
                </p>
              </div>
            </div>
          )
        )}
      </section>

      {/* Guest Photos Tab Panel (Dropzone stays mounted with HTML hidden so uploads persist across tabs; grid unmounts when inactive) */}
      <div
        id="tabpanel-guest"
        role="tabpanel"
        aria-labelledby="tab-guest"
        hidden={activeTab !== 'guest'}
        className="space-y-8"
      >
        {/* Upload Dropzone */}
        <section className="max-w-2xl mx-auto" aria-label="Upload Photos">
          {shouldMountGuestDropzone && (
            <GuestPhotoDropzone
              onUploadSuccess={handleUploadSuccess}
              onQueueSummaryChange={handleQueueSummaryChange}
              defaultUploaderName={defaultUploaderName}
              dropzoneRef={guestDropzoneRef}
              approvedPhotoIds={approvedPhotoIds}
            />
          )}
        </section>

        {/* Guest Uploaded Photos Grid / Gallery Section */}
        <section
          ref={guestSectionRef}
          tabIndex={-1}
          className="space-y-4 focus:outline-none"
          data-testid="guest-photos-section"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-2xl font-bold text-stone-800 dark:text-stone-200 flex items-center gap-2">
              <Icon name="Camera" className="w-6 h-6 text-primary" />
              Guest Shared Photos{guestCount > 0 ? ` (${guestCount})` : ''}
            </h2>
          </div>

          {activeTab === 'guest' && (
            guestPhotos.length > 0 ? (
              <>
                <div
                  ref={guestGridRef}
                  tabIndex={-1}
                  className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4 focus:outline-none"
                  data-testid="guest-photos-grid"
                >
                  {guestPhotos.map((photo, index) => (
                    <PhotoTile
                      key={photo.id || photo.url || index}
                      photo={photo}
                      index={index}
                      variant="guest"
                      isAdmin={isAdmin}
                      isSelected={selectedUrls.has(photo.url)}
                      isPriority={index < PRIORITY_TILE_COUNT}
                      onOpenLightbox={openLightbox}
                      onToggleSelect={toggleSelect}
                    />
                  ))}
                </div>
                {activeTabHasMore && (
                  <div className="flex flex-col items-center gap-3 pt-4">
                    {guestTabError ? (
                      <div
                        role="alert"
                        data-testid="photos-load-more-error"
                        className="w-full max-w-lg rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50/80 dark:bg-red-950/30 px-4 py-3 flex flex-col sm:flex-row items-center justify-between gap-3 text-center sm:text-left"
                      >
                        <div className="flex items-center gap-2.5 text-sm text-stone-800 dark:text-stone-100">
                          <Icon
                            name="AlertTriangle"
                            className="w-4 h-4 shrink-0 text-red-700 dark:text-red-300"
                            aria-hidden="true"
                          />
                          <span>{guestTabError}</span>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={handleLoadMoreCurrentTab}
                          disabled={loadingTabs.guest}
                          data-testid="retry-load-more-btn"
                          className="shrink-0 inline-flex items-center gap-1.5"
                        >
                          <Icon name="RotateCw" className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Retry Loading More</span>
                        </Button>
                      </div>
                    ) : (
                      <>
                        <VisibilitySentinel
                          onVisible={handleLoadMoreCurrentTab}
                          rootMargin="200px"
                          data-testid="photos-load-more-sentinel"
                        />
                        <Button
                          type="button"
                          variant="outline"
                          onClick={handleLoadMoreCurrentTab}
                          disabled={loadingTabs.guest}
                          data-testid="load-more-photos-btn"
                          aria-label="Load more guest photos"
                        >
                          {loadingTabs.guest ? 'Loading more photos...' : 'Load More Photos'}
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </>
            ) : isGuestInitialLoading ? (
              <div
                role="status"
                aria-live="polite"
                data-testid="photos-tab-loading"
                className="rounded-2xl border border-dashed border-stone-300 dark:border-stone-700 bg-stone-50/50 dark:bg-stone-900/30 p-8 text-center flex flex-col items-center justify-center gap-3"
              >
                <Icon name="Loader2" className="w-6 h-6 animate-spin text-primary" aria-hidden="true" />
                <p className="text-sm text-[var(--color-muted-text,#4b5563)]">Loading guest photos...</p>
              </div>
            ) : showGuestInitialError ? (
              <div
                role="alert"
                data-testid="guest-photos-error-state"
                className="rounded-2xl border border-dashed border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/25 px-8 py-12 text-center flex flex-col items-center justify-center"
              >
                <div className="w-14 h-14 rounded-full bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300 flex items-center justify-center mb-4">
                  <Icon name="AlertTriangle" className="w-7 h-7" aria-hidden="true" />
                </div>
                <h3 className="text-lg font-semibold text-stone-900 dark:text-stone-100 mb-2">
                  Could not load guest photos
                </h3>
                <p className="text-sm text-stone-600 dark:text-stone-300 max-w-md mb-6">
                  {guestTabError ||
                    'We ran into a connection issue while loading this album. Your photos are still safe.'}
                </p>
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => void loadMoreForTab('guest')}
                  data-testid="retry-tab-load-btn"
                  className="inline-flex items-center gap-2 rounded-full px-6"
                >
                  <Icon name="RotateCw" className="w-4 h-4" aria-hidden="true" />
                  <span>Try Again</span>
                </Button>
              </div>
            ) : (
              <div
                data-testid="guest-photos-empty-state"
                className="rounded-2xl border border-dashed border-stone-300 dark:border-stone-700 bg-stone-50/50 dark:bg-stone-900/30 p-8 text-center flex flex-col items-center justify-center space-y-3"
              >
                <div className="p-3 rounded-full bg-stone-200/60 dark:bg-stone-800 text-[var(--color-muted-text,#4b5563)]">
                  <Icon name="ImageOff" className="w-8 h-8" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-stone-800 dark:text-stone-200">
                    No guest photos yet
                  </h3>
                  <p className="text-sm text-[var(--color-muted-text,#4b5563)] mt-1 max-w-sm">
                    Be the first to share your favorite memories from the celebration using the upload section above!
                  </p>
                </div>
              </div>
            )
          )}
        </section>
      </div>

      {/* Isolated Lightbox Modal via Shared Overlay Primitive */}
      <PhotoLightbox
        store={lightboxStore}
        visiblePhotos={visiblePhotos}
        totalCount={activeTabTotalCount}
        hasMore={activeTabHasMore}
        isLoadingMore={loadingTabs[activeTab]}
        loadMoreError={activeTabError}
        onLoadMore={handleLoadMoreCurrentTab}
        triggerButtonRef={triggerButtonRef}
        onClose={closeLightbox}
      />
    </div>
  );
}
